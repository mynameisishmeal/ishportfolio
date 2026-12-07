# Ubuntu Hosting Platform --- Technical Handover & AI Build Specification

**Document purpose:** Give any AI assistant or developer enough verified
context to understand the current Ubuntu server, preserve existing
services, continue the VPN work, and design/build a web-based
multi-project hosting control panel.

**Last documented state:** 3 December 2026\
**Primary host user:** `ab`\
**Primary project workspace:** `/home/ab`

------------------------------------------------------------------------

# 1. Mission and intended outcome

The goal is to turn the Ubuntu home server into a self-hosted, web-based
hosting platform that can manage multiple projects from one control
panel.

The platform should eventually let an authorized administrator:

-   View server health and resource usage.
-   View, start, stop, restart, and inspect hosted projects.
-   Deploy and manage multiple applications without mixing their runtime
    environments.
-   Assign a project to a particular outbound VPN country/profile.
-   Create, authenticate, connect, inspect, and remove VPN profiles.
-   View project ports, domains, routes, logs, and deployment status.
-   Manage Cloudflare Tunnel routes for public access without requiring
    inbound router port forwarding.
-   See whether each project's outbound traffic is using the intended
    VPN exit.
-   Manage persistent startup dependencies so applications start only
    after their required VPN is ready.
-   Keep existing services stable while new projects are added.

This is a target architecture, not a claim that all these features
already exist. The current server has working infrastructure and
command-line VPN management; a full hosting control panel has not yet
been built.

## Critical operating rule

**Do not break or casually reconfigure existing services.**

The user explicitly wants the existing Kopi app, Nginx, SSH, Cloudflare
Tunnel, broker containers, and Mailbox Scanner preserved. Work
incrementally, inspect before changing, and explain the impact of any
destructive command. Do not reboot without explicit approval.

------------------------------------------------------------------------

# 2. Server environment

## Confirmed host details

  Item                             Known value
  -------------------------------- ------------------------------------------------------
  Operating system                 Ubuntu 26.04 LTS
  Architecture                     x86_64
  Kernel observed                  `7.0.0-44-generic`
  Docker                           `29.10.1`
  Main Linux account               `ab`
  Home directory                   `/home/ab`
  LAN address observed             `192.168.18.6`
  LAN interface                    `wlp2s0`
  LAN gateway                      `192.168.18.1`
  Docker bridge gateway observed   `172.17.0.1`
  SSH                              Port 22
  Nginx                            Port 80
  CGNAT                            User reports the internet connection is behind CGNAT

The LAN IP was previously observed as `192.168.18.5`; it later changed
to `192.168.18.6`. Do not hard-code it as permanent.

The user administers the machine remotely from Windows PowerShell using
SSH. The shell prompt has appeared as `ab@root`; use the actual host
account and paths shown in the live environment rather than assuming the
prompt text means the Linux username is `root`.

## Network and public access

The user uses Cloudflare Tunnel because the ISP connection is behind
CGNAT. The tunnel is managed as a host systemd service.

Known Cloudflare details:

-   Service: `cloudflared.service`
-   Executable: `/usr/bin/cloudflared`
-   Service uses a token file at `/etc/cloudflared/token`
-   Do not print, copy into documentation, or expose the token.
-   Existing hostname for Mailbox Scanner: `https://s.0uth.com`
-   Its configured local origin is `http://127.0.0.1:5001`

Cloudflare Tunnel should remain the public access path. Do not propose
opening router ports or exposing Docker daemon TCP access as a shortcut.

## Host services previously observed

The following host services were observed running in the project logs:

-   `ssh`
-   `nginx`
-   `cloudflared`
-   `kopi`

Previously observed process IDs are historical and must not be reused.
Always query current service state before making changes.

------------------------------------------------------------------------

# 3. Existing applications and services

## 3.1 Kopi --- existing Next.js application

  Item                  Value
  --------------------- -----------------------------------------------
  Project directory     `/home/ab/kopi`
  systemd service       `kopi.service`
  Application port      `3000`
  Bind host observed    `127.0.0.1`
  Node.js               `v26.13.1` via NVM
  npm                   `11.20.0`
  Next.js               `16.4.6`
  React                 `19.3.1`
  Project description   Headless Broker Engine & Connection Web Panel

