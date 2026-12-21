<p align="center"><img src="screenshots/social-preview.png" width="100%" alt="DockGate - one self-hosted panel for Docker and the servers it runs on"></p>

<p align="center">
  <strong>Self-hosted control panel for Docker, Compose, Docker Swarm and your servers.</strong><br>
  One container, one admin login, every host - local and over SSH.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/DockGate-v2.93.170-00d4aa?style=for-the-badge&logo=docker&logoColor=white" alt="DockGate">
  <img src="https://img.shields.io/badge/Node.js-22-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node">
  <img src="https://img.shields.io/badge/License-MIT-blue?style=for-the-badge" alt="License">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Changelog-v2.93.170-orange?style=for-the-badge" alt="Changelog"></a>
  <img src="https://img.shields.io/badge/RAM-≤256MB-success?style=for-the-badge" alt="RAM">
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> |
  <a href="#screenshots">Screenshots</a> |
  <a href="#features">Features</a> |
  <a href="#docker-swarm">Swarm</a> |
  <a href="#notifications">Notifications</a> |
  <a href="#security">Security</a> |
  <a href="guide/README.md">Docs</a> |
  <a href="CHANGELOG.md">Changelog</a> |
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <img src="screenshots/00-demo.gif" alt="DockGate: dashboard, containers, topology, networks, Compose projects, Swarm, the database client, Uptime, Proxies &amp; SSL, the Server sections (overview, Docker port isolation, live firewall, honeypot, cron, scripts) and monitoring" width="100%">
</p>

---

## What is DockGate?

One container that manages Docker, Compose, Docker Swarm and the servers they run on, locally and over SSH.

- **Docker** - containers, images, volumes, builds and networks, with logs, a terminal and file editing inside containers; each network compared with its compose files.
- **Compose** - projects created, deployed and updated on any server, from Git or a folder; replicas, auto-heal, Auto Scaling and updates without downtime, without Swarm.
- **Deploys** - your Makefile, npm scripts and shell scripts run as tasks; deploy recipes started by a Git push, with checks and roll back.
- **Docker Swarm** - a cluster set up in a few clicks, Compose projects moved to it and back as well protected as before, Auto Scaling, one firewall for every server.
- **Servers** - provisioned, secured (SSH, firewall, fail2ban, an SSH honeypot, a live view of the firewall) and monitored; cron, scripts, system settings and files.
- **Databases** - a PostgreSQL client for the databases in your containers, with no port opened.
- **Web** - uptime checks of your sites, and the proxies and certificates in front of them.
- **Alerts** - Telegram, email and webhooks, also from an Edge agent while DockGate is offline.
- **Light** - at most 256 MB RAM and 0.5 CPU; plain JavaScript, no build step, works offline.

> DockGate is **single-admin**: one password, full control, no user roles.

### Where things are

| Sidebar | What is in it |
|---|---|
| **Overview** | Dashboard, Monitoring (every server) |
| **Docker** | Resources (Containers, Images, Builds, Volumes, Networks, Cleanup), Deploy (Projects, App templates, Tasks), Swarm, Databases, Logs & events |
| **Web** | Uptime, Proxies & SSL |
| **Servers** | Servers, Updates, Users, SSH keys, Edge agent |
| **Server** - the one picked in the top bar | Status (overview, graphs, alerts, logs, system info, connection), Security (SSH, users, firewall, fail2ban, honeypot, live firewall), System (names, network, time, disks and swap, kernel, config files), Software (setup, services, Docker engine, auto updates), Automation (cron, timers, scripts, schedules) |
| **Tools** | Terminal, Files |
| **System** - DockGate itself | Settings, Activity (audit log, notifications sent), Help (this guide, inside DockGate) |

---

## Quick Start

```bash
mkdir dockgate && cd dockgate
curl -O https://raw.githubusercontent.com/Ali7Zeynalli/dockgate/main/docker-compose.yml
docker compose up -d
```

