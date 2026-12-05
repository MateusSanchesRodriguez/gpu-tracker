#!/usr/bin/env node
// Tracker de placas de vídeo — ponto de entrada.
//   node src/index.js            roda em loop (Docker), a cada INTERVAL_MIN minutos
//   node src/index.js --once     roda uma vez (GitHub Actions)
//   --dry-run                    não manda nada ao Discord, só mostra no terminal
//   --source=telegram,promotech  testa só algumas fontes
//   --test-discord               manda uma mensagem de teste ao Discord e sai

import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import YAML from 'yaml';
import { configureHttp } from './http.js';
import { loadState, saveState } from './state.js';
import { classify } from './models.js';
import { enrich, hitsTarget, dedupeKey, shouldRealert } from './evaluate.js';
import { sendDiscord, alertPayload, summaryPayload } from './discord.js';
import { fetchTelegram } from './sources/telegram.js';
import { fetchPromotech } from './sources/promotech.js';
import { fetchMercadoLivre } from './sources/mercadolivre.js';
import { fetchPublicPages } from './sources/publicPages.js';
import { hbMedian } from './sources/hardwarebarato.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2).filter((a) => !a.includes('=')));
const kv = Object.fromEntries(process.argv.slice(2).filter((a) => a.includes('=')).map((a) => a.replace(/^--/, '').split('=')));
const DRY = args.has('--dry-run');
const ONLY = kv.source ? new Set(kv.source.split(',')) : null;

function brtNow() {
  // data/hora em Brasília (UTC-3, sem horário de verão)
  return new Date(Date.now() - 3 * 3600e3);
}

async function loadConfig() {
  const file = process.env.CONFIG_FILE || path.join(ROOT, 'config.yaml');
  return YAML.parse(await fs.readFile(file, 'utf8'));
}

async function refreshTargets(cfg, state, models) {
  if (cfg.alvos?.modo !== 'hardwarebarato') return;
  const today = brtNow().toISOString().slice(0, 10);
  if (state.meta.targetsDate === today) return;
  let updated = 0;
  for (const m of models) {
    if (!m.hb_slug) continue;
    try {
      const v = await hbMedian(m.hb_slug, cfg.alvos.janela_dias || 90);
      state.targets[m.id] = { value: v, at: new Date().toISOString(), source: 'Hardware Barato' };
      updated++;
    } catch (e) {
      console.warn(`[alvos] ${m.id}: mantendo alvo anterior (${e.message})`);
    }
  }
  state.meta.targetsDate = today;
  console.log(`[alvos] ${updated} alvo(s) atualizado(s) pela mediana de ${cfg.alvos.janela_dias || 90} dias`);
}

async function runOnce() {
  const cfg = await loadConfig();
  configureHttp(cfg.rede);
  const state = await loadState();

  const models = cfg.placas.map((p) => ({ ...p }));
  await refreshTargets(cfg, state, models).catch((e) => console.warn('[alvos]', e.message));
  const modelsById = Object.fromEntries(models.map((m) => [m.id, { ...m, alvo: state.targets[m.id]?.value ?? m.alvo_parcelado }]));
  const trackedFilter = (title) => Boolean(classify(title, cfg.filtros?.excluir || []));

  const src = cfg.fontes || {};
  const jobs = [];
  const want = (name) => (!ONLY || ONLY.has(name)) && src[name]?.ativo !== false;
  if (want('telegram')) jobs.push(['telegram', fetchTelegram(src.telegram || {}, state)]);
  if (want('promotech')) jobs.push(['promotech', fetchPromotech(src.promotech || {}, state, { trackedFilter })]);
  if (want('mercadolivre')) jobs.push(['mercadolivre', fetchMercadoLivre(src.mercadolivre || {}, state)]);
  if (want('paginas_publicas')) jobs.push(['paginas_publicas', fetchPublicPages(src.paginas_publicas || {})]);

  const results = await Promise.allSettled(jobs.map((j) => j[1]));
  const raw = [];
  const errors = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') { raw.push(...r.value.offers); errors.push(...r.value.errors); }
    else errors.push(`${jobs[i][0]}: ${r.reason?.message || r.reason}`);
  });

  let alerts = 0;
  let matched = 0;
  for (const r of raw) {
    if (r.id?.startsWith('tg:')) state.seenPosts[r.id] = new Date().toISOString();
    const o = enrich(r, modelsById, cfg.filtros || {});
    if (!o) continue;
    matched++;
    const model = modelsById[o.modelId];
    if (o.compareValue && !o.international) {
      state.history.push({ model: o.modelId, value: o.compareValue, kind: o.finalParcelado != null ? 'parcelado' : (o.kind === 'pix' ? 'PIX' : 'preço'), store: o.store, source: o.source, at: new Date().toISOString(), url: o.url });
    }
    if (!hitsTarget(o, model, cfg.alertas || {})) continue;
    const key = dedupeKey(o);
    if (!shouldRealert(state.alerted[key], o, cfg.alertas || {})) continue;
    const ok = await sendDiscord(alertPayload(o, model, { everyone: cfg.alertas?.mencionar_everyone !== false }), { dryRun: DRY });
    if (ok) { state.alerted[key] = { value: o.compareValue, at: new Date().toISOString() }; alerts++; }
  }

  // resumo diário
  const now = brtNow();
  const today = now.toISOString().slice(0, 10);
  if (cfg.alertas?.resumo_diario && now.getUTCHours() >= (cfg.alertas.resumo_hora ?? 9) && state.meta.summaryDate !== today) {
    const since = Date.now() - 24 * 3600e3;
    const rows = models.map((m) => {
      const hs = state.history.filter((h) => h.model === m.id && Date.parse(h.at) >= since);
      const best = hs.reduce((a, b) => (!a || b.value < a.value ? b : a), null);
      return { nome: m.nome, alvo: modelsById[m.id].alvo, best };
    });
    if (await sendDiscord(summaryPayload(rows), { dryRun: DRY })) state.meta.summaryDate = today;
  }

  state.meta.lastRun = new Date().toISOString();
  state.meta.lastErrors = errors.slice(0, 50);
  if (!DRY) await saveState(state);

  console.log(`[${new Date().toISOString()}] ofertas lidas: ${raw.length} · das placas acompanhadas: ${matched} · alertas: ${alerts}`);
  if (errors.length) console.log('Fontes com problema:\n - ' + errors.join('\n - '));
}

async function main() {
  if (args.has('--test-discord')) {
    const ok = await sendDiscord({ content: '✅ Tracker de placas conectado. Os alertas vão chegar aqui (com @everyone quando bater o alvo).', allowed_mentions: { parse: [] } }, { dryRun: DRY });
    console.log(ok ? 'Mensagem de teste enviada.' : 'Falhou — confira o DISCORD_WEBHOOK_URL.');
    return;
  }
  if (args.has('--once') || DRY) {
    await runOnce();
    return;
  }
  const every = Number(process.env.INTERVAL_MIN || 10);
  console.log(`Tracker rodando a cada ${every} min. Ctrl+C para parar.`);
  for (;;) {
    try { await runOnce(); } catch (e) { console.error('[erro]', e); }
    await new Promise((r) => setTimeout(r, every * 60e3));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