The app is not the same thing as the separate Docker broker containers.

The project uses NVM. The service previously failed with
`status=203/EXEC` because `/usr/bin/npm` was not available. The service
was adjusted to use the NVM-installed Node executable. Do not assume
`/usr/bin/node` or `/usr/bin/npm` is the correct runtime.

The user's stated preference is for persistent systemd management rather
than running the app in `tmux`.

**Preservation rule:** Do not change Kopi's port, directory, service,
Node installation, or tunnel route while working on unrelated
applications.

## 3.2 Separate broker Docker containers

Separate Docker containers associated with the broker setup were
observed using host ports:

-   `8085` mapped to container port `8080`
-   `9085` mapped to container port `8081`

These are separate from the non-Docker Next.js Kopi service. The user
explicitly warned not to break these containers.

Container names and current state must be checked live; historical
container names are not guaranteed to remain unchanged.

## 3.3 Mailbox Scanner --- Next.js application

  Item                         Value
  ---------------------------- -----------------------------------------------
  Project directory            `/home/ab/mymailboxscanner`
  Docker image                 `mailbox-scanner:1.0`
  Application container        `mailbox-scanner`
  Container application port   `5000`
  Host published address       `127.0.0.1:5001`
  Public hostname              `https://s.0uth.com`
  VPN profile                  Italy
  VPN container                `expressvpn-italy`
  systemd service              `/etc/systemd/system/mailbox-scanner.service`

The Mailbox Scanner container shares the network namespace of the Italy
VPN container using Docker's container network mode. Its outbound
traffic therefore uses the Italy VPN network namespace when the tunnel
is connected.

The Mailbox Scanner service was configured to start after its VPN
container was available and connected. The Docker container restart
policy was `no`; systemd manages its lifecycle.

A request to `http://127.0.0.1:5001` returned HTTP 200 in prior testing.
This only proves the web endpoint responded; it does not prove that all
scanner background jobs or database operations are healthy.

### Known application/database issues

The following errors were observed and are separate from VPN
connectivity:

-   Malformed PostgreSQL array literal for UID lists.
-   Missing `last_scanned_uid` column.

Do not claim Mailbox Scanner is fully healthy solely because its HTTP
route returns 200. These application/database issues need their own
investigation.

**Preservation rule:** Keep Mailbox Scanner attached to Italy unless the
user explicitly asks to migrate it.

------------------------------------------------------------------------

# 4. ExpressVPN architecture and current profile manager

## 4.1 Why profiles are containerized

The user wants multiple projects to use different outbound countries
concurrently, for example:

-   Mailbox Scanner → Italy
-   Project B → USA
-   Project C → UK

A VPN profile is represented by its own ExpressVPN Docker container,
with its own configuration and data volumes. An application can share
the VPN container's network namespace using:

``` bash
--network container:expressvpn-PROFILE
```

For example:

``` bash
--network container:expressvpn-italy
```

This gives the application the VPN container's network namespace. It
does not create a separate network namespace for the application itself.

The VPN container uses Docker bridge networking, not host networking. It
has the required VPN permissions/device configured:

-   `--cap-add NET_ADMIN`
-   `--cap-add SYS_PTRACE`
-   `--device /dev/net/tun:/dev/net/tun`

The setup uses a local image rather than downloading a new image for
each profile.

## 4.2 ExpressVPN image and CLI

  Item                          Value
  ----------------------------- -----------------------------------------
  Local image                   `expressvpn-italy:14.3.1`
  ExpressVPN version observed   `14.3.1+15429`
  CLI in container              `/opt/expressvpn/bin/expressvpnctl`
  Daemon                        `/opt/expressvpn/bin/expressvpn-daemon`
  Entrypoint script             `/usr/local/sbin/vpn-entrypoint`

The entrypoint script was:

``` bash
#!/bin/bash
set -e
exec /opt/expressvpn/bin/expressvpn-daemon run
```

