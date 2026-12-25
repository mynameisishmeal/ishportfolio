#!/usr/bin/env bash
set -euo pipefail

# Layer-3 ExpressVPN Multi-Tenant Gateway Slot Manager (/usr/local/bin/vpn-gw)
# Completely separate from /usr/local/bin/vpn so expressvpn-italy & mailbox-scanner stay untouched.
#
# Each slot N (1..30) owns:
#   - Gateway container: vpn-gw-slot<N> (image: ish-vpn-gateway:14.3.1)
#   - Volumes:           vpngw-slot<N>-config, vpngw-slot<N>-data
#   - Tenant bridge:     vpn-net-slot<N>     (172.30.<N>.0/24, br-vpn-s<N>, enable_icc=false)
#   - Transit bridge:    vpn-transit-slot<N> (172.31.<N>.0/29, br-vpnt-s<N>, gw at 172.31.<N>.2)

BASE_IMAGE="expressvpn-italy:14.3.1"
GW_IMAGE="ish-vpn-gateway:14.3.1"
CLI="/opt/expressvpn/bin/expressvpnctl"
FW_SYNC="/usr/local/sbin/ish-vpn-firewall-sync"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

usage() {
  cat <<'EOF'
Layer-3 VPN Gateway Slot Manager (vpn-gw)

Usage:
  vpn-gw create <slot-num>              Create slot 1..30 (networks + gateway container)
  vpn-gw login <slot-num>               Authenticate ExpressVPN slot (stdin or hidden prompt)
  vpn-gw connect <slot-num> <region>    Connect/switch slot to ExpressVPN region slug
  vpn-gw disconnect <slot-num>          Disconnect slot (refuses if tenants attached unless --force)
  vpn-gw logout <slot-num>              Log out slot to free ExpressVPN device seat
  vpn-gw status [slot-num]              Show live status, region, tun0, DNS, and attached tenants
  vpn-gw sync-dns <slot-num>            Force immediate DNS/NAT sync inside gateway
  vpn-gw delete <slot-num>              Delete slot container, volumes, and networks (if empty)
EOF
}

validate_slot() {
  local s="${1:-}"
  if [[ ! "$s" =~ ^[0-9]+$ ]] || (( s < 1 || s > 30 )); then
    echo "Invalid slot number '${s}'. Use an integer between 1 and 30." >&2
    exit 1
  fi
}

container_for() { echo "vpn-gw-slot$1"; }
tenant_net_for() { echo "vpn-net-slot$1"; }
transit_net_for() { echo "vpn-transit-slot$1"; }

attached_tenants_for() {
  local net
  net="$(tenant_net_for "$1")"
  docker network inspect -f '{{range .Containers}}{{.Name}}{{"\n"}}{{end}}' "$net" 2>/dev/null | grep -E '^tenant-' || true
}

require_running_gw() {
  local c
  c="$(container_for "$1")"
  docker inspect "$c" >/dev/null 2>&1 || {
    echo "Gateway slot $1 does not exist ($c)." >&2
    exit 1
  }
  [[ "$(docker inspect -f '{{.State.Running}}' "$c")" == "true" ]] || {
    echo "Gateway container is not running: $c" >&2
    exit 1
  }
}

run_fw_sync() {
  if [[ -x "${FW_SYNC}" ]]; then
    if [[ "$(id -u)" -eq 0 ]]; then
      "${FW_SYNC}"
    elif command -v sudo >/dev/null 2>&1 && sudo -n "${FW_SYNC}" 2>/dev/null; then
      true
    else
      echo "Note: Run 'sudo ${FW_SYNC}' to apply host policy routing and firewall rules."
    fi
  fi
}

CMD="${1:-help}"
SLOT="${2:-}"

