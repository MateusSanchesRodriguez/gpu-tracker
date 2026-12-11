import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, detectVram } from '../src/models.js';
import { parseOffer, parseBRL, storeFromUrl, median } from '../src/parse.js';
import { parseTelegramHtml, postLinks } from '../src/sources/telegram.js';
import { alertPayload } from '../src/discord.js';
import { parsePromotechList, parsePromotechModel } from '../src/sources/promotech.js';
import { extractFromHtml } from '../src/sources/publicPages.js';
import { parseHbHistory } from '../src/sources/hardwarebarato.js';
import { enrich, hitsTarget, shouldRealert, dedupeKey } from '../src/evaluate.js';
import { _test as robots } from '../src/http.js';

const EXCL = ['notebook', 'pc gamer', 'computador', 'cpu gamer', 'somente a caixa'];

test('classifica modelos e variantes', () => {
  const cases = [
    ['Placa de Vídeo Palit RTX 5070 GamingPro NVIDIA GeForce, 12GB', 'rtx5070'],
    ['Placa De Vídeo Msi Geforce RTX 5070 Ti Inspire 3x Oc 16GB', 'rtx5070ti'],
    ['Placa de Vídeo RTX 5060 Ti WINDFORCE 8G Gigabyte NVIDIA GeForce, 8GB', 'rtx5060ti8'],
    ['Placa de Vídeo Palit RTX 5060 Ti 16GB Infinity 3, GDDR7', 'rtx5060ti16'],
    ['Placa De Video Geforce Nvidia Pny Rtx5060ti 8gb Oc Gddr7', 'rtx5060ti8'],
    ['Placa De Vídeo Gigabyte Rtx 5060 Eagle Oc Max 8gb Gddr7', 'rtx5060'],
    ['Placa de Vídeo ASRock AMD Radeon RX 9070 Steel Legend OC, 16GB, GDDR6', 'rx9070'],
    ['Placa de Vídeo Gigabyte AMD Radeon RX 9070 XT Gaming OC ICE, 16GB', 'rx9070xt'],
    ['Placa de Vídeo ASRock AMD Radeon RX 9060 XT Challenger OC, 16GB, GDDR6', 'rx9060xt16'],
    ['PowerColor AMD RADEON RX 9060XT 16GB GDDR6 128-BIT 16G-A', 'rx9060xt16'],
    ['Placa de Vídeo XFX Radeon RX 9060 XT Gaming Edition OC, 8GB', 'rx9060xt8'],
  ];
  for (const [t, id] of cases) assert.equal(classify(t, EXCL)?.id, id, t);
});

test('ignora GRE, PCs montados, notebooks e outros modelos', () => {
  assert.equal(classify('Placa De Video Powercolor Radeon Rx 9070 Gre 12gb', EXCL), null);
  assert.equal(classify('CPU Gamer AMD Ryzen 5 7600X, Placa Mãe B650M, Placa Vídeo GeForce RTX 5060 8GB', EXCL), null);
  assert.equal(classify('Notebook Gamer Acer Nitro V16, RTX 5060 8GB', EXCL), null);
  assert.equal(classify('Placa de Vídeo RX 7700 XT Phantom Gaming 12G OC ASRock', EXCL), null);
  assert.equal(classify('Caixa (somente a caixa) Placa De Vídeo RTX 5070', EXCL), null);
});

test('5060 Ti sem VRAM no título fica ambígua (usa alvo de 8 GB)', () => {
  const c = classify('Placa de Vídeo MSI RTX 5060 Ti Ventus', EXCL);
  assert.equal(c.id, 'rtx5060ti8');
  assert.equal(c.ambiguous, true);
  assert.equal(detectVram('RX9060XT16G'), 16);
});

test('lê preços em reais', () => {
  assert.equal(parseBRL('R$ 3.289,99'), 3289.99);
  assert.equal(parseBRL('R$2287'), 2287);
  assert.equal(parseBRL('2.287'), 2287);
  assert.equal(parseBRL('R$ 4.199'), 4199);
  assert.equal(median([3, 1, 2, 10]), 2.5);
});

test('post de Telegram com cupom', () => {
  const o = parseOffer('Placa De Vídeo Gigabyte Rtx 5060 Eagle Oc Max 8gb Gddr7 💵 R$ 2287 com cupom: LEVAHOJE ✅ Link do produto: https://meli.la/2WeA31u (anuncio)');
  assert.equal(o.price, 2287);
  assert.equal(o.coupon, 'LEVAHOJE');
});