Each profile uses its own volumes following this naming convention:

``` text
expressvpn-PROFILE-config
expressvpn-PROFILE-data
```

Mounted inside its container at:

``` text
/opt/expressvpn/etc
/opt/expressvpn/var
```

Do not share the same profile volumes between different VPN containers.

## 4.3 Italy profile --- confirmed working

  Item                             Value
  -------------------------------- ---------------------------
  Container                        `expressvpn-italy`
  Image                            `expressvpn-italy:14.3.1`
  Connected region last verified   `italy-milan`
  Protocol last verified           `LightwayUdp`
  Network Lock                     Enabled when connected
  Split Tunnel                     Disabled
  VPN IP previously observed       `45.91.20.160`

The IP can change after reconnecting. Treat it as historical, not a
permanent address.

Italy is the critical profile because Mailbox Scanner uses its network
namespace. Do not log it out, delete it, recreate its volumes, or change
its routing casually.

## 4.4 USA profile --- historical state

  Item                                   Value
  -------------------------------------- ---------------------------
  Container                              `expressvpn-usa`
  Image                                  `expressvpn-italy:14.3.1`
  Connected region previously verified   `usa-new-york`
  Protocol previously verified           `LightwayUdp`
  Network Lock                           Enabled when connected
  Split Tunnel                           Disabled
  VPN IP previously observed             `63.135.161.109`

USA was successfully authenticated and connected using the user's
existing ExpressVPN activation code. The user later explicitly logged
out:

``` bash
docker exec expressvpn-usa /opt/expressvpn/bin/expressvpnctl logout
```

The subsequent status check returned:

``` text
Not logged in.

Network Lock: enabled when connected
Split Tunnel: disabled
```

The user wants the USA profile removed to release its ExpressVPN
device/session slot.

**Removal status:** The user was given commands to remove the USA
container and its volumes, but no output confirming successful deletion
has been recorded. Check live Docker state before assuming it is gone.

## 4.5 UK profile --- historical state

The user created a UK profile with:

``` bash
vpn create uk uk-london
```

Docker returned a container ID and the manager reported:

``` text
Created profile: uk
Selected region: uk-london
```

The user started:

``` bash
vpn login uk
```

but cancelled at the hidden activation-code prompt using Ctrl+C. There
is no evidence that UK was authenticated or connected.

**Removal status:** The user wants UK removed. The user was given
removal commands, but no output confirming successful deletion has been
recorded. Check live Docker state before assuming it is gone.

## 4.6 Current profile inventory must be rechecked

At the last explicit inventory check before the proposed deletion:

-   `expressvpn-usa` existed and was running.
-   `expressvpn-uk` existed and was running.
-   No application containers were found using either profile's network
    namespace.
-   These volumes existed:
    -   `expressvpn-usa-config`
    -   `expressvpn-usa-data`
    -   `expressvpn-uk-config`
    -   `expressvpn-uk-data`

The user was then given:

``` bash
docker rm -f expressvpn-usa expressvpn-uk

docker volume rm \
  expressvpn-usa-config \
  expressvpn-usa-data \
  expressvpn-uk-config \
  expressvpn-uk-data
```

No confirmation output was provided. Therefore, the correct current
status is **deletion requested, completion unverified**.

## 4.7 VPN manager CLI

The manager script is located at:

``` text
/usr/local/bin/vpn
```

It is intended to be executable and was syntax-checked with:

``` bash
sudo bash -n /usr/local/bin/vpn
```

The manager help output was successfully verified:

``` text
VPN Manager

vpn create PROFILE REGION
vpn login PROFILE
vpn status PROFILE
vpn regions PROFILE
vpn connect PROFILE REGION
vpn ip PROFILE
```

### Supported commands

``` bash
vpn help
vpn create PROFILE REGION
vpn login PROFILE
vpn status PROFILE
vpn regions PROFILE
vpn connect PROFILE REGION
vpn ip PROFILE
```

### Examples

``` bash
vpn status italy
vpn ip italy
vpn regions italy
vpn connect italy italy-milan
```

