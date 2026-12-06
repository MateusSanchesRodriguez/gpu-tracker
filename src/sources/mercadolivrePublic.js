// Mercado Livre pela página de busca pública (lista.mercadolivre.com.br),
// a mesma que qualquer visitante abre. Respeita o robots.txt: por isso usa só
// a busca simples, sem filtros de ordenação/condição (que o robots.txt proíbe),
// e filtra novo/usado e internacional pelo texto de cada anúncio.
import * as cheerio from 'cheerio';
import { httpGet, robotsAllows } from '../http.js';
import { parseBRL } from '../parse.js';

function moneyFromAria(label) {
  // "7710 reais" | "7710 reais com 50 centavos" | "Antes: 9402 reais"
  const m = String(label || '').match(/(\d[\d.]*)\s*reais(?:\s*com\s*(\d{1,2})\s*centavos)?/i);
  if (!m) return null;
  return Number(m[1].replace(/\./g, '')) + (m[2] ? Number(m[2]) / 100 : 0);
}

export function parseMlSearch(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('div.poly-card').each((_, el) => {
    const $c = $(el);
    const $a = $c.find('a.poly-component__title, .poly-component__title a, h3 a').first();
    const title = $a.text().trim();
    if (!title) return;
    const url = ($a.attr('href') || '').split('#')[0];
    // junta os pedaços de texto com espaço (cada etiqueta do card vem num elemento separado)
    const text = $c.find('*').addBack().contents()
      .filter((__, n) => n.type === 'text')
      .map((__, n) => $(n).text()).get().join(' ').replace(/\s+/g, ' ');
    const $cur = $c.find('.poly-price__current .andes-money-amount').first();
    const price = moneyFromAria($cur.attr('aria-label')) ?? parseBRL($cur.text());
    if (!price) return;
    const prev = moneyFromAria($c.find('.andes-money-amount--previous').first().attr('aria-label'));
    const $inst = $c.find('.poly-price__installments').first();
    const instTxt = $inst.text().replace(/\s+/g, ' ').trim();
    const nMatch = instTxt.match(/(\d{1,2})\s*x/i);
    // valor da parcela: primeiro pelo aria-label ("771 reais com 52 centavos"), senão pelo texto
    let instValue = moneyFromAria($inst.find('[aria-label]').first().attr('aria-label'));
    if (instValue == null) {
      const vm = instTxt.match(/x\s*R\$\s*([\d.]+(?:\s*,\s*\d{2})?)/i);
      instValue = vm ? parseBRL(vm[1].replace(/\s/g, '')) : null;
    }
    const installments = nMatch && instValue ? { n: Number(nMatch[1]), value: instValue, semJuros: /sem juros/i.test(instTxt) } : null;
    const cupom = text.match(/R\$\s*([\d.]+(?:,\d{2})?)\s*com\s*Cupom/i);
    out.push({
      title,
      url,
      price,
      listPrice: prev && prev > price ? prev : null,
      installments,
      couponPrice: cupom ? parseBRL(cupom[1]) : null,
      international: /\bInternacional\b/i.test(text),
      used: /\bUsado\b/.test(text),
    });
  });
  return out;
}

export async function fetchMercadoLivrePublic(cfg) {
  const offers = [];
  const errors = [];
  for (const q of cfg.buscas || []) {
    const slug = ('placa de video ' + q).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const url = `https://lista.mercadolivre.com.br/${slug}`;
    try {
      if (!(await robotsAllows(url))) { errors.push(`mercadolivre "${q}": robots.txt não permite — pulado`); continue; }
      const r = await httpGet(url);
      if (!r.ok) { errors.push(`mercadolivre "${q}": HTTP ${r.status}`); continue; }
      const items = parseMlSearch(r.body);
      if (!items.length) { errors.push(`mercadolivre "${q}": nenhum anúncio no HTML (layout mudou?)`); continue; }
      for (const it of items) {
        if (it.used && cfg.incluir_usados === false) continue;
        const total = it.installments ? Math.round(it.installments.n * it.installments.value * 100) / 100 : null;
        offers.push({
          id: `mlweb:${it.url}`,
          source: 'Mercado Livre',
          title: (it.used ? '[USADO] ' : '') + it.title,
          text: it.international ? 'Compra Internacional' : '',
          url: it.url,
          store: 'Mercado Livre',
          at: new Date().toISOString(),
          price: total ?? it.price,
          // preço à vista; se o anúncio mostra "R$ X com Cupom", usa o valor com cupom
          pixPrice: it.couponPrice ?? it.price,
          parceladoPrice: total,
          listPrice: it.listPrice,
          kind: total ? 'parcelado' : 'pix',
          installments: it.installments,
          coupon: it.couponPrice ? 'cupom do anúncio' : null,
          couponPage: false,
          international: it.international,
        });
      }
    } catch (e) {
      errors.push(`mercadolivre "${q}": ${e.message}`);
    }
  }
  return { offers, errors };
}