test('post parcelado sem juros com cupom', () => {
  const o = parseOffer('🔥 PARCELADO! Placa De Video Geforce Nvidia Pny Rtx5060ti 8gb Oc Gddr7 💵 R$ 2489 em 10x sem juros 🏷 Use cupom: CELULARPCTECH ✅ Link');
  assert.equal(o.price, 2489);
  assert.equal(o.kind, 'parcelado');
  assert.equal(o.coupon, 'CELULARPCTECH');
});

test('post no PIX e cupom de página', () => {
  const a = parseOffer('Placa de Vídeo INNO3D GeForce RTX 5060 Twin X2 8GB 💵 R$ 2253 no PIX com cupom: CELULARTV');
  assert.equal(a.kind, 'pix');
  assert.equal(a.price, 2253);
  const b = parseOffer('Placa de Vídeo Galax RTX 5060 8GB 💵 R$ 2038 🏷 Resgate todos os cupons desta página: https://s.shopee.com.br/x');
  assert.equal(b.couponPage, true);
  assert.equal(b.coupon, null);
});

test('ignora "R$ 100 OFF em R$ 999" como preço', () => {
  const o = parseOffer('Cupom Shopee Tecnologia R$ 100 OFF em R$ 999 Resgate aqui');
  assert.equal(o.price, null);
});

test('"de R$ X por R$ Y" e parcelas', () => {
  const o = parseOffer('RTX 5070 de R$ 7.999,00 por R$ 5.499,00 ou 10x de R$ 549,90 sem juros');
  assert.equal(o.listPrice, 7999);
  assert.equal(o.price, 5499);
  assert.deepEqual(o.installments, { n: 10, value: 549.9, semJuros: true });
});

test('post com PIX e parcelado separa os dois', () => {
  const o = parseOffer('RX 9070 Reaper 16GB 💵 R$ 5.499 no PIX ou 10x de R$ 610,00 sem juros');
  assert.equal(o.pixPrice, 5499);
  assert.equal(o.parceladoPrice, 6100);
  const models = { rx9070: { id: 'rx9070', nome: 'RX 9070', alvo: 5450 } };
  const e = enrich({ title: 'RX 9070 Reaper 16GB', text: '', store: 'X', source: 't', url: 'https://x.com/a', ...o }, models, { excluir: [] });
  assert.equal(e.finalParcelado, 6100);
  assert.equal(hitsTarget(e, models.rx9070, { alertar_preco_so_pix: true }), false);
});

test('loja pelo link', () => {
  assert.equal(storeFromUrl('https://meli.la/2WeA31u'), 'Mercado Livre');
  assert.equal(storeFromUrl('https://s.shopee.com.br/7AbiI3XDYf'), 'Shopee');
  assert.equal(storeFromUrl('https://aoferta.net/003Y11gy-Terabyte'), 'Terabyte');
  assert.equal(storeFromUrl('https://amzn.to/3YVRVzi'), 'Amazon');
});

test('lê página pública de canal do Telegram', () => {
  const html = `
  <div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="mmpromo/58776">
    <div class="tgme_widget_message_text js-message_text">Placa De Vídeo Gigabyte Rtx 5070 Eagle Oc 12gb<br>💵 R$ 3899 em 10x sem juros<br>🏷 Cupom: VGA10OFF<br>✅ <a href="https://tidd.ly/4o3lL0V">https://tidd.ly/4o3lL0V</a></div>
    <div class="tgme_widget_message_footer"><a class="tgme_widget_message_date" href="https://t.me/mmpromo/58776"><time datetime="2026-12-05T18:49:03+00:00" class="time">15:49</time></a></div>
  </div></div>`;
  const msgs = parseTelegramHtml(html, 'mmpromo');
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].id, 'tg:mmpromo/58776');
  assert.equal(msgs[0].at, '2026-12-05T18:49:03+00:00');
  assert.deepEqual(msgs[0].links, ['https://tidd.ly/4o3lL0V']);
  assert.match(msgs[0].text, /R\$ 3899 em 10x sem juros/);
});