Create a new profile:

``` bash
vpn create uk uk-london
vpn login uk
vpn connect uk uk-london
vpn status uk
vpn ip uk
```

The UK example is illustrative. The user most recently requested removal
of USA and UK, so do not recreate either without asking.

### Important implementation caveats

The manager was upgraded from a hard-coded Italy/USA manager to a
dynamic profile manager. The script's `create` logic, as last reviewed,
validates the region by querying the existing Italy container. This
means profile creation depends on Italy being running and available.

The manager creates VPN containers and provides commands to log
in/connect. It does **not** yet:

-   Create an application container for a project.
-   Create or configure a project-specific systemd service.
-   Automatically attach a project to its VPN profile.
-   Guarantee that the VPN is connected at every application startup.
-   Implement or prove a complete host-level or container-level kill
    switch for every failure scenario.
-   Provide a web interface or authentication/authorization layer.

Do not describe the CLI as a complete hosting platform.

------------------------------------------------------------------------

# 5. Important security and reliability requirements

These are requirements for the future platform.

## 5.1 VPN isolation

-   Each VPN profile must have separate container state and separate
    volumes.
-   Each application must be explicitly assigned to a VPN profile or to
    a documented direct-egress mode.
-   Applications that require VPN egress must not silently fall back to
    the normal host internet connection.
-   VPN disconnects, daemon failures, container restarts, DNS leaks, and
    IPv6 leaks must be tested.
-   A profile being `running` is not proof that its tunnel is connected.
-   Do not start a VPN-dependent application until its profile is
    authenticated and connected.
-   Verify the outbound IP from inside the application container, not
    only from the VPN container.
-   A VPN namespace is shared by all containers attached to it; this is
    a deliberate routing choice and must be visible in the UI.

Network Lock was observed enabled when connected inside the ExpressVPN
containers. Do not assume that this alone proves every
kill-switch/fail-closed property for attached application containers.
Test the actual failure modes.

## 5.2 Credentials and secrets

Never include these in source code, logs, screenshots, or generated
documentation:

-   ExpressVPN activation codes
-   Cloudflare Tunnel token
-   Database passwords
-   API keys
-   Session secrets
-   SSH private keys

The activation code should be entered through a hidden terminal prompt
or a secure secret-handling mechanism. Do not ask the user to paste
secrets into chat.

The web control panel must never display stored secrets in plaintext
after initial entry. Prefer a dedicated secret store or root-readable
files with strict permissions. Do not store secrets in browser local
storage.

## 5.3 Control-plane security

The future web dashboard is a privileged control plane because it can
control Docker, systemd, networking, and public routes.

Minimum requirements:

-   Strong authentication.
-   Authorization checks for every administrative action.
-   CSRF protection for browser-originated state-changing requests.
-   Secure session cookies.
-   Rate limiting on login and sensitive operations.
-   Audit log of who performed each action and when.
-   No arbitrary shell command endpoint.
-   No direct Docker socket access from the browser.
-   Never expose the Docker API on a public TCP port.
-   Backend actions must use a narrow allowlisted command/API layer.
-   Validate project names, profile names, ports, domains, and all user
    inputs.
-   Log command outcomes without logging secrets.
-   Prefer least-privilege service accounts and narrowly scoped
    privileged helpers.

------------------------------------------------------------------------

# 6. Proposed web-based hosting platform

This section is a design target for an AI assistant/developer to
implement. It is not yet deployed.

## 6.1 Suggested architecture

``` text
Administrator's browser
        |
        | HTTPS
        v
Cloudflare Tunnel
        |
        v
Web Control Panel (UI + authenticated API)
        |
        v
Host-side management service
        |
        +---- Project manager
        |       +---- Kopi (existing; preserve)
        |       +---- Mailbox Scanner (existing; preserve)
        |       +---- New projects
        |
        +---- VPN profile manager
        |       +---- expressvpn-italy
        |       +---- future expressvpn-PROFILE containers
        |
        +---- Domain / Cloudflare route manager
        |
        +---- Monitoring and audit log
        |
        +---- systemd / Docker adapters
```