Open **http://localhost:7077** and set the admin password. From the internet, the first setup also asks for the token printed by `docker logs dockgate-control-panel`.

| | |
|---|---|
| **Update** | Settings > Software update > **Update now**, or `docker compose pull && docker compose up -d` |
| **Back up** | the `data/` folder (database, SSH keys, `.master.key`, compose projects); volumes from Resources > Volumes or Server > Automation > Schedules |

**From source:**

```bash
git clone https://github.com/Ali7Zeynalli/dockgate.git && cd dockgate
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```

<details>
<summary><strong>Container restart-loops on SELinux-confined Docker (openSUSE Leap 16 and similar)</strong></summary>

If the container keeps restarting with `SQLITE_CANTOPEN` or `connect EACCES /var/run/docker.sock`, the Docker daemon confines containers with SELinux. Check with `docker info --format '{{.SecurityOptions}}'`.

Either set `"selinux-enabled": false` in `/etc/docker/daemon.json` and restart Docker:

```bash
sudo sed -i 's/"selinux-enabled": *true/"selinux-enabled": false/' /etc/docker/daemon.json
sudo systemctl restart docker
```

or add this to the `dockgate` service in `docker-compose.yml`:

```yaml
    security_opt:
      - label:disable
```

Never add `:z` / `:Z` to the `/var/run/docker.sock` mount.
</details>

---

## Screenshots

Grouped as in the sidebar. Click a group to open it.

<details open>
<summary><strong>Overview</strong></summary>

<table>
<tr>
<td width="50%"><img src="screenshots/02-dashboard.png" alt="Dashboard"><br><sub><b>Dashboard</b> - every server, what needs attention</sub></td>
<td width="50%"><img src="screenshots/24-monitoring.png" alt="Monitoring"><br><sub><b>Monitoring</b> - every server, live and 48 h</sub></td>
</tr>
</table>

</details>

<details>
<summary><strong>Resources</strong></summary>

<table>
<tr>
<td width="50%"><img src="screenshots/03-containers.png" alt="Containers"><br><sub><b>Containers</b> - stacks, filters, Swarm tasks</sub></td>
<td width="50%"><img src="screenshots/41-container-page.png" alt="A container's page"><br><sub><b>A container's page</b> - logs, terminal, stats, files, updates</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/topology.png" alt="Topology"><br><sub><b>Topology</b> - by stack or by network</sub></td>
<td width="50%"><img src="screenshots/42-images.png" alt="Images"><br><sub><b>Images</b> - newer images, unused, pull</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/06-volumes.png" alt="Volumes"><br><sub><b>Volumes</b> - backup, restore, files</sub></td>
<td width="50%"><img src="screenshots/43-networks-map.png" alt="Networks > Map"><br><sub><b>Networks > Map</b> - every network with its containers</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/44-network-page.png" alt="A network's page"><br><sub><b>A network's page</b> - compared with the compose files, a fix next to each</sub></td>
<td width="50%"><img src="screenshots/45-network-create.png" alt="New network"><br><sub><b>New network</b> - subnet checked against Docker, the LAN and VPNs</sub></td>
</tr>
</table>

</details>

<details>
<summary><strong>Deploy</strong></summary>

<table>
<tr>
<td width="50%"><img src="screenshots/08-compose.png" alt="Projects (Compose)"><br><sub><b>Projects (Compose)</b> - history, Move to Swarm</sub></td>
<td width="50%"><img src="screenshots/37-project.png" alt="A project's page"><br><sub><b>A project's page</b> - Overview, Services, Files, Deploys, Automation, Settings</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/38-new-project.png" alt="New project"><br><sub><b>New project</b> - Git, a folder, already on the server, YAML, template</sub></td>
<td width="50%"><img src="screenshots/35-tasks.png" alt="Tasks"><br><sub><b>Tasks</b> - Makefile, npm, scripts, deploy recipes</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/09-templates.png" alt="App templates"><br><sub><b>App templates</b> - 500+ apps</sub></td>
<td width="50%"></td>
</tr>
</table>

