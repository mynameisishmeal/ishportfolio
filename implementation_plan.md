# Implementation Plan: Multi-Tenant Dynamic Per-Region VPN Gateways for `iabraham.space`

## Goal
Enable `iabraham.space` hosting customers to **select any ExpressVPN region → upload a ZIP → immediately get a live `https://*.0uth.com` (or custom domain) app** whose outbound traffic exits exclusively through that chosen region's VPN — while:
1. Using **auto-switching ExpressVPN gateway slots** (`vpn-gw-slot1..N`): multiple customer apps in the same region share **1** slot (unlimited apps per active region), and any unused slot automatically connects to whatever new region a customer picks.
2. Keeping every customer container hardened (`--cap-drop=ALL`, `no-new-privileges:true`, separate `127.0.0.1`, blocked from home LAN, Ubuntu host ports, and other customers).
3. Keeping automatic Cloudflare HTTPS + WebSocket routing (`127.0.0.1:4191`) working out of the box with zero port collisions and 100% symmetric L3 routing.
4. Keeping all protected Ubuntu workloads untouched (`expressvpn-italy` / `mailbox-scanner`, `kopi` + live broker, `tenant-adm-ghost-harvester-*` / `leads.0uth.com`, `cloudflared`, `ssh.0uth.com`).

---

## Verified Symmetric Layer-3 Architecture

```mermaid
flowchart LR
  CF["Cloudflare Tunnel (*.0uth.com)"] --> RTR["ish-host-agent Router (127.0.0.1:4191)"]
  RTR -->|"Direct L2 HTTP/WS on br-vpn-sN (172.30.N.10:8080)"| T1["tenant-app-1 (172.30.N.10, cap-drop=ALL)"]
  RTR -->|"Direct L2 HTTP/WS on br-vpn-sN (172.30.N.11:8080)"| T2["tenant-app-2 (172.30.N.11, cap-drop=ALL)"]
  T1 -->|"Default gw 172.30.N.1 -> table 200+N -> transit br-vpnt-sN"| GW["vpn-gw-slotN (172.31.N.2, 1 ExpressVPN slot)"]
  T2 -->|"Default gw 172.30.N.1 -> table 200+N -> transit br-vpnt-sN"| GW
  GW -->|"tun0 MASQUERADE + live /etc/resolv.conf DNS DNAT (fail-closed)"| EVPN["ExpressVPN Selected Region Exit"]
```

### Key Verified Networking Invariants (from Live `expressvpn-italy` Inspection)
- **Symmetric transit link (`vpn-transit-slot<N>`, `172.31.<N>.0/29`):** Separates the gateway (`172.31.<N>.2`) from the tenant subnet (`vpn-net-slot<N>`, `172.30.<N>.0/24`, `enable_icc=false`), eliminating same-bridge hairpin conntrack drops completely.
- **Dynamic live VPN DNS:** ExpressVPN v14 pushes a per-exit DNS server IP into `/etc/resolv.conf` (routed over `tun0`, e.g., `212.115.104.0`). The gateway entrypoint (`vpn-gw-entrypoint.sh`) continuously syncs its `ISH_GW_DNS` DNAT chain from live `/etc/resolv.conf` and flushes it if `tun0` drops (zero DNS leaks).
- **Triple-layer fail-closed kill switch:**
  1. **Host `DOCKER-USER` (`ISH_VPN_GUARD`):** Only allows `172.30.<N>.0/24` on `br-vpn-s<N>` to forward to `br-vpnt-s<N>` (blocking RFC1918 + dropping any non-`br-vpnt-s<N>` egress). Host `INPUT` (`ISH_VPN_INPUT`) blocks new connections from tenants to host ports.
  2. **Gateway `FORWARD` + ExpressVPN `evpnFwdrt` blackhole:** Drops all forwarded traffic unless `-o tun0` is active.
  3. **Host Agent pre-flight:** Refuses starting/recreating a VPN tenant unless `vpn-gw-slot<N>` reports `Connected` and `tun0` is UP.

