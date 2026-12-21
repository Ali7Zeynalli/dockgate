# Servers > Servers, Updates, Users, SSH keys, Edge agent

> **Where:** sidebar **Servers**

---

## Servers

Every server DockGate manages. **Local** is the host DockGate runs on (through the Docker socket); other servers are reached over **SSH**. The one marked **In use** is the one the Docker pages show: switch it here or with **SERVERS ▾** in the top bar.

![Servers](images/servers.png)

The list shows each server's status, address, login, setup state, and CPU, memory and disk. Click a server to open its [Server pages](server-console.md) (Status, Security, System, Software, Automation).

### Add server

**Add server** walks through:

1. **Name and ID**: the ID is used in links and can not change later (letters, digits, `-` and `_`).
2. **Address**: host and SSH port.
3. **How DockGate logs in**: a user with a **private key** (paste it, or pick one from SSH keys) or a **password**. Both are stored encrypted. A key is safer.
4. **Test**: DockGate connects, reads the server's **host key** and shows its fingerprint, and checks Docker (*Docker 27.x, 5 containers*, or *Docker is not installed yet - Setup installs it after adding*).
5. **Server identity**: compare the fingerprint with the one your provider shows. DockGate keeps it and refuses to connect if it changes later (a sign of a different machine or an attack).

After adding, DockGate offers to **create a deploy user**: a non-root user with `sudo`, Docker access and an SSH key DockGate makes. DockGate then connects as that user. Nothing is locked down by this step; you can also do it later from **Server > Software > Setup**.

Edit, remove and Docker access of a server are in its console -> **Settings**. A server can have an **access password**: a second password on top of the DockGate login, asked before the server is changed or removed too.

**How the access password works.** It is asked once per DockGate session (this browser, this login):

- Switching to the server, opening its Server Console, or any page that works on it while it is the server in use (Containers, Compose, Proxies & SSL, Files ...) asks for it if this session has not typed it yet.
- It covers every way in: the pages, the Server Console APIs (`/api/servers/<id>/...`), live streams - terminals, logs, stats, events, builds - and **Servers > Users** (a server this session has not unlocked is listed there but not read or changed).
- After it is typed, this session can use the server for 12 hours. Signing out, another browser or login, and a DockGate restart ask again. One person unlocking it does not unlock it for anyone else.
- The health numbers on the dashboards (CPU, memory, disk, alerts) are shown without it.

---

## Updates

What every server can update, in one list, and the button that installs it. Servers that need a look come first.

![Updates](images/server-updates.png)

| Column | What it says |
|---|---|
| **State** | *Security updates*, *Updates*, *Up to date*, *Old package lists*, *Check failed* (with the reason), *Not checked yet* |
| **Updates** | How many packages have a new version. *held*: packages you told the system not to update. *of Docker*: Docker's own packages - updating them can restart Docker and the containers |
| **Security** | How many of them are security updates. *unknown*: the system does not say which are (Alpine, CentOS Stream) |
| **Reboot** | *Reboot needed*, with the reason: the packages that ask for it, or a newer kernel that is installed but not running yet |

- **Check all** asks every server now, **Check** asks one. A check runs `apt-get update` (or what `dnf`, `yum`, `apk` have for it) and reads what would be updated. **It installs nothing.**
- **Packages...** lists each package with its installed and its new version.
- **Check once a day** (on by default) sends one message for all servers when there is something new: first updates, a new security update, a reboot that became needed, a newer Ubuntu release, a check that fails. The same finding is not sent again the next day. Turn the message off in **Settings > Notifications** (*Server updates available*). A server that does not answer is reported by its own rule (*Server not reachable*).
- A newer release of Ubuntu is only named. DockGate does not upgrade a server from one release to the next.
- **Local** is the machine DockGate runs on. It is asked through a short-lived helper container; with `DG_HOST_ACCESS=off` it is not in the list.
- A server with an **access password** this session has not typed shows only that it is locked. **Unlock...** asks for the password right there (**Unlock N servers...** for several, one field each); then the server can be checked and updated like the others. It counts for this login, for 12 hours at most. The daily check covers locked servers too.

