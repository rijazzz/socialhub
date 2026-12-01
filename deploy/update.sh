#!/bin/bash
# Pull the latest code and restart. Run on the server: sudo bash /opt/socialhub/app/deploy/update.sh
set -eux
cd /opt/socialhub/app
sudo -u socialhub git pull --ff-only
sudo -u socialhub npm ci --omit=dev
systemctl restart socialhub
