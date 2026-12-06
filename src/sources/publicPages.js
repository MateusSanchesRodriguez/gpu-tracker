// Páginas de busca públicas (lojas e Pelando) — EXPERIMENTAL.
// Lê só o HTML que qualquer visitante recebe, respeita o robots.txt e não
// tenta passar por bloqueio anti-robô: se o site bloquear, a fonte é pulada.
// Os produtos são extraídos de dados estruturados que vêm no próprio HTML
// (JSON-LD de schema.org e blocos JSON embutidos, como __NEXT_DATA__).
import * as cheerio from 'cheerio';
import { httpGet, robotsAllows } from '../http.js';
import { parseBRL, storeFromUrl } from '../parse.js';

const NAME_KEYS = ['name', 'title', 'nome', 'titulo', 'productName', 'product_name'];
const PRICE_KEYS = ['priceWithDiscount', 'pixPrice', 'price_pix', 'pricePix', 'precoPix', 'specialPrice', 'special_price',
  'salePrice', 'sale_price', 'bestPrice', 'finalPrice', 'final_price', 'lowPrice', 'price', 'preco', 'valor', 'currentPrice'];
const INSTALL_KEYS = ['priceInstallment', 'installmentPrice', 'precoParcelado', 'price_installment', 'totalInstallment', 'fullPrice'];
const OLD_KEYS = ['oldPrice', 'old_price', 'listPrice', 'list_price', 'originalPrice', 'original_price', 'priceFrom', 'highPrice'];
const URL_KEYS = ['url', 'link', 'href', 'permalink', 'friendlyName', 'slug', 'path'];

function pick(obj, keys) {
  for (const k of keys) if (obj[k] != null && obj[k] !== '') return obj[k];
  return null;
}

function toNumber(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v > 50 ? v : null;
  if (typeof v === 'object') return toNumber(v.value ?? v.amount ?? v.price ?? null);
  return parseBRL(v);
}

/** Percorre qualquer JSON procurando objetos que pareçam produtos. */
export function walkProducts(root, baseUrl, out = [], depth = 0) {
  if (!root || depth > 14) return out;
  if (Array.isArray(root)) { for (const x of root) walkProducts(x, baseUrl, out, depth + 1); return out; }
  if (typeof root !== 'object') return out;

  const name = pick(root, NAME_KEYS);

  // Formato da KaBuM: priceWithDiscount = PIX, price = total no cartão,
  // maxInstallment = "10x de R$ 835,29", available = em estoque
  if (typeof name === 'string' && 'priceWithDiscount' in root && 'maxInstallment' in root) {
    if (root.available !== false && Number(root.priceWithDiscount) > 50) {
      let url = null;
      if (root.code && root.friendlyName) url = new URL(`/produto/${root.code}/${root.friendlyName}`, baseUrl).toString();
      const inst = String(root.maxInstallment || '').match(/(\d+)\s*x\s*de\s*R\$\s*([\d.]+,\d{2})/i);
      // A KaBuM entrega preços diferentes para visitante anônimo e para quem está logado,
      // mas a linha de parcelas ("10x de R$ 777,77") bate com o preço que aparece logado.
      // Usa o total dessas parcelas como parcelado e aplica o mesmo desconto do PIX.
      const card = Number(root.price) > 50 ? Number(root.price) : null;
      const pixAnon = Number(root.priceWithDiscount);
      const instTotal = inst ? Math.round(Number(inst[1]) * parseBRL(inst[2]) * 100) / 100 : null;
      const parcelado = instTotal && card && instTotal < card * 0.995 ? instTotal : card;
      const pix = parcelado && card && parcelado !== card ? Math.round(pixAnon * (parcelado / card) * 100) / 100 : pixAnon;
      out.push({
        title: name.trim(),
        price: pix,
        parcelado,
        anonPrice: parcelado !== card ? card : null,
        listPrice: Number(root.oldPrice) > Number(root.price) ? Number(root.oldPrice) : null,
        installments: inst ? { n: Number(inst[1]), value: parseBRL(inst[2]), semJuros: true } : null,
        seller: root.sellerName && !/kabum/i.test(root.sellerName) ? root.sellerName : null,
        url,
      });
    }
    return out;
  }

  if (typeof name === 'string' && name.length >= 12 && name.length <= 300) {
    const offersObj = root.offers && typeof root.offers === 'object' ? (Array.isArray(root.offers) ? root.offers[0] : root.offers) : null;
    const price = toNumber(pick(root, PRICE_KEYS)) ?? (offersObj ? toNumber(pick(offersObj, PRICE_KEYS)) : null);
    if (price) {
      let url = pick(root, URL_KEYS) || (offersObj && pick(offersObj, URL_KEYS));
      if (typeof url === 'string') {
        try { url = new URL(url, baseUrl).toString(); } catch { url = null; }
      } else url = null;
      out.push({
        title: name.trim(),
        price,
        parcelado: toNumber(pick(root, INSTALL_KEYS)),
        listPrice: toNumber(pick(root, OLD_KEYS)) ?? (offersObj ? toNumber(pick(offersObj, OLD_KEYS)) : null),
        url,
      });
    }
  }
  for (const v of Object.values(root)) if (v && typeof v === 'object') walkProducts(v, baseUrl, out, depth + 1);
  return out;
}

export function extractFromHtml(html, baseUrl) {
  const $ = cheerio.load(html);
  const found = [];
  $('script[type="application/ld+json"], script#__NEXT_DATA__, script[type="application/json"]').each((_, s) => {
    const txt = $(s).contents().text();
    try { walkProducts(JSON.parse(txt), baseUrl, found); } catch { /* bloco não é JSON válido */ }
  });
  const seen = new Set();
  return found.filter((p) => {
    const k = `${p.title}|${p.price}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export async function fetchPublicPages(cfg) {
  const offers = [];
  const errors = [];
  for (const site of (cfg.sites || []).filter((x) => x.ativo !== false)) {
    for (const q of cfg.buscas || []) {
      const url = site.url.replace('{q}', encodeURIComponent(q));
      try {
        if (!(await robotsAllows(url))) { errors.push(`${site.nome}: robots.txt não permite a busca — pulado`); break; }
        const r = await httpGet(url);
        if (!r.ok) { errors.push(`${site.nome} "${q}": HTTP ${r.status} (bloqueio ou página mudou)`); continue; }
        const items = extractFromHtml(r.body, url);
        if (!items.length) { errors.push(`${site.nome} "${q}": nenhum produto no HTML (a página deve carregar por JavaScript)`); continue; }
        for (const it of items) {
          offers.push({
            id: `${site.nome}:${it.url || it.title}`,
            source: site.nome,
            title: it.title,
            text: it.title,
            url: it.url || url,
            store: site.nome === 'Pelando' ? storeFromUrl(it.url || '', it.title) : (it.seller ? `${site.nome} (vendedor: ${it.seller})` : site.nome),
            at: new Date().toISOString(),
            price: it.parcelado ?? it.price,
            pixPrice: it.price,
            parceladoPrice: it.parcelado,
            listPrice: it.listPrice,
            kind: it.parcelado ? 'parcelado' : 'desconhecido',
            installments: it.installments || null,
            note: it.anonPrice ? `Para visitante não logado a KaBuM mostra ${Math.round(it.anonPrice)} parcelado; confira logado.` : null,
            coupon: null,
            couponPage: false,
          });
        }
      } catch (e) {
        errors.push(`${site.nome} "${q}": ${e.message}`);
      }
    }
  }
  return { offers, errors };
}
