# Ubuntu Host Management Agent

A zero-dependency, loopback-only (`127.0.0.1:4190`) Node.js management service for your Ubuntu home server, designed according to `ubuntu-hosting-platform-ai-handover.md`.

## Security Properties

- **Loopback only:** Listens strictly on `127.0.0.1:4190` — never opens router ports or exposes Docker TCP.
- **Dual cryptographic authentication:** Every request requires a `Bearer` token **and** an `HMAC-SHA256` signature (`X-Agent-Signature`) with a 60-second timestamp replay window (`X-Agent-Timestamp`).
- **No arbitrary shell execution:** Uses `execFile`/`spawn` (`shell: false`) with strict regex allowlists. No `/api/exec` endpoint exists.
- **Preserves existing workloads:** Protects `kopi`, `nginx`, `ssh`, `cloudflared`, `mailbox-scanner`, and `expressvpn-italy` from accidental modification or deletion.
- **Fail-closed VPN checks:** Refuses starting VPN-dependent Docker containers unless `expressvpnctl status` reports `Connected`, refuses deleting VPN profiles with dependent containers, and checks outbound IP from inside the application container.

---

## Step 1 — Phase 1 Read-Only Live State Verification (Run on Ubuntu host)

Run this first before installing anything to confirm live Docker, VPN, and systemd state:

```bash
bash ubuntu-host-agent/install.sh --verify-only
```

## Step 2 — Install & Start the Agent Service (Run on Ubuntu host)

Make sure your NVM Node.js is loaded in your shell first, then run:

```bash
bash ubuntu-host-agent/install.sh
```

This creates `/etc/ish-host-agent/agent.env` (`chmod 600`) with freshly generated `HOST_AGENT_TOKEN` and `HOST_AGENT_SECRET`, installs `ish-host-agent.service`, and starts it on `http://127.0.0.1:4190` without touching Kopi, Nginx, SSH, Cloudflare Tunnel, broker containers, or Mailbox Scanner.

## Step 3 — Expose Over Existing Cloudflare Tunnel

In the **Cloudflare Zero Trust Dashboard -> Tunnels -> Your Existing Tunnel -> Public Hostname**, add a new hostname (do **not** alter existing routes like `s.0uth.com -> http://127.0.0.1:5001`):

- **Public Hostname:** `agent.yourdomain.com`
- **Service:** `http://127.0.0.1:4190`

## Step 4 — Connect From Your Web Control Panel

Set these environment variables on Vercel / `.env` (or enter them in `/admin -> Hosting -> Overview`):

```env
UBUNTU_HOST_AGENT_URL="https://agent.yourdomain.com"
UBUNTU_HOST_AGENT_TOKEN="<HOST_AGENT_TOKEN from /etc/ish-host-agent/agent.env>"
UBUNTU_HOST_AGENT_SECRET="<HOST_AGENT_SECRET from /etc/ish-host-agent/agent.env>"
```
