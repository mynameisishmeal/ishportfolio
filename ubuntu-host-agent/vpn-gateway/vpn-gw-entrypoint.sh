#!/usr/bin/env bash
set -euo pipefail

# Layer-3 Fail-Closed ExpressVPN Gateway Entrypoint (ish-vpn-gateway:14.3.1)
# - Runs expressvpn-daemon and enables background + allowlan.
# - Dynamically discovers the 172.31.<SLOT>.2 transit interface (never hardcodes eth1).
# - Maintains symmetric return route to 172.30.<SLOT>.0/24 via 172.31.<SLOT>.1.
# - Enforces fail-closed FORWARD rules (! -o tun0 -> DROP) + MASQUERADE on tun0.
# - Dynamically syncs DNS DNAT (TCP/UDP 53) to the live ExpressVPN nameserver in /etc/resolv.conf.

CLI="/opt/expressvpn/bin/expressvpnctl"

sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true
sysctl -w net.ipv4.conf.all.rp_filter=2 >/dev/null 2>&1 || true
sysctl -w net.ipv4.conf.default.rp_filter=2 >/dev/null 2>&1 || true

detect_transit() {
  local line ifname cidr ip slot
  line="$(ip -4 -o addr show 2>/dev/null | awk '$4 ~ /^172\.31\.[0-9]+\.2\// {print $2, $4; exit}' || true)"
  if [[ -z "$line" ]]; then
    return 1
  fi
  ifname="$(awk '{print $1}' <<<"$line")"
  cidr="$(awk '{print $2}' <<<"$line")"
  ip="${cidr%%/*}"
  slot="$(awk -F. '{print $3}' <<<"$ip")"
  echo "${ifname} ${slot}"
}

LAST_DNS=""
LAST_TUN_STATE=""

sync_gateway_rules() {
  local info transit_if slot tenant_cidr transit_gw tun_up live_dns
  info="$(detect_transit || true)"
  [[ -n "$info" ]] || return 0

  transit_if="$(awk '{print $1}' <<<"$info")"
  slot="$(awk '{print $2}' <<<"$info")"
  tenant_cidr="172.30.${slot}.0/24"
  transit_gw="172.31.${slot}.1"

  # 1. Symmetric return route back to tenant subnet through host transit bridge
  ip route replace "${tenant_cidr}" via "${transit_gw}" dev "${transit_if}" 2>/dev/null || true

  # 2. Fail-closed FORWARD & INPUT chains (idempotent; matches by transit interface so both direct 172.30.x and host-SNAT 172.31.x work)
  iptables -N ISH_GW_FWD 2>/dev/null || true
  iptables -C FORWARD -j ISH_GW_FWD 2>/dev/null || iptables -I FORWARD 1 -j ISH_GW_FWD
  iptables -F ISH_GW_FWD
  iptables -A ISH_GW_FWD -i "${transit_if}" -o tun0 -j ACCEPT
  iptables -A ISH_GW_FWD -i tun0 -o "${transit_if}" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  iptables -A ISH_GW_FWD -i "${transit_if}" ! -o tun0 -j DROP

  # Block tenants from reaching any local port on the gateway container itself (PREROUTING DNS DNAT runs before INPUT)
  iptables -N ISH_GW_INPUT 2>/dev/null || true
  iptables -C INPUT -i "${transit_if}" -j ISH_GW_INPUT 2>/dev/null || iptables -I INPUT 1 -i "${transit_if}" -j ISH_GW_INPUT
  iptables -F ISH_GW_INPUT
  iptables -A ISH_GW_INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  iptables -A ISH_GW_INPUT -j DROP

  # 3. NAT MASQUERADE for all forwarded transit traffic exiting tun0
  iptables -t nat -C POSTROUTING -s "${tenant_cidr}" -o tun0 -j MASQUERADE 2>/dev/null || \
    iptables -t nat -A POSTROUTING -s "${tenant_cidr}" -o tun0 -j MASQUERADE
  iptables -t nat -C POSTROUTING -s "172.31.${slot}.0/29" -o tun0 -j MASQUERADE 2>/dev/null || \
    iptables -t nat -A POSTROUTING -s "172.31.${slot}.0/29" -o tun0 -j MASQUERADE

  # 4. Dynamic DNS DNAT chain (synced from ExpressVPN's live /etc/resolv.conf)
  iptables -t nat -N ISH_GW_DNS 2>/dev/null || true
  iptables -t nat -C PREROUTING -i "${transit_if}" -p udp --dport 53 -j ISH_GW_DNS 2>/dev/null || \
    iptables -t nat -I PREROUTING 1 -i "${transit_if}" -p udp --dport 53 -j ISH_GW_DNS
  iptables -t nat -C PREROUTING -i "${transit_if}" -p tcp --dport 53 -j ISH_GW_DNS 2>/dev/null || \
    iptables -t nat -I PREROUTING 1 -i "${transit_if}" -p tcp --dport 53 -j ISH_GW_DNS

  if ip link show tun0 >/dev/null 2>&1; then
    tun_up="1"
  else
    tun_up="0"
  fi

  live_dns=""
  if [[ "$tun_up" == "1" && -r /etc/resolv.conf ]]; then
    live_dns="$(awk '/^nameserver[[:space:]]+/ {
      ip=$2
      if (ip !~ /^127\./ && ip !~ /^172\.(17|28|30|31)\./ && ip ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) {
        print ip; exit
      }
    }' /etc/resolv.conf 2>/dev/null || true)"
  fi

  if [[ "$tun_up" != "$LAST_TUN_STATE" || "$live_dns" != "$LAST_DNS" ]]; then
    iptables -t nat -F ISH_GW_DNS
    if [[ "$tun_up" == "1" && -n "$live_dns" ]]; then
      iptables -t nat -A ISH_GW_DNS -p udp --dport 53 -j DNAT --to-destination "${live_dns}:53"
      iptables -t nat -A ISH_GW_DNS -p tcp --dport 53 -j DNAT --to-destination "${live_dns}:53"
      # Ensure VPN DNS server routes over tun0 (ExpressVPN normally adds this; belt-and-suspenders)
      ip route replace "${live_dns}/32" dev tun0 2>/dev/null || true
      echo "[vpn-gw] Synced DNS DNAT -> ${live_dns}:53 via tun0 (slot ${slot}, iface ${transit_if})"
    else
      echo "[vpn-gw] Fail-closed: tun0 down or no VPN DNS; flushed ISH_GW_DNS (slot ${slot})"
    fi
    LAST_TUN_STATE="$tun_up"
    LAST_DNS="$live_dns"
  fi
}

# Allow external immediate trigger via `docker exec vpn-gw-slotN /usr/local/sbin/vpn-gw-entrypoint --sync-only`
if [[ "${1:-}" == "--sync-only" ]]; then
  sync_gateway_rules
  exit 0
fi

# Start ExpressVPN daemon
/opt/expressvpn/bin/expressvpn-daemon run &
DAEMON_PID=$!

cleanup() {
  kill -TERM "${DAEMON_PID}" 2>/dev/null || true
  wait "${DAEMON_PID}" 2>/dev/null || true
  exit 0
}
trap cleanup TERM INT

# Wait briefly for daemon IPC socket, then apply safe gateway settings
for _ in $(seq 1 20); do
  if "${CLI}" status >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

"${CLI}" background enable >/dev/null 2>&1 || true
"${CLI}" set allowlan true >/dev/null 2>&1 || true

# Initial sync + lightweight 3-second watcher loop
while kill -0 "${DAEMON_PID}" 2>/dev/null; do
  sync_gateway_rules || true
  sleep 3
done

wait "${DAEMON_PID}"