</details>

<details>
<summary><strong>Docker Swarm</strong></summary>

<table>
<tr>
<td width="50%"><img src="screenshots/25-swarm-overview.png" alt="Overview"><br><sub><b>Overview</b> - servers, tasks, events</sub></td>
<td width="50%"><img src="screenshots/26-swarm-services.png" alt="Services"><br><sub><b>Services</b> - replicas, CPU, memory, ports</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/27-swarm-service.png" alt="Service page"><br><sub><b>Service page</b> - tasks, logs, terminal, files</sub></td>
<td width="50%"><img src="screenshots/28-swarm-stacks.png" alt="Stacks"><br><sub><b>Stacks</b> - from Compose, a file or a container</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/31-swarm-migrate.png" alt="Migrate"><br><sub><b>Migrate</b> - Compose projects and containers</sub></td>
<td width="50%"><img src="screenshots/29-swarm-nodes.png" alt="Nodes"><br><sub><b>Nodes</b> - role, state, CPU, memory</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/46-swarm-scaling.png" alt="Auto Scaling"><br><sub><b>Auto Scaling</b> - capacity, rules, history</sub></td>
<td width="50%"><img src="screenshots/47-swarm-firewall.png" alt="Firewall"><br><sub><b>Firewall</b> - published ports on every server</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/32-swarm-secrets.png" alt="Secrets & configs"><br><sub><b>Secrets & configs</b></sub></td>
<td width="50%"><img src="screenshots/33-swarm-networks.png" alt="Overlay networks"><br><sub><b>Overlay networks</b></sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/30-swarm-cluster-settings.png" alt="Cluster settings"><br><sub><b>Cluster settings</b> - tokens, autolock, backups</sub></td>
<td width="50%"></td>
</tr>
</table>

</details>

<details>
<summary><strong>Databases, Logs, Web</strong></summary>

<table>
<tr>
<td width="50%"><img src="screenshots/34-databases.png" alt="Databases"><br><sub><b>Databases</b> - Explorer, tabs, data edited like a spreadsheet</sub></td>
<td width="50%"><img src="screenshots/10-logs.png" alt="Logs"><br><sub><b>Logs</b> - one viewer everywhere, levels, live</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/48-uptime.png" alt="Uptime"><br><sub><b>Uptime</b> - sites, response time, certificates</sub></td>
<td width="50%"><img src="screenshots/39-proxies.png" alt="Proxies & SSL"><br><sub><b>Proxies & SSL</b> - which domain goes to which container</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/40-certificates.png" alt="Certificates"><br><sub><b>Certificates</b> - who renews each one, alerts before expiry</sub></td>
<td width="50%"></td>
</tr>
</table>

</details>

<details>
<summary><strong>Server (the one picked in the top bar)</strong></summary>

<table>
<tr>
<td width="50%"><img src="screenshots/50-server-overview.png" alt="Status > Overview"><br><sub><b>Status > Overview</b> - state and security recommendations</sub></td>
<td width="50%"><img src="screenshots/59-server-monitoring.png" alt="Status > Monitoring"><br><sub><b>Status > Monitoring</b> - host metrics, live and 48 h</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/58-server-access.png" alt="Security > Access & SSH"><br><sub><b>Security > Access & SSH</b> - every change tested with a new login</sub></td>
<td width="50%"><img src="screenshots/60-server-firewall.png" alt="Security > Firewall"><br><sub><b>Security > Firewall</b> - UFW rules, IP lists, Docker port isolation</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/51-server-isolation.png" alt="Docker port isolation"><br><sub><b>Docker port isolation</b> - every port checked before it is turned on</sub></td>
<td width="50%"><img src="screenshots/52-server-live-firewall.png" alt="Security > Live firewall"><br><sub><b>Security > Live firewall</b> - will this connection pass?</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/54-server-fail2ban.png" alt="Security > Fail2ban"><br><sub><b>Security > Fail2ban</b> - bans, unban, settings</sub></td>
<td width="50%"><img src="screenshots/53-server-honeypot.png" alt="Security > Honeypot"><br><sub><b>Security > Honeypot</b> - user names and passwords tried</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/57-server-services.png" alt="Software > Services"><br><sub><b>Software > Services</b> - start, stop, Docker engine settings</sub></td>
<td width="50%"><img src="screenshots/55-server-cron.png" alt="Automation > Cron"><br><sub><b>Automation > Cron</b> - crontabs, cron.d, timers, alerts</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/56-server-scripts.png" alt="Automation > Scripts"><br><sub><b>Automation > Scripts</b> - 18 templates, blocks or your own shell</sub></td>
<td width="50%"></td>
</tr>
</table>

