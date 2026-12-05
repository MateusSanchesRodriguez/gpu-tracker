// Extração de preço, parcelamento e cupom de textos de ofertas.

/** "R$ 3.289,99" | "R$2287" | "R$ 2.287" | "2.459,99" -> número */
export function parseBRL(str) {
  if (str == null) return null;
  if (typeof str === 'number') return Number.isFinite(str) ? str : null;
  let s = String(str).replace(/[^\d.,]/g, '');
  if (!s) return null;
  if (s.includes(',')) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/\.\d{3}(?:\.|$)/.test(s)) {
    s = s.replace(/\./g, ''); // 2.287 -> 2287
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const PRICE_RE = /R\$\s*([\d.]+(?:,\d{1,2})?)/gi;

/** Todos os valores em R$ do texto, na ordem. */
export function allPrices(text) {
  return [...String(text || '').matchAll(PRICE_RE)]
    .map((m) => ({ value: parseBRL(m[1]), index: m.index, raw: m[0] }))
    .filter((p) => p.value);
}

/**
 * Lê um post/anúncio e tenta descobrir:
 *  price       preço principal anunciado
 *  listPrice   preço "de" (quando houver "de R$ X por R$ Y")
 *  kind        'parcelado' | 'pix' | 'desconhecido'
 *  installments { n, value, semJuros }
 *  coupon      código do cupom, se citado
 *  couponPage  true se o post manda "resgatar cupons" numa página (sem código)
 */
export function parseOffer(text) {
  const t = String(text || '');
  const prices = allPrices(t).filter((p) => !isCouponDiscount(t, p));
  const out = { price: null, listPrice: null, kind: 'desconhecido', installments: null, coupon: null, couponPage: false };

  // "de R$ X por R$ Y"
  const dePor = t.match(/de\s*R\$\s*([\d.]+(?:,\d{1,2})?)\s*(?:por|➡|->|→)\s*R\$\s*([\d.]+(?:,\d{1,2})?)/i);
  if (dePor) {
    out.listPrice = parseBRL(dePor[1]);
    out.price = parseBRL(dePor[2]);
  } else if (prices.length) {
    // ignora valores muito baixos (frete, cashback, "R$ 35 OFF")
    const candidates = prices.filter((p) => p.value >= 300);
    out.price = (candidates[0] || prices[0]).value;
  }

  // parcelamento "10x de R$ 350" / "em 10x sem juros" / "12x R$ 294,49"
  const inst = t.match(/(\d{1,2})\s*x\s*(?:de\s*)?R\$\s*([\d.]+(?:,\d{1,2})?)(\s*sem\s*juros)?/i);
  if (inst) {
    const n = Number(inst[1]);
    const v = parseBRL(inst[2]);
    out.installments = { n, value: v, semJuros: Boolean(inst[3]) || /sem\s*juros/i.test(t) };
  }
  const saysPix = /\bno\s*pix\b|\bpix\b|[àa]\s*vista|boleto/i.test(t);
  const saysParc = /parcelado|em\s*at[eé]\s*\d+\s*x|\d+\s*x\s*sem\s*juros|sem\s*juros/i.test(t);
  if (saysParc) out.kind = 'parcelado';
  else if (saysPix) out.kind = 'pix';

  // Separa PIX de parcelado quando o post traz os dois
  // ("R$ 5.499 no PIX ou 10x de R$ 610")
  if (out.installments && out.installments.n > 1 && out.installments.value) {
    const total = Math.round(out.installments.n * out.installments.value * 100) / 100;
    if (out.price && total > out.price * 1.01 && saysPix) {
      out.pixPrice = out.price;
      out.parceladoPrice = total;
    } else if (!out.price) {
      out.parceladoPrice = total;
    }
  }
  if (out.parceladoPrice == null && out.kind === 'parcelado' && out.price) out.parceladoPrice = out.price;
  if (out.pixPrice == null && out.kind === 'pix' && out.price) out.pixPrice = out.price;

  // cupom
  const c = t.match(/cupo[mn]s?\s*(?:de\s*desconto)?\s*[:\-–]?\s*([A-Z0-9][A-Z0-9_\-]{3,24})\b/i);
  if (c && !/^(desta|dessa|aqui|page|pagina|página)$/i.test(c[1])) out.coupon = c[1].toUpperCase();
  if (/resgate\s+(?:todos\s+)?(?:os\s+)?cupo/i.test(t)) out.couponPage = true;

  return out;
}

// "R$ 100 OFF", "R$ 35 OFF", "R$ 100 OFF em R$ 999" não são o preço do produto
function isCouponDiscount(text, p) {
  const after = text.slice(p.index + p.raw.length, p.index + p.raw.length + 12);
  const before = text.slice(Math.max(0, p.index - 12), p.index);
  return /^\s*(off|de\s*desconto)/i.test(after) || /off\s*em\s*$/i.test(before) || /acima\s*de\s*$/i.test(before);
}

/** Loja a partir de um link (inclui encurtadores comuns de afiliado). */
export function storeFromUrl(url, text = '') {
  let host = '';
  try { host = new URL(url).host.replace(/^www\./, ''); } catch { /* ignore */ }
  const map = [
    [/kabum/, 'KaBuM'], [/pichau/, 'Pichau'], [/terabyte/, 'Terabyte'],
    [/mercadoli[vb]re|meli\.la|mlstatic/, 'Mercado Livre'], [/shopee/, 'Shopee'],
    [/magazineluiza|magalu|maga\.lu/, 'Magalu'], [/amazon|amzn\./, 'Amazon'],
    [/casasbahia/, 'Casas Bahia'], [/americanas/, 'Americanas'], [/carrefour/, 'Carrefour'],
    [/aliexpress/, 'AliExpress'], [/girafa/, 'Girafa'], [/fastshop/, 'Fast Shop'],
  ];
  for (const [re, name] of map) if (re.test(host)) return name;
  // aoferta.net/xxxx-Terabyte
  const tail = String(url).match(/-(Kabum|Terabyte|Pichau|Amazon|Magalu|Shopee)\b/i);
  if (tail) return tail[1];
  const inText = String(text).match(/\b(KABUM|KaBuM!?|PICHAU|TERABYTE|MERCADO LIVRE|SHOPEE|AMAZON|MAGALU|MAGAZINE LUIZA)\b/i);
  if (inText) return inText[1].replace(/^MAGAZINE LUIZA$/i, 'Magalu');
  return host || 'desconhecida';
}

export function median(nums) {
  const s = nums.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export const brl = (n) => (n == null ? '—' : 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