### Install updates

**Update...** in a server's row updates that server. For several, tick them and press **Update N servers...**.

![Update the chosen servers](images/server-update-form.png)

| Choice | What it does |
|---|---|
| **Security updates only** | Installs only packages with a security update. Not offered where the system does not say which these are |
| **Everything** | Installs all updates |
| **Also Docker's own packages** | Shown when there are some, and not ticked. Docker restarts, and the containers can stop for a moment |
| **Do not reboot** (the default) | The server is never restarted. If it needs a reboot, the list says so, with a **Reboot...** button |
| **Reboot after the update, if needed** | Restarts the server only when the system asks for it |
| **Reboot at a time, if needed** | The same, at the time you choose, by the server's clock. The list shows the plan; **Cancel** drops it. DockGate must be running then: a time missed by more than 30 minutes is not made up for |

Updated packages cannot be taken back with a button. On an important server make a snapshot at your provider first.

What happens then:

1. The servers are updated **one after another**. When one fails, **the ones after it are not touched**. **Stop after this server** ends the run early.
2. Before anything is installed, DockGate checks the free disk space and, on Debian and Ubuntu, that no earlier installation is half done. If something is wrong, nothing is changed and you see what to do.
3. Only installed packages get their new version (plus what that version needs). On Debian and Ubuntu no package is removed, and config files you changed stay as they are.
4. After it the server is checked again. If it was restarted, DockGate waits until it is back.
5. The containers that ran before must run again. One with a restart policy that stays away is an error; one without is only named, as Docker does not start it by itself.

The update runs on the server itself, so you can close the page, and a lost connection or a restart of DockGate does not break it. That also holds for **Local**, which always comes last: DockGate can be away for a moment, then it goes on. Local needs systemd.

When it is finished a **report** opens: for each server the packages with their old and new version, the error, whether a reboot is still needed, and the full **Log**. **History...** keeps the last 50. One message per run is sent, and one after a planned reboot (**Settings > Notifications**, *Server update finished or failed*).

| Error | What to do |
|---|---|
| *Only N MB free on ...* | Free some space on that disk, for `/boot` with `apt-get autoremove`. Nothing was changed |
| *An earlier installation did not finish* | Run `dpkg --configure -a` on the server, then update again. Nothing was changed |
| *The package manager ended with ...* or its own words | Open the **Log**: the last lines say which package and why |
| *The server no longer answers* | The update can still be running there. Its log is in `/var/lib/dockgate/updates/` on the server; **Check** the server when it answers again |
| *The server did not come back ...* | Look at it in your provider's console. DockGate does not restart it a second time |
| *These containers did not start again* | Open the container's **Logs**. The packages were updated |

---

## Users

The users that can log in on a server: choose the server above the table (the page remembers it); each user's **role**, whether it is **locked**, its SSH keys and **DockGate** for the user DockGate connects as. **Compare all servers** shows every server side by side instead: users as rows, servers as columns. A cell shows the **role** the user's rights match (Admin, Developer, Logs reader, SFTP only, or Custom), **locked**, how many SSH keys it has, and **DockGate** for the user DockGate connects as. **-** means there is no such user on that server. Change one user on its own server in **Server > Security > Users & keys**.

Readable servers come first. A server with an **access password** that this session has not typed shows **locked** and is neither read nor changed (**Open server** asks for the password); a server that cannot be reached shows **unreadable** with the reason. The others still work.

| Action | What it does |
|---|---|
| **Add a key...** | Paste a **public** key, choose the user - **the user DockGate connects as on each server**, or **this user** by name - and tick the servers. Each server answers on its own: *added*, *already there*, *skipped* (no such user: no user is created), *needs its access password* or *failed* with the reason |
| **Remove a key...** | Paste the key's **fingerprint** (`SHA256:...`) or the public key and **Find**: every server and user that has it is listed. Untick what should stay, **Remove**, confirm. Each place answers on its own: *removed*, *refused* or *failed* |
| **Refresh** | Reads every server again |

