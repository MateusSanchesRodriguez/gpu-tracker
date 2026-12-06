#!/usr/bin/env node
// Tracker de placas de vídeo — ponto de entrada.
//   node src/index.js            roda em loop (Docker), a cada INTERVAL_MIN minutos
//   node src/index.js --once     roda uma vez (GitHub Actions)
//   --dry-run                    não manda nada ao Discord e não salva o estado
//   --source=telegram,promotech  testa só algumas fontes
//   --test-discord               manda uma mensagem de teste ao Discord e sai

import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import YAML from 'yaml';
import { configureHttp } from './http.js';
import { loadState, saveState } from './state.js';
import { classify } from './models.js';
import { median } from './parse.js';
import { enrich, hitsTarget, dedupeKey, shouldRealert } from './evaluate.js';
import { sendDiscord, alertPayload, summaryPayload } from './discord.js';
import { fetchTelegram } from './sources/telegram.js';
import { fetchPromotech } from './sources/promotech.js';
import { fetchMercadoLivre } from './sources/mercadolivre.js';
import { fetchMercadoLivrePublic } from './sources/mercadolivrePublic.js';
import { fetchPublicPages } from './sources/publicPages.js';
import { hbMedian } from './sources/hardwarebarato.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const args = new Set(argv.filter((a) => !a.includes('=')));
const kv = Object.fromEntries(argv.filter((a) => a.includes('=')).map((a) => a.replace(/^--/, '').split('=')));
const DRY = args.has('--dry-run');
const ONLY = kv.source ? new Set(kv.source.split(',')) : null;

// Data em Brasília (UTC-3, sem horário de verão)
const brt = (ms = Date.now()) => new Date(ms - 3 * 3600e3);
const brtDate = (ms) => brt(ms).toISOString().slice(0, 10);

async function loadConfig() {
  const file = process.env.CONFIG_FILE || path.join(ROOT, 'config.yaml');
  return YAML.parse(await fs.readFile(file, 'utf8'));
}

/** Alvos: fixo | hardwarebarato | proprio (mediana do menor parcelado diário que o próprio tracker registrou). */
async function refreshTargets(cfg, state, models) {
  const mode = cfg.alvos?.modo || 'fixo';
  const days = cfg.alvos?.janela_dias || 90;
  const today = brtDate();
  if (mode === 'fixo' || state.meta.targetsDate === today) return;

  if (mode === 'proprio') {
    const minDays = cfg.alvos?.dias_minimos ?? 30;
    const cutoff = brtDate(Date.now() - days * 864e5);
    for (const m of models) {
      const vals = Object.entries(state.daily)
        .filter(([d]) => d >= cutoff && d < today)
        .map(([, byModel]) => byModel[m.id]?.parcelado?.value)
        .filter(Number.isFinite);
      if (vals.length >= minDays) {
        state.targets[m.id] = { value: Math.round(median(vals)), at: new Date().toISOString(), source: `histórico próprio (${vals.length} dias)` };
      }
    }
    state.meta.targetsDate = today;
    return;
  }

  if (mode === 'hardwarebarato') {
    let updated = 0;
    for (const m of models) {
      if (!m.hb_slug) continue;
      try {
        const v = await hbMedian(m.hb_slug, days);
        state.targets[m.id] = { value: v, at: new Date().toISOString(), source: 'Hardware Barato' };
        updated++;
      } catch (e) {
        console.warn(`[alvos] ${m.id}: mantendo alvo anterior (${e.message})`);
      }
    }
    state.meta.targetsDate = today;
    console.log(`[alvos] ${updated} alvo(s) atualizado(s) pela mediana de ${days} dias`);
  }
}

/** Guarda só o menor preço do dia por placa (parcelado e qualquer tipo). */
function recordDaily(state, o) {
  const day = brtDate();
  state.daily[day] ||= {};
  const rec = (state.daily[day][o.modelId] ||= {});
  const entry = { value: o.compareValue, store: o.store, source: o.source, url: o.url };
  if (o.finalParcelado != null && (!rec.parcelado || o.finalParcelado < rec.parcelado.value)) {
    rec.parcelado = { ...entry, value: o.finalParcelado };
  }
  const kind = o.finalParcelado != null ? 'parcelado' : (o.kind === 'pix' ? 'PIX' : 'preço');
  if (!rec.qualquer || o.compareValue < rec.qualquer.value) rec.qualquer = { ...entry, kind };
}