test('link do Telegram: separa o link do produto do link de resgatar cupons', () => {
  // mmpromo/103315 (Shopee): o 1º link é a página de cupons
  const shopee = 'RTX 5060 PELADN\n\n💵 R$ 2649\n\n🏷️ Resgate todos os cupons desta página:\nhttps://s.shopee.com.br/3qPLtWJCPG\n\n✅ Link do produto:\nhttps://s.shopee.com.br/9V3idvtZQm';
  assert.deepEqual(postLinks(shopee, ['https://s.shopee.com.br/3qPLtWJCPG', 'https://s.shopee.com.br/9V3idvtZQm']),
    { url: 'https://s.shopee.com.br/9V3idvtZQm', couponUrl: 'https://s.shopee.com.br/3qPLtWJCPG' });
  // guigatudo/127617: dois links de cupom, o 2º na linha de baixo
  const gui = '🏷 Resgate todos os cupons desta página: https://s.shopee.com.br/gFwvVTSua\nhttps://s.shopee.com.br/5pydl1Odot\n\n✅ Link do produto:\nhttps://s.shopee.com.br/3qPKIjh4wQ';
  assert.equal(postLinks(gui, ['https://s.shopee.com.br/gFwvVTSua', 'https://s.shopee.com.br/5pydl1Odot', 'https://s.shopee.com.br/3qPKIjh4wQ']).url, 'https://s.shopee.com.br/3qPKIjh4wQ');
  // TJGOFERTASs/108870: "resgate" no meio da linha do cupom não é página de cupons
  const tj = '💵 R$ 842,00\n🎟 CUPOM: APROVEITAHJ + Siga a loja e resgate os cupons\n✅ https://meli.la/1GYJdC8\n\n⚡️ Canal de Ofertas - WhatsApp\nhttps://bit.ly/4kt1vnz';
  assert.deepEqual(postLinks(tj, ['https://meli.la/1GYJdC8', 'https://bit.ly/4kt1vnz']), { url: 'https://meli.la/1GYJdC8', couponUrl: undefined });
  // propaganda do canal sem link de loja (peperaiohardware/128802)
  assert.equal(postLinks('🔥BOT DE ALERTAS MAIS PODEROSO! Quer aquela RTX 5060 até R$ 2500?', []).url, undefined);
});

test('alerta mostra cupom, página de cupons e link do produto', () => {
  const model = { nome: 'RTX 5060 8GB', alvo: 2900 };
  const base = { title: 'RTX 5060', finalPrice: 2649, kind: 'desconhecido', store: 'Shopee', source: 'Telegram @mmpromo', url: 'https://s.shopee.com.br/9V3idvtZQm' };
  const d = alertPayload({ ...base, couponPage: true, couponUrl: 'https://s.shopee.com.br/3qPLtWJCPG' }, model).embeds[0].description;
  assert.match(d, /Resgate os cupons antes de comprar: https:\/\/s\.shopee\.com\.br\/3qPLtWJCPG/);
  assert.match(d, /🛒 Produto: https:\/\/s\.shopee\.com\.br\/9V3idvtZQm/);
  const c = alertPayload({ ...base, coupon: 'ZAFADINHO10' }, model).embeds[0].description;
  assert.match(c, /Cupom: `ZAFADINHO10`/);
  assert.doesNotMatch(c, /Resgate/);
});

test('lê lista e página de modelo do Promotech', () => {
  const html = `<a href="/produtos/placa-de-video/a84re2vc/rx-9070">RX 9070 Marca: AMD Memória: 16GB A partir de R$ 5.682,07 ou R$ 6.458,40 parcelado PromoScore 0</a>
                <a href="/produtos/placa-de-video/w0vz1fuf/rtx-5070">RTX 5070 Marca: NVIDIA Memória: 12GB A partir de R$ 5.799,00 ou R$ 5.799,00 parcelado</a>`;
  const cards = parsePromotechList(html);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0], { name: 'RX 9070', vram: 16, pix: 5682.07, parcelado: 6458.4, url: 'https://promotech.app.br/produtos/placa-de-video/a84re2vc/rx-9070' });
  const d = parsePromotechModel('<body>Hoje encontramos 6 versões. A mais barata é a ASRock RX 9070 Challenger, por R$ 5.682,07 na Glacon. O menor preço dos últimos 90 dias foi R$ 4.399,99, em 9 de novembro.</body>');
  assert.deepEqual(d, { version: 'ASRock RX 9070 Challenger', pix: 5682.07, store: 'Glacon', min90: 4399.99 });
});

