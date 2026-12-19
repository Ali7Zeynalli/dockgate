# Settings

> **Where:** sidebar **System > Settings** (General, Security, Notifications, Registry logins, Backup, Software update). *System* (the Docker and OS of the server in use) moved to **Server > Status > System info**
>
> Changes save as soon as you make them. Settings are for the whole DockGate, unless a row says otherwise.

---

## General

![General](images/settings-general.png)

| Row | Meaning |
|---|---|
| **Theme** | Light or dark |
| **Container list** | How **Resources > Containers** opens: table or cards |
| **Timezone** | Used for dates on every page, in notifications and for schedule times. *Auto (browser)* follows your computer |
| **Default shell** | The shell picked first in **Tools > Terminal** and the quick terminal (`/bin/sh`, `/bin/bash`...). You can still change it there |
| **Log timestamps** | Show the time column in container logs. Time filters work either way |
| **Start with Docker** | Start the DockGate container whenever Docker starts on this machine (restart policy `unless-stopped`). Off means you start it by hand after a reboot |

---

## Notifications

![Notifications](images/settings-notifications.png)

### Channels

| Channel | What to fill in |
|---|---|
| **Email (SMTP)** | SMTP host, port (587), username, password, *From* and *To* addresses. **Test Email** sends one |
| **Telegram Bot** | **Bot Token** and **Chat ID**. The page has a step-by-step guide: talk to `@BotFather`, make a bot, send it a message, open the URL shown to read your chat ID. **Test Message** sends one |
| **Webhook** | One URL for every alert: Slack, Discord, Microsoft Teams, ntfy (the topic URL, e.g. `https://ntfy.sh/my-dockgate`) or JSON for your own system. **Send test** sends one |

Passwords, tokens and the webhook URL are stored encrypted.

### Muted servers

Turn alerts off for one server, for example while you work on it. Its containers, deploys and metrics keep running; only its emails, Telegram and webhook alerts stop.

### Rules

Which events send an alert. Each rule has an on/off switch and a **quiet period** (how long before the same alert is sent again). Switches save at once.

| Group | Rules |
|---|---|
| Containers | stopped / crashed / out of memory, restarted, unhealthy, started, paused, unpaused |
| Docker | disk usage, build failed, newer image, image update failed, scheduled task failed |
| Servers | down, back, disk, memory, CPU |
| Compose | auto-heal restarted a container (or gave up), Auto Scaling changed a service or the server was full - see [Scaling & health](compose-scaling.md) |
| Swarm | service short of replicas, node down / back, update rolled back, quorum lost, autoscale changed a service |

Server limits (CPU %, memory %, disk %) are **shared** by every server. A server can have its own in **Server > Status > Alerts**; the rule then shows *This server*.