The browser should communicate only with the authenticated control-panel
API. It must not call Docker or systemd directly.

The host-side management service should be the only component allowed to
perform approved host operations. It should expose a small set of typed
actions rather than arbitrary command execution.

## 6.2 Recommended logical modules

1.  **Dashboard**
    -   Host online/offline state.
    -   CPU, RAM, disk, and uptime.
    -   Docker daemon state.
    -   Systemd service state.
    -   VPN profile connection state.
    -   Project health and last deployment.
2.  **Projects**
    -   Project name and unique ID.
    -   Runtime type: Docker or host/systemd.
    -   Source directory or image.
    -   Build/start configuration.
    -   Internal port and bind address.
    -   Public hostname/domain.
    -   Assigned VPN profile or direct egress.
    -   Environment variable/secret references.
    -   Service status and logs.
    -   Start, stop, restart, deploy, and rollback actions.
3.  **VPN Profiles**
    -   List profiles.
    -   Create a profile.
    -   Start/stop its container.
    -   Enter activation credentials securely.
    -   Connect to an exact region.
    -   Show status and current exit IP.
    -   Show projects assigned to the profile.
    -   Refuse deletion while dependent projects exist unless the user
        explicitly migrates or stops them.
    -   Delete the container and its dedicated volumes only after
        dependency checks and confirmation.
4.  **Domains and routing**
    -   Map a hostname to a local application origin.
    -   Display Cloudflare Tunnel route status.
    -   Validate local origin health before publishing.
    -   Avoid modifying the existing tunnel configuration without a
        preview and explicit approval.
    -   Keep secrets/token handling outside the UI.
5.  **Logs and diagnostics**
    -   Application logs.
    -   Container logs.
    -   systemd journal excerpts.
    -   VPN status and diagnostic results.
    -   Deployment history.
    -   Audit events.
6.  **Settings**
    -   Host metadata.
    -   Allowed deployment roots.
    -   Port allocation policy.
    -   Default runtime.
    -   Backup/restore policy.
    -   Authentication and user management.

## 6.3 Project deployment model

The platform must support at least two runtime types because the server
already uses both:

### Docker projects

A project may run in its own application container. If it requires a VPN
profile, it can share that VPN container's network namespace:

``` bash
--network container:expressvpn-italy
```

The platform must coordinate the application's port exposure carefully.
Containers sharing a network namespace cannot independently publish
ports in the normal way; port publishing is configured on the
network-namespace owner. The deployment design must account for this
rather than blindly adding `-p` to the application container.

A reverse proxy or a separate routing layer may be needed to route HTTP
traffic to applications in shared namespaces. Design this explicitly.

### Host/systemd projects

Some applications may run directly on Ubuntu using Node.js/NVM and
systemd, as Kopi does. The platform must support this runtime without
forcing existing host applications into Docker.

A host process does not automatically use a Docker VPN container's
network namespace. If a host/systemd project requires a VPN, the
platform must implement and verify a suitable network-isolation design.
Do not claim that assigning a VPN profile in the database automatically
routes a host process through it.

## 6.4 Port and domain allocation

The platform should maintain a registry of:

-   Project ID
-   Internal listen port
-   Host bind address
-   Public hostname
-   Runtime type
-   Reverse-proxy/tunnel target
-   VPN profile
-   Current status

Avoid port collisions. Prefer binding internal services to loopback or
private Docker networks unless public exposure is explicitly required.

Existing known ports must be treated as reserved until verified
otherwise:

  Service                             Port
  --------------------------------- ------
  SSH                                   22
  Nginx                                 80
  Kopi                                3000
  Mailbox Scanner host origin         5001
  Broker container published port     8085
  Broker container published port     9085

The Mailbox Scanner container itself listens on port 5000; host port
5001 is mapped to it.

A proposed port such as 3101 was discussed for a future Next.js app, but
it was a proposal, not a confirmed deployment.

------------------------------------------------------------------------

# 7. Suggested data model for the control panel

