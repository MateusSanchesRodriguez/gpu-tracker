// Canais públicos do Telegram pela página aberta t.me/s/<canal> (não precisa de login).
import * as cheerio from 'cheerio';
import { httpGet } from '../http.js';
import { parseOffer, storeFromUrl } from '../parse.js';

export function parseTelegramHtml(html, channel) {
  const $ = cheerio.load(html);
  const out = [];
  $('.tgme_widget_message').each((_, el) => {
    const $m = $(el);
    const post = $m.attr('data-post') || '';
    const $text = $m.find('.tgme_widget_message_text').first();
    if (!$text.length) return;
    // preserva quebras de linha
    $text.find('br').replaceWith('\n');
    const text = $text.text().trim();
    const at = $m.find('.tgme_widget_message_date time').attr('datetime') || $m.find('time').attr('datetime') || null;
    const links = $text.find('a').map((__, a) => $(a).attr('href')).get()
      .filter((h) => /^https?:\/\//i.test(h) && !/^https?:\/\/t\.me\//i.test(h)); // fora hashtag (?q=%23...), tg: e t.me
    out.push({ id: `tg:${post}`, channel, text, at, links });
  });
  return out;
}

/**
 * Separa o link da loja do link de "Resgate os cupons" (pelo rótulo antes
 * dele no texto). Posts da Shopee trazem "🏷️ Resgate todos os cupons desta
 * página: <link>" antes do "✅ Link do produto: <link>".
 */
export function postLinks(text, links) {
  const label = (l) => {
    const i = text.indexOf(l);
    if (i < 0) return '';
    const lines = text.slice(0, i).split('\n');
    const same = lines.pop();
    // "✅ https://..." sem texto na linha: o rótulo é a linha de cima
    return /\p{L}/u.test(same) ? same : (lines.reverse().find((x) => x.trim()) || '');
  };
  const isCoupon = (l) => /^\P{L}*resgat/iu.test(label(l)) || /s\.shopee\.com\.br\/W4o|resgate/i.test(l);
  return { url: links.find((l) => !isCoupon(l)), couponUrl: links.find(isCoupon) };
}

export async function fetchTelegram(cfg, state) {
  const offers = [];
  const errors = [];
  const maxAge = (cfg.horas_max || 12) * 3600e3;
  for (const ch of cfg.canais || []) {
    try {
      const r = await httpGet(`https://t.me/s/${encodeURIComponent(ch)}`);
      if (!r.ok) { errors.push(`telegram/${ch}: HTTP ${r.status}`); continue; }
      const msgs = parseTelegramHtml(r.body, ch);
      if (!msgs.length) { errors.push(`telegram/${ch}: nenhuma mensagem (canal privado ou inexistente?)`); continue; }
      for (const m of msgs) {
        if (state.seenPosts[m.id]) continue;
        if (m.at && Date.now() - Date.parse(m.at) > maxAge) continue;
        const { url, couponUrl } = postLinks(m.text, m.links);
        if (!url) continue; // sem link de loja: aviso ou propaganda do canal, não é oferta
        const firstLine = m.text.split('\n').find((l) => l.trim().length > 8) || m.text;
        offers.push({
          id: m.id,
          source: `Telegram @${ch}`,
          title: firstLine.replace(/[\u{1F300}-\u{1FAFF}☀-➿*]/gu, '').trim(),
          text: m.text,
          url,
          couponUrl,
          store: storeFromUrl(url, m.text),
          at: m.at || new Date().toISOString(),
          ...parseOffer(m.text),
        });
      }
    } catch (e) {
      errors.push(`telegram/${ch}: ${e.message}`);
    }
  }
  return { offers, errors };
}
