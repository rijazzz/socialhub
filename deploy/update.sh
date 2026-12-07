#!/bin/bash
# Pull the latest code from GitHub and restart if anything changed.
# Installs itself as a systemd timer (every 10 min) the first time it runs, so later pushes deploy automatically.
#   sudo bash /opt/socialhub/app/deploy/update.sh
set -eu
APP=/opt/socialhub/app
cd $APP

# Self-install the auto-update timer
if [ ! -f /etc/systemd/system/socialhub-update.timer ]; then
  cat > /etc/systemd/system/socialhub-update.service <<EOF
[Unit]
Description=SocialHub auto-update from GitHub
[Service]
Type=oneshot
ExecStart=/bin/bash $APP/deploy/update.sh
EOF
  cat > /etc/systemd/system/socialhub-update.timer <<EOF
[Unit]
Description=Check GitHub for SocialHub updates every 10 minutes
[Timer]
OnBootSec=2min
OnUnitActiveSec=10min
[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now socialhub-update.timer
fi

before=$(sudo -u socialhub git rev-parse HEAD)
sudo -u socialhub git fetch --depth 1 origin main -q
after=$(sudo -u socialhub git rev-parse origin/main)
if [ "$before" != "$after" ]; then
  sudo -u socialhub git reset --hard -q origin/main
  if ! git diff --quiet "$before" "$after" -- package.json package-lock.json 2>/dev/null; then
    sudo -u socialhub npm ci --omit=dev
  fi
  systemctl restart socialhub
  echo "Updated $before -> $after"
else
  echo "Already up to date ($after)"
fi