A relational database such as PostgreSQL is suitable for storing
platform metadata. Do not store raw secrets in ordinary project rows.

Potential entities:

## `projects`

-   `id`
-   `name`
-   `slug`
-   `runtime_type` (`docker` or `systemd`)
-   `source_path`
-   `image`
-   `start_command` or approved deployment specification
-   `internal_port`
-   `bind_address`
-   `public_hostname`
-   `vpn_profile_id` (nullable)
-   `status`
-   `created_at`
-   `updated_at`

## `vpn_profiles`

-   `id`
-   `name`
-   `container_name`
-   `image`
-   `region`
-   `status`
-   `last_known_exit_ip`
-   `last_connected_at`
-   `created_at`
-   `updated_at`

Do not treat `last_known_exit_ip` as guaranteed current. Refresh it by
querying the actual profile.

## `deployments`

-   `id`
-   `project_id`
-   `version` or source revision
-   `status`
-   `started_at`
-   `finished_at`
-   `log_reference`
-   `triggered_by`

## `domains`

-   `id`
-   `project_id`
-   `hostname`
-   `origin`
-   `route_status`
-   `created_at`

## `audit_events`

-   `id`
-   `actor`
-   `action`
-   `target_type`
-   `target_id`
-   `result`
-   `timestamp`
-   `safe_metadata`

Do not store activation codes, Cloudflare tokens, passwords, or private
keys in audit metadata.

------------------------------------------------------------------------

# 8. Management API design

The API should expose typed operations. Example route concepts:

``` text
GET    /api/health
GET    /api/projects
POST   /api/projects
GET    /api/projects/:id
POST   /api/projects/:id/start
POST   /api/projects/:id/stop
POST   /api/projects/:id/restart
GET    /api/projects/:id/logs

GET    /api/vpn/profiles
POST   /api/vpn/profiles
GET    /api/vpn/profiles/:id
POST   /api/vpn/profiles/:id/login
POST   /api/vpn/profiles/:id/connect
POST   /api/vpn/profiles/:id/logout
DELETE /api/vpn/profiles/:id

GET    /api/domains
POST   /api/domains
DELETE /api/domains/:id

GET    /api/audit
```

These are proposed API routes, not existing endpoints.

For every mutation:

1.  Authenticate and authorize the actor.
2.  Validate the request against a strict schema.
3.  Check dependencies and current host state.
4.  Produce a clear action preview for dangerous operations.
5.  Require explicit confirmation for destructive operations.
6.  Execute only an allowlisted operation.
7.  Record success/failure in the audit log.
8.  Return a structured result without leaking secrets.

Never implement an endpoint like `/api/exec?cmd=...` or accept arbitrary
shell strings from the UI.

------------------------------------------------------------------------

# 9. Deployment and lifecycle orchestration

The platform should use adapters for Docker and systemd rather than
embedding shell commands throughout UI/API code.

## Required lifecycle behavior

-   Project creation should validate the name, runtime, ports, source
    path, and VPN dependency.
-   Deployment should build or prepare the application, validate
    configuration, and only then activate it.
-   Restart should preserve persistent project data.
-   Delete should show exactly which containers, volumes, directories,
    routes, and secrets will be removed.
-   VPN profile deletion must be blocked while projects still depend on
    that profile.
-   Startup order should be dependency-aware.
-   A VPN-dependent project must wait for a connected tunnel, not merely
    a running container.
-   A failed VPN health check should prevent the dependent project from
    starting or keep it stopped.
-   Recovery behavior must not silently route traffic outside the VPN.

Use systemd dependencies and health-check logic deliberately. `After=`
alone only establishes ordering; it does not prove that an ExpressVPN
tunnel is connected. A readiness check is required.

------------------------------------------------------------------------

# 10. Monitoring and health checks

The dashboard should distinguish:

-   Docker container running vs application healthy.
-   VPN container running vs VPN connected.
-   VPN connected vs application traffic actually exiting through the
    expected country.
-   HTTP endpoint responding vs background jobs functioning.
-   systemd service active vs application fully ready.

Useful checks during development:

