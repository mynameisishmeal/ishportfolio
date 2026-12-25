#!/usr/bin/env bash
set -euo pipefail

# Non-destructive installer for Layer-3 VPN Gateway Slots on Ubuntu 26.04 LTS
# - Builds ish-vpn-gateway:14.3.1 from local expressvpn-italy:14.3.1 (zero downloads, zero impact on Italy)
# - Installs /usr/local/bin/vpn-gw and /usr/local/sbin/ish-vpn-firewall-sync
# - Updates ish-tenant-firewall.service to call /usr/local/sbin/ish-vpn-firewall-sync (preserving host-tenants-net rules)
# - Does NOT touch kopi, nginx, ssh, cloudflared, mailbox-scanner, expressvpn-italy, or Ghost Harvester.

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "==> Checking local base image expressvpn-italy:14.3.1..."
docker image inspect expressvpn-italy:14.3.1 >/dev/null

echo "==> Building ish-vpn-gateway:14.3.1..."
docker build -t ish-vpn-gateway:14.3.1 "${SRC_DIR}"

echo "==> Installing /usr/local/bin/vpn-gw and /usr/local/sbin/ish-vpn-firewall-sync..."
sudo install -m 755 "${SRC_DIR}/vpn-gw.sh" /usr/local/bin/vpn-gw
sudo install -m 755 "${SRC_DIR}/ish-vpn-firewall-sync.sh" /usr/local/sbin/ish-vpn-firewall-sync

echo "==> Updating ish-tenant-firewall.service (preserves 172.28.0.0/16 rules + adds VPN slot sync)..."
sudo tee /etc/systemd/system/ish-tenant-firewall.service >/dev/null <<'EOF'
[Unit]
Description=Isolate host-tenants-net and Layer-3 VPN tenant slots from LAN/host
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/ish-vpn-firewall-sync

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now ish-tenant-firewall.service
sudo /usr/local/sbin/ish-vpn-firewall-sync

echo ""
echo "Installed Layer-3 VPN Gateway stack successfully."
echo "Next (pilot slot 1):"
echo "  vpn-gw create 1"
echo "  vpn-gw login 1"
echo "  vpn-gw connect 1 usa-miami"
echo "  sudo /usr/local/sbin/ish-vpn-firewall-sync"
echo "  vpn-gw status 1"
