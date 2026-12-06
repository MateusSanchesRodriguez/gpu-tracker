// HTTP com timeout, pausa entre requisições e respeito ao robots.txt.

let cfg = { user_agent: 'gpu-tracker-pessoal', timeout_s: 25, pausa_entre_requisicoes_ms: 1500 };
export function configureHttp(c) { cfg = { ...cfg, ...(c || {}) }; }

const lastHit = new Map();
async function politeWait(host) {
  const last = lastHit.get(host) || 0;
  const wait = last + cfg.pausa_entre_requisicoes_ms - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHit.set(host, Date.now());
}

export async function httpGet(url, { headers = {}, json = false } = {}) {
  const u = new URL(url);
  await politeWait(u.host);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.timeout_s * 1000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': cfg.user_agent, 'Accept-Language': 'pt-BR,pt;q=0.9', ...headers },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    const body = json ? await res.json().catch(() => null) : await res.text();
    return { ok: res.ok, status: res.status, body, url: res.url, headers: res.headers };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- robots.txt ----------
const robotsCache = new Map();

function parseRobots(txt) {
  // Regras do grupo "User-agent: *"
  const lines = String(txt || '').split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim());
  const groups = [];
  let cur = null;
  for (const line of lines) {
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'user-agent') {
      if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
    } else if ((key === 'allow' || key === 'disallow') && cur) {
      cur.rules.push({ allow: key === 'allow', path: val });
    }
  }
  const star = groups.filter((g) => g.agents.includes('*'));
  return star.flatMap((g) => g.rules);
}

function ruleMatches(path, rulePath) {
  if (!rulePath) return false;
  const re = new RegExp('^' + rulePath.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
  return re.test(path);
}

/** true se o robots.txt do site permite buscar esta URL. */
export async function robotsAllows(url) {
  const u = new URL(url);
  const origin = u.origin;
  if (!robotsCache.has(origin)) {
    try {
      const r = await httpGet(origin + '/robots.txt');
      if (r.ok) robotsCache.set(origin, parseRobots(r.body));
      else if (r.status >= 500) robotsCache.set(origin, [{ allow: false, path: '/' }]); // servidor com erro: não arrisca
      else robotsCache.set(origin, []); // sem robots.txt (404): permitido
    } catch {
      // não deu para ler o robots.txt agora: pula nesta rodada
      throw new Error('não consegui ler o robots.txt (site fora do ar ou sem rede)');
    }
  }
  const rules = robotsCache.get(origin);
  const path = u.pathname + u.search;
  // regra mais longa que casar vence
  let best = null;
  for (const r of rules) {
    if (ruleMatches(path, r.path) && (!best || r.path.length > best.path.length)) best = r;
  }
  return !best || best.allow;
}

export const _test = { parseRobots, ruleMatches };