``` bash
systemctl status kopi
systemctl status cloudflared
systemctl status mailbox-scanner
docker ps
docker inspect expressvpn-italy
vpn status italy
vpn ip italy
curl -I http://127.0.0.1:5001
```

These are diagnostic examples. Check service/container existence before
running commands against a profile that may have been deleted.

The platform should provide periodic health checks, but avoid aggressive
polling that overloads the server or ExpressVPN daemon.

------------------------------------------------------------------------

# 11. Current known issues and open questions

1.  **USA and UK profile deletion is unverified.** The user requested
    deletion. USA was logged out. UK login was cancelled. The deletion
    command was provided, but its output has not been received.
2.  **Italy must remain intact.** It is used by Mailbox Scanner.
3.  **Mailbox Scanner has database/schema errors.** UID array parsing
    and missing `last_scanned_uid` column need separate fixes.
4.  **VPN fail-closed behavior needs formal testing.** Network Lock is
    enabled when connected, but all app-level failure scenarios have not
    been proven.
5.  **Dynamic VPN manager is CLI-only.** It does not yet deploy projects
    or create project systemd services.
6.  **VPN profile creation depends on the Italy container for region
    validation** in the reviewed implementation. Improve this dependency
    later without risking Italy.
7.  **Cloudflare route automation is not implemented.** Existing tunnel
    must be preserved.
8.  **A full web control panel does not yet exist.**
9.  **A non-Docker Next.js project requiring Italian egress was
    discussed.** It was intended to be hosted separately from Kopi, with
    a proposed port 3101. Its final deployment status is not confirmed.
10. **ExpressVPN simultaneous-device limits were not conclusively
    documented.** Do not promise a specific number of concurrent
    sessions. The user wants logout before profile removal to release
    device/session usage.

------------------------------------------------------------------------

# 12. Roadmap for any AI assistant continuing this work

Follow this order. Do not skip directly to building a dashboard that
controls the host.

## Phase 1 --- Establish actual current state

1.  Inspect `/usr/local/bin/vpn` and verify syntax.
2.  List current Docker containers and volumes.
3.  Check whether `expressvpn-italy`, `expressvpn-usa`, and
    `expressvpn-uk` exist.
4.  Verify Italy status and its current exit IP.
5.  Verify Mailbox Scanner still uses the Italy network namespace.
6.  Check existing systemd services and Cloudflare Tunnel status.
7.  Record the result as a dated state snapshot.

Do not assume the historical state in this document is still current.

## Phase 2 --- Stabilize the command-line layer

1.  Test `vpn help`.
2.  Test read-only commands for Italy.
3.  Confirm safe profile creation/login/connect flow with a profile the
    user explicitly chooses.
4.  Improve region validation so it does not require the Italy profile
    to be running.
5.  Add explicit profile listing and safe dependency checks.
6.  Add a safe logout and delete workflow.
7.  Ensure delete refuses to remove profiles that have dependent
    applications.
8.  Test VPN disconnect and restart behavior.

Do not recreate USA or UK unless the user requests it.

## Phase 3 --- Define a safe project specification

For each project, record:

-   Project name and owner
-   Runtime: Docker or host/systemd
-   Source path or image
-   Build and start commands
-   Internal port and bind address
-   Domain/hostname
-   VPN profile or direct egress
-   Persistent data paths/volumes
-   Environment variables and secret references
-   Health check
-   Startup dependencies
-   Backup and rollback strategy

Do not invent missing deployment details.

## Phase 4 --- Build the host management service

Implement a small, authenticated host-side service with:

-   A strict typed API
-   Docker adapter
-   systemd adapter
-   VPN manager adapter
-   Cloudflare/domain adapter (only after safe route-management design)
-   Audit logging
-   Authorization
-   Input validation
-   Secret handling
-   Dependency checks

Do not expose the Docker socket or unrestricted shell execution to the
web app.

## Phase 5 --- Build the web dashboard

Build UI views for:

-   Overview
-   Projects
-   Deployments
-   VPN profiles
-   Domains/routes
-   Logs
-   Settings
-   Audit history