test('extrai produtos de JSON-LD e __NEXT_DATA__', () => {
  const html = `
   <script type="application/ld+json">{"@type":"ItemList","itemListElement":[{"@type":"Product","name":"Placa de Vídeo RX 9070 Reaper 16GB","offers":{"price":"6299.99","url":"/p/1"}}]}</script>
   <script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"data":[{"name":"Placa de Video RTX 5070 Twin Edge 12GB","priceWithDiscount":5498,"priceInstallment":6468.3,"oldPrice":7999,"friendlyName":"/produto/123"}]}}}</script>`;
  const items = extractFromHtml(html, 'https://loja.exemplo/busca');
  assert.equal(items.length, 2);
  const rtx = items.find((i) => /5070/.test(i.title));
  assert.equal(rtx.price, 5498);
  assert.equal(rtx.parcelado, 6468.3);
  assert.equal(rtx.url, 'https://loja.exemplo/produto/123');
});

test('formato da KaBuM: PIX e parcelado separados', () => {
  const html = `<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"data":{"catalogServer":{"data":[
    {"code":734680,"name":"Placa de Vídeo Gigabyte RX 9070 Gaming OC AMD Radeon, 16GB","friendlyName":"placa-de-video-gigabyte-rx-9070","sellerName":"KaBuM!","price":8352.93,"oldPrice":8352.93,"priceWithDiscount":7099.99,"maxInstallment":"10x de R$ 835,29","available":true},
    {"code":1,"name":"Placa de Vídeo RTX 5070 esgotada xxxxxx","friendlyName":"x","sellerName":"KaBuM!","price":6000,"priceWithDiscount":5000,"maxInstallment":"10x de R$ 600,00","available":false}
  ]}}}}}</script>`;
  const items = extractFromHtml(html, 'https://www.kabum.com.br/busca/rx-9070');
  assert.equal(items.length, 1);
  assert.equal(items[0].price, 7099.99);
  assert.equal(items[0].parcelado, 8352.93);
  assert.deepEqual(items[0].installments, { n: 10, value: 835.29, semJuros: true });
  assert.equal(items[0].url, 'https://www.kabum.com.br/produto/734680/placa-de-video-gigabyte-rx-9070');
});

test('lê a busca pública do Mercado Livre', async () => {
  const { parseMlSearch } = await import('../src/sources/mercadolivrePublic.js');
  const card = (title, preco, inst, extra = '', prev = '') => `<div class="andes-card poly-card"><div class="poly-card__content">
    <h3 class="poly-component__title-wrapper"><a href="https://www.mercadolivre.com.br/x/p/MLB1" class="poly-component__title">${title}</a></h3>
    <div class="poly-component__price">${prev}<div class="poly-price__current"><span class="andes-money-amount" aria-label="${preco} reais"><span class="andes-money-amount__currency-symbol">R$</span><span class="andes-money-amount__fraction">${preco}</span></span></div>
    <span class="poly-price__installments">${inst}</span></div>${extra}</div></div>`;
  const html =
    card('Placa De Vídeo Sapphire Nitro+ Rx 9070 Xt 16gb', '7715', '10x <span class="andes-money-amount" aria-label="771 reais com 52 centavos">R$<span>771</span><span class="andes-money-amount__cents">52</span></span> sem juros', '<span>R$ 7.615 com Cupom</span><span>EUA</span><span>Internacional USA</span>') +
    card('Placa de video Gigabyte RX 9070 Gaming OC 16GB', '7710', '12x <span>R$741,07</span>', '', '<s class="andes-money-amount andes-money-amount--previous" aria-label="Antes: 9402 reais">R$9.402</s>') +
    card('Placa De Vídeo Rx 6800 16gb', '2799', '12x <span>R$276,70</span>', '<span>Usado</span>');
  const items = parseMlSearch(html);
  assert.equal(items.length, 3);
  assert.equal(items[0].international, true);
  assert.equal(items[0].couponPrice, 7615);
  assert.deepEqual(items[0].installments, { n: 10, value: 771.52, semJuros: true });
  assert.equal(items[1].listPrice, 9402);
  assert.equal(items[1].installments.semJuros, false);
  assert.equal(items[2].used, true);
});

test('robots.txt do ML: busca simples permitida, filtros proibidos', () => {
  const rules = robots.parseRobots('User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: *CONDITION_2230284\nDisallow: /*_OrderId_\nDisallow: /*merca\nDisallow: /*_NoIndex_True');
  const allowed = (p) => !rules.some((r) => !r.allow && robots.ruleMatches(p, r.path));
  assert.equal(allowed('/placa-de-video-rx-9070'), true);
  assert.equal(allowed('/placa-de-video-rx-9070_OrderId_PRICE'), false);
  assert.equal(allowed('/placa-de-video_ITEM*CONDITION_2230284'), false);
});