What is never removed, on any server: the key **DockGate connects with**, and the **last key that can log in while password login is off** (that would lock everyone out). Such places are listed but cannot be ticked. Every change is in the **Audit log** ([Logs & events](observe.md#audit-log)) for that server, like a change made in Users & keys, so account alerts do not report it as a change outside DockGate.

---

## SSH keys

Reusable key pairs for **Git deploys** (deploy keys or machine-user keys). The private key is stored encrypted and never leaves DockGate.

![SSH keys](images/sshkeys.png)

| Action | What it does |
|---|---|
| **+ Generate** | Makes a new key pair (ed25519 or RSA). Copy its **public key** to your Git host: a repository's *Deploy keys*, or a machine user for many repositories |
| **Import** | Paste an existing private key (OpenSSH format, no passphrase) |
| **Public key** | Shows the public key to copy again |
| **Delete...** | Removes the key. DockGate says which Git stacks still use it |

**Used by** lists the Git stacks that pull with each key. Use a key when you deploy from Git with an `git@host:owner/repo.git` URL ([Compose stacks](compose.md)).

---

## Edge agent

A small, **outbound-only** container on each server. It collects metrics and logs, watches Docker events and sends alerts through your notification channels. It needs no inbound port, works behind NAT, and keeps watching when DockGate is offline. While it runs, DockGate's own monitor for that server pauses, so you get no duplicate alerts.

![Edge agent](images/agent.png)

| Action | What it does |
|---|---|
| **Install on servers...** | Pick the servers. Already-installed servers start unchecked; ticking one reinstalls it |
| **Update all servers (N)** | When a newer agent is available. The new image is on the server before the old agent stops; if the new one does not start, the previous one is put back. Your containers keep running |
| **Channel override** | Per server: send that server's alerts to another Telegram chat, email or webhook. Empty fields use the global channel |
| **Remove** | Removes the agent from the server |
| **Restart** | Shown when the agent is **unhealthy**, with the reason. A fresh start mounts Docker's socket again |

It also keeps the **Scaling & health** rules of Compose stacks (replicas, auto-heal) while DockGate is offline. It has no port for this either: DockGate signs each rule and command with a key only it holds - see [How DockGate commands the agent, safely](agent-security.md).

**When Docker restarts under it.** If Docker is restarted while the agent keeps running (an upgrade with `live-restore`), the agent's mount of `/var/run/docker.sock` points to the old socket: `connect ECONNREFUSED /var/run/docker.sock`. The agent (1.4.1 and newer) then exits after 2 minutes, and Docker starts it again with the new socket. Older agents stay unhealthy until restarted.

Installs and updates run as **agent jobs** with a log; closing the window does not stop them. Without a notification channel the agent installs in *metrics-only* mode: set up a channel in **Settings > Notifications** first.

## Good to know

- **Local** needs no SSH: DockGate talks to the Docker socket mounted into its container.
- A server's host key is pinned on first connection. If you rebuild a server with the same address, re-trust its new key in **Server > Security > Access & SSH**.
- For servers with many containers, the Edge agent is lighter than reading everything over SSH.
- **DockGate keeps its SSH connections to a server open** and runs everything through them: Docker requests, commands, files. A connection nobody used for 10 minutes is closed; a server you edit or remove is cut off at once. You see a few `sshd` sessions of DockGate's user on the server while it is in use (at most 4 for Docker and 8 for commands, files, the live monitor, host logs, the service list and the Security pages) - not a new login for every click. What **changes** the server's SSH, firewall, users or services (Security and System changes, a service start / stop, a config write, Provision) opens a connection of its own on purpose: such a change can cut SSH, and it is checked with a fresh login before it is kept. Docker requests go straight to the server's Docker socket through that connection; when the server's `sshd` refuses it (`AllowTcpForwarding no`, as on Alpine or a hardened server) DockGate runs `docker system dial-stdio` on the same connection instead - a little slower, nothing to set up.

## Errors and fixes

| You see | Why | What to do |
|---|---|---|
| `Host and user are required` | Empty field | Fill them in |
| `Paste the private key` / `Private key required` | No key given | Paste the whole key, `-----BEGIN ... KEY-----` included |
| `SSH OK - Docker not detected` | Docker is not installed, or the user can not use it | Run **Server > Software > Setup**, or add the user to the `docker` group |
| `Could not reach the server` | Wrong address or port, or a firewall blocks SSH | Check the address and that SSH is open |
| `All configured authentication methods failed` | Wrong user, key or password | Check the login; the key's public part must be in `~/.ssh/authorized_keys` |
| `Host key mismatch - this server presented a different SSH host key than the one DockGate pinned. ...` | The server's host key changed | If you rebuilt or reinstalled the server, re-trust it in **Server > Security > Access & SSH**. Otherwise do not connect (possible man-in-the-middle) |
| `Current access password is incorrect - cannot change or remove this server` | The server has an access password | Enter the right one |
| `SSH key not found` | The key was deleted | Pick another key |
| Updates: *Old package lists ... sudo: a password is required* | DockGate's user may not run `apt-get update` without a password, so the numbers come from the lists the server has | Give that user `sudo` without a password (**Server > Software > Setup > Deploy user**), then **Check** |
| Updates: *Old package lists ... Failed to fetch* | A package repository did not answer | Check the server's internet access and DNS, or remove the repository that no longer exists |
| Updates: *Check failed* | The server did not answer, or its package manager ended with the error shown (for example *Unmet dependencies*) | Fix what the message names on the server, then **Check** |
| Users: a column shows **locked** | The server has an access password this session has not typed | **Open server**, type it, come back and **Refresh** |
| Users: a column shows **unreadable** | DockGate could not reach the server or read its users (the reason is under the table) | Check the server is up and DockGate's login works (**Test** in its Settings) |
| Users > Add a key: *skipped: no user ... on this server* | That user does not exist there | Create it on that server first (**Server > Security > Users & keys**), or pick other servers |
| Users > Remove a key: *refused: DockGate uses this key to connect* | Removing it would cut DockGate off | Give DockGate another key first (**Server > Security > Access & SSH**) |
| Users > Remove a key: *refused: Password login is off and this is the last key* | It is the last way in | Add another key or turn password login on first |
| Users > Remove a key: *refused: DockGate cannot change a user named ...* | The name is not a plain user name, so DockGate does not put it into commands | Remove the key on that server by hand |
| *No notification channel is set up yet, so the agent installs in metrics-only mode.* | No channel | Set up Telegram, email or a webhook first |
| The Edge agent's memory looks high (e.g. 26 %) | The percentage is of the agent's **own limit of 96 MB** (and 0.25 CPU), not of the server - about 25 MB. It can not use more than its limit | Nothing to do |
| Edge agent: **Moved to Swarm** | The agent container was moved to Swarm (docker run > Swarm, before DockGate kept its own containers out). DockGate can not find, update or command it that way | **Update** - DockGate removes that Swarm service and runs the agent as a container on the server again |
| *Container Unhealthy* `dockgate-agent`, logs `failed to connect: connect ECONNREFUSED /var/run/docker.sock` | Docker was restarted while the agent kept running; the agent's socket mount points to the old socket | **Restart** on the Edge agent page (or `docker restart dockgate-agent` on the server), then **Update all servers**: agent 1.4.1 restarts itself after 2 minutes |
| The same *Container Unhealthy* alert again and again | A container that stays unhealthy | DockGate (and the agent) tell at once, then after 1 h, 6 h and once a day while it stays unhealthy; the alert says which one it is (#2, #3...) |
| Many *High Error Spike* alerts from Caddy (`"level":"warn"`, `aborting with incomplete response`) | Agents older than 1.1.1 counted Caddy's warnings as errors. The line itself usually means a visitor closed the page before the answer ended | **Update all servers** on the Edge agent page |
