#!/usr/bin/env bash
set -euo pipefail

# Non-destructive helper for Ubuntu 26.04 LTS
# - Preserves Kopi, Nginx, SSH, Cloudflare Tunnel, broker containers, and Mailbox Scanner.
# - Never reboots or edits /etc/cloudflared/token.
# Usage:
#   bash install.sh --verify-only   (Phase 1 read-only live-state snapshot)
#   bash install.sh                 (Install agent into /home/ab/ubuntu-host-agent)

if [[ "${1:-}" == "--verify-only" ]]; then
  echo "=== Phase 1: Live Ubuntu State Snapshot ($(date -u +%Y-%m-%dT%H:%M:%SZ)) ==="
  echo "--- vpn help ---"
  vpn help || echo "(vpn CLI not found)"
  echo "--- vpn status italy ---"
  vpn status italy || echo "(italy status unavailable)"
  echo "--- docker ps -a ---"
  docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}' || echo "(docker unavailable)"
  echo "--- docker volume ls ---"
  docker volume ls || echo "(docker volume ls unavailable)"
  echo "--- systemd services ---"
  systemctl --no-pager --full status kopi cloudflared mailbox-scanner nginx || true
  echo "--- listening ports & tools ---"
  ss -tlnp 2>/dev/null | head -n 30 || true
  echo "node: $(command -v node || echo missing) | nginx: $(nginx -v 2>&1 || echo missing) | unzip: $(command -v unzip || echo missing) | wasmer: $(wasmer --version 2>/dev/null || echo missing)"
  exit 0
fi

INSTALL_DIR="/home/ab/ubuntu-host-agent"
ENV_DIR="/etc/ish-host-agent"
ENV_FILE="${ENV_DIR}/agent.env"

# Auto-load NVM if present (Ubuntu host uses NVM Node v26)
export NVM_DIR="${HOME}/.nvm"
if [[ -s "${NVM_DIR}/nvm.sh" ]]; then
  # shellcheck disable=SC1090
  source "${NVM_DIR}/nvm.sh"
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  echo "Error: node not found in PATH. Load NVM first (e.g. source ~/.nvm/nvm.sh) and retry."
  exit 1
fi

echo "Using Node binary: ${NODE_BIN}"
mkdir -p "${INSTALL_DIR}"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
if [[ "${SRC_DIR}" != "${INSTALL_DIR}" ]]; then
  cp -f "${SRC_DIR}/server.mjs" "${INSTALL_DIR}/server.mjs"
fi
chmod 750 "${INSTALL_DIR}/server.mjs"

sudo mkdir -p "${ENV_DIR}"
sudo chown root:ab "${ENV_DIR}"
sudo chmod 750 "${ENV_DIR}"

if [[ ! -f "${ENV_FILE}" ]]; then
  TOKEN="$(openssl rand -hex 32)"
  SECRET="$(openssl rand -hex 32)"
  sudo tee "${ENV_FILE}" >/dev/null <<EOF
HOST_AGENT_PORT=4190
HOST_ROUTER_PORT=4191
HOST_AGENT_TOKEN=${TOKEN}
HOST_AGENT_SECRET=${SECRET}
WASMER_OWNER=
WASMER_TOKEN=
EOF
  sudo chown ab:ab "${ENV_FILE}"
  sudo chmod 600 "${ENV_FILE}"
  echo "Generated ${ENV_FILE} with chmod 600."
  echo "Inspect it securely on the host (sudo cat ${ENV_FILE}) to copy UBUNTU_HOST_AGENT_TOKEN and UBUNTU_HOST_AGENT_SECRET into your web control panel."
else
  echo "Keeping existing ${ENV_FILE}."
fi

sed "s|^ExecStart=.*|ExecStart=${NODE_BIN} ${INSTALL_DIR}/server.mjs|" \
  "$(dirname "$0")/host-agent.service" | sudo tee /etc/systemd/system/ish-host-agent.service >/dev/null

sudo systemctl daemon-reload
sudo systemctl enable --now ish-host-agent.service
sudo systemctl --no-pager status ish-host-agent.service

# Create isolated tenant Docker network & persistent LAN/loopback egress firewall
if command -v docker >/dev/null 2>&1; then
  sudo docker network inspect host-tenants-net >/dev/null 2>&1 || \
    sudo docker network create --driver bridge --subnet 172.28.0.0/16 host-tenants-net
  if command -v iptables >/dev/null 2>&1; then
    sudo tee /etc/systemd/system/ish-tenant-firewall.service >/dev/null <<'EOF'
[Unit]
Description=Isolate host-tenants-net Docker containers from LAN
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'iptables -C DOCKER-USER -s 172.28.0.0/16 -d 192.168.0.0/16 -j DROP 2>/dev/null || iptables -I DOCKER-USER 1 -s 172.28.0.0/16 -d 192.168.0.0/16 -j DROP'
ExecStart=/bin/sh -c 'iptables -C DOCKER-USER -s 172.28.0.0/16 -d 10.0.0.0/8 -j DROP 2>/dev/null || iptables -I DOCKER-USER 1 -s 172.28.0.0/16 -d 10.0.0.0/8 -j DROP'
ExecStart=/bin/sh -c 'iptables -C DOCKER-USER -s 172.28.0.0/16 -d 172.16.0.0/12 -j DROP 2>/dev/null || iptables -I DOCKER-USER 1 -s 172.28.0.0/16 -d 172.16.0.0/12 -j DROP'

[Install]
WantedBy=multi-user.target
EOF
    sudo systemctl daemon-reload
    sudo systemctl enable --now ish-tenant-firewall.service
  fi
fi

echo ""
echo "Next steps in Cloudflare Zero Trust Dashboard (existing routes like s.0uth.com stay untouched):"
echo "  1. Host Agent API:   agent.<your-domain>  ->  http://127.0.0.1:4190"
echo "  2. Hosted Tenants:   *.<your-domain>      ->  http://127.0.0.1:4191"
echo "  (Remember: keep specific routes like s.0uth.com ABOVE wildcard *.0uth.com in Cloudflare Tunnel!)"
