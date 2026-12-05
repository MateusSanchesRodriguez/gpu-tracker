// Identifica qual placa um título/anúncio descreve.

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[_\-\/]+/g, ' ')
    .replace(/\s+/g, ' ');
}

// VRAM citada no texto (8, 12 ou 16 GB). Ignora números de RAM/SSD comuns
// porque só aceita valores típicos de placa de vídeo.
export function detectVram(text) {
  const t = norm(text);
  const m = t.match(/(?:^|[^\d])(8|12|16)\s*g(?:b|ddr|\b|\s|$)/);
  return m ? Number(m[1]) : null;
}

const NV = '(?:rtx|geforce)\\s*';
const AMD = '(?:rx|radeon)\\s*';

// Ordem importa: variantes mais específicas primeiro.
const RULES = [
  { re: new RegExp(`${NV}5070\\s*ti\\b`), base: 'rtx5070ti' },
  { re: new RegExp(`${NV}5070(?!\\s*ti)\\b`), base: 'rtx5070' },
  { re: new RegExp(`${NV}5060\\s*ti`), base: 'rtx5060ti' },
  { re: new RegExp(`${NV}5060(?!\\s*ti)\\b`), base: 'rtx5060' },
  { re: new RegExp(`${AMD}9070\\s*gre`), base: null }, // GRE não é acompanhada
  { re: new RegExp(`${AMD}9070\\s*xt`), base: 'rx9070xt' },
  { re: new RegExp(`${AMD}9070(?!\\s*(?:xt|gre))\\b`), base: 'rx9070' },
  { re: new RegExp(`${AMD}9060\\s*xt`), base: 'rx9060xt' },
  { re: new RegExp(`${AMD}9060(?!\\s*xt)\\b`), base: 'rx9060' },
];

/**
 * Retorna { id, vram, ambiguous } ou null.
 * Para modelos com 8 e 16 GB (5060 Ti, 9060 XT), se a VRAM não aparecer
 * no texto o id fica na versão de 8 GB (alvo mais baixo, evita falso alarme)
 * e ambiguous = true.
 */
export function classify(text, excludeWords = []) {
  const t = norm(text);
  if (excludeWords.some((w) => t.includes(norm(w)))) return null;
  for (const r of RULES) {
    if (r.re.test(t)) {
      if (!r.base) return null;
      const vram = detectVram(text);
      if (r.base === 'rtx5060ti' || r.base === 'rx9060xt') {
        if (vram === 16) return { id: r.base + '16', vram, ambiguous: false };
        if (vram === 8) return { id: r.base + '8', vram, ambiguous: false };
        return { id: r.base + '8', vram: null, ambiguous: true };
      }
      return { id: r.base, vram, ambiguous: false };
    }
  }
  return null;
}

export function hasAny(text, words = []) {
  const t = norm(text);
  return words.some((w) => t.includes(norm(w)));
}