case "$CMD" in
  help|-h|--help)
    usage
    ;;

  create)
    validate_slot "$SLOT"
    C="$(container_for "$SLOT")"
    TNET="$(tenant_net_for "$SLOT")"
    XNET="$(transit_net_for "$SLOT")"

    if ! docker image inspect "${GW_IMAGE}" >/dev/null 2>&1; then
      echo "Gateway image ${GW_IMAGE} not found. Build it first from ubuntu-host-agent/vpn-gateway/." >&2
      exit 1
    fi

    if ! docker network inspect "${TNET}" >/dev/null 2>&1; then
      docker network create \
        --driver bridge \
        --subnet "172.30.${SLOT}.0/24" \
        --gateway "172.30.${SLOT}.1" \
        --opt "com.docker.network.bridge.name=br-vpn-s${SLOT}" \
        --opt "com.docker.network.bridge.enable_icc=false" \
        "${TNET}" >/dev/null
      echo "Created tenant network ${TNET} (172.30.${SLOT}.0/24, br-vpn-s${SLOT}, icc=false)"
    fi

    if ! docker network inspect "${XNET}" >/dev/null 2>&1; then
      docker network create \
        --driver bridge \
        --subnet "172.31.${SLOT}.0/29" \
        --gateway "172.31.${SLOT}.1" \
        --opt "com.docker.network.bridge.name=br-vpnt-s${SLOT}" \
        "${XNET}" >/dev/null
      echo "Created transit network ${XNET} (172.31.${SLOT}.0/29, br-vpnt-s${SLOT})"
    fi

    if docker inspect "${C}" >/dev/null 2>&1; then
      echo "Gateway container ${C} already exists."
    else
      docker run -d \
        --name "${C}" \
        --restart unless-stopped \
        --network bridge \
        --cap-add NET_ADMIN \
        --cap-add SYS_PTRACE \
        --device /dev/net/tun:/dev/net/tun \
        --sysctl net.ipv4.ip_forward=1 \
        --sysctl net.ipv4.conf.all.rp_filter=2 \
        -e "VPN_GW_SLOT=${SLOT}" \
        -v "vpngw-slot${SLOT}-config:/opt/expressvpn/etc" \
        -v "vpngw-slot${SLOT}-data:/opt/expressvpn/var" \
        "${GW_IMAGE}" >/dev/null

      docker network connect --ip "172.31.${SLOT}.2" "${XNET}" "${C}"
      echo "Created gateway container ${C} (transit IP 172.31.${SLOT}.2)"
    fi

    sleep 2
    docker exec "${C}" /usr/local/sbin/vpn-gw-entrypoint --sync-only >/dev/null 2>&1 || true
    run_fw_sync
    echo "Slot ${SLOT} ready. Next: vpn-gw login ${SLOT} && vpn-gw connect ${SLOT} <region>"
    ;;

  login)
    validate_slot "$SLOT"
    require_running_gw "$SLOT"
    C="$(container_for "$SLOT")"
    if [[ -t 0 ]]; then
      read -rsp "Enter ExpressVPN activation code (hidden): " CODE
      echo
    else
      IFS= read -r CODE || true
    fi
    CODE="$(printf '%s' "${CODE:-}" | tr -d '\r\n')"
    if [[ -z "$CODE" ]]; then
      echo "No activation code provided." >&2
      exit 1
    fi
    printf '%s\n' "$CODE" | docker exec -i "${C}" sh -c '
      umask 077
      f="$(mktemp /tmp/evpn-login.XXXXXX)"
      cat > "$f"
      /opt/expressvpn/bin/expressvpnctl login "$f"
      r=$?
      rm -f "$f"
      exit $r
    '
    unset CODE
    docker exec "${C}" "${CLI}" background enable >/dev/null 2>&1 || true
    docker exec "${C}" "${CLI}" set allowlan true >/dev/null 2>&1 || true
    echo "Authenticated ${C}."
    ;;

  connect)
    validate_slot "$SLOT"
    REGION="${3:-}"
    FORCE="${4:-}"
    [[ -n "$REGION" ]] || { echo "Usage: vpn-gw connect <slot-num> <region>" >&2; exit 1; }
    require_running_gw "$SLOT"
    C="$(container_for "$SLOT")"

    DEPS="$(attached_tenants_for "$SLOT")"
    if [[ -n "$DEPS" && "$FORCE" != "--force" ]]; then
      CUR="$(docker exec "${C}" "${CLI}" status 2>/dev/null | sed -n 's/^Connected to //p' | head -n 1 || true)"
      if [[ "${CUR,,}" != "${REGION,,}" ]]; then
        echo "Refused: ${C} has active attached tenants (${DEPS//$'\n'/, }). Pass --force only if intended." >&2
        exit 1
      fi
    fi

    docker exec "${C}" "${CLI}" disconnect >/dev/null 2>&1 || true
    docker exec "${C}" "${CLI}" connect "${REGION}"

    for _ in $(seq 1 20); do
      ST="$(docker exec "${C}" "${CLI}" status 2>/dev/null || true)"
      if grep -qi '^Connected to ' <<<"$ST" && docker exec "${C}" ip link show tun0 >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done

    docker exec "${C}" /usr/local/sbin/vpn-gw-entrypoint --sync-only || true
    docker exec "${C}" "${CLI}" status
    IP_OUT="$(docker exec "${C}" "${CLI}" get vpnip 2>/dev/null || true)"
    [[ -n "$IP_OUT" ]] && echo "Exit IP: ${IP_OUT}"
    ;;

  disconnect)
    validate_slot "$SLOT"
    FORCE="${3:-}"
    require_running_gw "$SLOT"
    C="$(container_for "$SLOT")"
    DEPS="$(attached_tenants_for "$SLOT")"
    if [[ -n "$DEPS" && "$FORCE" != "--force" ]]; then
      echo "Refused: ${C} has attached tenants: ${DEPS//$'\n'/, }" >&2
      exit 1
    fi
    docker exec "${C}" "${CLI}" disconnect
    docker exec "${C}" /usr/local/sbin/vpn-gw-entrypoint --sync-only || true
    ;;

  logout)
    validate_slot "$SLOT"
    require_running_gw "$SLOT"
    C="$(container_for "$SLOT")"
    DEPS="$(attached_tenants_for "$SLOT")"
    if [[ -n "$DEPS" ]]; then
      echo "Refused: ${C} has attached tenants: ${DEPS//$'\n'/, }" >&2
      exit 1
    fi
    docker exec "${C}" "${CLI}" logout
    docker exec "${C}" /usr/local/sbin/vpn-gw-entrypoint --sync-only || true
    ;;

  sync-dns)
    validate_slot "$SLOT"
    require_running_gw "$SLOT"
    docker exec "$(container_for "$SLOT")" /usr/local/sbin/vpn-gw-entrypoint --sync-only
    ;;

  status)
    if [[ -n "$SLOT" ]]; then
      validate_slot "$SLOT"
      SLOTS=("$SLOT")
    else
      mapfile -t SLOTS < <(docker ps -a --format '{{.Names}}' | sed -n 's/^vpn-gw-slot\([0-9]\+\)$/\1/p' | sort -n)
    fi
    if (( ${#SLOTS[@]} == 0 )); then
      echo "No vpn-gw-slot* containers found."
      exit 0
    fi
    for s in "${SLOTS[@]}"; do
      C="$(container_for "$s")"
      STATE="$(docker inspect -f '{{.State.Status}}' "$C" 2>/dev/null || echo missing)"
      DEPS="$(attached_tenants_for "$s" | tr '\n' ',' | sed 's/,$//')"
      echo "=== ${C} (state=${STATE}, subnet=172.30.${s}.0/24, gw=172.31.${s}.2, tenants=${DEPS:-none}) ==="
      if [[ "$STATE" == "running" ]]; then
        docker exec "$C" "${CLI}" status 2>&1 || true
        TUN="$(docker exec "$C" ip -4 -br addr show tun0 2>/dev/null || echo 'tun0 DOWN')"
        DNS="$(docker exec "$C" awk '/^nameserver/{print $2}' /etc/resolv.conf 2>/dev/null | tr '\n' ' ')"
        echo "tun0: ${TUN} | resolv.conf DNS: ${DNS:-none}"
      fi
    done
    ;;

  delete)
    validate_slot "$SLOT"
    C="$(container_for "$SLOT")"
    TNET="$(tenant_net_for "$SLOT")"
    XNET="$(transit_net_for "$SLOT")"
    DEPS="$(attached_tenants_for "$SLOT")"
    if [[ -n "$DEPS" ]]; then
      echo "Refused: cannot delete slot ${SLOT} while tenants are attached: ${DEPS//$'\n'/, }" >&2
      exit 1
    fi
    if docker inspect "$C" >/dev/null 2>&1; then
      docker exec "$C" "${CLI}" logout >/dev/null 2>&1 || true
      docker rm -f "$C" >/dev/null
    fi
    docker network rm "$TNET" >/dev/null 2>&1 || true
    docker network rm "$XNET" >/dev/null 2>&1 || true
    docker volume rm "vpngw-slot${SLOT}-config" "vpngw-slot${SLOT}-data" >/dev/null 2>&1 || true
    run_fw_sync
    echo "Deleted slot ${SLOT} (${C}, ${TNET}, ${XNET}, and dedicated volumes)."
    ;;

  *)
    usage
    exit 1
    ;;
esac