</details>

<details>
<summary><strong>Servers, Tools, System</strong></summary>

<table>
<tr>
<td width="50%"><img src="screenshots/61-servers.png" alt="Servers"><br><sub><b>Servers</b> - every host over SSH</sub></td>
<td width="50%"><img src="screenshots/62-agent.png" alt="Edge agent"><br><sub><b>Edge agent</b> - alerts and healing while DockGate is away</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/63-files.png" alt="Files"><br><sub><b>Files</b> - SFTP with a safe editor</sub></td>
<td width="50%"><img src="screenshots/11-terminal.png" alt="Terminal"><br><sub><b>Terminal</b> - container and host</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/18-settings-notifications.png" alt="Notifications"><br><sub><b>Notifications</b> - channels and 36 rules</sub></td>
<td width="50%"><img src="screenshots/01-login.png" alt="Login"><br><sub><b>Login</b></sub></td>
</tr>
</table>

</details>


---

## Features

Grouped as in the sidebar. Every group links to its page in the [guide](guide/README.md).

### Overview

- **Dashboard** - every server's state, then the server in use: host metrics, counters, health, a port map, disk usage, the largest images, restarts, Smart Insights, recent activity and quick actions.
- **Needs attention on all servers** - containers in trouble, newer images and failed jobs from every server, each with **Open** to go there.
- **Monitoring** - CPU, memory, disk, network and containers of every server, live and for 48 hours.
- `Ctrl/Cmd+K` jumps to any page, container, network or server.

[Dashboard and Monitoring](guide/dashboard-and-monitoring.md)

### Resources

- **Containers** - table, cards or topology (by stack or by network), filters, bulk start / stop / restart, Swarm tasks in the list. **Run container** with ports, network, restart policy, CPUs and command.
- **A container's page** - stop, restart, pause, resources, recreate, commit, export; tabs for overview, logs, terminal, stats, processes, environment, ports, volumes, **files** (edit, upload, download), network, inspect, updates and history.
- **Image updates** - a daily check of every tag against its registry; a safe update with a health check, automatic roll back, version names and history.
- **Images** - pull, Docker Hub search, tags, layers and history, push to a registry, build from an image, save as `.tar`, remove the unused ones.
- **Builds** - from a Dockerfile, a Git URL or an inline Dockerfile, with a live log.
- **Volumes** - back up and restore (`.tar.gz`), clone, browse and edit the files inside.
- **Networks** - search, filters and a **Map** of every network with its containers. Create any driver: macvlan / ipvlan with the server's interface as parent, IPv6, MTU, bridge options, labels; the subnet is checked as you type against Docker networks, the LAN and VPN routes.
- **A network's page** - its containers with addresses, aliases and ports, **compared with the compose files** with a fix next to each difference; connect with aliases and a fixed address; **Change settings** (made again with every container put back, the old one restored if a step fails); **Can a container reach another?**; history.
- **Cleanup** - stopped containers, unused images, build cache, networks and volumes in one table.

[Containers](guide/containers.md) | [Images](guide/images.md) | [Builds](guide/builds.md) | [Volumes](guide/volumes.md) | [Networks](guide/networks.md) | [Cleanup](guide/prune.md)