async function runOnce() {
  const cfg = await loadConfig();
  configureHttp(cfg.rede);
  const state = await loadState();
  state.daily ||= {};
  delete state.history; // formato antigo

  const models = cfg.placas.map((p) => ({ ...p }));
  await refreshTargets(cfg, state, models).catch((e) => console.warn('[alvos]', e.message));
  const modelsById = Object.fromEntries(models.map((m) => [m.id, { ...m, alvo: state.targets[m.id]?.value ?? m.alvo_parcelado }]));
  const excl = cfg.filtros?.excluir || [];
  const targetFor = (title) => {
    const c = classify(title, excl);
    return c && modelsById[c.id] ? modelsById[c.id].alvo : undefined;
  };

  const src = cfg.fontes || {};
  const jobs = [];
  const want = (name) => (!ONLY || ONLY.has(name)) && src[name]?.ativo !== false;
  if (want('telegram')) jobs.push(['telegram', fetchTelegram(src.telegram || {}, state)]);
  if (want('promotech')) jobs.push(['promotech', fetchPromotech(src.promotech || {}, state, { targetFor })]);
  if (want('mercadolivre')) {
    // Com credenciais da API oficial usa a API; sem elas, a página de busca pública.
    const temApi = process.env.ML_CLIENT_ID && process.env.ML_CLIENT_SECRET && (process.env.ML_REFRESH_TOKEN || state.meta.mlRefreshToken);
    // A página de busca pública só entrega os anúncios para navegador com JavaScript
    // (tem verificação anti-robô com reCAPTCHA), então sem a API o ML fica de fora;
    // as ofertas do ML ainda chegam pelos canais do Telegram.
    if (temApi) jobs.push(['mercadolivre', fetchMercadoLivre(src.mercadolivre || {}, state)]);
    else if (src.mercadolivre?.pagina_publica) jobs.push(['mercadolivre', fetchMercadoLivrePublic(src.mercadolivre || {})]);
  }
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
  const report = [];
  const perSource = {};
  for (const r of raw) {
    perSource[r.source] ||= { lidas: 0, placas: 0 };
    perSource[r.source].lidas++;
    if (r.id?.startsWith('tg:')) state.seenPosts[r.id] = new Date().toISOString();
    const o = enrich(r, modelsById, cfg.filtros || {});
    if (!o) continue;
    matched++;
    perSource[r.source].placas++;
    report.push(o);
    const model = modelsById[o.modelId];
    if (o.compareValue && !o.international && !o.couponRestricted) recordDaily(state, o);
    if (!hitsTarget(o, model, cfg.alertas || {})) continue;
    const key = dedupeKey(o);
    if (!shouldRealert(state.alerted[key], o, cfg.alertas || {})) continue;
    const ok = await sendDiscord(alertPayload(o, model, { everyone: cfg.alertas?.mencionar_everyone !== false }), { dryRun: DRY });
    if (ok) { state.alerted[key] = { value: o.compareValue, at: new Date().toISOString() }; alerts++; }
  }

  // Resumo diário com o dia anterior completo (sem @everyone)
  const today = brtDate();
  const yesterday = brtDate(Date.now() - 864e5);
  if (cfg.alertas?.resumo_diario && brt().getUTCHours() >= (cfg.alertas.resumo_hora ?? 9) && state.meta.summaryDate !== today) {
    const rows = models.map((m) => {
      const d = [state.daily[yesterday]?.[m.id], state.daily[today]?.[m.id]].filter(Boolean);
      const best = d.map((x) => x.parcelado ? { ...x.parcelado, kind: 'parcelado' } : x.qualquer)
        .filter(Boolean).reduce((a, b) => (!a || b.value < a.value ? b : a), null);
      return { nome: m.nome, alvo: modelsById[m.id].alvo, best };
    });
    if (rows.some((r) => r.best) && (await sendDiscord(summaryPayload(rows), { dryRun: DRY }))) state.meta.summaryDate = today;
  }

  // mantém 120 dias de histórico diário
  const cutoff = brtDate(Date.now() - 120 * 864e5);
  for (const d of Object.keys(state.daily)) if (d < cutoff) delete state.daily[d];

  state.meta.lastRun = new Date().toISOString();
  state.meta.lastErrors = errors.slice(0, 50);
  if (!DRY) await saveState(state);

  // Relatório de leitura (modo teste ou REPORT=1): o que cada fonte trouxe
  // e as 3 ofertas mais baratas de cada placa, para conferir à mão.
  if (DRY || process.env.REPORT === '1') {
    const fmt = (n) => (n == null ? '—' : 'R$ ' + n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    console.log('\n===== RELATÓRIO DE LEITURA =====');
    for (const [s, c] of Object.entries(perSource)) console.log(`fonte ${s}: ${c.lidas} lidas, ${c.placas} das placas acompanhadas`);
    for (const m of models) {
      const list = report
        .filter((o) => o.modelId === m.id && o.compareValue && !o.international)
        .sort((a, b) => a.compareValue - b.compareValue)
        .filter((o, i, arr) => arr.findIndex((x) => x.url === o.url && x.compareValue === o.compareValue) === i)
        .slice(0, 3);
      console.log(`\n${m.nome} (alvo ${fmt(modelsById[m.id].alvo)}):`);
      if (!list.length) console.log('   nada encontrado');
      for (const o of list) {
        console.log(`   ${fmt(o.compareValue)} ${o.finalParcelado != null ? 'parcelado' : o.kind === 'pix' ? 'PIX' : '(tipo não informado)'}${o.pixPrice ? ` | PIX ${fmt(o.pixPrice)}` : ''} | ${o.store} | ${o.source}`);
        console.log(`      ${String(o.title).slice(0, 90)}`);
        console.log(`      ${o.url}`);
      }
    }
    console.log('================================\n');
  }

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
