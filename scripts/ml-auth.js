#!/usr/bin/env node
// Gera o refresh token do Mercado Livre (só precisa rodar uma vez).
// Uso: ML_CLIENT_ID=... ML_CLIENT_SECRET=... ML_REDIRECT_URI=https://... npm run ml-auth
import readline from 'node:readline/promises';

const { ML_CLIENT_ID: id, ML_CLIENT_SECRET: secret, ML_REDIRECT_URI: redirect } = process.env;
if (!id || !secret || !redirect) {
  console.error('Defina ML_CLIENT_ID, ML_CLIENT_SECRET e ML_REDIRECT_URI (o mesmo cadastrado no app do Mercado Livre).');
  process.exit(1);
}
const authUrl = `https://auth.mercadolivre.com.br/authorization?response_type=code&client_id=${encodeURIComponent(id)}&redirect_uri=${encodeURIComponent(redirect)}`;
console.log('\n1) Abra este link no navegador, faça login e autorize o app:\n\n' + authUrl);
console.log('\n2) Você vai ser mandado para o seu redirect URI com "?code=TG-..." no endereço. Copie só o valor do code.\n');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const code = (await rl.question('Cole o code aqui: ')).trim();
rl.close();
const res = await fetch('https://api.mercadolibre.com/oauth/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
  body: new URLSearchParams({ grant_type: 'authorization_code', client_id: id, client_secret: secret, code, redirect_uri: redirect }),
});
const j = await res.json();
if (!res.ok) { console.error('Falhou:', j); process.exit(1); }
console.log('\nPronto. Coloque isto no .env e nos secrets do GitHub:\n\nML_REFRESH_TOKEN=' + j.refresh_token + '\n');
