#!/usr/bin/env bash
set -euo pipefail

# Host Policy Routing & Fail-Closed Multi-Tenant Firewall Sync
# Installed at: /usr/local/sbin/ish-vpn-firewall-sync
# Invoked by:   ish-tenant-firewall.service (at boot) and vpn-gw create/delete
#
# Preserves:
# - All host-tenants-net (172.28.0.0/16) LAN isolation rules
# - Protected workloads: kopi, nginx, ssh, cloudflared, mailbox-scanner, expressvpn-italy, leads.0uth.com
#
# Enforces for every vpn-net-slot<N> (172.30.<N>.0/24 / br-vpn-s<N>) & vpn-transit-slot<N> (172.31.<N>.0/29 / br-vpnt-s<N>):
# 1. Policy route table 200+N (rule priority 30+N): default via 172.31.<N>.2 dev br-vpnt-s<N>
# 2. Fail-closed DOCKER-USER chain (ISH_VPN_GUARD): ONLY allows br-vpn-s<N> -> br-vpnt-s<N> (public internet + DNS to .2),
#    blocks RFC1918/LAN/host-tenants-net/other slots, and HARD DROPS any other 172.30.0.0/16 forwarding (zero ISP leak!).
# 3. Host INPUT chain (ISH_VPN_INPUT): allows ESTABLISHED,RELATED replies from br-vpn-s+ (for 127.0.0.1:4191 proxy),
#    and DROPS any new connections from VPN tenants to Ubuntu host ports (SSH, Kopi, Nginx, Host Agent).
# 4. Bridge slave port isolation on br-vpn-s<N> veths (prevents L2 tenant-to-tenant lateral access even without br_netfilter).

if [[ "$(id -u)" -ne 0 ]]; then
  echo "ish-vpn-firewall-sync must run as root." >&2
  exit 1
fi

sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true

# 1. Preserve existing host-tenants-net (172.28.0.0/16) LAN-drop rules
iptables -C DOCKER-USER -s 172.28.0.0/16 -d 192.168.0.0/16 -j DROP 2>/dev/null || \
  iptables -I DOCKER-USER 1 -s 172.28.0.0/16 -d 192.168.0.0/16 -j DROP
iptables -C DOCKER-USER -s 172.28.0.0/16 -d 10.0.0.0/8 -j DROP 2>/dev/null || \
  iptables -I DOCKER-USER 1 -s 172.28.0.0/16 -d 10.0.0.0/8 -j DROP
iptables -C DOCKER-USER -s 172.28.0.0/16 -d 172.16.0.0/12 -j DROP 2>/dev/null || \
  iptables -I DOCKER-USER 1 -s 172.28.0.0/16 -d 172.16.0.0/12 -j DROP

# Prevent Docker's default POSTROUTING MASQUERADE from double-NATing 172.30.0.0/16 onto br-vpnt-s+
iptables -t nat -C POSTROUTING -s 172.30.0.0/16 -o br-vpnt-s+ -j RETURN 2>/dev/null || \
  iptables -t nat -I POSTROUTING 1 -s 172.30.0.0/16 -o br-vpnt-s+ -j RETURN

# 2. Dedicated idempotent chains for VPN customer slots (172.30.0.0/16)
# Docker 29+ inserts per-container `raw PREROUTING ! -i <bridge> -d <ip> -j DROP` rules;
# allow ONLY each slot's tenant<->gateway transit pair before Docker's raw drop (filter ISH_VPN_GUARD still enforces conntrack/ports).
iptables -t raw -N ISH_VPN_RAW 2>/dev/null || true
iptables -t raw -C PREROUTING -j ISH_VPN_RAW 2>/dev/null || iptables -t raw -I PREROUTING 1 -j ISH_VPN_RAW
iptables -t raw -F ISH_VPN_RAW

iptables -N ISH_VPN_GUARD 2>/dev/null || true
iptables -C DOCKER-USER -j ISH_VPN_GUARD 2>/dev/null || iptables -I DOCKER-USER 1 -j ISH_VPN_GUARD
iptables -F ISH_VPN_GUARD

iptables -N ISH_VPN_INPUT 2>/dev/null || true
iptables -C INPUT -i br-vpn-s+ -j ISH_VPN_INPUT 2>/dev/null || iptables -I INPUT 1 -i br-vpn-s+ -j ISH_VPN_INPUT
iptables -F ISH_VPN_INPUT
iptables -A ISH_VPN_INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A ISH_VPN_INPUT -j DROP

# Discover active slot numbers from Docker networks named vpn-net-slot<N>
mapfile -t ACTIVE_SLOTS < <(
  docker network ls --format '{{.Name}}' 2>/dev/null | sed -n 's/^vpn-net-slot\([0-9]\+\)$/\1/p' | sort -n
)

declare -A ACTIVE_MAP=()
for s in "${ACTIVE_SLOTS[@]}"; do
  ACTIVE_MAP["$s"]=1
done

# Remove stale policy rules (old 31..60 and inactive 11..40 -> tables 201..230; never collides with priority 50)
for s in $(seq 1 30); do
  if (( 30 + s != 50 )); then
    ip rule del priority $((30 + s)) 2>/dev/null || true
  fi
  if [[ -z "${ACTIVE_MAP[$s]:-}" ]]; then
    ip rule del priority $((10 + s)) 2>/dev/null || true
    ip route flush table $((200 + s)) 2>/dev/null || true
  fi
