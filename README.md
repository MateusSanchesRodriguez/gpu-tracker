# Tracker de placas de vídeo → Discord

Procura ofertas das placas configuradas e manda **@everyone** no seu canal do Discord quando o preço final (parcelado) fica **abaixo do alvo**. O alvo de cada placa é a **mediana do preço parcelado dos últimos 90 dias**. Começa com os valores medidos no Hardware Barato em 05/12/2026 e, depois de 30 dias de dados, passa a usar o histórico que o próprio tracker registra (o Hardware Barato bloqueia os servidores do GitHub).

## O que ele olha

| Fonte | Como | Observação |
|---|---|---|
| Canais de ofertas do Telegram | Página pública `t.me/s/<canal>`, sem login | Pega o cupom e o preço do post. Canais em `config.yaml` |
| Promotech | Página pública de placas de vídeo | Comparador com 45+ lojas (KaBuM, Pichau, Terabyte, Amazon, ML, Magalu…) |
| Mercado Livre | Página de busca pública (`lista.mercadolivre.com.br`) | Só a busca simples, que o `robots.txt` permite. Lê preço, parcelas, cupom do anúncio e marca Internacional/Usado. Com credenciais (passo 6), usa a API oficial |
| KaBuM | Página de busca pública | Lê o preço no PIX e o parcelado de cada placa |
| Pichau, Terabyte, Magalu, Pelando | Página de busca pública | **Desligadas**: no teste, recusaram o GitHub (403) ou o `robots.txt` não permite. As ofertas dessas lojas chegam pelos canais do Telegram e pelo Promotech |
| Hardware Barato | Página pública de histórico | Opcional (`alvos.modo: hardwarebarato`), só funciona rodando de casa |

Regras que ele aplica:
- **Ignora:** PCs montados, notebooks, a RX 9070 GRE e compras internacionais (o preço delas não inclui os impostos).
- **Cupom:** conta o cupom só quando é de uso geral. Cupom de Meli+, primeira compra e parecidos não entra no preço final.
- **Promoção falsa:** marca quando o preço "de" está inflado, e desconfia de preço baixo demais (erro, golpe, placa usada).
- **Preço só no PIX:** alerta também, mas avisa para conferir o parcelado no carrinho.
- **Alerta repetido:** não alerta duas vezes a mesma oferta. Só alerta de novo se cair mais 2% ou depois de 24 h.
- **Resumo diário:** às 9h manda o menor preço de cada placa nas últimas 24 h, sem @everyone.

## Como roda

- **24 h no GitHub Actions**, de graça (repositório público), a cada 15 min. Não precisa de PC ligado nem de Docker.
- O agendamento do GitHub não é confiável em repositório novo, então quem dispara a cada 15 min é o **cron-job.org** (grátis), chamando o "Run workflow" pela API do GitHub.
- O estado (ofertas já vistas, alertas enviados, histórico) fica num **Gist secreto** do GitHub.
- Docker no PC é opcional (seções 3 e 4), caso um dia queira rodar em casa também — os dois lados usam o mesmo Gist, sem alerta duplicado.
- ⚠️ O GitHub **desativa agendamentos de repositório público depois de 60 dias sem atividade** no repositório. Ele avisa por e-mail; é só entrar na aba Actions e reativar (ou fazer qualquer commit, como editar o `config.yaml`).

---

## 1. Criar o Gist (estado compartilhado)
1. Abra https://gist.github.com, crie um **secret gist** com o arquivo `gpu-tracker-state.json` e o conteúdo `{}`.
2. O **GIST_ID** é o código no fim do endereço do gist.
3. Crie um token em GitHub → Settings → Developer settings → Personal access tokens → **Tokens (classic)**, marcando só o escopo **gist**. Esse token é o **GITHUB_TOKEN** do `.env` (e o **GIST_TOKEN** nos secrets, passo 5).

## 2. Configurar o `.env`
O arquivo `.env` já vem com o seu webhook do Discord. Preencha `GIST_ID` e `GITHUB_TOKEN`. O Mercado Livre é opcional.

## 3. Testar no PC (precisa do Docker Desktop)
```bash
docker compose build
docker compose run --rm gpu-tracker node src/index.js --test-discord      # chega uma mensagem no canal?
docker compose run --rm gpu-tracker node src/index.js --once --dry-run    # mostra o que acharia, sem mandar nada
```
No fim do teste aparece a lista **"Fontes com problema"**. É ali que você vê quais sites estão bloqueando ou mudaram de layout.

## 4. Deixar rodando
```bash
docker compose up -d --build
docker compose logs -f
```
Com `restart: unless-stopped`, ele volta sozinho quando o Docker Desktop abrir. No Docker Desktop, ative "Start Docker Desktop when you sign in".

## 5. Rodar 24 h no GitHub Actions
1. Crie um repositório no GitHub e envie esta pasta. O `.env` **não** vai, porque está no `.gitignore`.
2. Em **Settings → Secrets and variables → Actions → New repository secret**, crie:
   - `DISCORD_WEBHOOK_URL`
   - `GIST_ID`
   - `GIST_TOKEN` (o mesmo token do passo 1)
   - `ML_CLIENT_ID`, `ML_CLIENT_SECRET`, `ML_REFRESH_TOKEN` (só se for usar o Mercado Livre)
3. Na aba **Actions**, ative os workflows. Em **"Tracker de placas (24h)"**, clique em **Run workflow** com **teste** marcado: chega uma mensagem de teste no Discord e o log do job mostra o que ele achou e a lista **"Fontes com problema"**.

**Repositório público ou privado?**
- **Público:** o uso do Actions é livre. Quem abrir o repositório vê só o código e o `config.yaml` (placas, alvos, nomes dos canais). Os *secrets* ficam criptografados e não aparecem no código nem nos logs.
- **Privado:** o plano gratuito tem 2.000 min/mês, que não dá para rodar 24 h a cada 15 min — use público.

## 6. Mercado Livre (opcional)
1. Em https://developers.mercadolivre.com.br, crie uma aplicação e anote o *Client ID* e o *Client Secret*.
2. Cadastre um *redirect URI* https. Não sei quais endereços o ML aceita; teste com um endereço https seu.
3. Rode o comando abaixo e siga as instruções:
   ```bash
   ML_CLIENT_ID=... ML_CLIENT_SECRET=... ML_REDIRECT_URI=https://... npm run ml-auth
   ```
4. Coloque o `ML_REFRESH_TOKEN` que ele imprimir no `.env` e nos secrets. O token é renovado sozinho a cada uso, e o novo fica salvo no Gist.

## Ajustes no `config.yaml`
- `placas`: adicione ou remova placas. Com `alvos.modo: fixo`, os alvos são só os valores escritos ali.
- `fontes.telegram.canais`: adicione qualquer canal **público** de ofertas (o nome que vem depois de `t.me/`).
- `alertas`: @everyone, re-alerta e horário do resumo.

## Limitações (importante)
- **O código não foi testado contra os sites de verdade.** O ambiente onde ele foi escrito não tem acesso à internet; só os leitores foram testados, com páginas de exemplo (`npm test`). Rode o teste do passo 3 e me mande o log de "Fontes com problema" para eu ajustar.
- **Sites que bloqueiam:** se um site bloquear robôs, o tracker **não** tenta contornar o bloqueio. As ofertas desse site ainda chegam pelos canais do Telegram e pelo Promotech.
- **Horário do GitHub:** as rodadas agendadas podem atrasar alguns minutos.
- **Shopee e Magalu:** carregam os produtos por JavaScript. A cobertura delas vem principalmente dos posts do Telegram.
