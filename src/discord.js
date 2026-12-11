// Envio para o Discord via webhook.
import { brl } from './parse.js';

export async function sendDiscord(payload, { dryRun = false } = {}) {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (dryRun || !url) {
    console.log('[discord:simulado]', JSON.stringify(payload, null, 2));
    return true;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 429) {
      const j = await res.json().catch(() => ({}));
      await new Promise((r) => setTimeout(r, Math.ceil((j.retry_after || 2) * 1000)));
      continue;
    }
    if (!res.ok) {
      console.warn('[discord] falhou:', res.status, await res.text().catch(() => ''));
      return false;
    }
    return true;
  }
  return false;
}

export function alertPayload(offer, model, { everyone = true } = {}) {
  const lines = [];
  const p = offer.finalParcelado ?? offer.finalPrice;
  lines.push(`**${model.nome}** — ${offer.title.slice(0, 180)}`);
  if (offer.finalParcelado != null) {
    lines.push(`💳 Parcelado: **${brl(offer.finalParcelado)}**${offer.installments ? ` (${offer.installments.n}x de ${brl(offer.installments.value)}${offer.installments.semJuros ? ' sem juros' : ''})` : ''}`);
  }
  if (offer.pixPrice != null) lines.push(`💵 PIX/à vista: ${brl(offer.pixPrice)}`);
  if (offer.kind === 'pix' && offer.finalParcelado == null) lines.push('⚠️ Só veio o preço no PIX — confira o parcelado no carrinho.');
  if (offer.kind === 'desconhecido' && offer.finalParcelado == null) lines.push('⚠️ O anúncio não diz se é PIX ou parcelado — confira no carrinho.');
  lines.push(`🎯 Alvo: ${brl(model.alvo)} (${pct(p, model.alvo)} do alvo)`);
  if (offer.coupon) lines.push(`🏷️ Cupom: \`${offer.coupon}\`${offer.couponRestricted ? ' (restrito — preço final pode ser maior)' : ''}`);
  if (offer.couponUrl) lines.push(`🎟️ Resgate os cupons antes de comprar: ${offer.couponUrl}`);
  else if (offer.couponPage && !offer.coupon) lines.push('🏷️ O post manda resgatar cupons numa página — confira.');
  if (offer.suspicious) lines.push(`🤨 ${offer.suspicious}`);
  if (offer.ambiguous) lines.push('❓ O anúncio não diz se é 8 GB ou 16 GB — usei o alvo da versão de 8 GB.');
  if (offer.note) lines.push(`ℹ️ ${offer.note}`);
  if (model.aviso) lines.push(`🔌 ${model.aviso}`);
  lines.push(`🏪 ${offer.store} · fonte: ${offer.source}`);
  if (offer.url) lines.push(`🛒 Produto: ${offer.url}`);

  return {
    content: (everyone ? '@everyone ' : '') + `🚨 **ALVO ATINGIDO: ${model.nome} por ${brl(p)}**`,
    embeds: [{ description: lines.join('\n').slice(0, 4000), color: 0x2ecc71, timestamp: new Date().toISOString() }],
    allowed_mentions: { parse: everyone ? ['everyone'] : [] },
  };
}

export function summaryPayload(rows) {
  const lines = rows.map((r) =>
    r.best
      ? `**${r.nome}**: ${brl(r.best.value)} (${r.best.kind}) — ${r.best.store} · alvo ${brl(r.alvo)} (${pct(r.best.value, r.alvo)})`
      : `**${r.nome}**: nada encontrado desde ontem · alvo ${brl(r.alvo)}`,
  );
  return {
    content: '📊 **Resumo diário — menores preços desde ontem**',
    embeds: [{ description: lines.join('\n').slice(0, 4000), color: 0x3498db, timestamp: new Date().toISOString() }],
    allowed_mentions: { parse: [] },
  };
}

function pct(v, alvo) {
  if (!v || !alvo) return '—';
  const d = ((v - alvo) / alvo) * 100;
  return (d <= 0 ? '' : '+') + d.toFixed(1).replace('.', ',') + '%';
}
