// Decide o que é oferta válida de uma placa acompanhada e se bate o alvo.
import { classify, hasAny } from './models.js';

/**
 * Enriquecimento de uma oferta bruta:
 *  model, ambiguous, international, couponRestricted,
 *  finalParcelado (preço parcelado final, se conhecido),
 *  pixPrice (preço PIX/à vista, se conhecido),
 *  compareValue (valor usado para comparar com o alvo), suspicious
 */
export function enrich(raw, modelsById, filtros) {
  const text = `${raw.title || ''}\n${(raw.text || '').slice(0, 400)}`;
  const cls = classify(text, filtros.excluir || []);
  if (!cls) return null;
  const model = modelsById[cls.id];
  if (!model) return null;

  const o = { ...raw, modelId: cls.id, ambiguous: cls.ambiguous };
  o.international = Boolean(raw.international) || hasAny(raw.text || raw.title, filtros.internacional || []);
  o.couponRestricted = Boolean(o.coupon) && hasAny(raw.text || '', filtros.cupom_restrito || []);

  // preço parcelado final
  if (raw.parceladoPrice != null) o.finalParcelado = raw.parceladoPrice;
  else if (raw.kind === 'parcelado') {
    o.finalParcelado = raw.price ?? (raw.installments ? Math.round(raw.installments.n * raw.installments.value * 100) / 100 : null);
  } else o.finalParcelado = null;

  if (raw.pixPrice != null) o.pixPrice = raw.pixPrice;
  else if (raw.kind === 'pix') o.pixPrice = raw.price;
  else o.pixPrice = null;

  o.finalPrice = o.finalParcelado ?? o.pixPrice ?? raw.price ?? null;
  o.compareValue = o.finalParcelado ?? o.finalPrice;

  // sinais de promoção falsa / erro
  if (model.alvo && o.compareValue) {
    if (o.listPrice && o.listPrice > model.alvo * 1.3 && o.compareValue < o.listPrice * 0.8) {
      o.suspicious = `Preço "de" (${Math.round(o.listPrice)}) está bem acima do normal para essa placa — o desconto pode estar inflado.`;
    }
    if (o.compareValue < model.alvo * 0.45) {
      o.suspicious = 'Preço muito abaixo do normal: pode ser erro, golpe, placa usada ou acessório. Desconfie e confira o vendedor.';
    }
  }
  return o;
}

/** true se a oferta deve gerar alerta (antes da checagem de repetição). */
export function hitsTarget(o, model, alertCfg) {
  if (!model.alvo || o.compareValue == null) return false;
  if (o.international || o.couponRestricted) return false;
  if (o.compareValue > model.alvo) return false;
  if (o.finalParcelado == null && !alertCfg.alertar_preco_so_pix) return false;
  return true;
}

export function dedupeKey(o) {
  // Mesma placa na mesma loja = mesma oferta, mesmo vinda por links ou canais
  // diferentes (cada post do Telegram tem um link encurtado próprio).
  // Queda de preço real continua re-alertando (shouldRealert).
  const store = String(o.store || '').replace(/\(.*?\)/g, '').trim().toLowerCase();
  if (store && store !== 'desconhecida' && !store.includes('.')) return `${o.modelId}|${store.replace(/[^a-z0-9]/g, '')}`;
  // Loja não identificada (storeFromUrl devolveu o host): separa pelo link
  let path = '';
  try { const u = new URL(o.url); path = u.host + u.pathname; } catch { path = o.title?.slice(0, 80) || ''; }
  return `${o.modelId}|${o.store}|${path}`.toLowerCase();
}

export function shouldRealert(prev, o, alertCfg) {
  if (!prev) return true;
  const dropPct = ((prev.value - o.compareValue) / prev.value) * 100;
  if (dropPct >= (alertCfg.realertar_se_cair_pct ?? 2)) return true;
  const hours = (Date.now() - Date.parse(prev.at)) / 3600e3;
  return hours >= (alertCfg.realertar_apos_horas ?? 24);
}