test('KaBuM para visitante anônimo: usa o total das parcelas exibidas', () => {
  const html = `<script id="__NEXT_DATA__" type="application/json">{"a":[{"code":1085939,"name":"Placa de Vídeo ASUS Prime RX 9070 EVO OC Edition AMD Radeon, 16GB","friendlyName":"asus-9070","sellerName":"KaBuM!","price":8662.63,"oldPrice":8662.63,"priceWithDiscount":7796.37,"maxInstallment":"10x de R$ 777,77","available":true}]}</script>`;
  const [it] = extractFromHtml(html, 'https://www.kabum.com.br/busca/rx-9070');
  assert.equal(it.parcelado, 7777.7);
  assert.ok(Math.abs(it.price - 7000) < 1, `pix ${it.price}`);
  assert.equal(it.anonPrice, 8662.63);
});

test('lê tabela de histórico do Hardware Barato', () => {
  const rows = parseHbHistory('<table><tr><td>04/12/2026</td><td>R$ 6.299,99</td><td>pichau</td><td>R$ 6.959,90</td></tr><tr><th>Data</th></tr></table>');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].parcelado, 6959.9);
});

test('regras de alerta', () => {
  const models = { rtx5070: { id: 'rtx5070', nome: 'RTX 5070', alvo: 5569 } };
  const filtros = { excluir: EXCL, internacional: ['internacional'], cupom_restrito: ['meli+'] };
  const base = { title: 'Placa de Vídeo RTX 5070 12GB', text: '', store: 'KaBuM', source: 't', url: 'https://kabum.com.br/p/1' };
  const ok = enrich({ ...base, price: 5400, kind: 'parcelado' }, models, filtros);
  assert.equal(hitsTarget(ok, models.rtx5070, { alertar_preco_so_pix: true }), true);
  const caro = enrich({ ...base, price: 6000, kind: 'parcelado' }, models, filtros);
  assert.equal(hitsTarget(caro, models.rtx5070, {}), false);
  const intl = enrich({ ...base, text: 'Compra Internacional', price: 4000, kind: 'parcelado' }, models, filtros);
  assert.equal(hitsTarget(intl, models.rtx5070, {}), false);
  const restrito = enrich({ ...base, text: 'cupom: MELIMAIS só para Meli+', coupon: 'MELIMAIS', price: 5000, kind: 'parcelado' }, models, filtros);
  assert.equal(hitsTarget(restrito, models.rtx5070, {}), false);
  const pixSo = enrich({ ...base, price: 5300, kind: 'pix' }, models, filtros);
  assert.equal(hitsTarget(pixSo, models.rtx5070, { alertar_preco_so_pix: false }), false);
  assert.equal(shouldRealert({ value: 5400, at: new Date().toISOString() }, { compareValue: 5390 }, {}), false);
  assert.equal(shouldRealert({ value: 5400, at: new Date().toISOString() }, { compareValue: 5200 }, {}), true);
});

test('mesma oferta por links diferentes não repete alerta', () => {
  const a = { modelId: 'rx9060xt16', store: 'Kabum', url: 'https://aoferta.net/000bebsu-kabum' };
  const b = { modelId: 'rx9060xt16', store: 'KaBuM (vendedor: tntinfo)', url: 'https://tidd.ly/4j7bqfr' };
  assert.equal(dedupeKey(a), dedupeKey(b));
  assert.notEqual(dedupeKey(a), dedupeKey({ ...a, store: 'Pichau' }));
  assert.notEqual(dedupeKey(a), dedupeKey({ ...a, modelId: 'rx9070' }));
  // loja não identificada (host do encurtador): continua separando pelo link
  assert.notEqual(dedupeKey({ ...a, store: 'aoferta.net' }), dedupeKey({ ...a, store: 'aoferta.net', url: 'https://aoferta.net/002gdbvc-x' }));
});

test('robots.txt', () => {
  const rules = robots.parseRobots('User-agent: *\nDisallow: /busca\nAllow: /busca/ok\n\nUser-agent: Googlebot\nDisallow: /');
  assert.equal(rules.length, 2);
  assert.equal(robots.ruleMatches('/busca/rx-9070', '/busca'), true);
  assert.equal(robots.ruleMatches('/produto/1', '/busca'), false);
});