Show dangerous actions with a preview and explicit confirmation. Show
actual state from the backend, not hard-coded mock data.

## Phase 6 --- Test and harden

Test:

-   Server reboot and service recovery (only with user approval).
-   Docker daemon restart.
-   VPN container restart.
-   VPN disconnect during active application traffic.
-   DNS and IPv6 leak scenarios.
-   Application startup when VPN is unavailable.
-   Port collision.
-   Domain misconfiguration.
-   Unauthorized API calls.
-   Failed deployments and rollback.
-   Profile deletion with dependent projects.
-   Cloudflare Tunnel interruption and recovery.

A project that requires a VPN must fail closed: no normal-internet
fallback.

## Phase 7 --- Migrate gradually

Start with a new test project, not Kopi or Mailbox Scanner. Once the new
project lifecycle is proven, consider importing existing services into
the dashboard as read-only records first. Only later should the panel be
allowed to control them.

------------------------------------------------------------------------

# 13. Working protocol for future AI assistants

Any AI assistant continuing this project must follow these rules:

1.  **Read this document first** and use it as historical context, not
    as proof of current live state.
2.  Inspect the live server before making assumptions about containers,
    volumes, ports, services, or IP addresses.
3.  Preserve Kopi, Nginx, SSH, Cloudflare Tunnel, broker containers, and
    Mailbox Scanner unless the user explicitly authorizes a change.
4.  Keep Mailbox Scanner on Italy unless explicitly instructed
    otherwise.
5.  Never log out, disconnect, delete, or recreate Italy as a casual
    diagnostic step.
6.  Do not reboot without explicit user approval.
7.  Work one step at a time. Give one clear command or one coherent
    small operation, identify that it runs on the Ubuntu host or inside
    a container, and wait for the output.
8.  Explain destructive effects before asking the user to run a
    destructive command.
9.  Do not claim a command succeeded until its output confirms success.
10. Do not invent file contents, container names, paths, hostnames, IP
    addresses, ports, or service states.
11. Do not use mock data as if it were production state.
12. Do not ask the user to paste passwords, activation codes, tokens, or
    private keys into chat.
13. Prefer persistent systemd/Docker-managed services over `tmux`
    sessions.
14. Keep application runtime and VPN egress assignment explicit.
15. Verify outbound IP from inside the actual application environment.
16. Do not expose Docker's control socket or arbitrary shell execution
    to a web interface.
17. Ask before making changes that affect existing public routes, host
    firewall/routing, or production services.
18. Maintain a dated change log and update this document whenever
    architecture or deployment state changes.

## Preferred interaction style

The user prefers:

-   Concise, direct explanations.
-   One step at a time.
-   Complete copy/paste-ready commands.
-   Clear labels such as **Run on Ubuntu host** and **Run inside
    container**.
-   No repeated checks once a fact has been verified.
-   No reboot without explicit approval.
-   No unnecessary changes to working infrastructure.

------------------------------------------------------------------------

# 14. First tasks for the next AI session

The next assistant should begin with a live-state verification, not by
writing the dashboard immediately.

Suggested first checks, run individually and review the output:

``` bash
vpn help
```

``` bash
vpn status italy
```

``` bash
docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}'
```

``` bash
docker volume ls
```

``` bash
systemctl --no-pager --full status kopi cloudflared mailbox-scanner
```

If a service name is not found, report that fact rather than assuming it
was removed.

After the live state is established, produce a short state report and
ask which phase the user wants to execute next.

------------------------------------------------------------------------

# 15. Final architectural principle

The end product should be a **multi-project hosting control plane**, not
merely a VPN dashboard.

Its central responsibility is to coordinate application lifecycle,
network egress, public routing, persistence, monitoring, and security
while preserving the server's existing workloads.

The most important invariant is:

> Every project must have an explicit runtime, explicit network-egress
> policy, explicit public-routing configuration, and verified
> startup/health dependencies. A VPN-dependent project must never
> silently fall back to the host's ordinary internet connection.

Build incrementally, prove each layer, and preserve the working server
throughout.