### Deploy

- **Projects (Compose)** - discover, create and edit projects, locally or on a server over SSH: from Git, an uploaded folder, a project already on the server, a written compose file or a template.
- **A project's page** - overview, services, files, deploys (history with changes, redeploy), automation and settings; edit YAML, rebuild, terminal in the folder, move to Swarm.
- **Git** - pull, sync and deploy, force pull; **Git access** with a token or an SSH key for repositories DockGate did not clone; **Connect to Git** for a folder that was uploaded: compare, backup, undo, or the first push to an empty repository.
- **Automatic deploy**, one per project: on every push or when a schedule finds a new commit; a check that the site answers; back to the version before when it fails.
- **Scaling & health, without Swarm** - replicas with one click (your compose files stay as they are), auto-heal, keep running, Auto Scaling (Off / Suggest / Auto), roll out without downtime, proxies reloaded, drift shown.
- **App templates** - 500+ apps as a container, a Compose project or a Swarm stack; the community list, Portainer's official list or your own URL.
- **Tasks** - finds the `Makefile`, `justfile`, `Taskfile.yml`, `package.json` scripts, `*.sh`, Ansible playbooks and Kamal of a project folder and runs them with a live log: dry run, variables, run as root, cancel, history.
- **Env & secrets** per folder: every `.env` file, encrypted and masked in logs.
- **Deploy recipes** - Git pull, your tasks, `docker compose up`, a check of a URL or a container's health, and recovery steps when a step fails; several servers, a schedule, alerts. Started by **GitHub, GitLab, Bitbucket, Gitea or Forgejo** webhooks (signature and branch checked) or by CI with a token; the result is marked on the commit.

[Projects](guide/compose.md) | [Scaling & health](guide/compose-scaling.md) | [Connect to Git](guide/git-connect.md) | [Tasks](guide/tasks.md) | [Templates and registries](guide/templates-and-registries.md)

### Docker Swarm