**See what was sent** opens **System > Activity > Notifications sent**. For alerts that keep coming when DockGate is offline, install the [Edge agent](servers.md#edge-agent).

---

## Software update

![Software update](images/settings-update.png)

Your DockGate version, the newest one, and **What's new** (the changelog of newer versions).

| Button | What it does |
|---|---|
| **Check for updates** | Asks GitHub for the newest release |
| **Update to vX Now** (or **Re-pull Latest Image** when up to date) | Pulls the image and recreates the DockGate container. The page reconnects by itself when it is back. Your data (`data/`) stays |
| **Manual Terminal Update** | The commands to update by hand (**Copy Commands**), and a link to the repository |

The self-update works for DockGate's own host only.

---

## System

The Docker engine and system DockGate is connected to (the server in use): Docker version, OS, kernel, architecture, CPUs and memory, storage and logging driver, cgroup version, Docker root folder, runtimes, plugins and registries.

---

## Security

| Row | Meaning |
|---|---|
| **Admin password** | Needed to sign in. **Change...** keeps you signed in here and signs out every other browser and device |
| **Sign out everywhere...** | Ends every DockGate session, this one too. Use it if you signed in on a machine you do not trust, or think a session was copied |

Forgot the password? See [Getting started > Forgot password](getting-started.md).

---

## Backup

DockGate's own data in one file, locked with a password. Use it to move DockGate to a new server, or to bring two DockGates together.

| In the file | Not in the file |
|---|---|
| Servers with their login keys and passwords | Your apps' data: Docker volumes and databases |
| Projects, their Git access and webhooks; the files of projects kept *In DockGate* | Project folders on your servers, for example `/opt/stacks` |
| SSH keys, registry logins, the master key | Login keys that lie outside DockGate's `data/` folder (the export names them) |
| Schedules, deploy recipes, uptime checks, scripts, settings | The copies DockGate makes before an import or a restore (they are backups themselves), and temporary files |
| Old copies in `data/backups`, with the PostgreSQL backups of this machine's containers | |
| Any other file you put into `data/` | |

So the file holds DockGate's whole `data/` folder. It is small because it is compressed and your apps are not in it: a DockGate with ten servers is often about 1 MB.

Back up volumes in **Resources > Volumes > Backup** and PostgreSQL in **Tools > Databases**.

### Export

1. **Settings > Backup > Export...**
2. Choose a password for the file (at least 10 characters). **Nobody can open the file without it**, so keep it in your password manager.
3. Enter your DockGate password. The file (`dockgate-backup-<date>.dgbackup`) is downloaded.
4. The window lists what is in the file: each part with its number of files and size, and what is not in it.

For a smaller file untick *With logs and measurements* or *With the old copies in data/backups*.

### Restore on a new DockGate

1. Install DockGate and open it. On the first screen click **Restore from a backup...**
2. Choose the file, enter its password, check what is in it, click **Restore**.
3. DockGate restarts. Sign in with the admin password of the old DockGate.

The new DockGate must be the same version or newer. Backups made by older versions still open. Project folders that were on the old machine itself (`/opt/stacks`) are not in the file: copy them yourself.

### Import: add a backup to a DockGate in use

**Settings > Backup > Import...** shows a list first. Nothing changes before you confirm.

| In the list | What happens |
|---|---|
| **New** | It is added. Untick it to leave it out; what belongs to a server you leave out stays out too |
| **Same** | It is here already. A server with the same address, port and user is the same server: its projects go to the one here |
| **New**, *its ID is another server here* | Both stay: the new one gets another ID, for example `web-2` |
| **Conflict** | A project or registry login with this name is here and differs. Yours stays, unless you choose *Take the backup's* |
| **Left out** | It ran on the other DockGate's own machine. Add that machine in **Servers**: DockGate then finds its projects |

Two projects can not stay side by side under one name: Docker Compose knows its containers by the project name. Your admin password, general settings, logs and measurements stay as they are. Old copies in the file (`data/backups`) are not brought in; they come back only with Restore. Swarm firewall rules and the shared honeypot list are not taken over.

After the import DockGate lists the **webhook addresses to change** on GitHub or GitLab: they still call the other DockGate. The secrets stay the same.

### What waits until you turn it on

After a restore or an import nothing starts by itself, because the other DockGate may still do the same work. The page shows what waits, with **Turn on** for each and **Turn all on**. Stop the old DockGate first, or turn the same things off there. Alerts are not held back: while both run, you get them from both.

### Going back

Before an import, and before *Restore* on a DockGate in use, DockGate makes a copy of what is here. It is on the same page under *Copies made before an import or a restore*: **Go back...** It opens with the password of the backup that came in then. If an import or a restore fails halfway, nothing is changed.

**Danger zone > Restore...** replaces everything in this DockGate. Folders it replaces are kept in `data/backups/replaced-<time>`; delete them when you no longer need them. Your own copies in `data/backups` stay: those of the backup are added to them.

## Errors and fixes

| You see | Why | What to do |
|---|---|---|
| Test email: `Invalid login` / `535` | Wrong SMTP user or password; Gmail needs an *app password* | Use the right password or an app password |
| Test email: `ECONNREFUSED` / timeout | Wrong host or port, or the provider blocks the port | Try port 587 or 465 |
| Telegram: `chat not found` | Wrong Chat ID, or you never wrote to the bot | Send the bot a message, then read the Chat ID again |
| Telegram: `Unauthorized` | Wrong bot token | Copy the token from `@BotFather` again |
| Webhook test fails | Wrong URL, or the service refuses it | Check the URL; Slack, Discord and Teams URLs are made in their own settings |
| `Wrong backup password` | The password of the file, not your DockGate password | Use the password chosen at the export. It can not be reset |
| `The backup file is damaged` | The file was cut or changed on its way | Copy it again, or export again |
| `This backup was made by DockGate ...` | The backup is from a newer version | Update this DockGate, then try again |
| `The proxy in front of DockGate refuses a file of this size` | nginx and others limit uploads | Raise the limit (nginx: `client_max_body_size`), or open DockGate without the proxy |
| `Could not check for updates` | No connection to GitHub | Check DockGate's internet access, then try again |
