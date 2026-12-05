// Estado compartilhado entre o Docker do PC e o GitHub Actions.
// Se GIST_ID + GITHUB_TOKEN estiverem definidos, salva num Gist secreto
// (os dois lados leem e gravam o mesmo arquivo → sem alerta duplicado).
// Senão, usa um arquivo local (STATE_FILE, padrão ./data/state.json).

import fs from 'node:fs/promises';
import path from 'node:path';

const FILE_NAME = 'gpu-tracker-state.json';
const EMPTY = () => ({ version: 1, seenPosts: {}, alerted: {}, history: [], targets: {}, meta: {} });

function gistMode() {
  return Boolean(process.env.GIST_ID && process.env.GITHUB_TOKEN);
}

async function gistReq(method, body) {
  const res = await fetch(`https://api.github.com/gists/${process.env.GIST_ID}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'gpu-tracker',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Gist ${method} falhou: HTTP ${res.status}`);
  return res.json();
}

export async function loadState() {
  try {
    if (gistMode()) {
      const g = await gistReq('GET');
      const f = g.files?.[FILE_NAME];
      if (!f) return EMPTY();
      let content = f.content;
      if (f.truncated && f.raw_url) content = await (await fetch(f.raw_url)).text();
      return { ...EMPTY(), ...JSON.parse(content) };
    }
    const file = process.env.STATE_FILE || './data/state.json';
    const txt = await fs.readFile(file, 'utf8');
    return { ...EMPTY(), ...JSON.parse(txt) };
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[estado] não consegui ler, começando vazio:', e.message);
    return EMPTY();
  }
}

export function pruneState(state, days = 120) {
  const cutoff = Date.now() - days * 864e5;
  state.history = state.history.filter((h) => Date.parse(h.at) >= cutoff);
  for (const [k, v] of Object.entries(state.seenPosts)) if (Date.parse(v) < Date.now() - 7 * 864e5) delete state.seenPosts[k];
  for (const [k, v] of Object.entries(state.alerted)) if (Date.parse(v.at) < Date.now() - 30 * 864e5) delete state.alerted[k];
  return state;
}

export async function saveState(state) {
  pruneState(state);
  const content = JSON.stringify(state);
  if (gistMode()) {
    await gistReq('PATCH', { files: { [FILE_NAME]: { content } } });
    return;
  }
  const file = process.env.STATE_FILE || './data/state.json';
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}