done

for s in "${ACTIVE_SLOTS[@]}"; do
  TBR="br-vpn-s${s}"
  XBR="br-vpnt-s${s}"
  TSUB="172.30.${s}.0/24"
  XSUB="172.31.${s}.0/29"
  GWIP="172.31.${s}.2"
  TBL=$((200 + s))
  PRIO=$((10 + s))

  # Relax rp_filter & disable ICMP redirects on the slot bridges
  [[ -d "/proc/sys/net/ipv4/conf/${TBR}" ]] && {
    sysctl -w "net.ipv4.conf.${TBR}.rp_filter=2" >/dev/null 2>&1 || true
    sysctl -w "net.ipv4.conf.${TBR}.send_redirects=0" >/dev/null 2>&1 || true
  }
  [[ -d "/proc/sys/net/ipv4/conf/${XBR}" ]] && {
    sysctl -w "net.ipv4.conf.${XBR}.rp_filter=2" >/dev/null 2>&1 || true
    sysctl -w "net.ipv4.conf.${XBR}.send_redirects=0" >/dev/null 2>&1 || true
  }

  # Enforce kernel L2 port isolation on every attached tenant veth (works even without br_netfilter)
  if command -v bridge >/dev/null 2>&1 && [[ -d "/sys/class/net/${TBR}/brif" ]]; then
    for port in "/sys/class/net/${TBR}/brif"/*; do
      [[ -e "$port" ]] || continue
      pname="$(basename "$port")"
      bridge link set dev "$pname" isolated on 2>/dev/null || true
    done
  fi

  # Policy routing table 200+s (runs at priority 30+s, right after 0:local)
  if ip link show "${TBR}" >/dev/null 2>&1 && ip link show "${XBR}" >/dev/null 2>&1; then
    ip route replace "${TSUB}" dev "${TBR}" table "${TBL}"
    ip route replace "${XSUB}" dev "${XBR}" table "${TBL}"
    ip route replace default via "${GWIP}" dev "${XBR}" table "${TBL}"

    while ip rule del priority "${PRIO}" 2>/dev/null; do :; done
    ip rule add from "${TSUB}" lookup "${TBL}" priority "${PRIO}"

    # Allow strictly tenant DNS -> gateway and gateway return traffic -> tenant in raw PREROUTING (before Docker 29 raw drops)
    iptables -t raw -A ISH_VPN_RAW -i "${TBR}" -s "${TSUB}" -d "${GWIP}/32" -p udp --dport 53 -j ACCEPT
    iptables -t raw -A ISH_VPN_RAW -i "${TBR}" -s "${TSUB}" -d "${GWIP}/32" -p tcp --dport 53 -j ACCEPT
    iptables -t raw -A ISH_VPN_RAW -i "${XBR}" -d "${TSUB}" -j ACCEPT

    # Firewall rules in ISH_VPN_GUARD for slot s
    # Return traffic from gateway transit bridge -> tenant bridge
    iptables -A ISH_VPN_GUARD -i "${XBR}" -o "${TBR}" -d "${TSUB}" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    # Allow DNS strictly to this slot's VPN gateway IP (172.31.s.2:53)
    iptables -A ISH_VPN_GUARD -i "${TBR}" -o "${XBR}" -s "${TSUB}" -d "${GWIP}/32" -p udp --dport 53 -j ACCEPT
    iptables -A ISH_VPN_GUARD -i "${TBR}" -o "${XBR}" -s "${TSUB}" -d "${GWIP}/32" -p tcp --dport 53 -j ACCEPT
    # Block tenant access to all private/CGNAT/link-local ranges before allowing public internet via gateway
    iptables -A ISH_VPN_GUARD -i "${TBR}" -s "${TSUB}" -d 10.0.0.0/8 -j DROP
    iptables -A ISH_VPN_GUARD -i "${TBR}" -s "${TSUB}" -d 172.16.0.0/12 -j DROP
    iptables -A ISH_VPN_GUARD -i "${TBR}" -s "${TSUB}" -d 192.168.0.0/16 -j DROP
    iptables -A ISH_VPN_GUARD -i "${TBR}" -s "${TSUB}" -d 169.254.0.0/16 -j DROP
    iptables -A ISH_VPN_GUARD -i "${TBR}" -s "${TSUB}" -d 100.64.0.0/10 -j DROP
    # Allow public internet strictly out through this slot's VPN transit bridge
    iptables -A ISH_VPN_GUARD -i "${TBR}" -o "${XBR}" -s "${TSUB}" -j ACCEPT
  fi
done

# Hard fail-closed catch-all: ZERO 172.30.0.0/16 tenant traffic may ever exit via wlp2s0, docker0, or any other interface
iptables -A ISH_VPN_GUARD -s 172.30.0.0/16 -j DROP

echo "[ish-vpn-firewall-sync] Synced ${#ACTIVE_SLOTS[@]} VPN gateway slot(s): ${ACTIVE_SLOTS[*]:-none}"
