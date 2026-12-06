#!/usr/bin/env bash
# Instala o tracker num servidor Linux (Ubuntu/Debian) e deixa rodando 24h
# como serviço do sistema (volta sozinho se cair ou se o servidor reiniciar).
#
# Uso, já conectado no servidor por SSH:
#   curl -fsSL https://raw.githubusercontent.com/MateusSanchesRodriguez/gpu-tracker/main/scripts/install-servidor.sh | sudo bash
set -euo pipefail

REPO="${REPO:-https://github.com/MateusSanchesRodriguez/gpu-tracker.git}"
DIR=/opt/gpu-tracker
INTERVAL_MIN="${INTERVAL_MIN:-10}"

if [ "$(id -u)" -ne 0 ]; then echo "Rode com sudo."; exit 1; fi

echo "==> Instalando git, curl e Node.js 22"
apt-get update -y
apt-get install -y git curl ca-certificates
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

echo "==> Baixando o tracker"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else git clone "$REPO" "$DIR"; fi
cd "$DIR"
npm ci --omit=dev || npm install --omit=dev

if [ ! -f "$DIR/.env" ]; then
  echo "==> Configuração (fica só neste servidor, em $DIR/.env)"
  read -rp "Webhook do Discord: " WEBHOOK </dev/tty
  read -rp "GIST_ID: " GIST </dev/tty
  read -rsp "Token do GitHub (ghp_..., escopo gist): " TOKEN </dev/tty; echo
  cat > "$DIR/.env" <<EOF
DISCORD_WEBHOOK_URL=$WEBHOOK
GIST_ID=$GIST
GITHUB_TOKEN=$TOKEN
ML_CLIENT_ID=
ML_CLIENT_SECRET=
ML_REFRESH_TOKEN=
EOF
  chmod 600 "$DIR/.env"
fi

id -u gputracker >/dev/null 2>&1 || useradd --system --home "$DIR" --shell /usr/sbin/nologin gputracker
chown -R gputracker:gputracker "$DIR"

echo "==> Criando o serviço"
cat > /etc/systemd/system/gpu-tracker.service <<EOF
[Unit]
Description=Tracker de placas de video
After=network-online.target
Wants=network-online.target

[Service]
User=gputracker
WorkingDirectory=$DIR
EnvironmentFile=$DIR/.env
Environment=INTERVAL_MIN=$INTERVAL_MIN
Environment=TZ=America/Sao_Paulo
ExecStart=/usr/bin/node src/index.js
Restart=always
RestartSec=30

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now gpu-tracker

echo "==> Mensagem de teste no Discord"
sudo -u gputracker bash -c "set -a; . $DIR/.env; set +a; cd $DIR && node src/index.js --test-discord" || true

cat <<EOF

Pronto! O tracker está rodando a cada $INTERVAL_MIN min.
  Ver o que está acontecendo:  sudo journalctl -u gpu-tracker -f
  Reiniciar:                   sudo systemctl restart gpu-tracker
  Atualizar (depois de mudar o GitHub):
     cd $DIR && sudo -u gputracker git pull && sudo systemctl restart gpu-tracker
EOF
