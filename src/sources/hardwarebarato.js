// Recalcula os alvos (mediana do menor preço parcelado diário em N dias)
// a partir da tabela de histórico pública do Hardware Barato.
import * as cheerio from 'cheerio';
import { httpGet, robotsAllows } from '../http.js';
import { parseBRL, median } from '../parse.js';

export function parseHbHistory(html) {
  const $ = cheerio.load(html);
  const rows = [];
  $('table tr').each((_, tr) => {
    const t = $(tr).text().replace(/\s+/g, ' ');
    const d = t.match(/(\d{2})\/(\d{2})\/(\d{4})/);
    if (!d) return;
    const prices = [...t.matchAll(/R\$\s*([\d.]+,\d{2})/g)].map((m) => parseBRL(m[1]));
    if (prices.length < 2) return;
    rows.push({ date: new Date(Date.UTC(+d[3], +d[2] - 1, +d[1])), pix: prices[0], parcelado: prices[1] });
  });
  return rows;
}

export async function hbMedian(slug, days = 90) {
  const url = `https://www.hardwarebarato.com/produtos/placas-de-video/${slug}`;
  if (!(await robotsAllows(url))) throw new Error('robots.txt não permite');
  const r = await httpGet(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const rows = parseHbHistory(r.body).filter((x) => x.parcelado > 500);
  if (rows.length < 30) throw new Error(`histórico curto no HTML (${rows.length} linhas)`);
  const last = rows.reduce((a, b) => (a.date > b.date ? a : b)).date;
  const win = rows.filter((x) => last - x.date <= days * 864e5).map((x) => x.parcelado);
  return Math.round(median(win));
}