- **Set up** on one server or several at once: checks, firewall ports, undo on failure; add servers later.
- **Nodes** - pause, drain, promote, demote, labels, remove, rebalance; each node has a page with its tasks, CPU and memory (live and 48 h), labels, events and history.
- **Services** - a full form, scale, update the image, **Update to newest**, roll back, restart, resume a paused update. Each service has a page with 16 tabs: overview, tasks, logs, terminal and files on any node, stats, environment, ports, volumes, networks, secrets, placement, updates, autoscale, events, inspect.
- **[Auto Scaling](guide/swarm-auto-scaling.md)** - adds or removes replicas when CPU or memory per replica stays high or low; suggests limits and reservations from the last 48 hours, shows the free capacity and spreads replicas over the servers.
- **Stacks and Migrate** - move Compose projects (whole or in part) and `docker run` containers to Swarm and back, with limits, start order, names and local-only ports kept; new stacks from a file or a template; take over stacks made elsewhere. A move that fails puts the project back.
- **[Protected as before](guide/swarm-stacks-and-migrate.md#protected-as-before)** - each service's protection is compared in Compose and on Swarm (user, read-only, no-new-privileges, seccomp, AppArmor, capabilities, mounts, ports); a weaker service stays in Compose unless you choose otherwise.
- **[Build & push](guide/swarm-stacks-and-migrate.md#build--push-services-built-from-source)** - services with `build:` are built, pushed to your registry and deployed from there; secrets and configs from files are versioned by content; privileged images run with only the capabilities they need; macvlan / ipvlan networks are made on every server.
- **[Firewall](guide/swarm-firewall.md)** - the published ports of every service on every server in one table; open or close a port on all servers at once.
- **Secrets, configs, overlay networks** - create, rotate, remove.
- **Cluster** - certificates and CA rotation, autolock and unlock-key rotation, heartbeat and Raft tuning, join tokens, nightly backups and restore, Recover cluster.

[Setup and nodes](guide/swarm-setup-and-nodes.md) | [Services](guide/swarm-services.md) | [Stacks and migrate](guide/swarm-stacks-and-migrate.md) | [Secrets and networks](guide/swarm-secrets-and-networks.md) | [Cluster](guide/swarm-cluster.md)

### Databases

- A client for PostgreSQL in containers (postgres, postgis, timescaledb, pgvector, supabase, bitnami...) on any server, through `docker exec psql`: no port is opened.
- **Explorer** (container, database, schema, tables, views, functions, columns, indexes, keys), tabs, right-click menus and a status bar.
- **Data** edited like a spreadsheet in one transaction, foreign-key links, who wrote a row, CSV import, bulk changes.
- **SQL workbench** - autocomplete, transactions across runs, EXPLAIN, saved queries.
- **Design** - columns, indexes, foreign keys, checks, triggers, new tables; Show SQL, a Test that is rolled back, save in one transaction.
- **Export** to SQL, CSV or Excel; **import** `.sql` and CSV; test data that fits the columns; users and grants, sessions, VACUUM, backups with restore.
- Read-only until you allow changes; every change is in the audit log.

[Databases](guide/tools.md#databases)

### Logs & events

- **Logs** - one container live, every container at once, a Swarm service, the server's own logs, and **Log Doctor** that points out errors. One viewer everywhere: levels, search, time range, live, download.
- **Events** - Docker events with filters, download as CSV.

[Logs, events, uptime](guide/observe.md)

### Web

- **Uptime** - HTTP, SSL, TCP and DNS checks from DockGate and from your other servers (down only when every place fails): uptime, response time, incidents, certificate days left. A check can be linked to a container, a project or a Swarm service, with its logs and Restart; paused during deploys; checks suggested from your proxies.
- **Proxies & SSL** - finds nginx, Caddy, Traefik, HAProxy and Apache in containers and on the host, and shows which domain goes to which container, with warnings. **Put a container on a domain** with a preview of the exact lines.
- **Certificates** - every certificate watched whoever renews it (certbot, Caddy, Traefik, Nginx Proxy Manager, acme-companion), alerts before expiry, **Why?, fix** for one that expired. **Let's Encrypt by DockGate**, also **wildcards through Cloudflare DNS**. All servers in one list.
- **Config editor** - every save is checked (`nginx -t`, `caddy validate`, `haproxy -c`, `configtest`), reloaded and tested on the sites; the old file goes back if anything fails; history.
- **Load balancing**, access-log **stats** and **Traefik live** routers.

[Uptime](guide/observe.md#uptime) | [Proxies & SSL](guide/proxies.md)

### Servers

- **Servers** - hosts over SSH (password, key, key with passphrase), each with an optional **access password** asked once per session.
- **Updates** - what every server can update in one list: packages, security updates, a needed reboot and why; checked once a day, with one message when there is something new. **Update** installs them on the servers you choose, one after another: security only or everything, a reboot only if you say so (now or at a time), and a report with every package, the log and the containers that came back.
- **SSH keys** - key pairs for **Git deploys**: generate (ed25519 or RSA) or import, copy the public key to GitHub or GitLab as a deploy key. The private key is encrypted and never shown.
- **Edge agent** - a small agent on each server with no network port: alerts while DockGate is offline, and the replicas, auto-heal and Auto Scaling rules, only when signed by your DockGate.

[Servers, SSH keys, Edge agent](guide/servers.md) | [Agent security](guide/agent-security.md)

### Server (the one picked in the top bar)

- **Status** - overview with security recommendations, monitoring, alert limits for this server, host logs, system info. **Connection**: test, add the user to the `docker` group, re-trust the host key after a rebuild, access password, alerts on or off.
- **Security > Access & SSH, Users & keys** - root and password login, SSH port, timeouts, users and their keys; every change is tested with a new login and undone if it fails.
- **Security > Firewall** - UFW (or firewalld), inbound and outbound rules, IP lists, **Docker port isolation** that shows for every port, before it is turned on, whether it stays open.
- **Security > Live firewall** - the rules the kernel really holds and where each comes from, **will this connection pass?**, rules left behind with a fix, connections dropped in the last hour.
- **Security > Fail2ban, Honeypot** - bans, unban, settings; an **SSH honeypot** on port 22 once SSH has moved: every address that connects is banned on every port, the user names and passwords tried are shown, bans can be shared with every server.
- **System** - hostname and hosts, network with automatic rollback, time sync, disks (fstab, swap file, swappiness), kernel and limits, config files edited with checks (`sshd -t`, `visudo`, `findmnt`).
- **Software** - **Setup** with 12 components (system update, base tools, time sync, UFW, SSH hardening, fail2ban, security updates, swap file, Docker and Compose, Docker log limits, deploy user, Docker group) and presets; services; Docker engine settings; auto updates.
- **Automation** - cron jobs (crontabs, cron.d, edit with diff, run now, failed / did not run alerts), systemd timers, **scripts** (18 templates, a block builder or your own shell, run once or scheduled), and **schedules** (prune, volume backup, database backup, and everything scheduled on a server in one list).

[Server console](guide/server-console.md)

### Tools

- **Terminal** - in a container or on the server; `` Ctrl+` `` opens a quick terminal from any page.
- **Files** - an SFTP file manager with two-pane transfers, preview, log tail, extract archives, permissions, Places and bookmarks, and a safe editor (checks, diff before save, earlier versions, sudo for root-owned files). `Ctrl+Shift+F` opens Quick Files over any page.

[Terminal and Files](guide/tools.md)

### System

- **Settings** - theme, timezone, default shell, start with Docker; admin password and sign out everywhere; notification channels, muted servers and the 36 rules; registry logins (test the login, browse repositories and tags); **backup**: export DockGate's own data to an encrypted file, restore it on a new DockGate, or import it into one in use; software update.
- **Activity** - the audit log (what, on which server, from where) and the notifications sent.
- **Help** - this guide, inside DockGate.

[Settings](guide/settings.md) | [Activity](guide/observe.md#audit-log)

---

## Notifications

Channels: **Telegram**, **SMTP email** and **webhook** (Slack, Discord, Teams, ntfy, JSON). There are 36 rules, each with an on / off switch and a cooldown:

| Group | Rules |
|---|---|
| Containers | stopped / crashed / OOM, restarted, unhealthy, started, paused, unpaused |
| Docker | disk usage, build failed, newer image, image updated, image update failed, scheduled task failed |
| Servers | down, back, disk, memory, CPU - shared or per-server limits; cron job failed, cron job did not run |
| Firewall | web traffic (80 / 443) blocked by the firewall, Docker port isolation rules left behind |
| Sites | site down, back up, slow (Uptime); certificate expires soon, certificate invalid |
| Deploy | deploy failed, deploy finished (Tasks recipes) |
| Compose | auto-heal restarted a container (or gave up), Auto Scaling changed a service or the server was full |
| Swarm | service short of replicas, node down / back, update rolled back, quorum lost, autoscale changed a service |

The optional **Edge agent** runs on each server, makes only outbound connections and sends alerts directly - behind NAT, and when DockGate is offline. It also keeps the [Scaling & health](guide/compose-scaling.md) rules there (replicas, auto-heal, Auto Scaling) while DockGate is away; it takes them only [signed by the DockGate that installed it](guide/agent-security.md).

---

## Security

- One admin password (scrypt), an HMAC-signed HttpOnly session cookie, a login rate limit, and a setup token for the first setup from the internet.
- Every API route and WebSocket needs a session; cross-origin changes are refused.
- SSH, registry and channel secrets, the Swarm unlock key and stack variables are encrypted at rest (AES-256-GCM).
- Every change is in the audit log with the server and source IP; SSH host keys are pinned.
- The Edge agent has **no network port**: DockGate signs every rule and command with an Ed25519 key only it holds (one per install), the agent checks signature, server, order and age, and does only a short list of actions within their limits - [details](guide/agent-security.md).
- **The Docker socket is root on the host:** keep port 7077 off the internet and use a VPN such as [NovusGate](https://github.com/Ali7Zeynalli/NovusGate) or an SSH tunnel.

**Limitations:** single admin; self-update only for DockGate's own host; provisioning needs root or passwordless sudo; Docker port isolation needs UFW; Swarm volumes stay on their server, and files changed inside a Swarm task are lost when the task is replaced.

---

## Configuration

| Env var | Default | |
|---|---|---|
| `PORT`, `BIND_HOST` | `7077`, `0.0.0.0` | where DockGate listens |
| `DATA_DIR` | `./data` | database, keys, Swarm backups |
| `DG_MASTER_KEY` | generated | AES key for secrets at rest |
| `DG_SESSION_SECRET` | generated | session cookie key |
| `COOKIE_SECURE` | `false` | `true` behind HTTPS |
| `TRUST_PROXY` | - | proxies allowed to set the client IP |
| `DG_SETUP_TOKEN` | printed in the log | first-run setup token |
| `ALLOWED_ORIGIN` | same origin | allow another panel origin |
| `FILES_ROOT` | `/host` | root of Tools > Files on Local |
| `DG_HOST_ACCESS` | on | `off` stops DockGate running commands on its own host (Proxies & SSL for proxies and certbot installed on the host) |

<details>
<summary><strong>Architecture and tech stack</strong></summary>

```
Browser (vanilla JS, xterm.js, Chart.js)
  ├─ REST  -> Express API  (/api/*, session + origin check)
  └─ WS    -> Socket.IO    (logs, stats, events, terminals, builds)
                 │
   Docker client of the server in use: local socket or dockerode over SSH
   SSH sessions (ssh2): remote Compose, docker stack, SFTP, forked host workers
   Monitors: events per server, health 1/min, Swarm 30 s, uptime, certificates,
             cron and firewall 5 min, honeypot bans 5 min -> Telegram / SMTP / webhook
   better-sqlite3 (WAL), AES-256-GCM secrets at rest
```

Node.js 22 (Alpine) with `docker-cli`, `docker-cli-compose`, `openssh-client`, `git`, Express 4, Socket.IO 4, dockerode 5, ssh2, better-sqlite3 11, nodemailer 10. Frontend libraries are bundled in `public/vendor/`.
</details>

<details>
<summary><strong>API</strong></summary>

Everything is under `/api`, in JSON, behind the session (except `/api/auth/{status,setup,login}`). Main groups: `auth`, `containers`, `images`, `volumes`, `networks`, `builds`, `cleanup`, `compose`, `swarm`, `tasks`, `hooks`, `templates`, `registries`, `databases`, `proxies`, `uptime`, `files`, `servers` (with each server's security, firewall, cron, scripts and system settings under `/api/servers/:id/...`), `ssh-keys`, `firewall-lists`, `fleet-bans`, `git-connect`, `schedules`, `monitoring`, `agent`, `system`, `help`, `meta`. The routes are in `server/routes/`. WebSocket events: `logs:subscribe`, `stats:subscribe`, `events:subscribe`, `terminal:start`, `hostterm:start`, `build:start`, `image:push`.
</details>

---

## Contributing

Bug reports, fixes and ideas are welcome - see [CONTRIBUTING.md](CONTRIBUTING.md) for how to run DockGate locally, test and open a pull request. Report security problems privately as described in [SECURITY.md](SECURITY.md). Please follow the [Code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) - free to use, modify, and distribute with attribution.

**Original Author: Ali Zeynalli** - this attribution must be preserved in all copies and derivative works.

<p align="center"><strong>DockGate</strong> - Docker &amp; servers, managed from one place.</p>
