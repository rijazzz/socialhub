#!/bin/bash
# SocialHub one-shot installer for an Oracle Cloud (or any Ubuntu 22.04/24.04) server.
# Paste into "Advanced options → Initialization script" when creating the VM, or run as root:
#   curl -fsSL https://raw.githubusercontent.com/rijazzz/socialhub/main/deploy/oracle-cloud-init.sh | sudo bash
# Result: app at https://<your-ip-with-dashes>.sslip.io with automatic HTTPS (Caddy + Let's Encrypt).
set -euxo pipefail
exec > >(tee -a /var/log/socialhub-install.log) 2>&1

REPO="${REPO:-https://github.com/rijazzz/socialhub.git}"
APP_DIR=/opt/socialhub
export DEBIAN_FRONTEND=noninteractive

# --- 2 GB swap (the free 1 GB AMD shape needs it for npm installs and video uploads) ---
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# --- packages ---
echo iptables-persistent iptables-persistent/autosave_v4 boolean true | debconf-set-selections
echo iptables-persistent iptables-persistent/autosave_v6 boolean true | debconf-set-selections
apt-get update
apt-get install -y ca-certificates curl git build-essential python3 iptables-persistent caddy
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

# --- firewall: Oracle Ubuntu images block everything but SSH by default ---
for p in 80 443; do
  iptables -C INPUT -p tcp --dport $p -m state --state NEW -j ACCEPT 2>/dev/null || \
    iptables -I INPUT 5 -p tcp --dport $p -m state --state NEW -j ACCEPT
done
netfilter-persistent save

# --- app ---
id socialhub >/dev/null 2>&1 || useradd --system --create-home --home-dir $APP_DIR --shell /usr/sbin/nologin socialhub
if [ -d $APP_DIR/app/.git ]; then git -C $APP_DIR/app pull --ff-only; else git clone --depth 1 "$REPO" $APP_DIR/app; fi
cd $APP_DIR/app
npm ci --omit=dev

IP=$(curl -fsS https://api.ipify.org)
DOMAIN="${IP//./-}.sslip.io"
if [ ! -f .env ]; then
  cat > .env <<EOF
PORT=3000
PUBLIC_URL=https://$DOMAIN
TZ=Asia/Dubai
EOF
fi
mkdir -p data uploads
chown -R socialhub:socialhub $APP_DIR

cat > /etc/systemd/system/socialhub.service <<EOF
[Unit]
Description=SocialHub scheduler
After=network-online.target

[Service]
User=socialhub
WorkingDirectory=$APP_DIR/app
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
  request_body {
    max_size 2GB
  }
  reverse_proxy 127.0.0.1:3000
}
EOF

systemctl daemon-reload
systemctl enable --now socialhub
systemctl restart caddy

bash $APP_DIR/app/deploy/update.sh || true   # installs the 10-minute auto-update timer

echo "https://$DOMAIN" > $APP_DIR/URL.txt
echo "SocialHub installed → https://$DOMAIN"
