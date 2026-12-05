// Mercado Livre pela API oficial (precisa de um app em developers.mercadolivre.com.br).
// O refresh token do ML é renovado a cada uso; o novo fica salvo no estado.

const API = 'https://api.mercadolibre.com';

async function getAccessToken(state) {
  const clientId = process.env.ML_CLIENT_ID;
  const secret = process.env.ML_CLIENT_SECRET;
  const refresh = state.meta.mlRefreshToken || process.env.ML_REFRESH_TOKEN;
  if (!clientId || !secret || !refresh) return null;
  const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, client_secret: secret, refresh_token: refresh });
  const res = await fetch(`${API}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`token: HTTP ${res.status} ${j.message || j.error || ''}`.trim());
  if (j.refresh_token) state.meta.mlRefreshToken = j.refresh_token;
  return j.access_token;
}

function isInternational(item) {
  const t = `${item.title} ${item.shipping?.logistic_type || ''} ${item.international_delivery_mode || ''}`;
  return /internacional|cbt|remote/i.test(t) && !/none/i.test(item.international_delivery_mode || '');
}

export async function fetchMercadoLivre(cfg, state) {
  const offers = [];
  const errors = [];
  let token;
  try {
    token = await getAccessToken(state);
  } catch (e) {
    return { offers, errors: [`mercadolivre: ${e.message}`] };
  }
  if (!token) return { offers, errors: ['mercadolivre: sem credenciais (ML_CLIENT_ID/ML_CLIENT_SECRET/ML_REFRESH_TOKEN) — pulado'] };

  for (const q of cfg.buscas || []) {
    try {
      const url = `${API}/sites/MLB/search?q=${encodeURIComponent(q)}&condition=new&limit=50&sort=price_asc`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
      if (!res.ok) { errors.push(`mercadolivre "${q}": HTTP ${res.status}`); continue; }
      const j = await res.json();
      for (const it of j.results || []) {
        const inst = it.installments;
        const semJuros = inst && Number(inst.rate) === 0;
        const parcelado = inst ? Math.round(inst.quantity * inst.amount * 100) / 100 : null;
        offers.push({
          id: `ml:${it.id}`,
          source: 'Mercado Livre (API)',
          title: it.title,
          text: it.title,
          url: it.permalink,
          store: it.official_store_name ? `Mercado Livre — ${it.official_store_name}` : 'Mercado Livre',
          at: new Date().toISOString(),
          price: it.price,
          pixPrice: it.price,
          parceladoPrice: semJuros ? parcelado : null,
          listPrice: it.original_price || null,
          kind: semJuros ? 'parcelado' : 'pix',
          installments: inst ? { n: inst.quantity, value: inst.amount, semJuros } : null,
          coupon: null,
          couponPage: false,
          international: isInternational(it),
        });
      }
    } catch (e) {
      errors.push(`mercadolivre "${q}": ${e.message}`);
    }
  }
  return { offers, errors };
}