---

## ExpressVPN Device Slot Budget (Single 8-Device Account)

| Slot | Workload | Purpose | Notes |
| :--- | :--- | :--- | :--- |
| 1 | `expressvpn-italy` *(existing, protected)* | `mailbox-scanner` (`s.0uth.com`) | Untouched |
| 2 | `tenant-adm-ghost-harvester-...` *(existing)* | Admin Ghost Harvester (`leads.0uth.com`) | Untouched |
| 3–7 | **5 Auto-Switching Customer Slots** (`vpn-gw-slot1..5`) | Users pick **any** ExpressVPN region | Unlimited apps share an active region; unused slots auto-switch on demand |
| 8 | Spare / Personal PC (or reclaim idle host `expressvpn-service`) | Buffer / 6th customer slot | Disabling idle host daemon frees 1 slot + ~191 MB RAM |

---

## Implementation Files

1. **Ubuntu Gateway Image & Scripts (`ubuntu-host-agent/vpn-gateway/`):**
   - `Dockerfile` (`ish-vpn-gateway:14.3.1` built directly from local `expressvpn-italy:14.3.1`)
   - `vpn-gw-entrypoint.sh` (daemon startup, dynamic transit interface detection, symmetric return route, fail-closed `FORWARD` + `MASQUERADE`, live `/etc/resolv.conf` DNS DNAT watcher)
   - `vpn-gw.sh` (`/usr/local/bin/vpn-gw` slot CLI: `create`, `login`, `connect`, `disconnect`, `logout`, `status`, `delete`, `sync-dns`)
   - `ish-vpn-firewall-sync.sh` (`/usr/local/sbin/ish-vpn-firewall-sync` host policy routing + `ISH_VPN_GUARD` + `ISH_VPN_INPUT` + `host-tenants-net` preservation)
2. **Host Management Agent (`ubuntu-host-agent/server.mjs`):**
   - Auto-slot resolver with mutex (`resolveOrAssignVpnGatewaySlot`) — reuses already-connected region slot or auto-switches a free logged-in slot to the requested ExpressVPN region.
   - Layer-3 tenant deployment (`--network vpn-net-slot<N> --ip 172.30.<N>.<IP> --dns 172.31.<N>.2`), `routes.json` direct IP routing, `set_env` recreate, `delete` cleanup, and `/api/vpn-gateways` admin endpoints.
3. **Web Portal & Admin UI (`ishportfolio`):**
   - `app/api/host/vpn-regions/route.ts` + `components/VpnRegionSelect.tsx`: keeps full searchable ExpressVPN region list AND surfaces active/warm region indicators & live slot capacity.
   - `app/api/host/deploy/route.ts`: goes `live` immediately with `https://<hostname>` for Layer-3 VPN deploys instead of stalling in `in_review`.
   - `app/api/admin/host/vpn-gateways/route.ts` + `components/admin/host/ControlPlaneTabs.tsx`: Admin **Customer VPN Gateway Slots** manager in the VPN tab.

---

## End-to-End Verification Checklist (Pilot `vpn-gw-slot1`)
1. Outbound IP from two test containers on `vpn-net-slot1` matches the chosen VPN region (never the host ISP IP).
2. DNS resolves via `172.31.1.2` through `tun0` (zero DNS leak).
3. Inbound `https://` + WebSocket traffic through `127.0.0.1:4191` returns `200 OK`.
4. Lateral container-to-container, home LAN (`192.168.x.x`), and Ubuntu host ports (`:22`, `:3000`, `:4190`) all DROP/FAIL.
5. Disconnecting ExpressVPN on `vpn-gw-slot1` causes outbound tenant requests to fail closed (never leaks host IP).
6. Protected workloads (`expressvpn-italy`, `s.0uth.com`, `kopi`, `leads.0uth.com`) remain 100% healthy.
