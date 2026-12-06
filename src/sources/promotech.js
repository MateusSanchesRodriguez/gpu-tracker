// Promotech (comparador com 45+ lojas): página pública com a lista de modelos.
// Cada card traz "A partir de R$ X ou R$ Y parcelado".
import * as cheerio from 'cheerio';
import { httpGet, robotsAllows } from '../http.js';
import { parseBRL } from '../parse.js';

const LIST_URL = 'https://promotech.app.br/produtos/placa-de-video';

export function parsePromotechList(html, baseUrl = LIST_URL) {
  const $ = cheerio.load(html);
  const out = [];
  $('a').each((_, a) => {
    const text = $(a).text().replace(/\s+/g, ' ').trim();
    const m = text.match(/^(.*?)\s*Marca:.*?A partir de\s*R\$\s*([\d.]+,\d{2})\s*(?:ou\s*R\$\s*([\d.]+,\d{2})\s*parcelado)?/i);
    if (!m) return;
    const mem = text.match(/Mem[oó]ria:\s*(\d+)\s*GB/i);
    const href = $(a).attr('href') || '';
    out.push({
      name: m[1].trim(),
      vram: mem ? Number(mem[1]) : null,
      pix: parseBRL(m[2]),
      parcelado: m[3] ? parseBRL(m[3]) : null,
      url: href.startsWith('http') ? href : new URL(href, baseUrl).toString(),
    });
  });
  // remove duplicados (mesmo card repetido no HTML)
  const seen = new Set();
  return out.filter((o) => (seen.has(o.url) ? false : (seen.add(o.url), true)));
}

// Página do modelo: "A mais barata é a <versão>, por R$ X na <Loja>."
export function parsePromotechModel(html) {
  const $ = cheerio.load(html);
  const text = $('body').text().replace(/\s+/g, ' ');
  const m = text.match(/A mais barata [ée] a (.+?), por R\$\s*([\d.]+,\d{2}) na ([^.]+)\./i);
  const min90 = text.match(/menor pre[cç]o dos [uú]ltimos 90 dias foi R\$\s*([\d.]+,\d{2})/i);
  return m ? { version: m[1].trim(), pix: parseBRL(m[2]), store: m[3].trim(), min90: min90 ? parseBRL(min90[1]) : null } : null;
}

export async function fetchPromotech(cfg, state, { targetFor } = {}) {
  const offers = [];
  const errors = [];
  // O Promotech limita requisições (HTTP 429): consulta no máximo a cada N minutos
  const everyMin = cfg.intervalo_min ?? 60;
  const last = Date.parse(state.meta.promotechAt || 0);
  if (Date.now() - last < everyMin * 60e3) return { offers, errors };
  const blockedUntil = Date.parse(state.meta.promotechBlockedUntil || 0);
  if (Date.now() < blockedUntil) return { offers, errors };
  try {
    if (!(await robotsAllows(LIST_URL))) return { offers, errors: ['promotech: robots.txt não permite — pulado'] };
    let r = await httpGet(LIST_URL);
    if (r.status === 429) {
      // espera o tempo que o próprio site pede (até 45 s) e tenta mais uma vez
      const ra = Number(r.headers?.get?.('retry-after'));
      const waitS = Number.isFinite(ra) && ra > 0 ? Math.min(ra, 45) : 20;
      await new Promise((res) => setTimeout(res, waitS * 1000));
      r = await httpGet(LIST_URL);
    }
    if (r.status === 429) {
      const pausa = cfg.pausa_429_min ?? 30;
      state.meta.promotechBlockedUntil = new Date(Date.now() + pausa * 60e3).toISOString();
      return { offers, errors: [`promotech: HTTP 429 (limite de acesso) mesmo depois de esperar — tento de novo em ${pausa} min`] };
    }
    if (!r.ok) return { offers, errors: [`promotech: HTTP ${r.status}`] };
    state.meta.promotechAt = new Date().toISOString();
    const cards = parsePromotechList(r.body);
    if (!cards.length) errors.push('promotech: não achei os cards (o layout pode ter mudado)');
    for (const c of cards) {
      const title = `${c.name} ${c.vram ? c.vram + 'GB' : ''}`.trim();
      const alvo = targetFor ? targetFor(title) : undefined;
      if (targetFor && alvo === undefined) continue; // não é placa acompanhada
      // Só abre a página do modelo (para saber a loja) quando o preço está perto do alvo
      let detail = null;
      const ref = c.parcelado ?? c.pix;
      if (alvo && ref && ref <= alvo * 1.1) {
        try {
          const d = await httpGet(c.url);
          if (d.ok) detail = parsePromotechModel(d.body);
        } catch { /* detalhe é opcional */ }
      }
      offers.push({
        id: `promotech:${c.url}`,
        source: 'Promotech',
        title: detail ? `${detail.version} (${title})` : title,
        text: '',
        url: c.url,
        store: detail?.store || 'várias (ver página)',
        at: new Date().toISOString(),
        price: c.parcelado ?? c.pix,
        pixPrice: c.pix,
        parceladoPrice: c.parcelado,
        kind: c.parcelado != null ? 'parcelado' : 'pix',
        installments: null,
        coupon: null,
        couponPage: false,
        listPrice: null,
        refMin90: detail?.min90 ?? null,
      });
    }
  } catch (e) {
    errors.push(`promotech: ${e.message}`);
  }
  return { offers, errors };
}
