#!/usr/bin/env bash
# Pull the latest main from GitHub and restart Nova Proxy.
# Run on the VPS as your admin user:  sudo bash /opt/nova-proxy/deploy/update.sh
set -euo pipefail

APP_DIR=/opt/nova-proxy

echo "==> Pulling latest code"
sudo -u nova git -C "$APP_DIR" pull --ff-only

echo "==> Installing dependencies (exactly as locked in package-lock.json)"
sudo -u nova bash -c "cd '$APP_DIR' && npm ci --omit=dev"

echo "==> Restarting service"
systemctl restart nova-proxy
sleep 2
systemctl --no-pager --lines=5 status nova-proxy
