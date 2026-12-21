# Changelog

---

## [2.93.171] - 2026-12-21

### Added
- **Servers > Updates: unlock a server without leaving the page.** A server with an access password showed only *Locked*, and you had to open it, type the password and come back. **Unlock...** now asks for it in the list, **Unlock N servers...** for several at once with one field for each. After that they are checked and updated like the others. As everywhere, it counts for this login only, for 12 hours at most.

---

## [2.93.170] - 2026-12-21

### Added
- **Servers > Updates installs the updates.** Choose one or several servers, then *Security updates only* or *Everything*. The servers are updated one after another; when one fails, the ones after it are not touched. Docker's own packages are a separate tick that is off, as they restart Docker.
- **A reboot is always your choice, and *Do not reboot* is the default.** The other choices are *after the update, if needed* and *at a time of the server's clock, if needed*. A planned reboot is shown in the list and can be cancelled. A server that waits for a reboot has a **Reboot...** button.
- **A report for every update:** each package with its old and new version, the error in the package manager's own words, whether a reboot is still needed, the containers that did not come back, and the full log. **History...** keeps the last 50, and one message per update is sent (Settings > Notifications, *Server update finished or failed*).
- **An update does not depend on DockGate's connection.** It runs on the server itself, so a lost connection or a restart of DockGate, also when DockGate's own machine is updated or restarted, does not break it.
- Before it installs anything DockGate checks the free disk space and, on Debian and Ubuntu, that no earlier installation is half done.

### Changed
- In Servers > Updates, **Install them in Setup...** is replaced by **Update...**.

---

## [2.93.169] - 2026-12-21

### Added
- **Servers > Updates: what every server can update, in one list.** How many packages wait, how many of them are security updates, whether the server waits for a reboot and why (*new kernel 5.15.0-100*), and when it was checked. **Packages...** shows each package with its installed and its new version; those of Docker are marked, as updating them can restart the containers. **Check all** asks every server at once (Debian, Ubuntu, the RHEL family, Alpine). A check brings the package lists up to date and installs nothing.
- **A daily check with one message for all servers** when there is something new: first updates, a new security update, a reboot that became needed, a newer Ubuntu release, a check that fails. The same finding is not sent again the next day. It can be turned off on the page, and the message in Settings > Notifications (*Server updates available*).

### Fixed
- **A failed check for updates no longer reads as "0".** Software > Auto updates showed 0 pending updates when the package manager had failed; it says *unknown* with the reason. Servers > Updates also says when the numbers come from old package lists (no repository answered, or DockGate's user may not refresh them).
- **Software > Auto updates on the RHEL family says when a reboot is needed.** It looked only for a file these systems do not have. On every system a newer kernel that is installed but not running yet counts too, and a tool that fails is no longer taken for a "yes" on the Overview.
- **Script block "Update the system", security updates only:** on a Debian or Ubuntu server without `unattended-upgrades` it updated every package. It now updates only those with a new version in a security repository. A script written before keeps its old text until you save it to the server again.

---

## [2.93.168] - 2026-12-20

### Added
- **One project per repository.** In Deploy > Projects the stacks of one repository are one row that opens to its stacks, with a state like *2 of 3 running*. Update, Up, Restart, Down and Delete work on the whole project, and on each stack alone.
- **A page for the project.** Git, Deploys and Automation are shared by its stacks and are there once. A stack's own page keeps its services, files and scaling, and leads back to the project. Older links to a stack's Git, Deploys or Automation tab open the project's.
- **Delete the project...** names the stacks and the folder that go. If one stack fails, the window says so and goes on from it.
- Stacks started by hand from one Git checkout are grouped too. Their folder is never deleted, and their updates stay on each stack.

Nothing is renamed or moved: Compose names, containers, volumes and webhook addresses stay, and a repository with one stack looks as before.

### Fixed
- **A deleted stack came back.** It stayed in the deploy of its project, and the next update started it again.
- *Update all from Git* tried a repository once for each of its stacks. Now once.
- *Up* of one stack marked the new commit as deployed for the whole project, although the other stacks still ran the old one.
- The deploy history of a stack did not list updates made in the *Update from Git* window when another stack holds the project's Git record.

---

## [2.93.167] - 2026-12-20

### Added
- **One automatic deploy per project.** The stack page > **Automation** has one card, **Automatic deploy**, instead of three (a recipe, a webhook, a schedule). It says in words when the project deploys, what is started, whether the site is checked after it, and what happens when it fails; **Change...** sets all of it in one window. It is kept as a deploy recipe, so steps of your own are still added in **Deploy > Tasks**, and the card then changes only when it runs.
- **A schedule that deploys only when there is a new commit.** DockGate asks the repository and starts nothing when it has nothing new. A commit that failed and went back is not tried again by the schedule: a newer one is, or a deploy by hand. The card shows the last look. For a DockGate the Git host can not reach this takes the place of a webhook. A recipe has the same choice in Tasks. Schedules made before run every time, as they did.
- **Check that the site answers**, and **go back to the version before** when the deploy fails: two choices in the same window. Code and containers go back; data in databases and volumes does not.

### Changed
- **The same commit is deployed once**, whatever saw it: the webhook, the webhook address of earlier versions, a schedule or a Git sync schedule. A push to a branch the project does not follow no longer starts it again. A deploy by hand always runs.
- **One list of deploys.** The stack page > **Deploys** shows who or what started each deploy (a push, a schedule, by hand, the older address) with its log, also on the pages of the other stacks of the same repository. The second table holds only what is not in that list.
- **Git sync is no longer offered for a new scheduled task**: the schedule of *Automatic deploy* does it, with the check and going back. Git sync schedules you have go on working, and no longer deploy again a commit that failed and went back.
- The webhook address of earlier versions goes on working and starts the project's deploy recipe, also when the recipe is in the top folder and the compose file in a subfolder.

### Fixed
- **After a failed check DockGate knew the wrong version.** A deploy whose containers started and whose site did not answer went back, but the project stayed recorded at the newer commit, so an update was not offered.

---

## [2.93.166] - 2026-12-20

### Changed
- **Settings > Backup > Export takes the whole `data` folder.** Until now only the folders DockGate knows by name were in the file: the old copies in `data/backups` (with the PostgreSQL backups of this machine's containers) and files you put into `data` yourself were left out without a word. Now everything is in it, except temporary files and the copies DockGate makes before an import or a restore. Logs and old copies can be unticked for a smaller file.
- **After an export the window shows what is in the file:** each part with its number of files and size, the total, and what is not in the file.
- **Restore brings the old copies and other files back too.** What lies in this DockGate's `data/backups` stays; a file of the same name is kept in `data/backups/replaced-<time>`. Passwords and tokens inside the old copies are encrypted again with the key of this DockGate. Import does not bring old copies in, and says so.
- Backups made by 2.93.163 - 2.93.165 still open. A new file needs 2.93.166 or newer to open.

---

## [2.93.165] - 2026-12-20

### Added
- **Deploy recipes: "Update from Git and start the project".** A step for a project DockGate deployed from Git: the same update as *Update from Git* (its checks, its history, its hold), then every stack of the repository is started, each in its own folder. Its recovery step, *Back to the version before, and start the project*, goes back to the commit of before the run and starts every stack again; files you changed by hand stay. It also works for a project kept in DockGate, which had no recipe until now. **Set up auto-deploy** on a stack's page and **Start from the usual recipe** use it; recipes you have are not changed.

### Fixed
- **A recipe's docker compose up starts the stack DockGate knows.** It gave Compose no name and no file, so a stack whose name is not its folder's name (`shop-db` in `db/`) was started as a second Compose project named after the folder, and a stack with another compose file (`docker-compose.prod.yml`) was not started at all. Where only such a copy runs, it is kept under the name it has, with its volumes, and the run's log says so.
- **Several stacks from one repository on an SSH server: an update no longer mixes up their compose files.** After a webhook, a schedule or *Update* from the list, the stack with the project's name was recorded with the first stack's compose file - its next **Up** then ran another stack's file - and when no stack has the project's name, a stack that does not exist appeared in the list.

---

## [2.93.164] - 2026-12-18

### Fixed
- **Sign-in and first-run screen:** the words on the wide **Log in** / **Create & sign in** button are in the middle, not at its left edge.

---

## [2.93.163] - 2026-12-18

### Added
- **Settings > Backup: export, restore and import DockGate's own data.** Until now DockGate could not be moved: its servers, login keys, projects and Git access lived only in its data folder.
  - **Export** makes one encrypted file (`.dgbackup`: AES-256-GCM, the key made from your password with scrypt). It asks for a password for the file and for your DockGate password. Without the file's password nobody can open it. Logs and measurements can be left out.
  - **Restore** brings everything back: on a new, empty DockGate from the first screen (**Restore from a backup...**), on one in use from Settings > Backup (type RESTORE; a copy of what is here is made first). You then sign in with the admin password of the backup. Saved secrets are encrypted again with the key of this DockGate.
  - **Import** adds another DockGate to this one. A list shows first what is new, what is here already and what conflicts, and you choose. Servers and their login keys, projects with their Git access and webhooks, SSH keys, registry logins, schedules, deploy recipes, uptime checks and scripts come in; the admin password, general settings, logs and measurements do not. A server that is here already (same address, port and user) is not added twice: its projects are attached to the one here. A copy is made before (**Go back...**), and an error halfway changes nothing. The webhook addresses to change at GitHub or GitLab are listed at the end.
  - **Nothing runs twice.** After a restore everything automatic waits - schedules, recipes, webhooks, scaling, certificate renewal - and after an import what came in with it, until you turn it on in Settings > Backup.
  - **Not in the file:** your apps' data (Docker volumes, databases) and the project folders on your servers (for example `/opt/stacks`). Projects that run on the other DockGate's own machine are left out of an import: add that machine as a server.

### Fixed
- **The sign-in screen no longer reloads by itself every 4 seconds.** The Uptime badge asked for its numbers before anybody was signed in, was refused, and the refusal loaded the page again - which cleared a password you were typing, over and over.

---

## [2.93.162] - 2026-12-18

### Added
- **Security > Honeypot: Turn on moves SSH off port 22 first.** The honeypot needs port 22, and the page used to stop at its checks - *move SSH first*, in another tab - and leave you to come back. Now, while SSH is still on 22, **Turn on...** opens step 1: the new port (2222 offered; 1024-65535, not 22) and what to check outside DockGate before moving it - a cloud firewall (AWS Lightsail Networking, a security group, Hetzner, DigitalOcean) must allow the new port, and you and your tools (`ssh -p`, `~/.ssh/config`, CI, backups) use it from then on. The move is the same as Access & SSH > SSH port: the new port is opened, DockGate logs in on it with a fresh connection, and only then is 22 closed; a failed login rolls it back by itself. Step 2 - the ban time and the addresses never banned - opens on its own, and the address DockGate sees for your browser is put in that list when it is a public one.

### Fixed
- **SSH port: a port another program listens on is refused before anything changes.** Moving SSH to a port a container publishes (or a web server holds) let sshd fail to bind it; the fresh login then failed and the change rolled back after a while, with no reason given. It now says *Port 8080 is in use on this server by docker-proxy - choose another port for SSH*.
- **Honeypot checks:** with the real SSH on port 22, *Port 22 is free* said "something else listens - stop it"; it now says it is the real SSH and that moving it frees the port. A port sshd reports twice is listed once.

---

## [2.93.161] - 2026-12-16

### Fixed
- **Guide search: "Move files" is found again.** The 2.93.160 text about files in the way in *Update from Git* used the words of the *Move files* section, so a search for moving a project's files led to Update from Git first (and the test of it failed in CI). The text says the same with other words.

---

## [2.93.160] - 2026-12-16

### Added
- **Update from Git: files in the way can be moved to a backup on your word.** When an update brings files that are on the server already outside Git - copied there by hand or by another deploy - Pull and Force pull were both refused (*move them away first*), with no way to say "I know, go on"; a copy 500 commits behind with 300 such files could not be updated at all. The window now:
  - tells **the same** files (exactly what the update brings) from the ones that **differ**;
  - offers **I know these files - move them to a backup and continue**. Ticked, Pull (when nothing else is in its way) and Force pull go on: the files are moved into the checkout's own `.git/dockgate-aside/<backup branch>` with their paths, never deleted, and a backup branch is kept - so **Undo** in the Git tab works also after a Pull, and puts those files back where they were;
  - puts the files back at once when the update fails, and refuses (preview again) when the files in the way changed since the preview.
  Other files outside Git (`.env`, data) are not touched, and a schedule, a webhook or Update all never sets files aside.

---

## [2.93.159] - 2026-12-15

### Added
- **Git on the server...** - can you run `git pull` on the server, in a stack's folder, and if not, why and how to put it right. On the Git card and the Git tab of a stack kept on an SSH server, and as a column (*git pull on the server*) of **Git > Git health check**. The check is read only: who DockGate logs in as and who owns the clone, its settings, the key file - and then `git ls-remote` the way a person would type it, with the clone's own settings and nothing from DockGate. **Fix** shows first what it would change - only the clone's own `core.sshCommand`, `remote.origin.fetch` (every branch) and, for a key, origin's SSH address, plus DockGate's key file in `~/.dockgate/keys` - then checks again the same way; if it still fails (most often: the key is not in the repository's Deploy keys yet), every setting it wrote is put back. It never touches the files, the branch or commits, the server's `~/.ssh`, `sshd` or another user, and never writes an access token to the server: for a clone of another user, or a project reached with a token, it says what to do instead. Clones made before 2.93.151 (where git by hand answered *Permission denied (publickey)*) are put right this way.

### Fixed
- **Git > Access no longer points a clone at another key than the one DockGate fetches with.** Since 2.93.154, saving a key there also set the clone's `core.sshCommand` - also for a stack DockGate cloned with a key of its own, which keeps fetching with that key. Git by hand and DockGate then used two different keys.

---

## [2.93.158] - 2026-12-15

### Changed
- **The live monitor, host logs, the service list, the Security pages and folder downloads use the server's kept SSH connections too.** Each of them started a worker process that logged in on its own: the live monitor every 5 seconds while a page showed it, the health monitor once a minute for every server, the firewall and honeypot monitors every 5 minutes, and every Security page (Access, Users, fail2ban, Firewall, System) on each open. They now run on the connections DockGate keeps for the server. Measured on a test server: with nothing open, 3 logins a minute became none; with the Dashboard open, 15 became none; with Monitoring open, none - the host numbers come every 5 seconds without a login. A Security page opened again reads in 125 ms.
- What **changes** a server - a service start / stop / restart, a config write, a firewall or fail2ban rule, a Security or System change, Provision - still runs in its own process with a connection of its own, on purpose: such a change can cut SSH or the firewall, and it is checked with a fresh login before it is kept.

---

## [2.93.157] - 2026-12-15

### Fixed
- **Monitoring: the live numbers of an SSH server without the Edge agent work again.** The page asked for them every 5 seconds and got *500 - resolveKeyPath is not a function* every time (the route took a helper from a module that has none), so the server read 0 % CPU and memory. The host is read over SSH as intended.

---

## [2.93.156] - 2026-12-15

### Changed
- **An SSH server's Docker runs over a connection that stays open - not a new SSH login for every request.** Every container list, inspect, stats or log request to a remote server opened its own SSH connection, ran `docker system dial-stdio` and closed it again. Measured on a test server 40 ms away: a dashboard refresh was 18 logins and 4.5 s; an open Containers page logged in about 29 times a minute, the Projects page 28, the Dashboard 46 - each one a line in the server's auth log. Now DockGate keeps up to 4 connections per server and each request is a channel of one of them, straight to the server's Docker socket (the socket its own `docker` CLI uses, also rootless). On the same test server:

  | | before | now |
  |---|---|---|
  | Container list | 630 ms, 1 login | 86 ms, none |
  | Project list | 1.9 s, 4 logins | 0.4 s, none |
  | Images / Volumes / Networks | 1.3 s / 1.9 s / 0.6 s | 0.2 s / 0.3 s / 0.2 s |
  | Dashboard | 4.5 s, 18 logins | 2.6 s, none (what is left is Docker measuring each container's CPU) |
  | Logins a minute with the page open: Containers / Projects / Dashboard | 29 / 28 / 46 | 2 / 4 / 15 |

  A server whose `sshd` refuses the channel to the socket (`AllowTcpForwarding no`) is served by `docker system dial-stdio` on the kept connection: 125 ms for the container list, still without a login. A connection nobody used for 10 minutes is closed; a server that is edited or removed is cut off at once.
- **Files and commands keep their connection for 10 minutes, not 60 seconds.** After reading a file for a minute, the next folder paid a whole SSH login again: 955 ms on that test server, now 290 ms.

---

## [2.93.155] - 2026-12-15

### Fixed
- **Deploy from Git on an SSH server: the stack at the top of the repository gets the project's name.** In *Choose what to deploy* it was offered as `shop-shop` (the project's name twice), so no stack had the project's own name. It is `shop` again, as on DockGate's own host.
- **A deploy of several stacks whose first stack does not start no longer loses the others.** Each stack was recorded just before its own start: after a failure the stacks behind it were in the clone but nowhere in DockGate. Every chosen stack is recorded before any of them starts; the ones that did not run read *not deployed* and can be started with **Up**.
- **The project list is right as soon as a deploy ends.** It was drawn when the deploy started and read *not deployed* until the next automatic refresh - which waits while the deploy's window is open.

---

## [2.93.154] - 2026-12-15

### Fixed
- **`git pull` typed by hand on the server works for a project deployed with an SSH key.** The key chosen in DockGate sits on the server, but the clone was told to use it (`core.sshCommand`) only by a webhook, a schedule or a sync - never by the deploy (fixed in 2.93.151), by **Git > Access** or by the **Update from Git** window. Whether git by hand worked depended on which button had been pressed before. Saving a key in Git > Access and every update from the window now set it too.
- **Other branches by hand.** The clone is `--depth 1` of one branch and followed only that one: `git fetch` brought no other branch and `git checkout develop` answered *pathspec did not match*. The clone stays shallow but knows every branch of the repository.
- **A pull by hand is shown as what it is.** After a `git pull` on the server the list offered the project as an update while the Update from Git window said there was nothing new. The checkout is asked for its commit: such a project reads **pulled, not started** - its files are new, its containers are not.

---

## [2.93.153] - 2026-12-15

### Fixed
- **Deploy from Git: a refused choice no longer throws the clone away.** When step 2 was refused for something small - a stack name that exists already, two stacks with one name, a compose file that does not parse - DockGate removed the clone, and the corrected choice answered *Upload session expired - start over*. The clone and the session now stay: the picker opens again and the same step is sent with the fix.
- **Deploy from Git: pressing Deploy again after a lost answer goes on.** The clone is made inside step 1's request. When its answer never reached the browser (a proxy timeout, a closed tab, a network drop) the clone stayed on the server and the same deploy again was refused with *The folder ... is not empty* - for 30 minutes, or for good after a restart of DockGate. The same request (project, repository, branch, access, folder) now continues with the clone that is there. A clone that no session knows any more is recognized by a marker DockGate leaves inside its `.git` until the deploy is recorded, and is replaced by a fresh one. A folder without that marker - anything DockGate did not clone for this project - is refused as before and never touched.

---

## [2.93.152] - 2026-12-15

### Fixed
- **Deleting one stack no longer takes the files of the others.** Several stacks deployed from one repository share one clone: the stack at its top and the ones in its subfolders. Deleting the stack at the top (with *Remove the project files*, ticked by default) removed the whole clone - the other stacks then read *folder gone* and could not restart; deleting one in a subfolder cut that folder out of the Git checkout. Now a stack that shares its clone is stopped and taken off the list, and the files stay for the others (the window says which stacks use them); the clone goes, whole, with the last of them. The Git record, the key or token and the webhook secret that the other stacks fetch with stay as long as they do. The same holds on DockGate's own host.

---

## [2.93.151] - 2026-12-15

### Fixed
- **Deploy from Git: a first start that fails no longer loses the project's Git.** The Git record (repository, branch, the SSH key or token chosen in the wizard, the webhook secret) was written only at the very end, after `docker compose up` had worked. When the first start failed - a wrong image, a port in use, a missing `.env` - the clone stayed on the server and the project was in the list, but without that record: **Update from Git** answered *Permission denied (publickey)*, **Git > Access** showed no key, the webhook the wizard had shown answered 403, and a later **Up** never brought any of it back. The record is now written as soon as the files are in place, before anything starts.
- **A Git deploy belongs to the server it was started for.** The records took the server picked in the top bar at step 2. When that changed between the two steps (another tab, another person), the files were on one server and the records named another - the project then read *folder gone*. The server of step 1 is used to the end.
- **An empty branch field is recorded as the branch that was cloned.** The Git card showed `HEAD` in place of `main`.

### Changed
- **The clone of a Git deploy knows its key at once.** With an SSH key chosen in the wizard, the clone's `core.sshCommand` is set right after the clone, so `git pull` typed by hand on the server (as the SSH user) uses that key. Before, it was set only by the first webhook, schedule or sync - never by the deploy or by the Update from Git window - so git by hand answered *Permission denied (publickey)*.

---

## [2.93.150] - 2026-12-12

### Fixed
- **Cron: alerts and the log of a job now cover the whole command.** With "Notify when it fails" or "Keep its output in a log", DockGate put its wrapper in front of the command without quoting it. Cron hands the line to `/bin/sh`, so a command with `;`, `&&`, `|` or `>` was split there: the wrapper ran only the first part, a later step that failed was recorded as a success (no alert), and the log got only the last part's output. The command now goes to the wrapper as one quoted word (`dg-cron NAME '<command>'`, or `sh -c '<command>'` for a log only). Checked with real cron: `echo step one; echo "it's step two" && false` is recorded as exit 1 and both lines are in the log.
  - Jobs written by an older DockGate are still read and edited as before. When one of them has such a command, the Cron page says so and **Fix them...** saves them again; the schedule and the command stay the same.
  - Edit and Run now show the command as you wrote it, without the quoting.
- **Cron: the "job failed" card and Earlier versions were never shown on the Cron tab.** They were placed after the systemd timers part of the page, which the Cron tab hides. They are at the top of the Cron tab now (the failed card) and under its table (Earlier versions), together with the list of scripts in `/etc/cron.daily` and the other folders.

---

## [2.93.149] - 2026-12-11

### Fixed
- **Large uploads in Files no longer stop halfway.** A file of a few hundred MB or more was cut with 408 after 5 minutes: Node ends any request that takes longer than that in all, and SFTP wrote at about 2 MB/s, because each piece waited for the server's answer before the next was sent. Now:
  - Up to 64 pieces are on the way at once (as OpenSSH's own sftp does). On a real sshd a 2 GB upload took 61 s instead of being cut at 630 MB after 302 s, and came out byte for byte the same.
  - The 5-minute limit is gone. An upload stops only when no data arrives for 2 minutes (`UPLOAD_IDLE_MS`); a slow one that keeps sending runs as long as it takes.
- **A cut upload no longer leaves a half file under the real name.** The file is written next to it as a hidden `.<name>.dg-upload-<id>` and takes its name only when all of it arrived; a cut or stopped upload removes it. A file that is replaced stays as it was until then and keeps its mode and owner. When the folder is not writable but the file is, it is written in place as before. Uploading onto a folder's name is refused. The same holds for the local machine's shared folders.

### Changed
- **Downloads in Files, a project's files copied to a server, and mirror copies use the same fast SFTP transfer.** A 2 GB download took 16 s instead of about 100 s on the same machine; over the internet the gain is larger.

---

## [2.93.148] - 2026-12-06

### Changed
- **Deploy from Git says when the server has no git, and On the server stays the choice.** On an SSH server, *Files live > On the server* is the default; when `git` is not installed there, the choice now says so with how to fix it (install git) before the clone fails, and it stays selected - DockGate never switches to *In DockGate* for you. *In DockGate, copied to the server* now says plainly that there is then no Git on the server: Pull, Update and branches work in DockGate and the server only gets the files. (Whether git is there is asked once per server and remembered for a while; when the server can not be asked, nothing is said.)

---

## [2.93.147] - 2026-12-06

### Changed
- **Uploads, file jobs and docker runs on a server share its SSH connections.** Copying a project's files to the server, the SFTP jobs of mirror and Git, and `docker stack` runs (Swarm deploy, stack config) each opened an SSH connection of their own - a full login every time. They now borrow a connection of the server's pool (at most 8), like the server's commands already did: 51 files, 5 SFTP jobs, a docker run and 6 parallel uploads took 6 logins on a real sshd instead of 13+. The connection's SFTP channel stays open for the next job; a connection that dies is dropped, and a write is never repeated on its own.

---

## [2.93.146] - 2026-12-06

### Security
- **A private repository's token no longer reaches the Docker server in Images > Build.** The Git token was put into the context URL, and the Docker daemon cloned that URL itself, so the token was in its git's command line (`ps` on the Docker host) and could reach the daemon's logs. With a token, DockGate now clones the repository itself (the token only in the environment of its own git, through its credential helper) and sends the files as the build context. `#branch:folder` after the URL still picks a branch, tag or commit and a folder; the `.git` folder is not sent. A failed clone is recorded as a failed build.

---

## [2.93.145] - 2026-12-06

### Security
- **An SSH key for Git goes to the server over SFTP, never in a command line.** Before a git command on a server, DockGate writes the chosen deploy key into `~/.dockgate/keys` there. The key travelled base64-encoded in the command, which every user of that server could read in `ps` while it ran. Now only the folder is made by a command (`0700`); the key itself is written over SFTP as a `0600` file.

---

## [2.93.144] - 2026-12-06

### Added
- **Git health check.** **Projects > Git ▾ > Git health check...** lists every Git project of the server in one table: where its Git is (this host, the server and its folder, or DockGate), how DockGate reaches the repository, an SSH key that is connected to another GitHub repository, and whether the repository answers now (read only - nothing is changed). Next to each problem is its fix: **Access...** (a key for this repository, a token) and the check runs again after Save, or **Remove from DockGate** for a project whose folder is gone. It keeps working when the window is closed.

---

## [2.93.143] - 2026-12-06

### Added
- **The Git card says where Git is, how DockGate gets in, and the last update.** *Git is*: on this DockGate host, on the server (its name and folder), or in DockGate with the files copied to the server - where there is then no Git at all. *Access*: the SSH key by name, an access token and its host, or the server's own git setup. *Last update*: its result and time. Also on the Git tab.
- **Update from Git warns when a project kept in DockGate would not reach the server.** Without *Start the stack again* its files stay in DockGate and the server keeps the old ones; the window says so and where to copy them.

---

## [2.93.142] - 2026-12-06

### Added
- **New key for this repository.** Next to the SSH key choice in Deploy from Git, Connect to Git and Git > Access..., one click makes an SSH key for that one repository (GitHub takes a deploy key into one repository only), chooses it, and shows its public key with Copy and a link to the host's page where it is added as a deploy key (GitHub, GitLab, Bitbucket) - read access is enough. An HTTPS repository URL is turned into its SSH form, which a key needs. The choice is there even before the store has any key.

---

## [2.93.141] - 2026-12-06

### Fixed
- **"Test key ↔ repo" tests from where the clone runs.** In Deploy from Git it always asked the repository from DockGate itself, while a project whose files live on an SSH server is cloned by that server - so it could say "works" and the deploy then fail (the server's own way to GitHub, a firewall). It now asks from the SSH server for such a project, from DockGate for one kept in DockGate, and says which; a refusal says what to do.

---

## [2.93.140] - 2026-12-06

### Changed
- **Git and Compose on SSH servers log in once, not for every command.** Every command opened an SSH connection of its own - a git command two, with one more for "is git installed" - so one Update from Git preview logged in about 40 times, Update all many times more, and a server could start refusing (sshd's MaxStartups). Commands now run on the per-server pool of warm connections the Files browser already uses (at most 8 per server); whether git is installed and the deploy key on the server are checked once per server for a while. On a test server: 10 git commands went from 20 logins to 1, about three times faster - more over a real network.

---

## [2.93.139] - 2026-12-03

### Added
- **DockGate says where an SSH key is connected already.** GitHub takes one SSH key as a deploy key into one repository only, so a key of the store chosen for a second GitHub repository is refused (*Permission denied (publickey)*). Where a key is chosen - Deploy from Git, Connect to Git, Git > Access... - and when git is refused with it, DockGate now names the projects and repositories the key is connected to and says to choose or create another key, or use a token. (A key on a GitHub account works everywhere, so this is a note, not a refusal; GitLab, Bitbucket and Gitea are not affected.)

---

## [2.93.138] - 2026-12-03

### Fixed
- **"Two stacks have the same name" no longer comes out of the defaults.** Choose what to deploy named every stack after its folder, so two compose files in one folder (`infra/docker-compose.yml`, `infra/docker-compose.prod.yml`), folders of one name in two places or two files at the top got the same name and the deploy was refused. Each stack now gets its own name by default (`app-infra`, `app-infra-prod`, else numbered), a name given twice is marked on both fields at once and the deploy waits until they differ, and the server's answer names the stack.

---

## [2.93.137] - 2026-12-03

### Fixed
- **Every window keeps to the background-click rule of 2.93.130.** Six windows set their own background click and still closed on a slip of the mouse - among them **Choose what to deploy** (with its stack names), the image update window and the data editor's windows. They now use the same rule: a background click closes only a window with nothing to fill in, and only when the press started on the background.

---

## [2.93.136] - 2026-12-03

### Added
- **A window closed while it works is tucked away, not lost.** Closing Update from Git, Update all from Git, a deploy's log or Connect to Git while it asks the repository, pulls, deploys or connects puts it into a chip in the bottom right corner; the work goes on (also on another page). Click the chip to bring the window back exactly as it was. The chip turns ✓ / ✗ when the work ends, and a message says so. Idle, × closes a window as before.

---

## [2.93.135] - 2026-12-03

### Changed
- **Servers > Users shows one server at a time.** Choose the server above the table (remembered in this browser) and see its users - role, locked, SSH keys, the user DockGate connects as. The table of every server side by side is still there behind **Compare all servers**; with many servers it had become hard to read.

---

## [2.93.134] - 2026-12-03

### Added
- **Old records: find and remove them.** **Projects > Git ▾ > Check for old records...** asks the server once which folders DockGate recorded are still there and lists what needs a look - *folder gone*, *folder gone, containers there*, *no containers*. A record whose folder is gone and that has no containers can be removed from DockGate (there, or from the project's Git card): its record, saved access token and hold go, a copy is kept in `data/backups/records-removed-<time>/`, nothing on the server is touched. A project of this host whose folder is gone shows **folder gone** on its row.

### Fixed
- **"This folder is not a Git checkout" for a folder that is gone** now says what happened: the project's folder is not there any more (deleted or moved outside DockGate), DockGate does not clone it again on its own, and what to do - in Update from Git and on the Git card.

---

## [2.93.133] - 2026-12-03

### Fixed
- **A stack's Git card says why it is empty.** When the list shows a stack as Git but DockGate can not read its checkout, the Overview's Git card showed only "-" for Repository, Branch and Commit. It - and the top of the Git tab - now shows the reason (a folder that is gone, git refusing a folder of another user, a checkout git can not read ...).

---

## [2.93.132] - 2026-12-03

### Fixed
- **Stacks of a plan deployed to an SSH server before 2.93.64 find their folder again.** Their record held the folder doubled (`/home/deploy/app/home/deploy/app/infra`), so Update from Git said *No such file or directory* and the stack's actions went to a folder that does not exist. The record is read repaired, and repaired once on disk at start - the old record is copied first to `data/backups/records-before-path-repair-<time>/`, and the log says which stacks changed.

---

## [2.93.131] - 2026-12-03

### Security
- **Connect to Git never turns a home folder into a Git checkout.** A wrong "top of the repository" choice (*Two folders up* from a stack in `/home/deploy/<project>/infra`) pointed it at `/home/deploy` - the user's whole home with its dotfiles. The server user's home folder, and any folder with a `.ssh` folder, are refused with what to pick instead.

---

## [2.93.130] - 2026-12-03

### Fixed
- **A window no longer closes by a slip of the mouse.** A click on the dark background closed every window - also when a text selection inside it ended outside the box - and what was typed or chosen was gone. Now a background click closes only a window that just shows something, and only when the press started on the background; a window with fields to fill in (Connect to Git, Access, Update from Git ...) closes with × or Cancel only and gives a short nudge instead.

---

## [2.93.129] - 2026-12-03

### Added
- **Access... where the access fails.** When the repository refuses DockGate or can not be read, Update from Git shows **Access...** next to the reason, and so does each such row of **Update all from Git** - choose an access token or an SSH key there and DockGate asks the repository again after you save. Before, the window only said to go to the stack's page > Git > Access - handy for the many older stacks deployed without a saved token.

---

## [2.93.128] - 2026-12-03

### Fixed
- **Git works in a checkout that belongs to another user.** git refuses such a folder (*detected dubious ownership*), so an adopted stack whose folder is yours, not root's, could not be updated. On this host DockGate (root in its container) now runs git as the folder's owner - what git writes stays the owner's, a deploy key is that user's for the run. On an SSH server, when git refuses, DockGate runs it again as the owner through passwordless sudo (the owner's own home and config; an access token reaches it through a 0600 file only the owner reads, removed after - never the command line); without sudo the reason and what to do are shown. git's ownership check is never turned off.

---

## [2.93.127] - 2026-12-03

### Fixed
- **"Not a Git-managed or Git-connected project" now says why.** When git can not read a stack's checkout, Update from Git (and the stack's Git) shows git's own reason with what to do - for a folder that belongs to another user than the one DockGate runs git as (*detected dubious ownership*): make that user its owner, or run DockGate as the folder's owner; DockGate does not turn this check of git off. A folder that is gone, or a path DockGate does not accept, is named too.
- **The list says it as well**: a stack whose folder has a `.git` that git can not read shows *Git can not read it* (the reason on hover) - before, the list showed it as Git and the window then refused it.

---

## [2.93.126] - 2026-12-03

### Fixed
- **Update from Git showed two empty buttons** (red and blue) while it asked the repository what is new, and a Force pull button where there should be none: a button's `display` won over the `hidden` attribute. Hidden buttons stay hidden now.

---

## [2.93.125] - 2026-12-03

### Fixed
- **The GitHub build runs again.** Two tests took for granted that Compose can not start a stack where they run (no Docker in the test container); GitHub's runner has Docker, Compose started the stack and the tests failed - so no Docker image was published since 2.93.59. They now use a stack whose image can not be pulled, so Compose fails everywhere and they check what they mean to: an update whose start failed is not recorded as deployed. No change to DockGate itself.

---

## [2.93.124] - 2026-12-03

### Fixed
- **A held stack stays where it was put back.** After a Go back or an Undo, **Update all from Git** shows the stack as blocked (*Held at …*) instead of pulling it and ending the hold, and a deploy recipe run by its webhook, CI or a schedule leaves it too (the webhook answers `held`; a Redeliver after the hold ends deploys). A recipe run by hand still runs; **Update from Git** of the stack moves it on as before.
- **Update all is written as Update all** in a stack's Git history (it read "by hand").
- **Undo of a Connect to Git also removes the access token** the connect kept in DockGate.
- **Pull and deploy a server path with Force reset keeps a backup first**, like Force pull: a `dockgate-backup-…` branch and the uncommitted changes as a patch; a file outside Git the reset would write over stops it.

---

## [2.93.123] - 2026-12-03

### Fixed
- **Deploy guides and texts match what DockGate does** (Deploy Phase 5): Projects, Update from Git, Access..., the update badge (**NOT STARTED** too), Move files, Files live, the stack webhook, Connect to Git (where it is, the token kept encrypted in DockGate - never in `.git/config`, what a kept file means, **Redeploy now**) and the Git parts of Tasks. The removed "Git sync" / "Pull every stack" wording is gone from the pages and the guide; the Git menu's **Pull and deploy a server path...** is explained.

---

## [2.93.122] - 2026-12-03

### Removed
- **Older Git and Compose API routes nothing in DockGate calls any more** (Deploy Phase 5): `POST /api/compose/deploy-git` and `/deploy-git-scan` (replaced by `/deploy-git-prepare`), `/:project/redeploy-prepare`, `/:project/adopt-pull` and `/:project/adopt-redeploy` (replaced by Update from Git), `GET /:project/git-detect`, `POST /git-pull-all` and `/git-sync-all` (replaced by **Update all from Git...**), and `POST /:project/update-service` (replaced by the image **Update** with its rollback). A script that called one of them gets 404. The code only they used goes too.

---

## [2.93.121] - 2026-12-03

### Fixed
- **Every git of a Tasks run gets the access token** - a recipe's task or command step, a Makefile `deploy`, a `deploy.sh`, a plain Tasks run - not only a recipe's Git pull step; also a recipe in a subfolder of the checkout. The run reads it from a 0600 file of its own (`GIT_CONFIG_PARAMETERS` names the file), so it is not in the run's environment.
- **A user name in the repository URL is kept** (`https://bob@bitbucket.org/...`): Update from Git and the update badge send the saved token with it, and a deploy keeps it in the URL. A token given with an SSH URL is ignored as before (only `http://` with a token is refused).
- Adopted checkouts fetch through the https / SSH form DockGate chose for their access; with DockGate's token only origin is fetched, so other remotes keep the server's own access. Pull at a path likewise.

### Security
- **The origin DockGate wrote up to 2.93.116** (`https://<token>@host/...`, the token as the user name) **is now cleaned** at start and on the next update; 2.93.120 left it in `.git/config`.
- **A kept token never moves to another host**: saving Git > Access again (the token field empty) keeps the host it was saved for; a token saved before hosts were kept is bound on first use only for a project DockGate has a record of. A token still in an older record is used for its record's host only.
- **Once per database**, a history encrypted by 2.93.118 / 119 is compacted (the older plain `.env` text leaves the free pages) and older rows get the keyed files hash.
- The webhook marks a delivery as taken when a deploy starts (a Redeliver after a held stack deploys), takes form posts up to 5 MB like JSON; credentials of an `http://` record are not shown on the page; an unreadable token is logged once, not on every check; the update badge reads its cache before anything else and writes nothing to the checkout.

---

## [2.93.120] - 2026-12-03

### Fixed
- **Private HTTPS repositories keep deploying after 2.93.118.** A recipe's **Git pull** (auto-deploy on a push, a Git sync schedule), **Pull at a path**, the update badge of a stack on an SSH server, the stacks of a plan and the older adopt pull fetched `origin` without the access token once it was taken out of `.git/config` - they get it again. A folder connected to Git from Tasks keeps its token under that folder, where its recipe finds it.
- **Update from Git no longer saves a user name as a token** (`https://bob@bitbucket.org/...`), never throws away credentials in `origin` that differ from the saved token, leaves `origin` as it is when its credentials can not be read, and a preview changes nothing.
- The stack webhook takes GitHub's form-encoded posts (`payload=`), deploys a delivery once (a redelivery is answered as a duplicate), and when the stack names no branch it follows the branch its checkout is on - a push to any other branch no longer redeploys.

### Security
- **The access token is in no command line any more.** git gets it from DockGate's credential helper, out of the environment of that one git run - on an SSH server it comes on the command's input. Before, it was part of the URL in the git command, which every user of the server sees in `ps`.
- **A token is given to the host of its repository only** (a new `host` column in `git_access`, added after a copy of the database: `data/backups/docker-panel-before-git-access-host.db`). Deleting a project removes its token, so a project deployed again under the name from another Git host never gets it. A token saved before is bound to its project's repository host on the first start.
- **Credentials typed into the repository URL** (`https://user:token@host/...`) are taken out: the URL is kept plain in the record, the page and the audit log, the token goes to the encrypted store. A token is sent over `https://` only.
- **The deploy history leaves no plain text behind.** After the history is encrypted, the database is compacted once and deleted content is overwritten from now on (`secure_delete`); copies in `data/backups/` are readable by DockGate's user only. **Delete `data/backups/docker-panel-before-history-encryption.db`** (and `docker-panel-before-projects.db`) once this version runs well - they still hold the older `.env` files in plain text.
- The files hash of a deploy is keyed (it can no longer be used to check a guessed `.env` value offline); saved files of another master key say so instead of failing; a token that can not be decrypted is no token (never the encrypted text); the old `?key=` URL is compared in constant time, and **New secret...** (Automation) replaces a webhook secret.

---

## [2.93.119] - 2026-12-03

### Security
- **Edge agent 1.4.2: nodemailer 8 -> 10.6** (the agent's e-mail alerts). The agent still asked for nodemailer ^8.0.5, a line with known advisories; it now uses the same version as the panel (its mail code is the panel's, unchanged), and dockerode 5.0.1. The agent has a lockfile now, so every build installs the same versions. Servers are offered the new agent image (its tag changes with these files).

---

## [2.93.118] - 2026-12-03

### Security
- **Git access tokens are kept only in DockGate's encrypted store.** A new Git deploy no longer writes the token into the project's record (`.dockgate-git.json`) or into any checkout's `.git/config` (DockGate's copy, `/opt/stacks`, a clone on an SSH server); every fetch gets it from the store. Records of older deploys move their token there on the first start (local checkouts are cleaned at once, a checkout on an SSH server on its next update).
- **Signed stack webhook.** `POST /api/compose/webhook/<project>` now takes the push signed with the stack's secret - GitHub / Gitea HMAC, GitLab token, Bitbucket signature, or `Authorization: Bearer` from CI - and deploys only a push to the stack's branch; pings, other events and branches are answered and ignored, a wrong signature gets 401. The page shows the URL and the secret separately. The old `?key=<secret>` URL still works for now and answers `deprecated: true` (the secret in a URL lands in logs).
- **The deploy history is encrypted.** The saved files of each deploy (the `.env` included) are stored encrypted; older rows are encrypted once on the first start, after a copy of the database (`data/backups/docker-panel-before-history-encryption.db`).

---

## [2.93.117] - 2026-12-03

### Security
- **Connect to Git no longer writes the access token into the folder's `.git/config`.** The remote is added without it; the token is used by the fetch (and the first push) itself and kept encrypted in DockGate for later updates (Git > Access). A login on the server or the project's containers can no longer read it there.

---

## [2.93.116] - 2026-12-03

### Added
- **Docker health check.** The image asks DockGate's `/api/auth/status` every 30 s (after a 30 s start, 3 tries); a DockGate that stops answering shows as *unhealthy* in `docker ps`. Checked both ways: healthy while it answers, unhealthy when it does not.

---

## [2.93.115] - 2026-12-03

### Changed
- ipaddr.js 1.9.1 -> 2.5.0 (IP checks of the login and the security IP lists; the functions DockGate uses are the same in 2.x, covered by the iplists / auth / security-route tests). Express keeps its own ipaddr.js 1.9 inside proxy-addr.

---

## [2.93.114] - 2026-12-03

### Security
- **ws 8.21.3 -> 8.23.0 / 8.23.1** (through socket.io-adapter and engine.io): fixes memory exhaustion through unbounded automatic pong responses (GHSA-37g9-w4hg-h9qr, high). socket.io-adapter still asks for ws ~8.21, so the fixed version comes through an npm `overrides` entry (`ws: ^8.23.0`) - to be removed once socket.io-adapter asks for 8.23 itself. DockGate's own code does not use ws directly.

---

## [2.93.113] - 2026-12-03

### Security
- **engine.io 6.6.11 -> 6.6.13** (through socket.io): fixes a denial of service through an unhandled upgrade error (GHSA-v775-f652-7rv6, high).

### Changed
- Dependency updates without code changes (patch / minor, each checked for known vulnerabilities and malware before the update): socket.io 4.8.3 -> 4.8.4, dockerode 5.0.0 -> 5.0.1, nodemailer 10.3.1 -> 10.6.1, supertest 7.2.2 -> 7.3.2 (tests only).

---

## [2.93.112] - 2026-12-03

### Security
- **Update all from Git in the "All servers" view pulled and restarted other servers' projects too - past their access password.** It now takes only the projects of the server in use. Every action on a project whose server has an access password (Git update, Sync, history, Move files, the copy to the server ...) now asks for that password in this session, whichever server is in use; the "All servers" list shows only the names of such a server's projects until it is unlocked.

### Fixed
- The backup before the projects table is written to a temporary file, checked, then renamed - a start stopped half-way can not leave a broken backup that looks complete - and a failed backup is reported loudly with its reason.
- The Git history shows where a manual update came from (`by admin from 192.0.2.7`); Redeploy, Sync all and the Sync of a connected project record who ran them too.
- The projects table is written in one go and only for changed projects; a project in a folder of its own reads the same in the All servers view as on its own server; a token in a repository URL's query never reaches the table; a deleted project leaves the table at once; the header counts only this server's stacks.

---

## [2.93.111] - 2026-12-03

### Added
- **Projects of every server in one list.** Deploy > Projects has a *Server* filter: *This server* (as before) or *All servers* - other servers' projects are listed from DockGate's records with their server and a *Switch to <server>* button. A new **Where** column says the server and where the files are (on the server, on the host, in DockGate, or in DockGate copied to the server).
- **Who ran a Git update.** The Git history shows the user next to an update started from the page (webhook and schedule runs have none).

### Changed
- DockGate keeps a table of its projects in its database next to the record files (the files stay the source in this version). On the first start of this version a copy of the database is saved to `data/backups/docker-panel-before-projects.db`.

---

## [2.93.110] - 2026-12-03

### Fixed
- **The clean-up of an abandoned Git deploy could remove a project's folder.** A folder adopted after the deploy window was closed, or one that was there (empty) before the clone, is now never removed - only a clone folder DockGate made and no project uses.
- **Upgrading could take the executable bit off a script on the server.** A copy made by an older version treated a `chmod +x` done by hand on the server as DockGate's own; it is now a change to decide (overwrite / keep). The server side now reads the mode bits themselves, so a script on a `noexec` mount or owned by another user no longer asks the same question on every Up.
- **Force branch change kept no backup of the target branch's own commits** although it said so; they now get a backup branch too. Going back marks a commit made by hand on the server (in no remote branch) as lost to the backup, not as "it stays in the repository".
- "Changed outside DockGate" no longer appears after DockGate's own recipe, path pull or deploy, during a running update or move, or from the history of a deleted project of the same name.
- Up / Rebuild of a Git project records the started commit, so the **NOT STARTED** badge goes away.
- Adopt on this host refuses a folder inside another project's folder and the name of a project kept in DockGate; Delete of an adopted (or kept) local project now drops DockGate's record, so it leaves the list and the name is free.
- Files kept at Connect to Git are found through a path with a link too; the files-in-the-way check is fast on large updates; a move that can not even start gives its lock back.

---

## [2.93.109] - 2026-12-03

### Added
- **Adopt on DockGate's own host.** *+ New project > Already on the server* now also works without an SSH server: it scans a folder inside `/opt/stacks`, and the picked compose files are taken over where they are (never moved, never deleted with the project) and can be started there. Folders outside `/opt/stacks` are refused - DockGate's container does not see them.

---

## [2.93.108] - 2026-12-03

### Added
- **Changes made outside DockGate show up in the Git history.** A `git pull` or commit made by hand over SSH in a project's checkout is noted once as "Changed outside DockGate" (from -> to), before the next update and when the Git tab is opened.
- **Files kept from the server at Connect to Git are named in Update from Git.** A file you chose to keep (the server's version) when the folder was connected reads "kept from the server when it was connected", instead of looking like an accident.

---

## [2.93.107] - 2026-12-03

### Fixed
- Projects kept in DockGate for an SSH server:
  - A `chmod +x` alone (same content) now reaches the server, and a file taken from the server keeps its mode. Copies made by an older version are not shown as changed after the upgrade.
  - Symbolic links in DockGate's copy are named in the log as not copied, instead of being skipped silently.
  - *Sync all* skips such a project with a file changed by hand on the server before its checkout moves.
  - *Redeploy* of a version from the history leaves the server's own `.env` where it is.
  - Of several stacks deployed together and kept in DockGate, the one holding the shared files is not deleted while the others use them.
  - *Update from folder* is no longer offered for them, and *Connect a stack to Git* no longer lists them.
- Move files moves a local project whose compose file is in a subfolder of DockGate's folder (the whole folder moves, the stack keeps its subfolder).
- A Git update (Sync, webhook, schedule) waits while a project's files are being moved, instead of writing the old folder back.
- New project forms: the *Files live* folder follows the project name as it is typed, and the choice made stays.

---

## [2.93.106] - 2026-12-03

### Fixed
- **A Git deploy to an SSH server left half-way stopped every later deploy.** After 30 minutes the clean-up of unfinished uploads failed on it (`rmSync(undefined)`), so every new deploy answered with an error. Such a clone is now removed from the server instead.
- A name taken by an old record of an SSH-server project that does not name its server said "on this DockGate host"; it now says it is on an SSH server.
- After *Update from Git* without starting, the projects list kept offering the update (the window then said "already at the newest commit"). It now shows **NOT STARTED**: the newest commit is in the folder, Up starts it. The Git badge is asked again after every update.
- *Update all from Git*: a preview that got older than 10 minutes while the list was open failed the pull; it is now taken again and the pull goes on (or says why it is blocked by now).
- A copy into `/opt/stacks` that stopped halfway (a file it could not read, a full disk) left a half folder there; it is removed.

---

## [2.93.105] - 2026-12-03

### Fixed
- **Changing branch (without Force) reset a local branch of that name.** Its own commits, not in the repository, were dropped without a backup. Such a change is now refused with those commits named; Force changes and keeps them in a backup.
- **Files in the way of an update were checked only for the first 500 new files.** A file outside Git further down the list could be overwritten by Force pull. Every new file is checked now.
- *Go back* listed the later commits as "only in this copy" and as lost. They are now shown as left out of this copy - they stay in the repository.

---

## [2.93.104] - 2026-12-03

### Fixed
- **Move files (server -> DockGate) took live data and left config behind.** A writable single-file mount (`acme.json`, `app.db`) was copied into DockGate and then offered for overwrite on every Up; a read-only config folder (`./conf.d:...:ro`) stayed on the server. Now every writable bind mount - folder or file - stays on the server, read-only mounts come into DockGate, and a project whose whole folder is mounted writable is not moved.
- **Move files broke a Git project whose compose file is in a subfolder.** The whole repository (with `.git`) now moves, and the stack keeps running from its subfolder after a move either way.
- A project kept in DockGate no longer uses Git on its server copy: *Connect to Git* asks to move the files to the server first, a folder connected with Connect to Git is not moved into DockGate, and a deploy recipe of the server folder is not run by its webhook or schedule.
- **Delete with the files kept removed DockGate's copy of a project kept in DockGate** (its `.git` and edits not copied yet). It is now kept in `data/compose-kept/<name>-<time>`.
- Move files started a project that was stopped before the move; it stays stopped now.

---

## [2.93.103] - 2026-12-03

### Security
- **Copying a project kept in DockGate to its server no longer goes through symbolic links on the server.** A container could replace a copied file (or its folder) with a link to, for example, `/etc/passwd`; "Overwrite" then wrote through the link and "Keep" read the linked file into DockGate. Such a file is now refused with its name, whatever the choice. A file DockGate can not read on the server is reported as an error instead of being treated as missing, and an answer from the server that was cut short is an error too.

---

## [2.93.102] - 2026-12-03

### Fixed
- **"Keep the server's version" could delete DockGate's copy of a project.** When the server folder of a project kept in DockGate had been deleted by hand, every file was offered as "deleted on the server", and Keep deleted those files in DockGate - for a project written in the editor or uploaded as a folder, its only copy. A file missing on the server is now simply copied there again (nothing is lost on either side), and Keep only ever brings the server's version of a file into DockGate.
- A file saved in DockGate while a copy to the server was running showed up later as "changed by hand on the server". DockGate now records what it really copied.

---

## [2.93.101] - 2026-12-03

### Added
- **Project page: Settings > Files live.** Says where the project's files are (on the server, on this host in `/opt/stacks`, in DockGate's data folder - with the bind-mount warning - or in DockGate copied to the server) with **Move files...** where a move is possible, and **Copy to the server now** for a project kept in DockGate.
- **The "Changed on the server" choice.** Any action of a project kept in DockGate that meets a file changed by hand on the server shows the files and asks: Overwrite, Keep the server's version, or Cancel - then runs the same action again with that choice.
- Guide: *Files live* covers the SSH-server choice, and a new *Move files* section.

---

## [2.93.100] - 2026-12-03

### Fixed
- **Move files to `/opt/stacks` copied none of the host data.** The copy used busybox `cp -a -n`, which skips a whole folder that already exists in the target - and the target folder always exists. The data of the bind mounts is now merged with `tar`: files DockGate already copied are left as they are, folders are merged with their owner and mode (a database folder stays its database user's), even when the repository has the same folder (`data/.gitkeep`).

---

## [2.93.99] - 2026-12-03

### Added
- **Move files for SSH server projects, both ways.** *On the server -> In DockGate* copies the server folder's files (with `.git`) into DockGate, except the folders its bind mounts use - that data stays on the server and is never copied back; at most 5000 files / 200 MB, otherwise the biggest folders are named. *In DockGate -> On the server* copies DockGate's files and `.git` to the server folder (asking first when a file there was changed by hand), takes an access token out of the server's `.git/config`, and from then on Git runs on the server. Neither direction restarts the project; DockGate's old copy is kept aside until the project is deleted. Adopted projects and multi-stack deploys do not move.

---

## [2.93.98] - 2026-12-03

### Added
- **Move files: a project on this host kept in DockGate's data folder moves to `/opt/stacks/<name>`** (`POST /api/compose/<project>/move { to: "server" }`, the page button follows). A relative bind mount such as `./data` of such a project pointed at a folder only the host saw; the move stops the project, copies its files (with `.git`, without DockGate's records), copies the host data of those bind mounts with a throwaway `alpine` container (existing files are never overwritten), removes the old containers, points DockGate at the new folder and starts it there. The old files are kept aside in DockGate's folder until the project is deleted; a failure before the switch removes the new folder and starts the project again from the old one.

---

## [2.93.97] - 2026-12-03

### Added
- **Git updates of a project kept in DockGate run on DockGate's checkout.** Update from Git, Sync, Undo, the webhook and the schedule pull in DockGate, copy the changed files to the server folder and start the project there; the history, holds and locks stay with the SSH server. When a file on the server was changed by hand, a button-started update asks first (overwrite / keep the server's version) before DockGate's checkout moves, and a webhook or scheduled run is skipped with the reason. *Redeploy* of a version from the deploy history writes it into DockGate's copy.

---

## [2.93.96] - 2026-12-03

### Added
- **New projects on an SSH server can be kept "In DockGate".** Git, folder upload, the compose editor and app templates offer *Files live: On the server* (the default) or *In DockGate, copied to the server*. In DockGate, the Git clone and the files stay in DockGate and only the files (no `.git`) plus a `.dockgate-commit` marker go to the server folder, where Compose runs - so relative bind mounts and `.env` files resolve on the server.

### Changed
- *Update from folder* is refused for a project kept in DockGate - its files are changed in the Files tab instead. A Git deploy to an SSH server now checks the chosen server folder like the other new-project flows (absolute path, no `..`).

---

## [2.93.95] - 2026-12-03

### Added
- **Projects kept in DockGate for an SSH server are copied to the server before Compose reads their files.** Up, Restart, Rebuild, Pull, Build and an image update first copy the changed files to the server folder (Down, logs and status copy nothing). When a copied file was changed by hand on the server, the action stops with the list of files and waits for a choice: overwrite the server's copy, or keep the server's version (it comes into DockGate). The Files tab and the compose editor of such a project edit DockGate's copy. `GET /api/compose/<project>/mirror` shows what the next deploy copies; `POST` copies without starting anything.

---

## [2.93.94] - 2026-12-02

### Added
- **The mirror's SSH side** (groundwork): file hashes on the server come from one `sha256sum` call per 200 names (only files DockGate knows - data folders are never read), and changed files go over one SFTP session with their mode bits, so scripts stay executable.

---

## [2.93.93] - 2026-12-02

### Added
- **Mirror engine for projects kept in DockGate** (groundwork, not yet used by a page): compares DockGate's files, the files it copied last time and the server's files, copies only what changed, never touches files the server made itself, and refuses when a copied file was changed by hand on the server until you choose to overwrite it or keep the server's version.

---

## [2.93.92] - 2026-12-02

### Changed
- Code comments of the new deploy helpers sit on the right functions again; an unused import is gone (no change in behaviour).

---

## [2.93.91] - 2026-12-02

### Fixed
- Help: the "New project" table of the Projects guide is whole again (its last row had ended up under the new Files live section).

---

## [2.93.90] - 2026-12-02

### Fixed
- **A project folder could be chosen inside another project's folder, or outside `/opt/stacks` through a symlink.** Deleting the outer project with its files then removed the inner one too, and a symlink under `/opt/stacks` could point the files anywhere on the host. A chosen folder inside or around another project's folder is now refused with that project's name, and the folder must really be inside `/opt/stacks` after following symlinks.

---

## [2.93.89] - 2026-12-02

### Fixed
- **A failed Git deploy "On the server" could delete a folder DockGate did not make.** When the clone failed (a wrong URL, no access), DockGate removed the target folder even when it had been there before (an empty folder made by hand, or one another deploy had just claimed). It now removes only a folder this deploy created.

---

## [2.93.88] - 2026-12-02

### Fixed
- **Security: a Git access token was written into the project folder on this host** (2.93.83). A Git deploy "On the server" with a token cloned with the token in the URL, so `/opt/stacks/<name>/.git/config` held it - readable by any service that mounts its project folder. The checkout's origin now has no token; DockGate keeps it in its own record and uses it for each fetch.

---

## [2.93.87] - 2026-12-02

### Fixed
- **Sync of a Git project deployed "On the server" on this host went to DockGate's empty folder** (2.93.83). The deploy window always sends a plan of stacks, and Sync, the webhook and scheduled sync then ran Compose in DockGate's own folder, failed, and pointed the project's record there. The Git record now keeps the clone's folder in `/opt/stacks`, and Sync, the update engine and every stack of the plan use it; the record keeps its folder and "made by DockGate" mark.

---

## [2.93.86] - 2026-12-02

### Added
- **Help: Files live.** The Projects guide explains where a new project's files go (On the server / In DockGate), why `/opt/stacks` is mounted at the same path, the bind-mount limit of projects kept in DockGate, and what Delete removes; Getting started lists the new `/opt/stacks` line of DockGate's compose file.

---

## [2.93.85] - 2026-12-02

### Added
- **"Files live" in every new-project flow.** Deploy from Git, Deploy from folder and the compose editor (also for app templates) ask where the files live on DockGate's own host: **On this host** (`/opt/stacks/<name>`, or another folder inside it - the default when it is mounted) or **In DockGate** (with the note that `./data` bind mounts do not reach the host there). On an SSH server the files live in the server's folder. The remote banner and the Git deploy text now say what really happens (the server clones and runs the project).

---

## [2.93.84] - 2026-12-02

### Added
- **Projects written in the editor or from a template go "On the server" too.** On an SSH server the compose file is written into the server's project folder, checked and started there - so these projects work with password logins and passphrase keys (before they needed a key without passphrase) and their bind mounts are the server's folders. On DockGate's own host they go to `/opt/stacks/<name>`. **Edit YAML** and the **Files** tab work on that folder. "In DockGate" is still a choice on this host.

---

## [2.93.83] - 2026-12-02

### Added
- **Folder and Git deploys on DockGate's own host go "On the server": `/opt/stacks/<name>`.** When `/opt/stacks` is mounted (see 2.93.82), a new local project's files land there - a folder upload is copied in, a Git deploy is cloned straight into it - and Compose runs there, so `./data` bind mounts are the real folders on the host. DockGate keeps only its record. Update from Git works on such a checkout, and **Delete... with files** removes that project folder (only one DockGate created, never the `/opt/stacks` folder itself or an adopted one).

---

## [2.93.82] - 2026-12-02

### Added
- **"On the server" for DockGate's own host: `/opt/stacks`.** DockGate's `docker-compose.yml` now mounts `/opt/stacks` at the same path inside the container, and `GET /api/compose/places` tells where a new project's files can go: on the server (this host: `/opt/stacks/<name>`; an SSH server: `~/.dockgate/projects/<name>` or a folder you choose) or in DockGate. Projects kept in DockGate's own folder have a known limit: a relative bind mount such as `./data` points at a folder that only exists inside DockGate's container, so the service sees an empty folder - a project in `/opt/stacks` does not have this problem. **Update DockGate's compose file and restart it to use this.**

---

## [2.93.81] - 2026-12-02

### Fixed
- **Two Git updates of one stack could run at the same time.** The same update sent twice (a double click), or a webhook / schedule arriving during an update, ran git twice on the same folder: a second backup, or a failure on git's `index.lock`. Now one Git update runs per stack at a time; the other is refused with "A Git update of ... is running" (a preview is used once).

---

## [2.93.80] - 2026-12-02

### Fixed
- **Access errors lost their hint** (since 2.93.72). When the repository refused DockGate (an expired token, no SSH key), Sync, Pull, the schedule, the webhook and the Update from Git window showed only git's text again. They now say what to do, as before: Git > Access... on the stack's page.

---

## [2.93.79] - 2026-12-02

### Fixed
- **Skipped updates filled the Git history.** A schedule that could not update a stack (its copy has changes of its own) wrote a new "skipped" row every run, and after a day or two the rows with **Undo** were out of reach. The same refusal again - same commits, same reason - no longer adds a row; a new commit upstream does.

---

## [2.93.78] - 2026-12-02

### Fixed
- **Go back was undone by the next scheduled sync.** After going back to an earlier commit (or an Undo), the schedule, a webhook or Update all pulled the newer commit again within the hour. Now such a stack is **held** at the commit it was put back to: automatic updates leave it (and report it as held, not as a failure), the Git tab shows the hold, and an update by hand in Update from Git ends it.

---

## [2.93.77] - 2026-12-02

### Fixed
- **An update could delete a file outside Git that was in the way of a new folder.** When the new commits add a folder (say `data/seed.sql`) and the server has a file outside Git with that folder's name (`data`, even an ignored one), Pull or Force pull removed the file. Such files - and a folder outside Git where the update adds a file of that name - now block the update with their names, and nothing is changed.

---

## [2.93.76] - 2026-12-02

### Fixed
- **Undo of a Force pull could lose changes made after it.** Undo went back to the backup without keeping what the copy had at that moment, so a file edited on the server after the Force pull was lost. Undo now keeps the current state in a new backup first (it shows in the history, so an Undo can be undone too). Two backups made in the same second also get two names instead of the second replacing the first.

---

## [2.93.75] - 2026-12-02

### Added
- **Help: Update from Git.** The Projects guide explains the window (what the preview shows, Pull, Force pull with its backup and Undo, branch change, Go back, starting again), the Git tab and its history, that files outside Git are never touched, that schedules / webhooks / Update all never force, and the new messages with their fixes.

---

## [2.93.74] - 2026-12-02

### Added
- **Update from Git window.** Every Git action of a stack opens one window: it first shows what is new (commits, files that change) and what the server copy has of its own (changed files, commits only there, files outside Git that are never touched), then offers **Pull** (forward only - greyed out with the reason when not possible) or **Force pull** (lists what is replaced; a backup is kept), a **branch** change, and "start the stack again" as a choice. Sync, Pull, Force pull, the UPDATE badge and the Settings row all open it.
- **Git tab on a stack's page**: repository, branch, the deployed commit and the history of every update (by hand, schedule, webhook, Update all) with **Undo** for a Force pull and **Go back** to the commit before an update.
- **Git ▾ > Update all from Git...** previews every Git stack of the server and pulls the ones that can move forward; the others say why and open on their own window. It replaces "Sync and deploy every Git stack", "Pull every Git stack" and "Manage Git repositories".

---

## [2.93.73] - 2026-12-02

### Changed
- Update from Git: DockGate's own record files in a project folder (`.dockgate-*.json`) are no longer counted as "files outside Git" in the preview.

---

## [2.93.72] - 2026-12-02

### Changed
- **Every Git update now goes through one engine and is recorded.** Pull, Sync, Sync all, Pull all, the stack webhook and scheduled Git sync all use the same update: they move forward only, a **Force pull / Force sync** keeps a backup branch (and a patch of uncommitted changes) first, and each update is written to the project's Git history - also when it was skipped because the server copy has its own changes. A scheduled sync that skips a project now says which one and counts as needing attention. **Pull (files only)** no longer marks the commit as deployed - only a successful start does.

---

## [2.93.71] - 2026-12-02

### Added
- **API: Update from Git** (the window comes next): `POST /api/compose/:project/git/preview` shows what an update would do (incoming commits, changed files, the server copy's own changes; also for another branch or an earlier commit), `POST .../git/update` runs the previewed Pull or Force pull (with backup) and optionally redeploys, `POST .../git/undo` restores a Force pull's backup, and `GET .../git/history` lists every update of the project.

---

## [2.93.70] - 2026-12-02

### Added
- **Groundwork for "Update from Git"** (not visible yet): one Git engine that previews an update (incoming commits, files that change, the server copy's own changes), pulls only forward, force-pulls with a backup branch and a patch of uncommitted changes (Undo), changes the branch, never touches files outside Git and refuses an update that would write over one, and works only at the top of the project's own checkout.

---

## [2.93.69] - 2026-12-02

### Fixed
- **Sync of a remote Git project with several stacks started only the first one, in the wrong folder.** Sync and Sync all ran one compose file in the repository's root folder instead of the deploy's stacks. They now start every stack of the deploy in its own folder, as the first deploy did.

---

## [2.93.68] - 2026-12-02

### Fixed
- **A multi-stack deploy could take over an existing project.** Each stack of a folder or Git deploy becomes a project with its own name, but only the first name was checked: a stack named like an existing project rewrote that project's record and recreated its containers from the new file. Every stack name is now checked (and two stacks can not share a name).

---

## [2.93.67] - 2026-12-02

### Fixed
- **Sync of a project connected to Git on this host could start it on another server.** For a project adopted or connected from a folder (and for Pull of a folder path), the Compose start read the server from the header at that moment; with another server in the header (or a switch during the pull) the containers started there. Local projects now always start on DockGate's own Docker.

---

## [2.93.66] - 2026-12-02

### Fixed
- **A Sync whose Compose start failed still counted as deployed** (since 2.93.61). The new commit was recorded before Compose ran, so the update badge disappeared and the scheduled sync never tried again while the old containers kept running. The commit is now recorded only after Compose started it (Sync, Sync all).

---

## [2.93.65] - 2026-12-02

### Fixed
- **Sync, webhook and scheduled sync failed for projects deployed with the branch field left empty** (since 2.93.61). DockGate then asked the repository for a branch named `main`, which fails for a repository whose default branch is `master` or another name. An empty branch now means the repository's default branch again.

---

## [2.93.64] - 2026-12-02

### Fixed
- **A remote Git deploy started Compose in a wrong folder.** The compose file found in the clone was sent with its full path, and DockGate ran Compose in `<clone>/<clone path>` (a folder that does not exist). It now runs in the clone folder.
- **Up / Restart of a project written in the editor (or from a template) on a remote server went to a wrong folder.** Such a project keeps its files in DockGate, but these actions tried to `cd` into DockGate's folder path on the server. They now run from DockGate's folder, as the first deploy did.

---

## [2.93.63] - 2026-12-02

### Fixed
- **Sync all / Pull all reached projects of other servers.** They took every Git project DockGate keeps, whichever server it belongs to, while saying "on this server". They now act only on the projects of the server they are run for.

---

## [2.93.62] - 2026-12-02

### Fixed
- **Sync and Sync all reset a server's checkout without asking.** For a project connected to Git (adopted, or connected from a folder), Sync fell back to `git reset --hard` when the server's copy had its own commits or changes, and Sync all did that for every project - the work on the server was lost. Now both stop for such a project and say why; Sync all goes on with the others and lists the skipped ones. **Force sync** on the project itself still resets when that is what you want.

---

## [2.93.61] - 2026-12-02

### Fixed
- **Git Sync deleted files of a local project and reset remote ones without asking.** Sync of a project DockGate deployed from Git re-cloned a local project over its folder (an `.env` or data folder inside it was lost) and ran `git reset --hard` on a remote one (changes made on the server were lost). Sync now updates the checkout where it is: fast-forward to the new commit, files outside Git stay. When the server's copy has its own changes, Sync stops and says so; **Force sync** replaces only the changed tracked files. A local project's Sync, scheduled sync and webhook now always run on DockGate's own Docker, whatever server the header shows.

---

## [2.93.60] - 2026-12-02

### Fixed
- **A new deploy could delete an existing project's files.** Deploying under the name of a project that was not running (stopped, or only prepared) replaced its folder, and a remote Git deploy ran `rm -rf` on its target folder first. Now a new deploy is refused when DockGate already keeps a project with that name (the message says on which server), and a remote deploy is refused when its folder on the server is not empty - use "Already on the server" (Adopt) or Connect to Git for a folder that is there. Nothing is deleted.

---

## [2.93.59] - 2026-12-02

### Fixed
- **"update check failed" for images built on the server (Docker 29).** With Docker's containerd image store a locally built image has a registry-style digest too, so DockGate asked Docker Hub about it and showed *update check failed*. DockGate now reads the image's identity (built or pulled, Docker 29 and newer): a built image is shown as *built here*, with no registry lookup. Pulled images are checked as before; older Docker versions work as before.

---

## [2.93.58] - 2026-12-02

### Fixed
- **Servers > Users > Remove a key: the same place sent twice reported a false failure** ("Key not found" after the first removal). Each place is now handled once.

---

## [2.93.57] - 2026-12-02

### Fixed
- **Servers > Users > Add a key: the user DockGate connects as is checked like any typed name** before it goes into a command; a name that is not a plain user name is refused on that server.

---

## [2.93.56] - 2026-12-02

### Changed
- **Servers > Users: a locked server's column now opens it from its heading.** The heading has a **locked - open** button (it says the server needs its access password in this session); before, only the note under the table had the link.

---

## [2.93.55] - 2026-12-02

### Fixed
- **Help: Servers > Users was missing from the guide.** The Servers page of the guide now has a Users section (the table, Add a key..., Remove a key..., what is never removed, locked and unreadable servers) and its errors with fixes; the access password notes say it covers Servers > Users too.

---

## [2.93.54] - 2026-12-02

### Fixed
- **Servers > Users > Remove a key: one odd user name stopped the whole removal.** A place whose user has a name DockGate does not touch (e.g. `host$`) is now shown as refused in the search, and if it is sent anyway only that place fails - the others are still removed.

---

## [2.93.53] - 2026-12-02

### Fixed
- **A hand-written SFTP block lost its arguments.** A `Match User` block written by hand with `ForceCommand internal-sftp -d /srv/up -u 0027` and the other three SFTP lines was read as DockGate's own SFTP rule, so the next SSH rule change rewrote it without `-d` / `-u`. Blocks are now compared line by line in full; such a block is kept exactly as written.

---

## [2.93.52] - 2026-12-02

### Fixed
- **Edit: choosing a role for a user whose sudo comes from /etc/sudoers silently kept that sudo.** The dialog now says that the user keeps full sudo (DockGate does not edit /etc/sudoers), that the rest of the role is applied, and that the sudo line is removed with visudo.

---

## [2.93.51] - 2026-12-02

### Fixed
- **Add user: the Sudo and Docker switches could say something other than what the role applied.** With a role chosen, the switches were still clickable but ignored (Admin with Sudo switched off still got passwordless sudo). A role now sets the switches to its values and locks them; Custom unlocks them.

---

## [2.93.50] - 2026-12-02

### Fixed
- **Servers > Users > Add a key: an empty user name added the key to the user DockGate connects as** (often an admin) on every ticked server. Choosing "This user" now needs a name, and the API refuses an empty `user` (only a missing or `null` user means the user DockGate connects as).

---

## [2.93.49] - 2026-12-02

### Added
- **Servers > Users: users and SSH keys on every server.** A new tab next to Servers shows every user on every server - the role its rights match, locked, how many keys, DockGate's own user - with "-" where a user does not exist. **Add a key...** puts one public key on a user (or on the user DockGate connects as) on the servers you tick; **Remove a key...** finds a key by fingerprint or public key on every server and removes it from the places you tick (DockGate's own key and the last key with password login off cannot be ticked). Servers with an access password you have not typed in this session are listed but not read or changed.

---

## [2.93.48] - 2026-12-02

### Added
- **API: one SSH key across servers** - `POST /api/fleet-users/keys/add` adds a public key to a user (or to the user DockGate connects as) on the chosen servers, never creating users; `POST /api/fleet-users/keys/find` finds a key by fingerprint or pasted public key on every server and user; `POST /api/fleet-users/keys/remove` removes it from the chosen places. Each server answers on its own (added / already there / no such user / removed / refused / locked / error). The single-server guards stay: DockGate's connection key and the last key with password login off are refused there. Writes are audited per server like Users & keys, so account alerts do not report them as changes outside DockGate.

---

## [2.93.47] - 2026-12-02

### Added
- **API: users on every server** - `GET /api/fleet-users` reads the users (role inputs, lock state, SSH keys) of every remote server, at most 4 at a time. A server with an access password that this session has not typed is not read and shows as `locked`; a server that cannot be reached shows its error while the others still answer.

---

## [2.93.46] - 2026-12-02

### Fixed
- **Security: the last step of a keys rewrite could still be redirected into a directory.** If a user turned `authorized_keys` into a directory or a link to one (e.g. `/root/.ssh`) right before DockGate put the new file in place, the file was moved *into* that directory, owned by the user. The new file now replaces the name itself (`mv -T`): a link is replaced, a directory makes the step fail.

---

## [2.93.45] - 2026-12-02

### Fixed
- **Security: the 2.93.43 link check could still be raced.** A user with a shell could swap `authorized_keys` or `.ssh` for a link between DockGate's check and its write, or use a hard link to a root file, and get root to write or take ownership of that file. Adding and removing keys, key options and offboarding now open the old file once and check the opened file itself (a plain file of that user, one name), build the new file in a root-only folder inside `.ssh` and rename it into place, so nothing is written through a link. A keys file that is a link, a hard link, a FIFO or owned by someone other than the user is refused with a message; fix it on the server (`chown <user> ~<user>/.ssh/authorized_keys`) and retry.

---

## [2.93.44] - 2026-12-02

### Added
- **Users & keys: roles and Offboard.** Add user and Edit have a **Role** choice - Admin (sudo without a password, Docker, logs), Developer (Docker and logs, no sudo), Logs reader, SFTP only - that sets the rights in one go; the Role column says which role a user's rights match. Each user has an **Offboard...** button (lock, end sessions, remove keys with a copy kept on the server, revoke sudo / Docker / logs; the account and home stay).

---

## [2.93.43] - 2026-12-02

### Fixed
- **Security: root could be made to write through a link in a user's home.** Adding, removing or changing SSH keys and offboarding run as root inside the user's `.ssh`; a user who replaced `.ssh` or `authorized_keys` with a symbolic link (e.g. to `/etc/sudoers.d/...` or `/root/.ssh/authorized_keys`) could get root to write or change that file. These steps now refuse a symbolic link there and leave everything untouched. Offboarding also no longer writes its backup next to the keys: the old file is copied to `/var/lib/dockgate/offboard/<user>.authorized_keys.<time>` (root only), and the new file is created fresh and moved into place.

---

## [2.93.42] - 2026-12-02

### Added
- **Offboard a user** (`POST /api/servers/:id/users/:name/offboard` with `confirm: true`): one step locks the account, ends its sessions, removes its SSH keys (comment lines kept, the old file kept as `authorized_keys.dockgate-offboard`), revokes sudo, takes it out of the docker group and stops it reading logs. The account and its home stay. Refused for root, the user DockGate connects as, the last admin and sudo from /etc/sudoers; if a step fails, the message says which ones already finished.

---

## [2.93.41] - 2026-12-02

### Added
- **SSH login: SFTP only.** A user can be limited to file transfer over SFTP (no shell, no tunnels, no terminal) - in Edit > SSH login and through `POST .../users/:name/ssh` with mode `sftp`. It is applied like the other SSH rules (checked with sshd, 120 s rollback); refused for the user DockGate connects as and for the last admin, and an SFTP-only admin no longer counts as one who can administer the server.

---

## [2.93.40] - 2026-12-02

### Fixed
- **Saving key options removed a partial forwarding limit**: a key with only `no-port-forwarding` lost it on any save. The dialog now sends only the fields you changed, so a limit or a `from=` with host names that you did not touch stays as it is.
- **An allowed-from range like `192.168.1.10/24` locked the key out from everywhere** (sshd refuses the whole key when one entry has host bits). Such entries and invalid addresses are refused; write the network, e.g. `192.168.1.0/24`.
- **DSA keys (now listed) counted as a way to log in**, so the last real key could be removed or limited while password login was off. The last-key checks count only keys that can log in: not DSA, not RSA under 1024 bits, not expired, not forced-command. DSA keys are not part of the account-alert picture either.
- Key options: the key is found by position (a copy of its base64 inside an option no longer confuses it), `restrict` is read correctly and turning forwarding on for a `restrict` key is refused, only `\"` counts as an escape inside quotes (as in OpenSSH), the user name in the dialog title is escaped, and the end date says it ends at midnight server time.

---

## [2.93.39] - 2026-12-02

### Added
- **Users & keys: key options and weak keys.** Each key in a user's Keys dialog has **Options...** - allowed from (IP addresses / CIDR ranges), last day it works, no forwarding - and badges for them; weak (DSA, RSA under 2048 bits) and expired keys are marked there and in the SSH keys table.

---

## [2.93.38] - 2026-12-02

### Added
- **API: SSH key options** - `PUT /api/servers/:id/users/:name/keys/options` with `{ fingerprint, from, expires, noForwarding }`: the IP addresses / CIDR ranges a key may log in from, the last day it works (OpenSSH 8.2+) and no port / agent / X11 forwarding. Only that key's line changes; its other options and comment stay. Refused: a source or end date on the key DockGate logs in with, and on the last key while password login is off.

---

## [2.93.37] - 2026-12-02

### Added
- **Weak SSH keys are flagged**: DSA keys (which were not shown at all and can now be seen and removed) and RSA keys under 2048 bits. Groundwork for key options: DockGate reads each key's `from=`, `expiry-time=`, forwarding and `command=` options.

---

## [2.93.36] - 2026-12-02

### Fixed
- **A look at a server that timed out or could not use sudo was taken as "no users, no keys"**: the next good look then alerted every account as "added outside DockGate". A look that did not finish now changes nothing; a key file that could not be read keeps its last known keys.
- **A key with a forced command such as `command="/bin/bash"` was not watched** (it is a full shell). Only git-hosting keys (gitlab-shell, Gitea, Forgejo, Gogs, gitolite, git-shell) are left out now.
- No duplicate alerts when a look takes longer than 10 minutes; a server is not looked at while a DockGate job is changing it; a failed deploy-user wizard or Add user counts as DockGate's own change; another machine behind the same server id (or a deleted and re-added server) starts a new picture.
- Root logins are read from journald (root-run sshd only, precise times) whenever it answers, looking 30 minutes back so a server clock behind DockGate's does not hide one; a root key connection whose key DockGate cannot read turns root-login alerts off for that server.
- One message per kind and server per look (with a list), retried when sending fails; Telegram text is escaped (a user name like `x<y` no longer stops the alert); one `sudo` call per look instead of one per user; a server that cannot be reached is logged once, not every 10 minutes; servers with notifications off are not looked at.

---

## [2.93.35] - 2026-12-02

### Added
- Settings > Notifications explains when each account alert fires; the account check runs 2 minutes after DockGate starts, then every 10 minutes.

---

## [2.93.34] - 2026-12-02

### Added
- **Account alerts** (Settings > Notifications, all on): *Root logged in over SSH*, *User account added outside DockGate* and *SSH keys changed outside DockGate*. Every SSH server is looked at every few minutes with one light read (no `sudo -l`); changes DockGate made itself and its own root logins are left out (when DockGate logs in as root with a password, root logins cannot be told apart and are not alerted). The first look of a server only remembers what is there.

---

## [2.93.33] - 2026-12-02

### Added
- Groundwork for account alerts: DockGate can tell what changed on a server since its last look - users added, SSH keys added or removed, root SSH logins - leaving out what DockGate itself changed and its own root logins.

---

## [2.93.32] - 2026-12-02

### Fixed
- **A login attempt could forge a login in Activity**: a user name such as `Accepted password for bob from 6.6.6.6 port 1` made sshd log a line DockGate read as bob logging in. Only whole sshd messages from sshd itself are read now (root-run sshd in journald), and names with spaces are dropped.
- **Activity did not reach 30 days back**: the line cap was spent on every user (and on DockGate's own logins and brute force) before keeping the chosen one, journald was used even where it only keeps the current boot, and only the current auth.log was read. Lines are now filtered to the user on the server first; rsyslog files are preferred, rotated and `.gz` ones included; events older than 30 days are dropped; syslog times use the server's time zone; the dialog shows how far back it really reaches.
- **End all sessions killed every process of the user**, including containers and services running as that uid, then reported a failure and left no audit entry. It now ends login sessions only (logind and the SSH sessions), leaves services and containers alone, and is always audited.
- Activity: a refused login is "Refused (not allowed or unknown user)" (blocked users look like unknown ones to sshd) and counted once; logins show the key used. Sessions: read with sudo, the terminal is re-checked before ending, multiplexed titles are read, and DockGate's possible own connection is labelled as such.

---

## [2.93.31] - 2026-12-02

### Added
- **Users & keys: open sessions and activity.** A new *Open SSH sessions* table shows who is logged in now (terminal, address, for how long) with **End** (never DockGate's own connection). Each user has **Activity...**: SSH logins (logged in with a key or password, wrong password, key refused, no such user) and sudo commands of the last 30 days, when each key was last used, and **End all sessions...**.

---

## [2.93.30] - 2026-12-02

### Added
- **API: end SSH sessions** - `POST /api/servers/:id/users/sessions/:pid/end` closes one session (checked on the server to still be that user's SSH session; DockGate's own connection is refused) and `POST .../users/:name/end-sessions` ends every session and process of a user (refused for root and the user DockGate connects as) - for example after narrowing its sudo, whose open sessions would otherwise keep group sudo.

---

## [2.93.29] - 2026-12-02

### Added
- **API: user activity** - `GET /api/servers/:id/users/:name/activity` gives the user's SSH logins (accepted, failed, invalid user; method, address, key) and sudo commands of the last 30 days, newest first, and when each key last logged in; read from journald, or from /var/log/auth.log / /var/log/secure. `GET .../users/sessions` lists open SSH sessions, DockGate's own marked. Nothing of it is logged or stored by DockGate.

---

## [2.93.28] - 2026-12-02

### Added
- Groundwork for user activity: DockGate reads SSH logins (accepted, failed, invalid user, with the key used), sudo commands and open SSH sessions from journald, rsyslog or classic syslog lines and `ps` / `who`.

---

## [2.93.27] - 2026-12-02

### Fixed
- **"Services only" sudo could do far more than restart services**: its `systemctl start *` rule also allowed targets (reboot, rescue, emergency), templates (`modprobe@...`), `debug-shell.service` (a root shell on the console), any option, and stopping ssh, fail2ban or the firewall. The level is now a list of services you name: exactly `start`, `stop` and `restart` of those, with ssh, fail2ban, the firewall, cron, targets and templates refused; a server without systemd is refused before anything changes.
- **The check after setting a sudo level accepted a leftover rule** that DockGate cannot see (a `User_Alias`, LDAP, a line in /etc/sudoers): the user kept full sudo while DockGate said it was narrowed. Now "full, asks for the password" fails if any NOPASSWD rule remains, and "services" fails if any other rule remains, saying so.
- Narrowing sudo that came from a group now says it takes effect at the user's next login (sessions already open keep group sudo until they end).
- The Edit dialog saves the sudo level first and, when a later part fails, says which parts were already saved; *Read logs* is checked after the change and its help says the logs show every user's sudo commands and failed logins.

---

## [2.93.26] - 2026-12-01

### Added
- **Users & keys: sudo level per user.** Edit has a *Sudo* choice - No sudo, Full without a password, Full asking for the password, Start / stop / restart services only - that replaces the user's other sudo sources with one DockGate rule, a *Read logs* switch (adm and systemd-journal groups, read only, no sudo), and says that the docker group is root-equivalent. The Role column shows *Services only* and *Custom sudo* for sudo set up some other way.

---

## [2.93.25] - 2026-12-01

### Added
- **API: sudo level and log access** - `PUT /api/servers/:id/users/:name/sudo` with `{ level }` (`none`, `nopasswd`, `password` or `services`) and `PUT .../logs` with `{ on }`. The user DockGate connects as keeps full sudo without a password, the last admin keeps full sudo, `password` needs a password set, and sudo from `/etc/sudoers` is not changed. Setting the same level again changes nothing.

---

## [2.93.24] - 2026-12-01

### Added
- API: each user in `GET .../users` carries `sudoLevel` (`none`, `nopasswd`, `password`, `services`, or `other` for sudo set up some other way) and `logs` (member of `adm` or `systemd-journal`).

---

## [2.93.23] - 2026-12-01

### Added
- Groundwork for sudo levels: DockGate can write a user's sudo as full without a password, full asking for the password, or start / stop / restart services only (no `systemctl status` / `edit`, whose pager or editor would give a root shell), after removing the user's other sudo sources; and give read access to logs through the `adm` and `systemd-journal` groups instead of sudo.

---

## [2.93.22] - 2026-12-01

### Fixed
- **DockGate could lock itself out from Account...**: "ask for a new password at the next login" or a password max age on the user DockGate connects as made sshd refuse every command, and changing the password DockGate logs in with made its stored one wrong. These are refused now.
- **A rename that could not finish left a half-renamed user** and kept the old name's DockGate sudo rule. A taken user, home, group or DockGate sudo file for the new name is now refused before anything changes, the sudo rule is moved new-file-first, and if a later step still fails the message says the rename happened and which step is left (DockGate's keys follow the new name).
- **With a non-root connection (the deploy user) "usermod is not installed" was reported on Debian** and nologin was not offered: tools and nologin are now found through sudo / by path.
- **Busybox:** "ask for a new password" checks for `chage` before the password changes, and removing a password writes `*` (a later Unlock can no longer bring the old one back).
- **"Access until" unlocked a locked account** and cut access one day early. It is refused on a locked account (Unlock first), and the date you pick is now the last day with access.
- **Password max age** is refused for a user without a password and for the last admin (an expired password blocks key logins too); removing the password of a user whose sudo asks for it is refused; DockGate's own user only gets sh, bash, dash, zsh, ksh or ash as shell; the shell list always shows the current shell, so Save never changes it by accident.

---

## [2.93.21] - 2026-12-01

### Added
- **Users & keys: Account... for each user** - set or reset the password (typed twice, optionally "change at the next login"), remove only the password when the user has an SSH key, password max age, access until a date, login shell and rename, each saved on its own. Root gets the password part only. The User column shows "access until ..." and when the password expires or must be changed.

---

## [2.93.20] - 2026-12-01

### Added
- **API: rename a user** - `POST /api/servers/:id/users/:name/rename` with `{ newName }`. The home moves when it is `/home/<name>`, the own group follows, DockGate's sudo rule and the SSH keys DockGate made move to the new name. Refused while the user is logged in or runs processes, for root and the user DockGate connects as, for a taken name or one with a leftover SSH rule, and when the user has an SSH rule or sudo from a file that names it (turn those off first).

---

## [2.93.19] - 2026-12-01

### Added
- **API: login shell** - `PUT /api/servers/:id/users/:name/shell` with `{ shell }`, one of the shells the server lists in `/etc/shells` or `nologin` (`GET .../users` returns them as `shells`). `nologin` is refused for the user DockGate connects as and for the last admin.

---

## [2.93.18] - 2026-12-01

### Added
- **API: password max age and access until a date** - `PUT /api/servers/:id/users/:name/account` with `{ maxDays, expires }` (`maxDays` 1-3650 or null for no limit; `expires` YYYY-MM-DD after today, or null for no end). Each user in `GET .../users` now carries `passwordMaxDays`, `passwordChangedDay` and `expiresDay`. An end date is refused for root, for the user DockGate connects as and for the last admin. A server without `chage` / `usermod` gets a clear error.

---

## [2.93.17] - 2026-12-01

### Added
- **API: remove only a user's password** - `DELETE /api/servers/:id/users/:name/password`. SSH keys keep working. Refused for root, for the user DockGate logs in as with a password, and for a user without an SSH key (that would leave no way to log in - lock the account instead).

---

## [2.93.16] - 2026-12-01

### Added
- **API: set or reset a user's password** - `PUT /api/servers/:id/users/:name/password` with `{ password, mustChange }` (8-256 characters, one line; `mustChange` asks for a new one at the next login). The password goes to `chpasswd` on its standard input only: it is in no command, log, audit entry, job output or response. On servers with account expiry (shadow-utils) a locked account stays locked; on busybox, where Lock only locks the password, a new password unlocks it.

---

## [2.93.15] - 2026-12-01

### Changed
- Security changes on a server can now pass input to a command on its standard input instead of the command line (groundwork for setting passwords, which must never appear in a command or a log).

---

## [2.93.14] - 2026-12-01

### Fixed
- **A `DenyUsers` pattern or a `Match` block written by hand in DockGate's sshd file** (for example `DenyUsers *@203.0.113.0/24`, `Match Group admins`) made every Access & SSH save fail with "Invalid username in SSH rules", and a per-user save dropped it. They are now kept as written.
- **Setup > SSH hardening appended its settings after the per-user `Match` blocks**, so they applied to that user only or made `sshd -t` fail. They now go before the first `Match` line.
- **A new account could inherit the SSH rule of a deleted one with the same name** (a blocked rule even broke the deploy user's key-login proof). Creating such a user or deploy user is refused until the rule is cleared; Users & keys lists rules left from deleted accounts with **Clear**.
- **An admin blocked from SSH still counted as one who can administer the server**, so the last admin who could log in could be locked, deleted or lose sudo. Blocked admins no longer count.

---

## [2.93.13] - 2026-12-01

### Added
- **After a deploy user is created, DockGate offers to lock the previous admin** (for example `ubuntu` on a cloud server) - only once DockGate's new key login was proven, never for root (that is the root login setting) and as Lock, which Unlock undoes. The Setup log says the same when the deploy user is created there.

---

## [2.93.12] - 2026-12-01

### Added
- **Users & keys: SSH login per user.** The table's new *SSH login* column shows *Keys only*, *Keys and password* or *Blocked* for each user, marked *(rule)* when it is set for that user (and *no password set* when a password would be allowed but the user has none). **Edit** has an *SSH login* choice - Server default, Keys only, Keys and password, Blocked - applied as a guarded SSH change with a new login and the 120 s rollback (needs OpenSSH 8.2+). Root's row has **Edit** for root's SSH login (the same setting as Access & SSH > Root login).

---

## [2.93.11] - 2026-12-01

### Added
- **API: each user carries its SSH login** - `GET /api/servers/:id/users` gives `sshRule` (the DockGate rule, or null) and `sshLogin` (what applies: `blocked`, `keys` or `password`; root follows the root login setting), and `perUserSsh` says whether the server's OpenSSH (8.2+) allows per-user rules.

---

## [2.93.10] - 2026-12-01

### Added
- **API: SSH login per user** - `POST /api/servers/:id/users/:name/ssh` with `{ mode, confirm: true }`, mode `null` (server default), `keys` (keys only), `password` (keys and password) or `blocked`. It runs like other SSH changes: checked with `sshd -t` and `sshd -T` for that user and DockGate's own, applied with the 120 s rollback and a new login. Refused: blocking DockGate's own user, blocking the last admin who can log in, keys only for a user without a login key, and OpenSSH older than 8.2. Rules for users no longer on the server are dropped at the next save; global SSH changes keep the rules.

---

## [2.93.9] - 2026-12-01

### Added
- **SSH changes check each affected user before they apply.** After `sshd -t`, DockGate asks sshd for the effective settings of the changed user and of its own user (`sshd -T -C user=...`): the password setting and whether the user is denied must be what was asked, or the previous file is put back and nothing is applied.

---

## [2.93.8] - 2026-12-01

### Added
- **Groundwork for SSH login per user:** DockGate's sshd file can hold per-user rules - a `DenyUsers` line for blocked users and a `Match User` block for each "keys only" or "keys and password" user, always at the end of the file. Nothing uses them yet.

---

## [2.93.7] - 2026-12-01

### Fixed
- **Giving sudo to a user with a dot in the name (`ali.zeynalli`) said "saved" but did nothing**: sudo skips files with a dot in `/etc/sudoers.d`. DockGate's file is now `90-dockgate-ali_zeynalli`, and granting sudo checks with `sudo -l` that it took effect.
- **On a server whose language is not English, turning sudo off always reported "sudo is still granted"** and the users page lost the sudo level. sudo is now asked in the C locale.
- **The "last sudo user" protection counted users with limited sudo** (for example Docker only), so the last real admin could be locked, deleted or lose sudo. It now counts full sudo only, and a limited-sudo user can be locked while one admin remains.
- **Editor and package backups in `/etc/sudoers.d`** (`*~`, `*.dpkg-old`) were shown as sudo sources and a `~` file blocked turning sudo off. Files sudo ignores are now ignored here too.
- **Keys with a forced command** (git hosting such as GitLab's `git` account) counted as a way to log in: removing the last real login key was allowed while password login was off, and such accounts below UID 1000 were listed as people. They no longer count.

---

## [2.93.6] - 2026-12-01

### Changed
- **Users & keys says what sudo each user has and where it comes from.** The Role column reads *Admin (sudo, no password)*, *Admin (sudo)*, *Limited sudo* or *Standard*, with the source under it: a group, DockGate, cloud-init, a sudoers.d file or /etc/sudoers. The Edit dialog lists the same sources; when sudo comes from /etc/sudoers the switch is locked and says to remove it there with visudo.

---

## [2.93.5] - 2026-12-01

### Fixed
- **Users & keys missed real accounts with a UID below 1000** (made by hand or on older systems, e.g. UID 500). Such an account is now listed when it has a login shell and a password or an SSH key; `UID_MIN` is read from `/etc/login.defs`. System accounts that cannot log in stay hidden.

---

## [2.93.4] - 2026-12-01

### Fixed
- **Turning sudo off for a user did not remove sudo that came from somewhere else than DockGate.** Sudo given by cloud-init (`/etc/sudoers.d/90-cloud-init-users`) or another sudoers.d file stayed. Now only that user's lines in such a file are commented out (`# disabled by DockGate:`), with a backup that is put back if `visudo -c` rejects the result; a user is also taken out of any group whose `%group` line gives sudo. Afterwards DockGate checks with `sudo -l` that the user has no sudo left. Sudo from `/etc/sudoers` itself is not changed: DockGate says to remove it there with visudo.

---

## [2.93.3] - 2026-12-01

### Fixed
- **Users & keys showed "ubuntu" on a cloud server as Standard although it has full sudo.** Its sudo comes from `/etc/sudoers.d/90-cloud-init-users`, and DockGate only looked at the sudo / wheel / admin groups and its own file. DockGate now asks sudo itself (`sudo -l -U`) for every user, so sudo from any sudoers file, a `%group` line or `/etc/sudoers` counts. Each user also carries where it comes from (group, DockGate, a sudoers.d file or /etc/sudoers) and whether it is full sudo without a password, full sudo with a password or limited to some commands. Without sudo on the server the group rule is used as before.

---

## [2.93.2] - 2026-12-01

### Fixed
- **Users & keys: Edit, Lock, Delete and SSH keys failed for existing users whose name has an uppercase letter, a dot or a leading digit** (`Ali`, `ali.zeynalli`) with "Invalid username". Existing accounts are now checked with a wider, still shell-safe rule; new user names keep the strict lowercase rule.

---

## [2.93.1] - 2026-12-01

### Fixed
- **Setup > Deploy user did nothing when DockGate connected as a non-root user** such as `ubuntu` on a cloud server. It said "already present - DockGate connects as ubuntu" and ignored the name typed in the Run dialog. Now the typed name is created and DockGate switches to it; the step is skipped only when DockGate already connects as that same user. A preset re-run that does not ask for a name still keeps a non-root key login as it is, so it never adds an admin account nobody asked for.

---

## [2.93.0] - 2026-11-27

### Added
- **Networks list**: search (name, subnet, gateway, a container on it), filter by driver, **Unused only**, sort by name, most used or driver, and **Remove unused (N)...**. The list redraws only when something changed, so an open menu or a half typed search is no longer lost every 15 seconds.
- **Create network** is complete:
  - **Parent interface** for macvlan and ipvlan, read from the server (before, such a network could not reach the LAN), and the ipvlan mode.
  - **IPv6 subnet** and gateway.
  - MTU, bridge name, traffic between containers, outgoing NAT, labels.
- **Subnet check while you type**: overlapping another Docker network (Docker refuses it), or the server's own networks and routes such as a LAN or a VPN (Docker allows it, the server would lose that network; **Create it anyway** to go on). **Suggest** skips both.
- **Clone** copies both subnets, options and labels.
- **A network's page**:
  - **Connect** with aliases and a fixed address.
  - **Change settings...**: subnet, gateway, range, internal, attachable, IPv6, MTU, ICC, NAT. Docker can not change a network in place, so DockGate makes it again under the same name and connects every container back with its aliases and fixed addresses (when they fit). A subnet Docker would refuse is caught before anything is disconnected. If a step fails after the removal, the old network and its containers come back. Compose, Swarm and Docker's own networks are not changed here.
  - **Can a container reach another?**: from inside a running container's network: is the name found, which address and network, does the port answer (open, refused, no answer).
  - **History**: created, connected, disconnected, settings changed.
- **Firewall notifications**, every 5 minutes for each server with UFW:
  - **Web traffic blocked by the firewall**: connections to 80 or 443 dropped, with the count, by what and from where.
  - **Docker port isolation rules left behind**.
- **Containers > Topology > Group by network**.

### Fixed
- Disconnect asks before forcing it; before, every disconnect was forced.
- A network's page read the aliases of at most 60 containers.
- The Table / Map switch showed the selected label in a color that could not be read.

---

## [2.92.0] - 2026-11-27

### Added
- **A page for each network** (Resources > Networks > a network's name). What made it (a compose project, Docker, or by hand), its settings, and every container on it with address, aliases, ports on the server and compose project. Stopped containers are listed too.
  - **Compared with the compose files**: each compose project's file (`docker compose config`) against the live network. It finds containers that should be on the network and are not, containers connected by hand, missing aliases, a different fixed address, services no longer in the file, and network settings changed in the file.
  - A fix next to each: **Compose up...**, **Make <service> again...** (only that service, because `compose up` leaves a running container alone when only its aliases drifted), **Compose up, remove old...** or **Disconnect...**. Each runs with its log on screen and reads the network again.
- **Networks > Map**: each network with its running containers grouped by compose project (Swarm tasks by service). Containers on several networks are marked, so it is clear where traffic can cross between projects.
- **Turning on Docker port isolation shows what it would do first.** Every forwarded port is walked through the live rules with the planned isolation rules in place, from the internet and from Cloudflare, and marked stays open, Cloudflare only or will close. The dialog says in red when 80 or 443 would close. It follows the ports you tick.
- After a firewall change DockGate checks that 80 and 443 still answer if they answered before, and warns otherwise.

### Fixed
- The live firewall check read DockGate's own isolation rules wrong (they are written with the target first), so a port could look open when isolation would drop it.
- The isolation dialog showed one host port per container port. Host ports forwarded to the same container port (443 of one container and 8443 of another, both to :443) are kept together, so the others are now listed on that row.
- `POST /api/compose/:project/up` takes `?recreate=<service>` and `?orphans=1`.

---

## [2.91.0] - 2026-11-27

### Added
- **Live firewall** (Server Console > Security > Live firewall). The rules as the kernel holds them, not only what UFW lists.
  - **Will this connection pass?**: an address and a port, walked through the rules the kernel uses (Docker's forwarding to a container through FORWARD, the server itself through INPUT). Shows the rule that decides and where it comes from: UFW, Docker, fail2ban (which jail), DockGate's isolation, or unknown.
  - **Needs attention**: isolation rules left behind in the live firewall, isolation in the file but not live, a kept port or a UFW route rule that is not live, Docker on its nftables backend, and connections to 80 or 443 dropped in the last hour.
  - **Remove them...** takes leftover isolation rules out of DOCKER-USER and keeps fail2ban's rules and your own.
  - The ports Docker forwards, with **Check from the internet**, the connections dropped in the last hour (from the kernel log), and every rule in order.

---

## [2.90.1] - 2026-11-27

### Fixed
- **Docker port isolation could take sites offline.** On one server the ports ticked to stay public (80 and 443 of a Caddy container) were dropped once isolation was on, and Cloudflare could no longer reach the site.
  - The ports kept public are now written into DockGate's isolation rules themselves, so they no longer depend on separate `ufw route` rules being live. Opening the honeypot's port behind isolation works the same way.
  - Before the change is kept, DockGate checks that each kept port is open in the live firewall, and that the kept ports which answered from DockGate before still answer from outside. If not, everything is put back and the reason is shown.
- **Turning isolation off, and its automatic rollback, left the rules in the live firewall.** Removing them from the UFW files and reloading did not take them out of Docker's DOCKER-USER chain. Now DockGate removes its own rules there too; fail2ban's rules and rules you added yourself stay.

---

## [2.90.0] - 2026-11-27

### Added
- **Honeypot bans on all servers** (Security > Honeypot > On all servers). What one server's honeypot catches is banned on every server that receives it, before the same address tries them. It is off until you turn it on.
  - **Shares its bans** and **Receives bans** per server. Receiving adds a small fail2ban jail, `dockgate-fleet`, that reads no log and bans on every port (Docker's published ports too, with an ipset when there is one).
  - DockGate syncs every 5 minutes, or at once with **Sync now**. A ban ends on every server when it ends where it was caught. A server that does not answer is tried again on the next sync.
  - **Never spread**: DockGate's address, every managed server's addresses, private networks and the addresses you list.
  - **Unban everywhere** for one address: out of the honeypot that caught it and out of every receiving server.
  - A large list goes in a few SSH commands per server (about 5 000 addresses each), not one per 400.
  - The page lists the servers (honeypot, sharing, receiving, bans here, last sync, problems) and the addresses spread now. Status > Overview counts the bans from other servers next to the honeypot.

### Changed
- A firewall reload, switching UFW on or changing Docker port isolation now also restarts the `dockgate-fleet` jail, so its bans on Docker ports come back too.

---

## [2.89.2] - 2026-11-27

### Removed
- **The UptimeRobot IP list** (Firewall > IP lists). DockGate checks your sites itself (Uptime), so a list for another monitoring service is not needed. Cloudflare and GitHub webhooks stay. A firewall rule that already used the list stays on the server and shows as separate addresses.

---

## [2.89.1] - 2026-11-27

### Fixed
- **Turning on Docker port isolation failed when a port was ticked.** The Firewall tab read the list of public container ports from the wrong place, so any ticked port ended in an error. It now uses the right list.
- **Docker port isolation could switch the honeypot off.** Its port was listed like any container port, and leaving it unticked closed it.
  - Now it always stays public. Its row is ticked and cannot be unticked.
  - When the honeypot is turned on while isolation is already on, it opens its own port behind the isolation. It closes it again when it is turned off.
- **Honeypot bans on Docker ports were lost after a firewall reload.** A UFW reload (or switching UFW on, or changing isolation) empties the chain where fail2ban keeps those bans. DockGate now restarts the honeypot's jail after each of these, and the bans come back with it.

### Changed
- Docs, changelog, messages and page texts use plain punctuation: hyphens instead of long dashes, commas instead of dots between items, ">" for menu paths and "->" for flows.

---

## [2.89.0] - 2026-11-24

### Added
- **Server Console > Security > Honeypot.** A fake SSH server on port 22, for a server whose real SSH has moved to another port.
  - Every address that connects to port 22 is banned on every port of the server: the host's ports and the ports Docker publishes (`DOCKER-USER`). It is banned before it finds the real SSH.
  - It records the user names and passwords tried. Every login is refused, and there is no shell.
  - A connection is written down when it opens, so port scanners that never speak SSH are banned too.
  - The page shows connections and addresses (24 hours and in all), the user names, passwords, addresses and SSH programs seen most, and the latest login attempts. Bans are in the Fail2ban tab, where an address can be let back in.
- **Turning it on checks first:**
  - the real SSH is not on 22, and DockGate connects on the new port;
  - port 22 is free;
  - Docker and fail2ban are there.
- **Then one job does the rest:**
  - builds a small image on the server (`node:22-alpine` + the honeypot, about 2 MB on top of the base);
  - starts it locked down: unprivileged user, read-only, no capabilities, 96 MB, 0.25 CPU;
  - adds `ipset` for fast bans and a fail2ban jail (one connection = banned for one day, a week or 30 days);
  - tests port 22.
  - A failed step removes everything again.
- **Never banned:** loopback, private networks, fail2ban's allowlist (DockGate's address), and the addresses you add.
- **Settings... and Turn off...** Turning it off removes the container, its image and its jail, and you choose whether its log stays.
- **Access & SSH** does not move the real SSH back to 22 while the honeypot is on.
- **Status > Overview** lists the honeypot under Security recommendations: on with its bans, or **Optional** while it is off (not counted as something to fix).

### Changed
- Security jobs get their instructions on stdin instead of on the command line. A long job no longer hits the command-line limit, and a server's password is no longer visible in the process list.

---

## [2.88.5] - 2026-11-24

### Fixed
- **Download private key said "Admin password is incorrect" when it was not clear which password it wanted.** It wants your DockGate password, the one you sign in with.
  - The dialog says so now, and the error says which password it expected.
  - The browser no longer fills a saved password into this field. It could fill a server's password.

---

## [2.88.4] - 2026-11-24

### Added
- **System > Disks > Swap.** See the server's swap (size, how much is in use, priority) and change it here.
  - **Create swap file** (4 GB by default), **Resize...** (1-16 GB) and **Turn off & remove...**.
  - Turning swap off is refused when the free RAM can not take back what is in it.
  - **Swappiness** is edited here too, in the same file as Kernel & limits.
  - Swap partitions are shown but not changed.

### Changed
- **Setup > Swap file is always 4 GB now** (before: sized to the RAM). It needs 5 GB free on the disk.

### Fixed
- **Setup > Swap file no longer runs `sysctl --system`.** That re-applied every kernel setting on the server. Now only `vm.swappiness` is applied.
- **Swappiness from Setup and from Kernel no longer fight.** Setup wrote `99-swappiness.conf`, which sorts after `99-dockgate.conf` and won at boot over a value set in Kernel.
  - Now both write `vm.swappiness` to `99-dockgate.conf`, and a swappiness already set in Kernel is kept.
  - The older file is removed when swappiness is set again.
- **A swap file the kernel does not take is removed again,** with the reason. Before, it stayed on the disk.
  - Where `fallocate` is not supported, DockGate writes the file out in full and tries again.
  - btrfs gets copy-on-write turned off.
  - On a container VPS (LXC, OpenVZ) or on ZFS, DockGate says why a swap file can not be used.

---

## [2.88.3] - 2026-11-24

### Fixed
- **The Edge agent stayed unhealthy after Docker restarted.** Docker restarted (for example an upgrade with `live-restore`) while the agent kept running, so its mount of `/var/run/docker.sock` pointed to the old socket (`connect ECONNREFUSED /var/run/docker.sock`). The agent tried again every 5 seconds for days, and Docker does not restart a container only for being unhealthy.
  - Agent 1.4.1 exits after 2 minutes without Docker (`SOCKET_GIVEUP_SEC`), and Docker starts it again with the new socket.
  - The Edge agent page shows an unhealthy agent with the reason and a **Restart** button.
- **The same "Container Unhealthy" alert came again and again** (every cooldown, for as long as the container stayed unhealthy).
  - Now it comes at once, then after 1 hour, 6 hours, and once a day after that. The alert says which one it is (#2, #3...), how long the container has been unhealthy, and when the next one comes.
  - When the container is healthy again, the next problem is told at once.
  - DockGate keeps this in its database, so a restart of DockGate does not start the alerts over. The agent does the same.
- An unhealthy `dockgate-agent` with this error now says why and what to do in its alert.

---

## [2.88.2] - 2026-11-24

### Added
- **Git > Access... for stacks DockGate did not clone** (adopted from the server, or found by their containers). DockGate had no credentials for them, so Pull and Sync used only the server user's own git setup and failed on private repositories (`could not read Username`, `Permission denied (publickey)`).
  - Choose **the server's own git setup** (the default), an **access token** (HTTPS; stored encrypted, never written into the repository) or an **SSH key** from Servers > SSH keys.
  - **Test** asks the repository for its branches.
  - Pull, Sync and Pull every stack use it. An SSH remote is reached over HTTPS for a token, and an HTTPS one over SSH for a key.

### Fixed
- **Pull, Pull every stack and Sync now update the checkout the same way:** fetch the branch, then fast-forward (or reset with Force).
  - A stack cloned with an access token pulled without it. Now the token is used.
  - git's authentication errors now say what to do (private repository, SSH key not accepted, token refused). No token shows in a message, including one written into the repository's own address (`https://token@...`).
  - A stack DockGate cloned with a token, which keeps it in its origin address, is pulled through that address as before.
- **A stack's page opened the Pull result twice and could pull twice.** When the page rendered twice in a row, its buttons got two handlers.
- **The Git ▾ menu of the stacks list says it acts on every Git stack of the server.** Its result window says so too and has **Access...** next to each failed stack.

---

## [2.88.1] - 2026-11-24

### Fixed
- **Proxies & SSL > Sites missed nginx sites when nginx's config check failed.** The cause was most often a `proxy_pass` to a removed or stopped container (`host not found in upstream`): nginx keeps running, but `nginx -T` prints nothing.
  - DockGate read only `*.conf` files then, so `sites-enabled/example.com` and other files without the extension were missed. The nginx with no sites found was then taken for an app's own web server and hidden ("Not counted as proxies").
  - Now the files are read from `nginx.conf` through every `include`, of any name, in containers, on the server itself and in stopped containers (only what nginx really loads, so `sites-available` is left out).
  - The sites are listed, and the proxy is marked red with nginx's own reason. A failing config never hides the proxy.
  - For nginx on the server itself, the message is nginx's own error instead of always "needs root"; "needs root" is shown only when the error is a permission one.

---

## [2.88.0] - 2026-11-23

### Added
- **Tools > Schedules > Back up a database.** A PostgreSQL container's database (or all of them, `pg_dumpall`) on a schedule, on any server - this machine too. It is the same backup as Databases > Backups and is kept where those are, so it is restored from there; the newest *N* stay. On this machine, Databases > Backups -> **Schedule...** opens it filled in.
- **Tools > Schedules > Everything on a server.** One list of everything that runs on a schedule on a server: DockGate's tasks, deploy recipes with a schedule, cron jobs and systemd timers. Each row shows which clock its schedule is in, the next run, the last result, and **Open** to change it where it lives. Jobs starting within 10 minutes of each other are marked.
- **Cron > Timers can be changed.** Each systemd timer has an on / off switch (`systemctl enable --now` / `disable --now`), **Run now** (its service once, with the last log lines) and **Log** (`journalctl -u`). Turned-off timers are listed too.
- **Dashboard > Needs attention on all servers.** With several servers: containers in trouble (restarting, unhealthy, stopped with an error), images with a newer version, and scheduled work whose last run failed, on every server. **Open** switches to that server and opens the container or the page. A locked server (access password) shows only that it is locked.
- **Certificates: wildcards through the DNS check (Cloudflare).** Under Let's Encrypt account > DNS check: a Cloudflare API token (stored encrypted, **Test the token**), for wildcard names only or for every certificate. DockGate adds the `_acme-challenge` TXT record, waits for public DNS, lets Let's Encrypt check it and removes it. **Use Let's Encrypt** then covers a site's wildcard names, renewals use it too, and **Why?, fix** offers to take wildcard certificates over.
- **Certificates: alerts keep coming and say why.** An expired certificate is alerted every day (not once). Each alert has the reason from **Why?, fix**, what DockGate fixed by itself and the fixes to choose from.
- **Certificates: Fix safe problems by itself** (on by default). The daily check reloads a proxy that still serves an old certificate and turns on certbot's timer when it is installed but off; everything else is only suggested. **Why?, fix** also offers **Turn on certbot.timer**.

### Fixed
- **Cron and Timers tabs were empty.** The page title got a help (?) button, so the tab no longer found its own section.
- **A schedule's "Keep" of 0 became 7** (volume and database backups); it is now refused like any value outside 1-365.
- On this machine, Databases > Backups > Schedule pointed to Tools > Schedules, which had no database backup.

---

## [2.87.0] - 2026-11-23

### Added
- **Proxies & SSL > Certificates: "Why?, fix" for expired and expiring certificates.** Certificates that expired or expire within 14 days are listed in a box above the table.
  - **Why?** checks what the renewal needs: who renews it (DockGate's last error, certbot's method, timer and container, acme.sh, Caddy's and Traefik's logged errors, Let's Encrypt's weekly limit), each name's DNS (this server, Cloudflare, a private address), the challenge path from outside with a real token fetched by name, port 80 for certbot `standalone`, and whether the proxy serves the newest file.
  - **Fix** offers what applies to whoever keeps it: put DockGate's files back and renew, renew now (DockGate, certbot, acme.sh), a certbot test run (`--dry-run`), let DockGate get and renew it (certbot, acme.sh or a plain file on an nginx or Apache site), make Caddy get it again (the stored certificate is moved to a backup folder and Caddy reloaded), make Traefik get it again (`acme.json` is backed up, the certificate taken out, Traefik restarted), and reload the proxies. Nginx Proxy Manager gets the checks only.
  - Every fix asks first and is written to the audit log.

---

## [2.86.1] - 2026-11-23

### Fixed
- **Proxies & SSL > Sites was empty for sites without a domain.** Only server blocks with a domain name were listed. A proxy reached by IP or port showed no sites, even though it was working. That covers `server_name _;`, an IP as the name, only `listen 8080;`, Caddy's `:8080 { }`, a HAProxy `default_backend`, and a Traefik rule with only `PathPrefix`.
  - These sites are now listed, marked **no domain**, by their address (`:8080`, `192.168.1.10`, `/api`), with where they go and the state of the container.
  - **Open** goes to the server's address on the port the proxy publishes for the site.
  - Actions that need a domain (site settings, load balancing, Let's Encrypt, Remove) are not offered for them, and they are left out of the "configured in two proxies" and certificate warnings.

---

## [2.86.0] - 2026-11-23

### Security
- **A server's access password protected only the switch to it.** Once someone unlocked a server, it stayed open for every session: another browser, a new login and a DockGate restart reached it without the password. The Server Console APIs and the terminals never asked for it.
  - It is now asked once per DockGate session and covers every way in: the pages that work on the server in use, the Server Console APIs (`/api/servers/<id>/...`), and live streams (terminals, logs, stats, events, builds, pushes).
  - An unlock lasts 12 hours, ends when the session signs out, and is not shared with anyone else.
  - Any page that needs it asks for it once and then goes on. Switching to a locked server asks first, so the browser console no longer shows a refused request.

### Fixed
- **A new nginx site could be written where nginx never reads it, and DockGate said it worked.** New sites always went to `conf.d/`. An nginx that loads `vhosts/`, SWAG's `site-confs/` or another folder never loaded them: the check and the reload passed, and the site never answered.
  - The site now goes to a folder nginx really loads into `http { }` (the one that already holds sites).
  - If nginx loads no folder, DockGate makes `conf.d/` and adds its `include`.
  - After the reload DockGate checks that nginx lists the new file; if not, the site is taken out again and the reason is shown.
  - The new site is asked once; a 502 says the proxy can not reach the container.
- **Load balancing showed the wrong servers when the upstream was in another file** (an `upstreams.conf`). The upstream's name was shown as one server. Saving moved the site to a new upstream and left the shared one as it was. The upstream is now read and changed where it is, and the other sites that use it are named.
- **"The sites answer as before" never ran for HAProxy and Apache.** Their official images have no curl or wget, so a change that passed the config check but broke a site (200 -> 503) stayed. Sites are now asked from a short-lived helper that shares the proxy's network, on every port the proxy listens on. A broken site puts the earlier file back.
- **nginx on another port** (nginx-unprivileged on 8080, a proxy on the host network): new sites were written with `listen 80`. They now listen where the proxy already listens.
- **A proxy running as a Swarm service** was one proxy per replica, and a change went into one task container only: the other replicas missed it, and it was lost when Swarm replaced the task. It is now one entry with its replicas, read-only, and says where to change it.
- **Caddy with a JSON config** showed no sites, and its check used the Caddyfile adapter. Its sites are read, and it is checked as JSON. Writers that make Caddyfiles say so instead of breaking it.
- **HAProxy started with several `-f` files or a folder:** only one file was read. All are read, and checked together.
- A stopped proxy can get a new site (without Let's Encrypt): saving starts it.
- DockGate's own short-lived helper containers (config writes, site checks, commands on the host) no longer show in Events or in the containers list.
- Adding HTTPS to an existing nginx site used ports 80 / 443 even on an nginx that listens on 8080 / 8443. It now uses the proxy's ports.

---

## [2.85.1] - 2026-11-23

### Added
- **Renew now for every certificate that has someone to ask** (Proxies & SSL > Certificates). It renews at once, even before the certificate is due, then checks and reloads the proxies that use it: DockGate's own, certbot on the server, certbot in a container next to the proxy, and acme.sh. For Caddy, Traefik and Nginx Proxy Manager, and for files nobody renews, it says why there is nothing to ask. Turn a DockGate certificate's Auto renew off to renew it only by hand.

### Fixed
- **certbot's Renew now did nothing for a certificate that was not due.** certbot answered "not yet due for renewal" and exited normally, so DockGate reported success. It now asks with `--force-renewal`, and a renewal that did not happen is reported as such.
- **Certificates were missing in Proxies & SSL > Certificates.**
  - nginx: only an `ssl_certificate` written in the server block itself was read. One in an included snippet (`include snippets/ssl.conf;`) or at `http` level was missed, with its expiry and alerts. Every `ssl_certificate` in the config is now read.
  - On the server itself, `/etc/letsencrypt` and the other host files were read only through `sudo`. A server without `sudo` (logged in as root) showed no certbot certificates. They are now read as root when DockGate already is root, and through `sudo` otherwise.
  - Certificates from acme.sh (`~/.acme.sh`) and from Traefik's file provider (`certFile`) are read too.

---

## [2.85.0] - 2026-11-23

### Fixed
- **Proxies & SSL did not see many real setups.** Proxies were found only by their image name and, on the local server, only in containers.
  - **Images built from a proxy image are found.** A Compose `build:` names the image after the project (`shop-proxy`), so such an nginx was missing with all its sites. DockGate now looks at what the image inherits (`NGINX_VERSION`, `CADDY_VERSION`, `HAPROXY_VERSION`, `HTTPD_VERSION`, or the program it starts).
  - **Proxies installed on the local server are found.** nginx, Caddy, HAProxy and Apache installed with the package manager were seen on SSH servers only. On the local server a short-lived helper container now reads and changes them, with the same safe steps (check, reload, the sites must answer as before). Their certbot certificates are read too. Without systemd, the program and its processes are used; processes of containers are left out. `DG_HOST_ACCESS=off` turns this off.
  - **Proxy containers on the host network** (`network_mode: host`) are marked as such, get their real ports, and reach containers at their published ports. Before, "Put a container on a domain" tried to join them to a Docker network, which can not work.
  - **Logs and Stats read log files.** Only the container's output was read, so a proxy that logs to a file (`access_log /var/log/nginx/site.log`) showed nothing. The files the config names are now read too, and the tab says where the lines came from.
  - **Apache images other than the official one** (`ubuntu/apache2`, `php:apache`, Bitnami) work: the program (`httpd` or `apache2ctl`) and the config folder are found, not assumed. New sites go to `sites-enabled`, and modules are turned on with `a2enmod`.
  - **Caddy files brought in with `import`** and **Traefik's file provider** are read, with their sites. File provider files are shown read-only.
- **Web ports** names the container behind Docker's forwarder (`docker -> edge-nginx`) instead of `docker-proxy`.
- A site that goes to `127.0.0.1:<port>` on a proxy on the server shows the container that publishes that port.
- Proxies are read four at a time, so a server with many containers opens faster.
- **An unknown API address got no answer** and the request hung until it timed out. It now answers 404.

---

## [2.84.0] - 2026-11-22

### Added
- **A stopped proxy is shown, with why it stopped** (Proxies & SSL).
  - Overview shows the last error lines of its log, for example `host not found in upstream "app-1:80"`, and a red warning with **Edit the config** and **Start**.
  - Its sites stay listed, marked **proxy stopped**: the configs are read with Docker's archive API, which works on a stopped container.
  - Its config files can be opened and saved. Saving writes the file, starts the proxy and watches it for a few seconds. If it stops again, the earlier file goes back and the result shows why.
  - **Start** starts it and watches it the same way.
- **Networks a proxy joins are kept.** When "Put a container on a domain" joins the proxy to the container's network, a proxy in a Compose project gets that network in DockGate's override (your compose files are not changed), so it stays on it after a re-create. Otherwise the preview and the result warn that the join is lost on a re-create.
- **nginx keeps running when a container behind it is missing.** With nginx 1.27.3 or newer in a container, upstreams DockGate writes (new sites with several containers, Load balancing) look names up while nginx runs (`zone`, Docker's `resolver`, `resolve`). Before, one missing container stopped nginx and every site on it. An older nginx gets a warning in the dialog and the preview.

### Fixed
- The reason a proxy stopped showed the same log line twice (nginx writes it to the console and to its error log).

---

## [2.83.0] - 2026-11-22

### Added
- **System > Help: the guide inside DockGate.**
  - Every page of the guide, the index from `guide/README.md`, and a search over all pages section by section.
  - The guide shipped is the one for the installed version, and it works without internet: the guide is now in the image, with its screenshots compressed from 21 MB to 9 MB.
  - **?** next to a page's title opens the part of the guide about that page in a side panel, without leaving the page.
  - Links between guide pages stay inside DockGate.
- **Site settings** (Proxies & SSL -> a site's ⋯), a form instead of the config file.
  - nginx: names, where the site goes, WebSockets, upload limit, http -> https.
  - Caddy: names and where the site goes.
  - The changed lines are shown, then saved the safe way (check -> reload -> the sites must answer as before).
  - Only the names that change are touched, so an HTTP server shared with other sites keeps theirs.
- **Traefik / caddy-docker-proxy labels into a Compose project.** "Put a container on a domain" can add the labels to the container's Compose project: they go into DockGate's override (your compose files are not changed) and the service is re-created. If that fails, the earlier override goes back. **Remove the site** takes them out again.

### Fixed
- **A write that failed half way could empty a config file.** This was fixed for most cases in 2.81 and is now guarded everywhere:
  - each write checks the new text is complete before it replaces the file;
  - large files on a read-only folder mount are staged inside the mount;
  - a test makes sure a broken write never empties the file.

---

## [2.82.0] - 2026-11-22

### Added
- **Certificates: every certificate shows who renews it, and DockGate watches them all.**
  - **Who renews it:** DockGate, certbot (timer or cron), Caddy, Traefik, Nginx Proxy Manager or acme-companion. A file nothing renews is shown in red.
  - **Internal and test certificates:** Caddy `tls internal` and staging certificates are marked, not counted as expiring.
  - **More certificates read:** HAProxy (`bind ... crt`) and Apache (`SSLCertificateFile`) certificates.
- **Is the new certificate served?** DockGate asks nginx, Apache and HAProxy which certificate they really serve. A certificate renewed on disk but not loaded shows **old one still served**, with **Reload** (after a config check).
- **certbot** (SSH servers):
  - **Renew now**: `certbot renew`, then the web servers that use the certificate are reloaded.
  - A warning when no deploy hook reloads the web server after a renewal, and **Add a reload hook**: it writes one for the nginx / Apache / HAProxy services and containers that use certbot's certificates.
- **Caddy and Traefik certificate errors** from their logs are shown, since they renew by themselves.
- **All servers:** every certificate on every server in one list, from a check DockGate runs once a day (**Check all servers now**).
- **Alerts** to your notification channels:
  - 14, 7, 3 and 1 days before any certificate expires, and when it has expired - whoever should renew it;
  - when a renewed certificate is not loaded;
  - when Caddy or Traefik log certificate errors.
  
  Each alert is sent once per threshold.
- **Let's Encrypt for existing Apache sites**: certificate check lines, certificate, HTTPS vhost.
- An HTTPS-only nginx site can now get a Let's Encrypt certificate: DockGate adds the HTTP server that answers the check.
- **Terms:** the certificate authority's terms are accepted with a box (in the wizard or the account settings) before the first certificate.
- **Key file:** "A certificate already on the proxy" asks for its key file instead of guessing it.

### Fixed
- Sites DockGate made for one container showed no target, and their load balancing did not open.
- A renewal whose config check failed was still recorded with the new date, so DockGate stopped trying. The old date now stays, and the old files go back.
- When an earlier file could not be put back, the result still said it was. It now says so plainly.
- **Site check:** a site was asked over HTTPS even when it has none, so another site's answer could undo a good change. Each site is now asked only the way it is served, up to 20 sites at once.
- **Certificate names:** a certificate for an existing site took the names of other sites in the same file. It now holds the names of the site's own server.
- Removing a site DockGate made now also stops renewing its certificate.
- Changes that did not go through no longer appear in History.
- A renewal and an edit of the same proxy can no longer run at the same time.
- When adding a site fails, the proxy leaves the networks it joined for it.
- The preview warns when the new site file would be inside the container (lost when it is re-created).
- Traefik sites no longer show twice (the router and its http -> https router).
- certbot containers were never seen (they were dropped from the list); now they and acme-companion are.

---

## [2.81.0] - 2026-11-21

### Added
- **Proxies & SSL can now change proxies.** Every change keeps the earlier file as a version, runs the proxy's own check (`nginx -t`, `caddy validate`, `haproxy -c`, `configtest`), reloads, and asks each site through the proxy. If the check fails, the reload fails, or a site that answered before does not, the earlier files go back.
  - Configs on a read-only mount are written through a short-lived helper container.
  - Host proxies on SSH servers need passwordless sudo.
- **Put a container on a domain.** A wizard for nginx, Caddy, HAProxy and Apache.
  - **Containers:** one or several, with balancing (round robin, least connections, IP hash).
  - **Options:** HTTPS, http -> https, WebSockets, upload limit.
  - **Preview** shows the exact lines before anything is written.
  - **Networks:** if the proxy and the container share no network, the proxy joins the container's network (no restart).
  - **Traefik and caddy-docker-proxy:** the labels, as Compose and `docker run`.
- **Let's Encrypt by DockGate.** DockGate is the ACME client and answers the check through the proxy itself; nothing else is installed.
  - Works for new nginx and Apache sites, and existing nginx sites: "Add HTTPS" adds the HTTPS server and the redirect; "Use a Let's Encrypt certificate" swaps the certificate.
  - Certificates are stored next to the site config and renewed 30 days before they expire (checked every 6 hours). A failed renewal puts the old files back and sends an alert.
  - Certificates tab: renew now, put back after the container was re-created, auto renew on / off, account email and certificate authority (Let's Encrypt or staging).
- **Config editor.** Edit the proxy's files; Save shows the changed lines first. A file changed on the server meanwhile is not overwritten. **History** keeps the last 30 versions of each file, with compare and restore.
- **Load balancing** for a site: the method, servers, weights, backup and off.
  - nginx: the `upstream`; a single `proxy_pass` gets one made.
  - Caddy: `reverse_proxy` and `lb_policy`.
  - HAProxy: the backend.
- **Stats** from the access log: requests per minute, 4xx / 5xx, p50 / p95 response time, a timeline, and the top paths, visitors, domains and 5xx paths.
- **Traefik live**: routers and services with the state of each server, from Traefik's API.
- **Remove a site** DockGate added; it is kept as a version.

### Fixed
- Apache: the config files named by `apachectl -S` are now listed under Config files.
- HAProxy: host rules with converters (`hdr(host),field(1,:)`) are read.

---

## [2.80.0] - 2026-11-21

### Added
- **Web > Proxies & SSL**: shows the web servers in front of your apps on the server in use. It only reads and changes nothing.
  - **Proxies** - nginx and Nginx Proxy Manager (`nginx -T`), nginx-proxy (`VIRTUAL_HOST`), Caddy (Caddyfile), caddy-docker-proxy and Traefik (labels of containers and Swarm services), HAProxy, Apache. Container proxies are found on every server; host proxies on SSH servers. An nginx container that only serves its own app is not counted. Also shows who holds ports 80, 443, 8080 and 8443.
  - **Sites** - one row per domain:
    - where the domain goes, and the file and line that set it up;
    - HTTPS, and whether HTTP is redirected to HTTPS;
    - the target container and its state;
    - **Open** and **+ Uptime check** buttons.
  - **Certificates** - read from:
    - nginx `ssl_certificate` files;
    - Caddy's data folder;
    - Traefik's `acme.json`;
    - certbot (on SSH servers).

    For each certificate: its names, issuer, days left, whether it is self-signed, and what renews it. HTTPS sites whose certificate was not found are listed.
  - **Config files** - read-only, with line numbers.
  - **Logs** - access and error logs. Access lines show status, method, path and response time; filter by status or text; the share of 4xx and 5xx is shown.
  - **Warnings** - a config that fails its check (a reload would fail), a domain going to a stopped container, a domain in two proxies, certificates expiring soon.
  - **Test config** - runs the proxy's own check (`nginx -t`, `caddy validate`, `haproxy -c`, `apachectl configtest`).
- Guide: [Proxies & SSL](guide/proxies.md).

---

## [2.79.0] - 2026-11-21

### Added
- **The folder's env files**, on Deploy > Tasks -> **Env & secrets** (and a project's page > Settings -> **Environment**). DockGate finds `.env` and every file whose name starts with `.env` (`.env.local`, `.env.production`, `.env-dev`...) or ends in `.env` (`app.env`), in the folder and its subfolders (not `node_modules`, `.git`, `vendor`...; not `.envrc`), and shows each file on its own:
  - its path, variables, values and line numbers, read the way dotenv reads them (`export`, quotes, multi-line values, comments); lines it can not read are counted;
  - secret-looking values (PASSWORD, TOKEN, KEY, DSN, `DATABASE_URL`...) hidden until **Show the values** (audited);
  - which files Compose uses (the `.env` for `${VARIABLES}`, `env_file:`), and files named in `env_file:` that are missing;
  - files tracked by Git - red when secrets are committed; example files (`.env.example`...) marked;
  - names that are also in DockGate's values.
- **Import** ticked variables (or all) into DockGate's encrypted values - server to DockGate, not through the browser.
- **Load in every run**: chosen files are given to every task and recipe of the folder (in order; DockGate's own values win). The run's log names the files, and secret-looking values are masked.

---

## [2.78.0] - 2026-11-21

### Changed
- **New project** (was Deploy stack): each choice says when to pick it - From a Git repository, Upload a folder, Already on the server, Write a compose file, App template, and the new **Connect a stack to Git** (pick a stack uploaded as files, then Connect to Git). When a deploy finishes, **Open the project** opens its page.
- **Deploy** holds what deploys: **Projects** (was Compose stacks), App templates, Tasks.
- **Builds** moved to **Resources** (next to Images); **Registries** moved to **Settings > Registry logins**. Old links (`#/deploy?tab=builds`, `#/deploy?tab=registries`, `#/infra?tab=registries`, `#/builds`, `#/registries`) open the new places.
- Guide and README: the new names and places.
- README: new screenshots (Projects, App templates, Tasks, a project's page, New project) and a new demo GIF with New project and a project's page; guide pictures of the Deploy pages, Builds and Registry logins taken again.

### Fixed
- The deploy history keeps an entry even when Docker can not be asked for the compose files at that moment.

### Tests
- The stack webhook runs the folder's recipe and the run lands in the stack's deploy history; a Git sync schedule runs the recipe when the branch moved, records the commit, and does nothing the next time.

---

## [2.77.0] - 2026-11-21

### Added
- **Tasks and deploy recipes on the local server.** They run where DockGate runs (its container), as its user: tasks, recipes, the folder's env and secrets, webhooks from GitHub / GitLab / Bitbucket and CI, schedules. The image now has `bash` and `curl`, so the usual recipe (Git pull -> docker compose up -> check a URL -> back to the commit before) works locally.
- **Set up auto-deploy** on a stack's page -> **Automation**: one click makes the recipe of the stack's folder (Git pull -> `docker compose up --build` -> if it fails, back to the commit before) and turns on its webhook; the URL and secret are shown with the steps for GitHub, GitLab, Bitbucket and CI. Works for every Git stack - cloned by DockGate, a checkout on the server, or connected with Connect to Git.
- The stack's **Deploys** tab also lists the recipe and task runs of its folder, with their logs.
- **Automation** shows the recipe first (Deploy, webhook, schedule); the older simple webhook of stacks cloned by DockGate still works and is labelled as such.

- **One way to deploy a stack.** A deploy recipe that runs `docker compose up` in a stack's folder is written into the stack's **Compose deploy history** too (as *deploy recipe*, with its name, how it started, its run and the compose files - so **Redeploy this** works for it), and a Git stack's deployed commit moves on.
- When a stack's folder has a deploy recipe, the **older stack webhook** and the **Git sync schedules** run that recipe (with its checks and going back on failure) instead of the simple redeploy.

### Fixed
- A recipe step that throws no longer stops DockGate: the run is marked failed with the message.
- On the local server, **Start from the usual recipe** in Tasks no longer adds a URL check on 127.0.0.1 (that is DockGate's own container).

### Docs
- Tasks guide: on the local server, tasks run as DockGate's user - root inside its container, with the Docker socket.
- README: a stack's own page, Connect to Git, Set up auto-deploy, Tasks on the local server.

---

## [2.76.0] - 2026-11-21

### Added
- **A page for every Compose stack** (Deploy > Compose stacks -> click a stack's name). Tabs:
  - **Overview:** where the stack comes from, its state, folder, compose files and server; the Git card (Pull, Sync and deploy) or Connect to Git; the last deploy; the services.
  - **Services:** container, image, state and ports of each service, with Logs, Terminal and Open.
  - **Files:** the project's files, to edit, add and delete, plus Edit YAML, Open folder in Files and Terminal in this folder.
  - **Deploys:** the deploy history, with what changed and Redeploy this.
  - **Automation:** everything that deploys the stack by itself, in one place: the stack webhook, the deploy recipes of its folder in Tasks, the Git sync schedules, and Scaling & health.
  - **Settings:** Edit YAML, Update from folder, Git, Scaling & health, Move to Swarm, Terminal, Delete.
  - Up, Restart, Rebuild, Sync and Down at the top.

### Changed
- The stack's **⋯** menu in the list went from 21 items to the everyday ones: Open the stack, Up, Restart, Rebuild, Git sync, Down, Delete (and Move back to Compose for stacks on Swarm). Everything else is on the stack's page.
- A stack that is not deployed shows only **Up** at the top (no Restart / Down).
- **Files** of a stack DockGate did not deploy: its folder on the server, in the file browser.
- Folder and compose file paths stay on one line (the full path on hover); the Git card shows the commit of a checkout.
- The old "Services and details" dialog is gone (its content is on the stack's page).
- Guide: the stack's page.

---

## [2.75.0] - 2026-11-17

### Added
- **Connect to Git.** A project uploaded as files (Deploy from folder, SFTP...) becomes a Git checkout in the **same folder**, so the folder, the Compose project name, the volumes and the running containers stay. Compose -> a project's **⋯ > Connect to Git...**, and Deploy > Tasks -> a folder's **⋯ > Connect to Git...**. Local server and SSH servers.
  - **Check access:** the repository's branches, with an access token or a deploy key from SSH keys.
  - **Compare** (the folder does not change): same files, different files (with **View change**), files only in the repository, files only on the server (ignored ones such as `.env` and data folders, and untracked ones). Warns when the project's compose file is not in the repository, and about secret-looking files.
  - **Connect:** every file that will be replaced is backed up first, then `git init`, `origin`, fetch and checkout; the branch follows `origin/<branch>`. A different file can keep the server's version. Then **Redeploy now**, or wait for the next deploy.
  - **Undo** puts the folder back from the backup: `.git` goes, replaced files come back, added files go.
  - **First push** when the repository is empty: a suggested `.gitignore` (secrets, `node_modules/`, data folders), the exact file list, then the first commit with your name and e-mail and a push. Stops on secret-looking files and files over 50 MB.
  - After connecting: Git pull / Git sync on the project, the Git pull step of Tasks recipes, and deploys from GitHub / GitLab / Bitbucket pushes.
- Guide: **Connect to Git**.

---

## [2.74.2] - 2026-11-17

### Docs
- The README demo GIF shows the new system: the new sidebar, the database client (Explorer, a table's rows, the table menu, Design), switching to an SSH server from the top bar, the **Server** sections (Status > Overview, Security > Firewall, Software > Services, Automation > Cron), **Deploy > Tasks** and Monitoring. Loading moments are cut out, so every page is shown full.

---

## [2.74.1] - 2026-11-17

### Fixed
- **Images** page opened with "Something went wrong" after a newer-image check had run: it read the check results in the wrong shape. The **newer available** tag now shows again on images whose registry has a newer one.

### Docs
- README: a **Where things are** table for the new sidebar; Servers and Audit log captions name the new places.
- README screenshots and the demo GIF taken again on the new sidebar, with real data.
- The guide's full-page pictures (Dashboard, Containers, Images, Volumes, Networks, Cleanup, Compose, Templates, Builds, Registries, Swarm pages, Logs, Events, Audit log, Monitoring, Terminal, Files, Schedules, Servers, SSH keys, Edge agent, Settings) taken again on the new sidebar.

---

## [2.74.0] - 2026-11-17

### Changed
- **A new sidebar.** Groups: **Overview**, **Docker** (Resources, Deploy, Swarm, **Databases**, **Logs & events**), **Web** (**Uptime**), **Servers** (all servers), **Server** (the one in the top bar - its name is in the heading), **Tools** (Terminal, Files), **System** (Settings, **Activity**).
- **Server Console is five sections**, each working on the server in use like the Docker pages: **Status** (Overview, Monitoring, Alerts, Logs, System info, Connection), **Security** (Access & SSH, Users & keys, Firewall, Fail2ban), **System** (Name & addresses, Network, Time sync, Disks, Kernel & limits, Config files), **Software** (Setup, Services, Docker engine, Auto updates), **Automation** (Cron, Timers, Scripts, Schedules).
- What was hidden inside pages is a tab of its own: **Alerts** (was under Monitoring), **Time sync**, **Docker engine** and **Auto updates** (were sub-pages of Services), **Timers** (was in Cron), and the six parts of System.
- Moved: Builds > Deploy, Prune > Resources -> **Cleanup**, Databases -> its own item, Schedules > Server > Automation, Uptime > Web, Audit log and Notifications sent > System > Activity, Settings > System (the Docker and OS of the server in use) > Server > Status -> **System info**, Swarm: Stacks before Services.
- On the local server, the Server pages offer the SSH servers to switch to. ⌘K search lists the new places.
- **Old links keep working** (`#/server-console?id=...&tab=...`, `#/activity?tab=...`, `#/tools?tab=databases`, `#/settings?tab=system`, ...): they open the new place, switching to that server when the link names one.
- The guide's "Where:" lines and the Server page describe the new places.

---

## [2.73.0] - 2026-11-17

### Added
- **Databases > Export...** (database, overview or a table's menu): tick tables, then **SQL** with `pg_dump` in the container - structure and data, structure or data only, rows as `INSERT` or `COPY`, drop the tables first, `.sql.gz` (streamed, any size) - or **CSV** files in a `.zip`, or one **Excel (.xlsx)** file with a sheet per table (header frozen, numbers as numbers).
- **Import a .sql file** (`.sql` / `.sql.gz`, a plain pg_dump or any SQL) with progress; psql stops at the first error and tells the line; **in one transaction** nothing of a failed file stays.
- **New table from a CSV**: the separator is found by itself, column names made SQL-friendly, types guessed (integer, bigint, numeric, boolean, date, timestamptz, uuid, text) and shown in the New table tab to change; the rows are loaded right after **Create table**.
- **Fill with test data...**: made-up rows that fit the columns - names, e-mails, phones, cities, URLs and statuses by column name, numbers within the column's size, dates, enums, JSON, arrays; foreign keys get keys that exist; unique columns stay unique; **🧪 Preview** makes them and rolls back.
- README: screenshots of Databases and Tasks; the guide's Databases part describes the new layout, Design, and export / import / test data.

### Fixed
- Opening a database from a link expands `public` > Tables the first time, as opening it in the Explorer does.

---

## [2.72.0] - 2026-11-17

### Added
- **Databases > Design: edit a table's structure.** Columns as a sheet - name, type (with a list of the usual ones), not null, default, identity, comment; add, rename, change the type (cast with `USING`), drop. Indexes (columns, unique, method, partial `WHERE`, `CONCURRENTLY`), foreign keys (the referenced table and column, ON DELETE / ON UPDATE, NOT VALID; a warning when the types differ), unique, check and primary keys, enable / disable triggers, and the table's DDL to copy or open in a query.
- Changes wait (yellow = changed, green = new, struck = dropped) until **Save**: **Show SQL**, **🧪 Test** (runs them and rolls back - a type that does not fit the data or a duplicate for a new unique index is seen before), **Discard**, Save - all in **one transaction**; when one fails, the message says which change and nothing is kept. Read-only connections can still Test.
- **New table** (database, schema or Tables menu, or the database overview): schema, name, comment, columns with primary key, identity, unique.
- **Table ▾**: rename, move to another schema, duplicate (structure, with or without the rows), comment - each shows its SQL and can be tested first.
- Every structure change is in the audit log with its SQL.

---

## [2.71.0] - 2026-11-17

### Changed
- **Tools > Databases is a database client.** The **Explorer** on the left: container -> database -> schema > Tables / Views / Materialized views / Sequences / Functions -> table > Columns (🔑 primary key, 🔗 foreign key), Indexes, Foreign keys, Triggers - loaded when opened, with a filter, ↑ ↓ -> ← Enter keys and a resizable width.
- **Tabs** for everything: a table's data, its design, each SQL query, a database overview, admin and backups. A click opens a *preview* tab (in italics, replaced by the next click); a double-click or an edit keeps it; middle-click closes; open tabs come back after a reload.
- **Right-click menus** on every node and tab: open data, open in a new tab, design, new SELECT / INSERT / UPDATE / DELETE query filled with the table's columns, view definition, count rows, export CSV / JSON, copy name, VACUUM / ANALYZE / REFRESH, empty (TRUNCATE) and drop (asks for the name); on a database: new query, overview, admin, backups; on a function: its definition; on a tab: close, close others, close to the right, reveal in Explorer.
- **Database overview** tab: every table, view and sequence with rows and size, Data / Design buttons, and ticked tables ANALYZE / VACUUM / empty / drop together.
- **Status bar**: container › database › table, PostgreSQL version and user, production, the 🔒 Read-only / ✎ Changes allowed switch and Connection settings.
- Each SQL query is its own tab (the saved queries, snippets, history and schema panel open with ☰).

---

## [2.70.1] - 2026-11-17

### Added
- **Deploy recipes: a push during a deploy waits instead of being lost.** It starts when the running deploy ends; one waiting place per recipe, the newest push takes it (the replaced commit is marked *skipped* on GitHub / GitLab / Bitbucket), so the last commit is always deployed once. The recipe card shows **▶ running** and **⏳ waiting**.
- **▶ Deploy while one runs** asks: open its log, **deploy after it**, or **stop it and deploy now**.
- **Kamal rollback** asks for the version and lists the versions still on the servers (from `kamal app containers`).

### Changed
- **Webhook URL guards:** 30 requests a minute per address; 20 wrong signatures in 10 minutes block the address for 15 minutes (one audit entry per window, not one per request); bodies over 1 MB refused.
- **No double deploys:** a delivery already taken (GitHub, GitLab, Bitbucket delivery id, kept 24 h) or the same commit within 2 minutes does not deploy again; CI can send `"force": true`.

### Fixed
- **Recipes on several servers** did not give the folder's Env & secrets to the other servers: the values set on the recipe's server now reach every server (a server's own values for the folder win).

---

## [2.70.0] - 2026-11-17

### Added
- **Deploy > Tasks** (SSH servers) - the tasks a project folder already has, found by reading its files (nothing runs to find them): `Makefile` targets with their `##` descriptions and variables, `justfile` recipes and parameters, `Taskfile.yml`, `package.json` scripts (npm / pnpm / yarn / bun from the lock file), `*.sh`, Ansible playbooks and Kamal.
  - **▶ Run** with a live log, **Dry run** (`make -n`, `just --dry-run`, `task --dry`, `bash -n`, `ansible --check --diff`), variables and arguments, run as root (`sudo -n`), a time limit, **■ Cancel** (the whole process group), one run at a time per folder, names like *deploy / migrate / drop* ask first, **Runs** history with logs.
  - **Env & secrets** per folder - encrypted in DockGate, given to every run through a file deleted before the command starts, secrets shown as `••••` in logs.
  - **Templates** - a Makefile, deploy.sh (pull, build, up, check, back on failure) and justfile to start from.
  - Compose projects: **⋯ > Tasks and deploy recipes**.
- **Deploy recipes** - Git pull -> tasks / commands -> docker compose up -> check a URL / wait for a healthy container; **recovery steps** when a step fails (back to the commit before the pull, your rollback task); on several servers one after another; on a schedule; alerts when a deploy fails or works; Uptime alerts quiet while it runs.
- **Webhooks for recipes** - a URL and secret per recipe for **GitHub** (and Gitea / Forgejo), **GitLab**, **Bitbucket Cloud** and **Bitbucket Server / Data Center** push webhooks (signatures checked, pings answered, tags and deleted branches skipped, branch filter like `main, release/*`), or a **CI** call with `Authorization: Bearer`; steps and GitHub Actions / GitLab CI / Bitbucket Pipelines snippets in the dialog; with a token the commit is marked **pending -> success / failed**.

### Fixed
- The **Compose Git auto-deploy webhook** answered 401: it was behind DockGate's login. It is checked by its own key again.

---

## [2.69.0] - 2026-11-17

### Added
- **Databases > Data > Export / import:**
  - **Import CSV...** - separator found by itself, columns matched by name (change or skip any), the first rows shown; add every row, skip rows whose key exists, or update them; an empty cell as NULL; all in one transaction with **🧪 Test** - if one row fails, nothing is imported.
  - **Change many rows...** - set columns (or delete) on every row matching the filter, with a Test that says how many rows.
  - **Find and replace...** - in one column, part of the value or the whole value, with a preview of the first ten before -> after.

---

## [2.68.0] - 2026-11-17

### Added
- **Databases: who wrote a row, when, and how.**
  - Without setup, a row card shows the row's last transaction and its commit time (when the server records commit times) and the edits made from DockGate.
  - **🕘 Changes > Track changes...** (per table, opt-in) records every INSERT, UPDATE and DELETE from then on - from the app, psql or DockGate: the database user, the application (`application_name`), the client address, the time, old and new values and which columns changed; kept 90 days by default.
  - The row card's **Who wrote it** lists the row's changes (old -> new per column) with **Put the row back as before this**; **🕘 Changes** lists the table's changes (filter by kind, user, value) with **Bring the row back** for deleted rows. Restores are recorded too.
  - DockGate adds the schema `dockgate_audit` (a `SECURITY DEFINER` trigger function, so the app's users need no rights on it) and one trigger per tracked table; **Turn off...** removes it.

---

## [2.67.0] - 2026-11-17

### Added
- **Databases > Data is a spreadsheet.** Click a cell and type: it is edited in place (Enter, Tab, arrows, Esc, Ctrl+0 for NULL). Lists for enums and booleans, a date box, a JSON editor that checks the JSON, a bigger editor for long text and arrays, suggestions from the referenced table for foreign keys.
- **Changes wait until Save** (yellow cells, green new rows, struck-through deletions): **Review**, **🧪 Test** (rolled back), **Discard** or **Save** - all in one transaction; if one fails, none is saved and its row is marked.
- **Nobody else's change is overwritten:** an edit is saved only if the row still holds what was loaded; otherwise nothing is saved and you choose to keep your edits or reload.
- **Paste cells from Excel**, **Copy row**, add rows, mark rows for deletion.
- **The row as a card** with every column, ‹ › to the next row, foreign keys showing what they point to (**Open ↗**), and **Rows pointing here** (`orders via customer_id: 12`) - each opens the other table filtered.

---

## [2.66.0] - 2026-11-17

### Added
- **SQL workbench, part 2:**
  - **📊 Explain / Explain analyze** - the plan as a tree with the time of each step (analyze runs the statement inside a transaction that is rolled back); the slowest steps in red, and warnings for a whole table read, a row estimate far off, a sort that used the disk.
  - **Parameters** - `:name` in a query asks for its value when it runs, put in as a quoted value (numbers as they are, or NULL).
  - **Edit in the result** - a query of one table that holds its primary key can be edited cell by cell.
  - **Snippets** - ready queries (largest tables, running queries, who blocks whom, unused indexes, cache hit ratio, dead rows, ...).

---

## [2.65.0] - 2026-11-17

### Added
- **Databases > SQL is a workbench.**
  - **Editor** (CodeMirror, shipped with DockGate, loaded only for this tab): colours, line numbers, matching brackets, completion of tables and columns from the open database, Format, comment toggle.
  - **Run** the statement at the cursor, the selection, or all; an error is **marked in the editor** where PostgreSQL points.
  - **🧪 Test run:** inside a transaction that is always rolled back - see what a statement returns and how many rows it would change, nothing stays (also on a read-only connection).
  - **A session per tab:** a transaction lives across runs (**● Transaction open** -> **Commit** / **Roll back**), as do `SET`, temp tables and cursors; idle tabs close after 10 minutes and roll back.
  - **Cancel** a running query; a time limit of 30 s to 10 minutes.
  - **Results:** a tab per result plus Messages, 1000 rows at once with **Load more** (up to 50 000), sort, filter, cell viewer, copy as CSV / TSV / JSON / INSERT, download.
  - **Tabs, saved queries (with folders) and history** are kept on DockGate's side; a schema panel beside the editor.

---

## [2.64.2] - 2026-11-17

### Changed
- **Schedules are picked from lists, not typed as cron.** Databases > Backups > Schedule..., Scripts > Schedule... and Cron > New job / Edit: choose how often (every few minutes, every few hours, every day, days of the week, once a month), then the hour (00-23) and minute (00-59) - 24-hour, server time. The schedule is shown in words with its cron line; *Custom* still takes any cron expression (and Cron keeps *At reboot* and its own box).

---

## [2.64.1] - 2026-11-16

### Fixed
- **Databases > Backups:** after a restore, the dialog's buttons no longer run off its edge ("Close" was cut off); they are shorter and wrap.

---

## [2.64.0] - 2026-11-16

### Added
- **Tools > Databases: PostgreSQL in your containers**, on the server picked in the top bar. DockGate runs `psql` inside the container (`docker exec`) - no published port, no tunnel - and logs in as the container's `POSTGRES_USER` / `POSTGRES_DB` (another user, database or an encrypted password under **Connection...**). PostgreSQL containers also get **Open in Databases** on their page.
  - **Data:** tables page by page, sort by a column, filters and any `WHERE`, exact count, export CSV / JSON lines; edit a cell (or set NULL), add rows, delete ticked rows - by primary key only, each checked to touch exactly the rows meant.
  - **Structure:** columns, primary key, indexes, constraints, foreign keys pointing here, triggers, view definitions, sequences.
  - **SQL:** several statements at once with a result each (rows or `UPDATE 3`), an error names its statement and stops there (an open transaction rolls back), history, Copy CSV.
  - **Admin:** connections and key settings, sessions with Cancel / Terminate, users (new user with read-write or read-only access, password, grants, drop), databases (new, drop), table health (dead rows, last vacuum / analyze) with VACUUM / ANALYZE / REINDEX, the slowest queries with `pg_stat_statements`.
  - **Backups:** `pg_dump` (custom or SQL) of a database or `pg_dumpall` of the server, kept next to it (`/var/backups/dockgate/postgres` on SSH servers - the dump never passes through DockGate); download, delete; **restore into a new database**, then **swap** it in place of the old one (kept, renamed); **Schedule...** makes a Scripts entry and a Cron job with alerts.
  - **Safety:** read-only sessions until **Allow changes**; DROP, TRUNCATE, ALTER ... DROP and DELETE / UPDATE without WHERE ask first; a **Production** connection asks before every change; 30 s statement timeout; psql meta commands refused; every change in the audit log.

---

## [2.63.1] - 2026-11-16

### Docs
- README: "What is DockGate?" names Uptime, scripts, cron alerts, system settings and the file manager.
- README: the Servers row describes Scripts as they are now (templates, block builder with fix steps, your own shell, scripts already on the server, `bash -n`), and the Files editor row names all its checks (compose, nginx, sshd, visudo, findmnt, `bash -n`).

---

## [2.63.0] - 2026-11-16

### Added
- **Scripts: your own code.** **+ New script > Write my own code** creates a script from shell you write or paste. **Edit** opens it in the file editor - highlighting, Ctrl+S, the diff before saving, Versions, a `bash -n` check, the "changed on the server" warning - with **+ Insert block** to put any Script Builder block at the cursor as plain, quoted shell.
- **Scripts: add one that is already on the server.** **Add existing...** finds the `.sh` files in the usual places and the ones crontabs run, or takes a path. The file stays where it is (never moved or deleted); Run, Schedule, the log and the alerts work on it. Root-owned scripts run as root.
- **Convert to code** (⋯ menu) turns a blocks script into your own code.
- The file editor checks `.sh` files with `bash -n` (Check, and before saving) - in Files too.

### Changed
- Every script write is checked with `bash -n` first; a syntax error is shown and nothing is written.
- A blocks script whose file was changed on the server by hand is no longer replaced silently: Save offers to keep the server's version (as own code) or write the steps over it.

---

## [2.62.1] - 2026-11-16

### Fixed
- **Script templates were hidden once a server had a script.** Server Console > Scripts showed the template library only while the list was empty; after that it was reachable only through **+ New script**. The **Templates** section now always shows below the scripts.

---

## [2.62.0] - 2026-11-16

### Added
- **18 script templates in Server Console > Scripts**, by category, each asking a few questions first (the server's containers, volumes and project folders are offered): daily security updates with a night reboot when needed, a weekly full update (system, Docker images, reboot), Compose image updates with a site check, monthly cleanup, PostgreSQL / MySQL / volume / config backups, database maintenance, restart a container when its site is down, restart a stopped system service, free disk space when the disk fills, report the busiest containers when memory runs low, renew a certificate that expires soon, deploy from Git, nightly restart.
- **New blocks:** update the system (apt / dnf / yum, security or all), reboot only if an update needs it (optionally in a time window), system service restart / reload / check, shrink the journal, wait until a container is healthy, git pull, database maintenance, port / memory / CPU load / SSL certificate checks, report the busiest containers, Telegram message.
- **Steps that run only if an earlier step failed** - fixes: when the fix works the run ends as *fixed*; when a later check still fails, the run fails and the Cron alert says so.

---

## [2.61.1] - 2026-11-16

### Fixed
- **The /etc/fstab check could let a broken line through on servers with an older `findmnt`.** Older versions report a bad line only as "parse error at line N -- ignored" (no `[E]` line), which the check did not count. Every form now counts - `[E]` lines, parse errors, the error totals and a non-zero exit - in Server Console > System > Disks and in the editor. (This also made the v2.61.0 image build fail its tests on GitHub's runner.)

---

## [2.61.0] - 2026-11-16

### Added
- **Server Console > System.** The server's own settings through forms, each one checked by the tool that owns the file and restored when a check fails:
  - hostname (and the `127.0.1.1` line of `/etc/hosts`), `/etc/hosts` as a table, DNS servers and search domains (systemd-resolved drop-in or `/etc/resolv.conf`, tested with a lookup);
  - **network interfaces** (netplan or NetworkManager): DHCP or static addresses, gateway, DNS, MTU - kept only when a new SSH login works, otherwise the server restores the previous settings by itself after 120 seconds; the address DockGate connects to is protected;
  - kernel settings (sysctl), open-files limit, journal size;
  - disks: add or remove `/etc/fstab` mounts, checked with `findmnt` and mounted once before they are kept;
  - a catalog of the server's config files that opens them in the editor.
- **Server Console > Scripts (Script Builder).** Build a script from blocks - database / volume / folder backup, copy to another server, delete old files, container actions, Compose redeploy, URL and disk checks, webhook message, custom command - with *stop* or *go on* per step and the written script shown live. Templates for common jobs. Save it to the server (root-owned under `/opt/dockgate/scripts`), run it once, or schedule it in Cron with its log and alerts. Values are checked and quoted, so they can not run commands.
- **The editor checks system files** before saving: `sshd_config` (`sshd -t`), `sudoers` (`visudo -c`), `/etc/fstab` (`findmnt --verify`).

---

## [2.60.0] - 2026-11-16

### Added
- **Uptime, linked to Docker.** A check can be linked to a container, Compose project or Swarm service: *Site down* includes its state and last log lines, the check's page shows them with **Restart**, and the check waits while DockGate deploys, restarts or updates it (and 3 minutes after) - no false "down" for a planned restart.
- **Uptime from other servers.** Tick servers DockGate manages and they run the same check over SSH (curl, nc, openssl, getent); with several places a check is down only when every place fails. Each place's last result is shown.
- **Uptime: domains found in your proxies** (Traefik `Host()` rules, Caddy labels) are offered as checks; **Pause all / Resume all**; the Dashboard shows *Sites, 11/12 up* (red when one is down).
- **Server Console > Cron.** The server's scheduled jobs in one table - the SSH user's and root's crontabs, `/etc/cron.d`, `/etc/crontab`, cron.daily..., systemd timers - with the schedule in words, next and last run, and the server's time next to yours.
  - Add, edit, turn off (kept as a comment) and delete jobs in the SSH user's crontab, root's crontab (sudo) and `/etc/cron.d/dockgate`; the change is shown as a diff before it is written and the earlier crontab is kept. System and package files are shown, not rewritten.
  - **Run now** shows a job's output and exit code; **Keep its output in a log** (follow it from the tab).
  - New alerts **Cron job failed** (exit code, last lines) and **Cron job did not run** (no start within 30 minutes of its time), through a small wrapper DockGate installs (root's is root-owned).

---

## [2.59.0] - 2026-11-16

### Added
- **Observe > Uptime: are your sites answering?** A container can run while the site behind it is down; Uptime checks the address itself every 30 s - 1 h.
  - **HTTP(S)** (status code, response time, a text the page must / must not contain, the certificate), **SSL only** (days left, name, issuer), **TCP port** (database, SMTP, Redis) and **DNS**.
  - Down after N failures in a row (default 2), back up after one success; *slow above* a limit on 3 checks in a row. **Test now** before saving; pause for planned work (paused time does not count).
  - The list: status, uptime 24 h / 30 d, response time, the last 24 hours as bars, certificate days left; a red count on **Uptime** in the sidebar.
  - A check's page: uptime 24 h / 7 d / 30 d / 90 d, response time graph, incidents (when, how long, why), the certificate.
  - New alerts in Settings > Notifications -> *Sites (Uptime)*: site down (with the reason), back up (with how long), slow, certificate expires soon (30, 14, 7, 1 days), certificate invalid.
  - Results for 48 hours, then hourly for 90 days. Cloud metadata addresses are never checked.

---

## [2.58.0] - 2026-11-16

### Added
- **Places** in Tools > Files and Quick Files: Home, `/`, the usual folders that exist on the server (`/srv`, `/opt`, `/etc`, `/etc/nginx`, `/var/log` ...), the folders of this server's Compose projects, and your bookmarks (☆, per server).
- **Open folder in Files** for Compose projects (⋯ menu and the project's Working Directory) - opens it in Quick Files.
- **Follow a log (📜 Tail):** `*.log` and files in `/var/log` open in the log viewer and show new lines every 3 seconds; sudo when the SSH user may not read the log.
- **Image preview (👁):** PNG, JPG, GIF, WebP, SVG, ICO ... with the size in pixels. An SVG is shown as a picture; its scripts never run.
- **Colours in the editor** for YAML, JSON, nginx, shell / Dockerfile and `.env` / ini files.
- **Checks in the editor:** compose files run `docker compose config` on the unsaved content (**Check**, and before every Save); JSON is checked before Save; after a save under `/etc/nginx/`, `nginx -t` checks the configuration and offers to put the previous content back if nginx would not accept it.

---

## [2.57.0] - 2026-11-16

### Added
- **Quick Files.** A **Files** button in the top bar (or Ctrl+Shift+F, or ⌘K -> *Open quick files*) opens the file browser in a window over any page, like the Terminal. Everything of Tools > Files works there: the editor, Versions, sudo, permissions, upload, Explorer. Esc or **-** minimizes it and keeps the folder; it follows the server picked in the top bar and opens in the last folder used on that server.

### Changed
- Tools > Files and Quick Files are one component (`file-browser.js`), so both always offer the same.

---

## [2.56.0] - 2026-11-16

### Added
- **A safer editor in Tools > Files.** Ctrl+S saves, Esc closes (asking first when something is not saved), line numbers, and a ● for unsaved changes. **Save...** shows the changed lines before anything is written.
- **Versions:** the content a file had before each save from DockGate is kept - the last 5 per file, up to 512 KB each - encrypted in DockGate's database, not next to the file. Compare one with the editor and put it back.
- **Open with sudo / Save with sudo** for files of another user (root-owned configs), with passwordless sudo. The owner and mode stay.
- **Permissions column** (`rw-r--r--` and owner:group). Click it to change the mode and the owner, for a folder optionally everything inside too.

### Fixed
- **A save could leave a file half written** (a dropped connection, a full disk), and could change a file's mode. A save now writes a temporary file with the same mode and owner and replaces the file in one step; when the owner can not be kept it writes in place, so a file of `www-data` does not become the SSH user's.
- **A save could overwrite someone else's change made after the file was opened.** DockGate now asks: load theirs, or save anyway.

---

## [2.55.0] - 2026-11-14

### Added
- **Images -> ⋯ > Pull newer version.** Pulls the tag again; containers keep the image they were made from until recreated, so DockGate lists the ones still on the previous image, each with a safe **Update**. A tag the daily check found newer shows **newer available**.

### Fixed
- **An image update of a Compose service could say *Updated* while the old image still ran.** When Compose left the container running (`Running` instead of `Recreated`), DockGate only checked that a container ran. It now checks each replica's image, recreates it by force if needed, and reports a failure (putting the previous image back) if the old image still runs - so the *update available* badge no longer stays after an "Updated".
- **Memory of containers** is counted the way `docker stats` does (without the page cache the kernel can drop), so containers that read files no longer look much fuller than they are.
- **Monitoring -> containers** showed `- MB` for servers with the Edge agent; it shows the memory now.

---

## [2.54.0] - 2026-11-14

### Added
- **Keep running** for Compose services (Scaling & health > Health). Docker does not bring back a container you stop or remove; with Keep running a stopped service is started again and a removed one is made again from its kept config - the same name, host ports, environment, limits, networks and named volumes. Missing replicas of several are added too.
  - Done by the Edge agent (also while DockGate is offline), or by DockGate itself on servers without an up-to-date agent; the kept config is encrypted in DockGate's database. Two checks in a row first; never during a deploy.
  - **A Down or Delete from DockGate turns it off** for the project, so what you stop on purpose stays stopped.
  - A notice each time, and an audit entry.

### Fixed
- **Agent updates could be missed:** the agent's build id was a hash of the top-level files of `agent/src/` only, so changes in `agent/src/control/` (the control channel, Auto Scaling, Keep running) did not make a new build. Every file under `src/` counts now.

### Changed
- Edge agent 1.4.0 - update it from Servers > Edge agent for Keep running.

---

## [2.53.3] - 2026-11-14

### Fixed
- **The Edge agent could be moved to Swarm** with docker run > Swarm. As a Swarm service DockGate could no longer find, update or command it, and it stayed on its old version. DockGate's own containers (the agent, its probe helper, DockGate itself) are no longer offered, and a move of one is refused.
- **An agent already moved to Swarm** shows as *Moved to Swarm* on the Edge agent page; **Update** removes that Swarm service and runs the agent as a container on its server again (before, Update would have left a second agent running next to the Swarm task).

### Docs
- Servers > Edge agent: what *Moved to Swarm* means, and why agents older than 1.1.1 sent *High Error Spike* alerts for Caddy warnings (update them).

---

## [2.53.2] - 2026-11-13

### Fixed
- **DockGate did not start after updating to 2.53.x** ("localhost refused to connect"): at boot the Compose Auto Scaling module read the `compose_scaling` table before the module that makes it had loaded, and the process stopped. It now loads that module first, so the table and its new columns are made in order. The data was not touched (the process stopped before writing anything).
- A boot test now starts DockGate on an empty data folder with all its background modules, so a start-up crash can not pass the tests again.

---

## [2.53.1] - 2026-11-13

### Docs
- README: Scaling & health (replicas, auto-heal, Auto Scaling, Roll out - without Swarm), Swarm protection on the move, Build & push, secrets from files, privileged -> cap_add, macvlan, Swarm > Firewall, the Edge agent's signed control channel, and the 2 new alert rules (24 in all).
- Guide: Scaling & health intro and columns, Settings -> alert rules (Compose), Containers > Update... on Compose replicas, Compose menu and index descriptions.

---

## [2.53.0] - 2026-11-13

### Added
- **Suggest from the last 48 h** in the Compose Auto Scaling rule: minimum, maximum and thresholds from what the service really did. DockGate reads each service in Scaling & health every 2 minutes and keeps 48 hours (asking for a suggestion starts it; about an hour is needed). Each value says why; the maximum is cut to what fits on the server. Only replicas are suggested - the limits stay yours, with a note when a replica uses far less than its limit.

---

## [2.52.0] - 2026-11-13

### Added
- **Secrets and configs from files keep working on Redeploy.** DockGate reads each file (also over SSH for a project on a remote server, which was not possible before) and makes the Swarm object itself, named by its content; a changed file becomes a new version the services switch to, instead of `docker stack deploy` failing. The 3 newest versions are kept.
- **privileged -> cap_add.** For known image families (WireGuard, VPNs, Pi-hole / AdGuard, firewalls, network checks, time) the plan offers **Run with cap_add ...** with only the rights such an image needs; used only when ticked, and the move is put back if the service does not start.
- **macvlan / ipvlan networks on Swarm.** DockGate makes a config-only network with the subnet and parent interface on every server and a Swarm network from it, which the stack joins; Move back removes them and Compose makes its own again.

### Fixed
- A stack file kept the macvlan / ipvlan driver without its subnet, so such a project could not move.

---

## [2.51.0] - 2026-11-13

### Added
- **Build & push on Move to Swarm.** Services with `build:` need their image in a registry to run on several servers. The plan now offers **Build & push** with the logins from Deploy > Registries: DockGate builds with Compose (your Dockerfile, context and build args), tags `<registry>/<project>-<service>:<time>` (Docker Hub: `<user>/<project>-<service>:<time>`), pushes it, and the stack uses that tag. The build runs before anything stops, so it adds no downtime.
  - **Every Redeploy builds and pushes again**, so the servers run what the files say now; earlier tags stay in the registry, and Redeploy -> an earlier deploy goes back to one.
  - The servers pull with the same login. The compose files are not changed.
  - On a cluster of several servers, a built service without a registry is explained in the plan with where to choose one.

---

## [2.50.0] - 2026-11-13

### Added
- **Swarm > Firewall.** The ports Swarm services publish, on every server of the cluster, in one table: open (to whom), closed, or open to everyone because nothing filters Docker traffic there (no firewall, firewalld, or Docker port isolation off).
  - **Open... / Close** writes the same `ufw route allow` rule on every server with UFW and Docker port isolation, for anyone, an IP list or addresses. Ingress ports are filtered by their published port, host-mode ports by the container port.
  - **Kept:** a server that joins later gets the same rules; a port that moves between ingress and host mode gets the right rule; the rule of a port no service publishes any more is removed everywhere. Checked every 10 minutes, or with **Check now**.
  - In the audit log (`swarm_fw_open`, `swarm_fw_close`). The SSH port of a server is never changed here.

---

## [2.49.0] - 2026-11-13

### Added
- **Protected as before, on Move to Swarm and back.** The plan compares each service's protection in Compose with what it will have on Swarm - user, read-only file system, no-new-privileges, seccomp, AppArmor, dropped / added capabilities, privileged, host PID / IPC, user namespace, read-only mounts, where ports can be reached - as *same*, *changed* or *weaker*.
  - **Kept on Swarm:** stack files drop `security_opt`; DockGate now sets `no-new-privileges`, the seccomp profile (your own file too) and AppArmor *unconfined* on the Swarm service itself (Docker 25+), and again on every Redeploy.
  - **A weaker service stays in Compose** by default; **Move anyway - less protected on Swarm** in the plan moves it, and the choice is in the audit log.
  - **Checked after the move:** every Swarm task is compared with the Compose container it replaced; weaker than planned, or `nginx -t` failing in an nginx task, puts the project back in Compose at once.
  - **Move back** reports anything the services lose in Compose.

### Changed
- An ingress port that was open on all addresses in Compose is shown as *changed* (every server of the cluster answers on it), not as a risk; a port tied to one address that Swarm would open on all of them is *weaker*.

---

## [2.48.0] - 2026-11-13

### Added
- **Rolling updates of Compose services, without downtime.** A service that can run as several replicas is updated one replica at a time: Compose starts one new replica with the current compose file and image, DockGate waits until it is ready (healthy, or running steadily), reloads nginx / Caddy, stops one old replica gracefully, and repeats.
  - **Roll out...** next to each such service in Scaling & health (after changing the image tag or the compose file), with *Pull the image first*.
  - **Newer image > Update** of a Compose service now rolls out instead of recreating the whole service.
  - **If the first new replica is not ready, it is removed and nothing old was touched** (for an image update the tag is pointed back). If a later one fails, the message says how many were updated; an image update then puts every replica back on the previous image.
  - Recorded in Deploy history (*rollout*) and the audit log.
  - In tests with a request every 100 ms through nginx, 3 replicas were rolled out several times with no failed request.
- **nginx warning in Scaling & health:** an nginx in front without a short `proxy_connect_timeout` waits up to 60 s for a replica that just stopped; the panel says so and what to add.

### Changed
- During a roll out, `nginx -t` runs once before the switch and the reloads are then immediate, and the proxies are reloaded in parallel - the moment in which nginx can still send a request to a replica that just stopped is as short as possible.

---

## [2.47.0] - 2026-11-13

### Added
- **Auto Scaling for Compose services, without Swarm.** In Scaling & health, the chip under a service's replicas opens its rule: **Off**, **Suggest** (writes what it would do; **Apply** does it) or **Auto** (changes the replicas, after a 24-hour **simulation** that only writes *would scale 2 -> 3* - skippable).
  - Measured against **the limits in your compose file** (CPU % of `cpus`, memory % of `mem_limit`); your limits are never changed, and a service without a limit can not have a rule.
  - **A replica is added only when the server has room for its limits** (free memory minus 10 %, CPU load under 80 % of the cores). Without room: *server full* in the history and one notice.
  - Never during a deploy or right after one; one change per project at a time; fewer replicas stop gracefully; nginx / Caddy reloaded after each change.
  - The chosen number is written to DockGate's override, so a later deploy keeps it.
  - **Run by the Edge agent** every 30 s, also while DockGate is offline; DockGate reads its history. Without an up-to-date agent, DockGate runs the same loop while it is online.
  - **Auto Scaling history** in the panel: what it did, would do, or could not do, why, and by whom (agent or DockGate). New alert rule *Auto Scaling changed a Compose service, or the server was full*.
  - Same rule fields as Swarm Auto Scaling (thresholds, minutes, waits, replicas per change).

### Fixed
- **Auto Scaling with a check every minute and "add after 1 minute" never acted** (Swarm too): the sample from a minute ago fell just outside the window. The window now allows half a check of slack.

### Changed
- Edge agent 1.3.0 - update it from **Servers > Edge agent** for Compose Auto Scaling.

---

## [2.46.0] - 2026-11-13

### Added
- **Auto-heal for Compose services.** Scaling & health has an **Auto-heal** switch per service: a replica that stays unhealthy is restarted after 3 failed checks in a row, not in its first 60 seconds, at most 3 times an hour - then it stops trying and tells you (new alert rule *Auto-heal restarted a Compose container*). It uses the service's own health check; without one, the Edge agent checks its port.
- **The Edge agent keeps the Scaling & health rules, also while DockGate is offline.** It brings back replicas that are gone (made the way Compose makes them, so Compose takes them as its own) and heals unhealthy ones. The panel says who runs the rules right now: the agent, or DockGate when there is no up-to-date agent.
- **A secure command channel to the agent, with no port.** Each install gets its own Ed25519 key; the private half stays in DockGate, encrypted. Every rule and command is signed and carries the server, a growing number and the time; the agent refuses anything else, and anything outside a short list of actions (restart a replica, add or remove one within the limits, reload nginx / Caddy, read its state). Limits are checked again on the agent. Messages go in through a unix socket inside the agent container, over `docker exec` - locally or over SSH. Refused messages are kept in the agent's history and sent as a notice. Guide: [Edge agent > How DockGate commands it, safely](guide/agent-security.md).

### Changed
- Edge agent 1.2.0 - update it from **Servers > Edge agent** to turn the new channel on.

---

## [2.45.0] - 2026-11-12

### Added
- **Replicas for Compose services, with one click and without Swarm.** Deploy > Compose stacks -> ⋯ -> **Scaling & health...** lists each service with its replicas (`−` / `+`), the limits from your compose file, and its state.
  - **Your compose files are not changed.** DockGate keeps its choices in its own override file (`docker-compose.dockgate.yml`) outside the project folder and any Git checkout, private to its owner, and adds it to every compose command it runs (Up, Rebuild, image updates, Move to Swarm). **Show the override** shows it; **Back to the files...** removes it.
  - **Checked first:** a database or a service that writes to a volume stays at 1. A host port or a `container_name` is fixed only after you see the fix (the port goes behind the proxy; the name stays a name others reach it by). The fixes need Docker Compose 2.24.4 or newer, and the panel shows the server's version.
  - **Nothing else is touched:** only that service is scaled; the replicas already running stay.
  - **Fewer replicas stop gracefully**, and nginx / Caddy on the same networks are reloaded after each change (nginx only when `nginx -t` passes). In a test with a request every 200 ms through nginx, none failed while scaling 3 -> 1 -> 3.
  - **If compose fails,** the previous setting comes back by itself.
  - **Drift:** replicas that differ from what was set (a `docker compose up` without the override) are shown with a **Fix** button.
  - Each change is in Deploy history (*replicas*) and the audit log.

---

## [2.44.0] - 2026-11-12

### Added
- **Projects that share a network move to Swarm.** Several Compose projects often talk over one network made with `docker network create` and declared `external` (nginx, landing, frontend, app, api). A stack can not join such a bridge, so moving any of them failed and was put back. Now DockGate makes its Swarm twin, an attachable overlay `<name>-swarm`:
  - the moved services join the twin;
  - the containers still in Compose are connected to it, by their service and container names, so both sides keep finding each other and nothing stops;
  - containers Compose re-creates are connected again within 30 seconds, and a project moved back joins the twin again.

  The projects can move one at a time; the plan says which network is shared and with whom.
- **Start order on the move.** Services start in the order of `depends_on`: each one waits until the services it depends on run, and are healthy when they have a health check. Only the waiting service is scaled up, so nothing else restarts.

### Changed
- **Nothing in a compose file is dropped silently on the move.**
  - `mem_limit`, `mem_reservation`, `cpus`, `cpu_quota` / `cpu_period` and `pids_limit` become Swarm resource limits and reservations (they were lost).
  - `shm_size` becomes a tmpfs of that size at `/dev/shm`.
  - `container_name` and `links` aliases stay names other services reach it by.
  - `volumes_from` mounts the other service's volumes.
  - `network_mode: host` joins Docker's host network (it was refused).
  - A fixed `ipv4_address` is dropped with a note of which services use it.
  - Fields Swarm has no place for are named in the plan.
- `privileged` and `devices` now suggest what to do instead (`cap_add`, Swarm generic resources for a GPU).

### Fixed
- **A port only on `127.0.0.1` in the compose file opened on every server after the move.** It now stays inside (other services reach it by name), or, if you choose *this server only*, is published in host mode. A port tied to another address is published in host mode on that server.

---

## [2.43.1] - 2026-11-12

### Added
- **The documentation is complete.** New pages in [`guide/`](guide/README.md), each with screenshots and an *Errors and fixes* table:
  - How DockGate works (servers, Compose and Swarm, jobs, safety nets, data);
  - Dashboard and Monitoring;
  - Deploy > Compose stacks, App templates and Registries;
  - Observe (the log viewer, Logs, Events, Audit log, Notifications sent) and Tools (Terminal, Files, Schedules);
  - Swarm > Set up, Overview and Nodes; Services and the service page; Secrets & configs and Networks; Cluster settings;
  - Servers (Servers, SSH keys, Edge agent), Server Console and Settings;
  - Troubleshooting and FAQ.

### Fixed
- The documentation of 2.42.2 and 2.43.0 never reached the repository, because `docs/` is ignored by Git. It now lives in `guide/`, and the README's **Docs** link points there.
- Two server messages were not in English: *Server not found* and *A server with the ID "..." already exists*.
- Swarm > Services with no services pointed to stacks as a "next version"; it now points to Swarm > Stacks.

---

## [2.43.0] - 2026-11-12

### Added
- **Suggested values for an autoscale rule.** For a new rule, Swarm > Auto Scaling fills the limits, the guarantees, the minimum and maximum, and whether to watch memory, from what the chosen services used in the last 48 hours (the readings behind Services > Graphs). Each suggested field says why, e.g. *demo-api used up to 0.4 CPU per replica (95% of the time) - limit is 1.5×*. The maximum is cut to what fits on the servers. It needs about an hour of readings; with several services, the limits are sized for the busiest. **Suggest again** reads the history again, and **Suggest from use** resizes a rule that exists.
- **A ? next to every field** of the rule dialog. Click it for what the field does, an example and a good value.

---

## [2.42.2] - 2026-11-12

### Added
- **Documentation** in [`guide/`](guide/README.md): getting started, Resources (Containers, Images, Volumes, Networks, Builds, Prune), Swarm > Stacks and Migrate, and Swarm > Auto Scaling, with screenshots, settings and every error message with its fix. The README links to it (**Docs**).

---

## [2.42.1] - 2026-11-12

### Changed
- **Swarm > Auto Scaling**: the rules table is narrower, so the ⋯ menu stays in view. *Add* and *remove* share one column, and *room* is shown under the state.
- A rule's state says when a quiet service will lose a replica (*quiet: removes after 10 min*), and the other states are shorter.
- On a service's **Autoscale** tab, Pause and *Edit on Auto Scaling* sit together on the right.

### Fixed
- Autoscale history entries saved before 2.42 showed no service name.
- Opening a Swarm tab by its own address (for example `#swarm-scaling`) showed the raw name in the top bar instead of *Swarm / Auto Scaling*.

---

## [2.42.0] - 2026-11-12

### Added
- **Swarm > Auto Scaling**, a new tab after Services, for all autoscale rules in one place:
  - **Capacity**: CPU and memory of the active servers, how much tasks have reserved, and how many more replicas of each service fit.
  - **Rules**: each service's range, its CPU and memory now, how many replicas fit, and its state (*steady*, *busy - adds a replica after 5 min*, *busy, no room for another replica* ...). Edit, pause, resume or remove a rule from its ⋯ menu; **Pause all** stops every rule at once.
  - **History** of every change, filtered by service.
  - **New rule** in 4 steps: services (one rule can cover several services), what each replica gets (CPU and memory limit and reservation, spread over the servers), when to scale, and the range with a check of how many replicas fit.
- **Memory** as a reason to scale: add a replica when the memory per replica stays above a % of its limit, with *CPU or memory* or *CPU and memory*. A memory rule needs a memory limit.
- **Every replica busy**: scale on the least busy replica instead of the average, so one hot replica does not add more.
- **Replicas per change** (1-5) and separate waits after adding and after removing.
- Checks **every 30 seconds** or every minute, and what to do with a replica that fits nowhere: wait for room or skip. A replica that stays pending is recorded once (*not placed: ...*) and sent through the **Swarm autoscale** notification.
- **Cluster settings**:
  - **Root CA > Rotate...** gives every node a new certificate.
  - **Unlock key > Rotate...** (with autolock on) shows the new key once and keeps it in DockGate.
  - **Tuning**: heartbeat period (1-60 s) and Raft snapshot interval.
- **Resume the update...** for a service whose rolling update paused after a failure: on the service's Updates tab and in a banner at the top of its page.

### Changed
- A service's **Autoscale** tab shows a short summary of its rule, Pause/Resume and its history; the rule is edited on Swarm > Auto Scaling.
- Rules made in 2.41 keep working: their wait is used after adding, and after removing too (at least 5 min).

---

## [2.41.1] - 2026-11-12

### Changed
- **Deploy > Compose stacks > Open stack** opens Swarm > Stacks with that project's stack marked and in view (it opened the list only). For a project moved in part, it opens the *project*-swarm stack.
- **Move back to Compose...** is in a moved project's ⋯ menu on the Compose page too, not only in Swarm > Stacks.

---

## [2.41.0] - 2026-11-12

### Added
- **Swarm autoscale.** Docker Swarm does not scale services by itself; DockGate now can. On a service's page, the new **Autoscale** tab sets:
  - minimum and maximum replicas;
  - add a replica when the average CPU per task stays at or above a % for some minutes (default 75% for 5 min), remove one when it stays at or below a % (default 25% for 10 min);
  - a wait between changes (default 5 min), so new replicas settle;
  - spreading the replicas over the servers (placement preference `spread=node.id`).

  CPU per task is the % of the service's CPU limit, or of one CPU core when it has none. DockGate checks every minute, changes one replica at a time, never during a rolling update, and keeps working whichever server is picked at the top. Each change is shown in the tab's History, in the audit log and through the new **Swarm autoscale** notification rule; the Services list marks services with a rule (*auto 2-5*). Not offered for global services or databases, and a warning is shown for services with volumes. Autoscale does not add servers: a replica that fits nowhere waits as pending.

---

## [2.40.0] - 2026-11-12

### Added
- **A page for each Swarm node**, like the service and container pages. Click a node's name in Swarm > Nodes or on Swarm > Overview. Tabs:
  - **Overview** - role, state, availability, address, capacity, OS, Docker, DockGate server, joined, last change, labels.
  - **Tasks** - every task Swarm placed on the node (running now, or with history), with errors; click a service to open it.
  - **Resources** - CPU, memory, disk and network of the node's DockGate server, live and for 48 hours, with its alert rules.
  - **Labels** - the labels and which services' placement rules use them; edit them here.
  - **Events** - Docker events about the node in the last 24 hours. **History** - what was changed on it from DockGate. **Inspect** - the raw JSON.
  - The buttons on top are the node actions: Activate, Pause, Drain..., Promote / Demote, Server console, Add to DockGate..., Remove....

---

## [2.39.0] - 2026-11-12

### Added
- **Swarm jobs can be reopened from every Swarm page.** While a job runs (move to Swarm, redeploy, add servers, rotate a secret ...), a bar at the top of each Swarm tab names it - e.g. *Redeploy, shop is running* - with **Open log**; for 10 minutes after it ends the bar shows how it ended. The sidebar shows **Swarm ▶ 1** while it runs, as Deploy and Servers do for their jobs.
- **Swarm > Overview > Recent jobs:** the Swarm jobs of the last 6 hours with their result and time; any of them opens its steps and log again. Before, a closed job window could only be reopened from Overview while the job was still running, and not at all once it had ended.

### Fixed
- **Back and Forward forgot where you were.**
  - The tab of a container page and of a Swarm service page is now in the address, so Back, Forward and a refresh return to the same tab (it was always Overview).
  - The list you came from keeps its filter, search, sort and scroll position (Containers, Images, Volumes).
  - The **Back** button on a container or service page returns to the page you came from (it always opened the list, and added a history step).
- **The sidebar showed nothing selected on a container or Swarm service page.** It now highlights Resources > Containers or Swarm > Services.

---

## [2.38.13] - 2026-11-12

### Added
- **Contributing guide, security policy and code of conduct** (`CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`). GitHub now shows them as tabs next to README and License. The contributing guide explains how to run DockGate locally, test, version and open a pull request; the security policy explains how to report a vulnerability privately and what is in scope.
- **Issue forms** for bug reports and feature requests. Blank issues are off; security problems are sent to the private report form.
- README links to the contributing guide.

---

## [2.38.12] - 2026-11-11

### Fixed
- **Creating a network returned DockGate's internal Docker client object** (with its connection settings) to the browser. It now returns only the new network's ID.
- **Network errors came back as server errors (500).** Creating a network whose name or subnet is taken, or removing one that is in use or built in, now keeps Docker's own status (409 / 403) with its message.

---

## [2.38.11] - 2026-11-11

### Fixed
- **Files tab: a folder that can not be opened was called missing.** When the container's user may not open a folder, the Files tab now says *The folder ... can not be opened (permission denied)* instead of *does not exist*. A stray "No such file or directory" in other output is no longer taken for a missing shell.
- **Volume clone accepted a one-character name** that Docker then refused with a server error. The name rule now matches Docker's (at least 2 characters).
- **Resources > Networks** explains that Swarm's own networks and networks with Swarm services can not be removed either.

---

## [2.38.10] - 2026-11-11

### Fixed
- **Restoring a volume from a plain `.tar` failed.** Resources > Volumes > Restore from .tar.gz... lets you pick a `.tar`, but the volume was always extracted as gzip, so a plain tar stopped with *Restore failed (tar exited 1)*. DockGate now looks at the first bytes of the upload and extracts `.tar.gz` and `.tar` alike. An empty file says *The file is empty*, and a file that is neither says so instead of a server error.

---

## [2.38.9] - 2026-11-11

### Fixed
- **Networks in use were shown as unused.** Docker's network list does not say which containers are attached, so every network counted 0 containers. Resources > Prune listed running projects' networks (such as `blog_default`) and Swarm's `ingress` under *Unused networks*, and Resources > Networks let you tick and remove networks that were in use (Docker then refused). DockGate now counts the containers on each network from the container list and the Swarm services attached to it. `ingress` and `docker_gwbridge` are marked *made by Swarm* and never offered for removal, and the *Used by* column shows Swarm services too.

---

## [2.38.8] - 2026-11-11

### Fixed
- **Cloning a volume under a name that was already taken wrote into that other volume.** Docker hands back the existing volume when the name is in use, so Resources > Volumes > Clone... copied the files over its data without a word. Clone now refuses: *A volume named ... already exists - choose another name*. A name Docker does not accept and a missing source volume are refused too, and if copying fails the new volume is removed and the error is shown instead of a silent success.

---

## [2.38.7] - 2026-11-11

### Fixed
- **Files tab said "Empty" when it could not list a folder.** In a container without a shell (images built `FROM scratch`, such as `traefik/whoami`) it now says *The container has no shell (sh) - files can only be downloaded and uploaded*, the same message the file editor gives. A folder that does not exist now says *The folder ... does not exist*, in containers and in volumes, and a stopped container says *The container must be running*. Real empty folders still show as empty.

---

## [2.38.6] - 2026-11-11

### Changed
- **README opens with the DockGate logo and a short animated tour** (Dashboard, Containers, Compose, Swarm overview, services, a service page, stacks and Monitoring), taken from a running DockGate.
- **Screenshots shown two per row** so the text in them can be read.
- **The "From source" commands have their own code block** instead of one long line in the table.

---

## [2.38.5] - 2026-11-11

### Changed
- **README shortened and tidied.** It is now about half as long: a short intro, Quick Start with update and backup in one table, screenshot galleries for Docker, Docker Swarm and the rest, a features table, and the details (architecture, API) folded away.
- **New Swarm screenshots:** Migrate, Secrets & configs and Overlay networks; the Stacks screenshot was retaken.

### Fixed
- **Stacks made from a `docker run` container were labelled "moved from Compose".** The Last deploy column and the History dialog now say "moved from container", "moved back to the container" and "container started again" for these stacks.

---

## [2.38.4] - 2026-11-11

### Changed
- **Unused screenshots removed.** `screenshots/` now holds only the 18 images the README shows. The 12 removed ones were from the old interface or not shown anywhere: images, builds, networks, events, files, infrastructure, server console, and the general, log, update, system and security settings.

---

## [2.38.3] - 2026-11-11

### Fixed
- **README described a DockGate backup that does not exist.** Settings > System > Backup was taken out in 2.15.1, but the rewritten README still offered it in Quick Start, Settings and the data folder list. It now says to back up the `data/` folder, and that volume data is backed up from Resources > Volumes or a volume backup task in Tools > Schedules.

---

## [2.38.2] - 2026-11-11

### Changed
- **README rewritten for the current DockGate.** It describes the real sidebar, adds a Docker Swarm section, lists the 21 alert rules by group, and updates the architecture, limitations, tech stack (nodemailer 10), API and configuration (`DATA_DIR`, `BIND_HOST`, `FILES_ROOT`). It no longer says that Swarm support was removed or that Compose only works on Local.
- **New screenshots** taken from a running DockGate, including the Swarm pages, Monitoring and the container terminal.

### Fixed
- **Opening a container terminal could stop DockGate.** When the browser sent the terminal size before the shell had started (or after it ended), Docker answered "exec process is not started". That rejected promise was not caught, and Node stopped the whole process. The error is now ignored, as it was meant to be. Fifteen quick open-resize-close rounds stopped the old version and leave the new one running.
- **The Back button on a container's page showed its text upside down** ("Back" was rotated along with the arrow). Only the arrow is turned now.

---

## [2.38.1] - 2026-11-11

### Fixed
- **The image for v2.38.0 was not published** because one test failed on GitHub Actions with "SQLITE_BUSY: database is locked" (test/unit/file-manager-local.test.js). `node --test` runs the test files in parallel processes, and 17 of them shared one `data/docker-panel.db`. On a fresh checkout several processes switched that new database to WAL at the same moment. Each test file now gets its own empty data folder (`test/setup-env.js`, loaded by `npm test`), so the files no longer share a database. DockGate itself is not changed.

---

## [2.38.0] - 2026-11-11

### Added
- **A page for each Swarm service, like a container's page.** Click a service's name in Swarm > Services, choose ⋯ > Open, or use **Open service** on a task in Resources > Containers. The page has the same buttons as the list: Scale, Update to newest, Update image, Roll back, Restart, Settings, Remove. Its tabs:
  - **Overview:** image, mode and replicas, running tasks per server, ports, the name and virtual IP it is reached by, command, resources, update settings and the last update. The reason is shown when tasks do not run.
  - **Tasks:** every task with its server, state, reason, image and age, plus Logs, Terminal, Files and Inspect for each running task.
  - **Logs:** live, for all tasks or one.
  - **Terminal:** a shell in a chosen task, in the page, also on another node in DockGate.
  - **Files:** the files of a chosen task's container, also on another node: browse, edit, new file and folder, rename, delete, download and upload a .tar.
  - **Stats:** CPU and memory now, and graphs for the last 1 to 48 hours.
  - **Environment:** values that look like passwords are hidden until shown.
  - **Ports**, **Volumes**, **Networks**, **Secrets & configs** (with the file path in the task) and **Placement** (constraints, resources, restart). Each has **Edit...**, which opens the service settings.
  - **Updates:** the image now, the registry check, the previous version, Check for updates, Update to newest, Update image and Roll back, plus everything changed from DockGate.
  - **Events:** Docker events of the last 24 hours.
  - **Inspect:** the JSON, with Copy.
- Files and downloads of a task on another node go through that node's DockGate server, and every change is recorded in the audit log.

---

## [2.37.0] - 2026-11-11

### Added
- **Move to Swarm... from Deploy > Compose stacks.** With Swarm on, each compose project row has a **Move to Swarm...** button. It opens the same move dialog (settings, plan, move) on that page. A project that can not move shows why. Before, it was only in the ⋯ menu and opened the Migrate page.
- **Swarm in Resources > Containers.**
  - A Swarm task shows "⎈ Swarm task of *service*, stack *name*".
  - A container moved to Swarm (docker run -> stack) shows "⎈ moved to Swarm, stack *name*". It has **Open stack** instead of Start, because starting it would run the app twice.
  - A **Swarm** filter lists only those.

### Fixed
- **Moving a project to Swarm on a remote server with a password, or a key with a passphrase, failed** with "Remote Compose/Stack needs a key-based SSH server with no passphrase", after Compose had already stopped the project; DockGate then started it again. Compose commands ran on the server over DockGate's SSH session, but `docker stack deploy` used the local Docker CLI over ssh://, which can only use a key without a passphrase. Stack commands (`docker stack deploy`, `docker stack config`) now run on the server itself over the same SSH session as Compose, so password, key and key with passphrase all work. The stack file, its variables and the registry logins go to a private temp folder on the server by SFTP and are removed after; they are never on the command line.

---

## [2.36.1] - 2026-11-11

### Fixed
- **App templates whose compose file is in a GitHub repository did not load** ("No compose content found for this template"). That is most stack templates of the default catalog. DockGate asked github.com/.../raw/..., which answers with a redirect that DockGate's safe fetch refuses. It now asks raw.githubusercontent.com directly (main, then master). This affected Deploy > App templates and Swarm > New stack -> template.

---

## [2.36.0] - 2026-11-11

### Added
- **Edit files inside containers and volumes.** The container Files tab and the volume file browser now have:
  - **Edit** for a text file up to 1 MB. Saving keeps the file's owner and permissions; Ctrl+S saves.
  - **New file** and **New folder**.
  - **⋯ > Rename... / Delete...**. Deleting asks for the name; a folder is deleted with everything in it.
  - Paths can not leave `/` (container) or the volume. The top folder and system folders such as /etc and /usr can not be deleted.
  - Containers must run (DockGate uses exec there); volumes use a short-lived helper container. Every change is recorded in the audit log.
- **Move part of a compose project to Swarm.** A project where some services can not run on Swarm (privileged, devices, network_mode) shows "Part can move" in Swarm > Migrate instead of "Not possible".
  - The other services move to the stack *project*-swarm; only they are stopped in Compose (`docker compose rm -s`).
  - Volumes are used by their Compose names, so the data stays.
  - The services that stay in Compose are connected to the stack network with their service name, so both sides reach each other by name as before.
  - Compose > Stacks shows "Part on Swarm". Compose Up for the project is refused while part runs on Swarm, because it would start those services twice.
  - Redeploy, Swarm settings and Move back to Compose work as for a whole project. Move back brings the services back into the same project.
- **Restore from a backup.** Swarm > Cluster settings > Backups -> **Restore...** recreates on the swarm in use what the backup describes and is missing here:
  - overlay networks, configs with their content, secrets, services (with their networks, configs and secrets matched by name), node labels (by hostname) and DockGate's stack records;
  - secret values are typed in, because a backup has names only (Swarm never gives the values out). A service whose secret has no value is skipped;
  - names that exist are left alone, and you choose which services to restore.
  - **Upload a backup...** adds a backup downloaded from another DockGate, for example from a server that is gone.
  - Backups now also record network IDs, so services get their networks back.

### Fixed
- **Stacks deployed from a stack file or moved from a container were listed in Deploy > Compose stacks** as compose projects "on Swarm". Only projects moved from Compose are listed there now.

---

## [2.35.0] - 2026-11-11

### Added
- **New stack from a stack file.** Swarm > Stacks -> **New stack...** takes a stack file (compose format) and optional variables (KEY=VALUE for `${KEY}`, kept encrypted).
  - **Check** validates it with `docker stack config` before anything runs.
  - Deploy runs `docker stack deploy` and waits until every service runs.
  - DockGate keeps the file. **Edit stack file...** changes and deploys it again, and History can deploy an earlier file again.
- **Deploy an app template as a Swarm stack.** With Swarm on, deploying a stack template asks: Compose project (as before) or Swarm stack. New stack... can also start from a template.
- **Take over a stack deployed outside DockGate.** Stacks -> ⋯ -> **Take over...** writes a stack file from the running services (image, command, environment, ports, volumes, networks, secrets, configs, placement, resources, restart and update settings). Check it and save: DockGate keeps it for Redeploy and Edit stack file. Nothing is deployed when it is taken over; the stack's own volumes and networks keep their names.
- **Move a container started with docker run to Swarm.** Swarm > Migrate -> **Containers started with docker run** > Move to Swarm... writes a one-service stack file from the container for you to check, with notes on what does not carry over (privileged, devices, host network, bridge networks, a host address on a port).
  - The container is stopped and kept, with its restart policy set to "no", then the stack is deployed.
  - If the service does not come up, the stack is removed and the container is started again.
  - Named volumes are used by their own name, so the data stays; bind mounts keep their host path. With several servers the service stays on this one.
  - Stacks -> ⋯ -> **Move back to the container...** removes the stack, gives the container its restart policy back and starts it.

### Fixed
- A new stack could not be given the name of a compose project on the server (that would have blocked the project's Compose commands).

---

## [2.34.0] - 2026-11-11

### Added
- **Newer images for Swarm services.** A service runs its image pinned to one build (tag@digest), so every node runs the same one. DockGate now compares that build with what the registry gives for the same tag.
  - Swarm > Services -> **Check for updates** checks now; it also runs once a day with the container check. A service with a newer build shows "newer image" and its version when the image tells it.
  - **Update to newest...** (the service's ⋯ menu) writes the new tag@digest, so all nodes run exactly that build. The update rolls one task at a time and goes back by itself when new tasks fail.
  - With the "Newer image available" alert on, a new build is announced once (email, Telegram, webhook).
- **CPU and memory per node** in Swarm > Nodes: use in percent and the node's CPUs and memory, read from its DockGate server every 30 seconds. A node not in DockGate shows its size only.
- **Service graphs.** Swarm > Services -> ⋯ -> **Graphs** shows CPU and memory of all the service's tasks for the last 1 to 48 hours. DockGate records every 2 minutes while the server in use is a manager.

### Fixed
- **Newer-image checks failed for a registry on the same machine** (localhost:5000) with "fetch failed": DockGate asked it over HTTPS. Like Docker, it now uses HTTP for localhost and 127.0.0.1.

---

## [2.33.0] - 2026-11-11

### Added
- **Cluster settings can be changed after the swarm was created** (Swarm > Cluster settings):
  - node certificate lifetime and task history per slot (**Change...**);
  - autolock on or off. Turning it on stores the new unlock key (encrypted) and shows it once; turning it off removes the stored key.
- **Join tokens.** Cluster settings > Join tokens -> **Show...** gives the full `docker swarm join` command for a worker and a manager, with Copy. **Rotate...** makes a new token; the old one stops working and servers already in the swarm stay. Showing and rotating are recorded in the audit log.
- **Terminal into a Swarm task on any node.** Services > Tasks -> **Terminal** opens a shell in that task's container, also when it runs on another server, as long as that server is in DockGate. It does not close a terminal open elsewhere.
- **Inspect (JSON)** for services and nodes (their ⋯ menu) and for tasks (Services > Tasks > Inspect), with Copy.
- **Volumes** list the Swarm services that use a volume (⎈ name), and such a volume counts as in use, so it is not offered for removal.
- **Swarm > Networks** shows each network's gateway under its subnet.

---

## [2.32.1] - 2026-11-11

### Fixed
- **Set up Swarm > Several servers could not be finished when DockGate runs in Docker.** DockGate can not list the addresses then, and the address field stayed hidden behind a list with one entry. The field now shows at once.
- **Rebalance and Rotate sent the whole service spec in the URL and no registry login.** A service with many settings could fail with "URL too long", and tasks of a private image started on another server failed with "No such image". They now update the service the same way the Services page does.
- **Turn Swarm off with stacks moved from Compose** removed those stacks and left their projects stopped, still marked "Runs on Swarm" (Compose Up refused). It is now refused until they are moved back to Compose or removed; DockGate's node records of the cluster are cleaned up after.
- **Move back to Compose failed when the swarm was removed outside DockGate.** The stack is gone with the swarm, so it now goes straight to `docker compose up -d`.
- **An emptied replicas field deployed a service with 0 replicas** (and text gave an invalid file). Empty or invalid now means the default, 1.
- **Compose Build was refused for a project moved to Swarm**, although it only builds images - the way to give a stack with `build:` a new image before Redeploy. It is allowed again.
- **An image update that failed while starting** left the container locked ("an update is already running") until DockGate restarted.
- **The unlock dialog said a key was stored** after the swarm was turned off and created again.
- **The Swarm monitor asked every server for its state every 30 seconds**, also when the cluster had already been read from another manager in that round.

---

## [2.32.0] - 2026-11-11

### Added
- **Swarm in the other pages.**
  - **Dashboard** shows "Swarm, 9/9 tasks" (and the ready servers with several), amber when tasks or servers are missing or the swarm has no leader; it opens Swarm.
  - **Server Console > Firewall:** rules DockGate added for Swarm say "Swarm, between the cluster servers", and deleting one warns that the cluster servers would no longer reach each other - remove a server in Swarm > Nodes instead, which deletes its rules. (Swarm firewall rules are now tagged `dockgate:swarm`, like DockGate's other rules.)
  - **Server Console > Services > Docker:** the Swarm row links to the Swarm page.
  - **App templates:** with Swarm on, opening a compose template says how to run it as a stack (deploy, then Move to Swarm...).

### Fixed
- **Live restore could be turned on for a server in a swarm** (Server Console > Services > Docker). Docker does not start with live-restore on in swarm mode, so saving it would have stopped Docker on that server. The switch now only turns off there, and the server refuses the setting.

---

## [2.31.0] - 2026-11-11

### Added
- **Swarm, phase 7: backup and recovery.**
  - **Cluster settings > Backups:** **Back up now**, a nightly backup (on by default, switch on the page) and the list of backups with **Download**. A backup is one .tar in DockGate's data folder (`data/swarm-backups/`, the last 7 per cluster, readable only by DockGate) with `swarm-dir.tar.gz` - the manager's `/var/lib/docker/swarm` (Raft state), read through a helper container that is never started; `cluster.json` - the cluster spec without join tokens, nodes and labels, services, overlay networks, configs with content and secrets by name only (Swarm never gives their values); with autolock the unlock key encrypted for this DockGate; and `RESTORE.txt`. It is taken while Docker runs; Docker recommends stopping Docker for a perfectly consistent copy. Downloads are in the audit log - the archive holds the node's certificates.
  - **How to restore** explains bringing the cluster back on a new server when every manager is lost (stop Docker, put the swarm folder back, `docker swarm init --force-new-cluster`, unlock, join the others). It is not automatic: that case is rare and runs on a server DockGate does not know yet.
  - **Recover cluster...** - when most managers can not be reached the Overview says so (services keep running, nothing can be changed) and offers to wait or to recover. Recover, with the server name typed in: a backup first, then `docker swarm init --force-new-cluster` on the manager in use (a one-manager cluster that keeps every service and node), then the managers that are gone are removed, and what to do next (promote workers or add managers). It is refused while the cluster has a leader.

---

## [2.30.0] - 2026-11-11

### Added
- **Swarm, phase 6: alerts, numbers and logs.**
  - **Four Swarm alerts** in Settings > Notifications (on by default, sent through email, Telegram and webhook): a service runs fewer tasks than wanted for 2 minutes (the limit can be changed) and when it is back, with the reason from its tasks; a server of the swarm goes Down and when it is Ready again (with how long, and a hint to Rebalance); a service update was rolled back or paused; most managers can not be reached and when they are back. DockGate looks at every swarm it knows every 30 seconds through one of its managers. After a DockGate restart the first look only records the state, so nothing already known is sent again. A server's notification switch applies.
  - **Services: CPU and memory** of each service - the sum over its running tasks, read with `docker stats` from each node's DockGate server (a node not in DockGate has no numbers), refreshed every few seconds.
  - **Observe > Logs > Swarm service**: `docker service logs` of every task of a service on every server in the log viewer, the source is task @ server. Shown while Swarm is active.
  - **Resources > Containers:** a task container shows "Swarm task of <service>" and **Open service** instead of Stop, Restart and Update - Swarm would start a stopped task again at once.

### Fixed
- **A "server not reachable" or "reachable again" alert that could not be sent was lost.** When a channel is set up and the rule is on but no channel took the message (network error, Telegram or the mail server not answering), DockGate now tries again every minute for 15 minutes and marks it as sent late. Swarm alerts use the same retry.

---

## [2.29.0] - 2026-11-11

### Added
- **Swarm, phase 5: secrets, configs and networks.**
  - **Swarm > Secrets & configs:** every secret and config with the services that use it and the file path in the container, when it was made and where from (DockGate, a stack, outside). **New secret...** (the value goes to Swarm only - DockGate does not store, log or show it again; in a task it is /run/secrets/<name>) and **New config...** (file content; **View** shows it).
  - **Rotate... (secret) / Edit... (config)**, as a job: Swarm can not change a secret or config, so DockGate creates `<name>_v2` (then _v3 ...), moves every service that uses it to the new one with a rolling update - the file path in the container stays the same - and removes the old one when all updates finished. If an update fails or rolls back the job stops and the old one stays. A secret of a stack says to change the compose file too.
  - **Remove...** only when no service uses it.
  - **Swarm > Networks:** overlay networks with subnet, options (encrypted, attachable, internal) and the services that use them. **New overlay network...**: encrypted (IPsec), attachable (plain containers may join), internal (no internet), subnet from the pool or your own. Creating an encrypted network allows ESP between the cluster servers DockGate manages (and says where it could not). **Remove...** only when unused. **Change subnet...** recreates the ingress network with another subnet, only when no service publishes a port through it (for an ingress subnet that overlaps a cloud private network).
  - The overlay encryption chosen in Set up Swarm / Add servers is now kept and used for stack networks.
  - **Migrate** points out environment variables that look like passwords (..._PASSWORD, ..._TOKEN, ..._SECRET, ..._API_KEY) and how they can become secrets through *_FILE variables - DockGate does not change them by itself.

---

## [2.28.0] - 2026-11-11

### Added
- **Swarm, phase 4: Stacks and moving compose projects.** The compose files are never changed.
  - **Swarm > Migrate** lists the compose projects on the server in use (also ones started by hand: their compose file is found from the container labels). Each is **Ready**, **Attention** (it can move; something is shown - a build image is used, a database stays at 1 replica, depends_on conditions are not waited for, settings Swarm ignores) or **Not possible** (privileged, devices, network_mode host, no compose file, a file secret on a remote server), with what changes per service.
  - **Review...**: per service the replicas (databases always 1), the port mode (ingress: every server answers; host: the app sees the real client IP) and the update order (services with data are always stop-first, so two copies never share a volume). The **plan** shows each service as it will run on Swarm, the changes, the volumes that stay the same and the overlay network.
  - **Move** runs one job, one project at a time: the files are read again (a project whose files changed since the plan is not touched) -> `docker compose down` (volumes stay) -> `docker stack deploy` under the same name -> every service must run and stay up for 30 s (`SWARM_MOVE_WATCH_MS`). If not, the project is put back: the stack is removed, DockGate waits until its network is gone and runs `docker compose up -d`. The report says which projects moved, which were put back and why, and how long each was down.
  - **How the files are adapted in memory:** `docker compose config` (fills in .env, merges several files) -> container_name, build, restart and settings Swarm ignores are removed; restart becomes the restart policy; depends_on conditions become a list; ports become numbers (a host address is dropped); networks become attachable overlays (encrypted when chosen at setup); volume names stay; DockGate's Swarm settings are added (safe update and roll back defaults). On several servers a service with data is kept on the server where its data is. Deployed with `docker stack deploy --prune --with-registry-auth`, so private images use the logins from Deploy > Registries.
  - **Swarm > Stacks**: each stack with its origin, services, running tasks and last deploy. **Redeploy** reads the compose files again; **Swarm settings...** changes replicas, port mode and update order (kept in DockGate) and redeploys; **History** lists every deploy, move and move back with the files' hash, the result and the downtime, and can deploy an earlier one again; **Move back to Compose...** removes the stack, waits for its network and runs `docker compose up -d` - the data stays; **Remove...** keeps volumes, secrets and configs.
  - **Deploy > Compose stacks:** a moved project shows **Runs on Swarm** with **Open stack**; Compose Up, Restart, Build, Rebuild, Redeploy, Git sync and image updates are refused for it, so it never runs twice on the same ports and volumes. Each project's menu has **Move to Swarm...**.
  - The Overview's "compose projects outside Swarm" notice has **Migrate...**.

### Not in this version
- Moving part of a project (a privileged service stays in Compose, the rest moves) - such projects are "Not possible" for now.

---

## [2.27.0] - 2026-11-10

### Added
- **Swarm, phase 3: Services.** A new **Swarm > Services** tab.
  - **The list:** each service with its image, mode, running/wanted tasks and a square per task (green running, amber starting, red failed - hover for the server and the error), its ports, the last update (updated, rolling back, rolled back, paused) and, when a task does not run, why: "no suitable node (scheduling constraints not satisfied ...)", "exit code 137", a network error. Refreshes every 5 seconds.
  - **Scale...**, **Update image...** (change the tag or pull the same tag again; Swarm replaces tasks by the service's update settings and goes back by itself when a new task fails), **Roll back to previous**, **Restart** (every task, one at a time), **Logs** (docker service logs of every task in the log viewer, the source is task @ server, up to 10,000 lines), **Tasks** (where each task ran, when and why it stopped, exit code 137 explained), **Traffic** (how requests reach the tasks: the virtual IP, ingress routing mesh or host ports and what the app sees as the client IP), **Remove...** (volumes stay).
  - After Update, Roll back, Restart, Save and New service a window follows the update: Swarm's state and message, and the tasks with server, image and state.
  - **Settings...** and **New service...** - the full form in 10 sections: General (mode replicated / global / job, replicas, image, entrypoint, command, user, working directory, hostname), Resources (CPU and memory limits and reservations, PID limit, generic resources such as GPUs), Placement (constraints, spread by a node label, at most per server), Updates & rollback (order, tasks at a time, delay, watch time, failure action, failure ratio), Restart (condition, delay, max attempts, window), Health check (image's, custom or off), Env & secrets (environment, secrets, configs, service and container labels), Ports & network (ports with ingress or host mode, VIP or DNS round robin, overlay networks with aliases, DNS servers, extra hosts), Mounts (volume, bind, tmpfs, volume driver) and Advanced (capabilities, sysctls, ulimits, read-only, init, stop grace and signal, log driver). Settings the form does not show are kept as they are; an image digest stays pinned when the image is not changed.
  - **New services get safe defaults:** one task at a time, the new task first (start-first), back to the previous version when a new task fails within 15 s, restart on any exit after 5 s, json-file logs 10 MB × 3. With host-mode ports the update order is stop-first (two tasks can not hold one host port).
  - **Guards:** a database image (postgres, mysql, mariadb, mongo, redis ...) with more than one replica asks first - those are separate databases, not copies; the mode of a service can not be changed; constraints, mounts, ports, durations and sizes are checked with a clear message. A service of a stack says that the next stack deploy writes over changes made here. privileged and devices are not offered: Swarm does not support them.

---

## [2.26.0] - 2026-11-10

### Added
- **Swarm, phase 2: several servers and nodes.**
  - **Set up Swarm... > Several servers:** the server in use is the first manager; choose other DockGate servers as managers or workers (the wizard says how many losses the managers tolerate and warns at 2). Checks run on every server over SSH: Docker version against the manager's, not already in a swarm, live-restore, duplicate host names, CPU architecture, clock and NTP, whether it reaches the manager on 2377/7946, and its firewall. **Network** picks the address each server uses (a private address on the same network is suggested; addresses already in the cluster are left out), offers overlay encryption (recommended when an address is public) and shows the firewall plan.
  - **Add servers...** (Overview or Nodes) joins more DockGate servers to the running swarm the same way.
  - **One job does it all:** the Swarm ports (2377/tcp, 7946/tcp+udp, the data port/udp, ESP when encrypted) are allowed on each server's UFW or firewalld **only from the other cluster servers**, existing members get rules for the new addresses, then the servers join one at a time with a token that never leaves DockGate, and each is checked Ready. If a step fails, the servers that joined leave again, their nodes are removed, the firewall rules are deleted (and with "Several servers" the swarm is removed).
  - **Swarm listens on the chosen address** instead of every interface when that address belongs to the server, so with a private network 2377 is not on the public IP.
  - **Nodes tab:** each node with its DockGate server, address, role, state, labels, running tasks, Docker version and CPU. Actions: **Pause**, **Drain...** (says which services move, which have nowhere to run - pinned or global - and warns that a data volume stays behind), **Activate**, **Promote / Demote** (shows the manager count after it), **Labels...** (validated, shows which services use them), **Remove...** (job: demote, drain, leave on the server, remove from the list, delete its firewall rules) and **Add to DockGate...** for a node joined elsewhere (opens Add server with its address).
  - **Rebalance...** restarts the tasks of services that can move, one service at a time; pinned, global and data-volume services are left alone.
  - **Overview** shows which DockGate server each node is, warns about nodes not in DockGate and about tasks not spread evenly (with Rebalance), and has **Add servers...**.

### Changed
- Guards: no Drain when no other server is active; the last manager is not demoted; the node DockGate manages through is not demoted or removed; the leader is not removed; Turn Swarm off asks to remove the other nodes first.

---

## [2.25.0] - 2026-11-10

### Added
- **Swarm, phase 1: one server.** A new **Docker > Swarm** section for the server in use.
  - **Set up Swarm...** is a five step wizard (Mode, Server, Checks, Options, Create). Nothing changes on the server before the last step.
  - **Checks:** Docker version, whether the server is already in a swarm, `live-restore` (Swarm does not run with it; the fix is shown), the node name, the address to advertise (read over SSH; a private address is suggested), whether the overlay address pool overlaps a network the server already uses (a cloud private network such as 10.0.0.0/16, a Docker network) - then a free pool is suggested - the firewall note, and the compose projects that keep running.
  - **Options:** the address, and under Advanced the address pool and mask, data port, node certificate lifetime, task history and autolock.
  - **Create** runs as a job with a live log (can be closed and reopened): `docker swarm init`, then a check that the node is Ready; if the check fails, the server leaves the swarm again. With autolock the unlock key is shown once and kept by DockGate (encrypted). When Docker can not choose between several addresses, the wizard asks which one to use.
  - **Overview** (refreshes every 5 seconds): one sentence, warnings (tasks not running, manager count, compose projects outside Swarm), four numbers (ready servers, managers and how many losses they tolerate, services, running tasks), "Where tasks run" with a card per node and its tasks (green running, amber starting, red failed with the error), and the Swarm events of the last 24 hours.
  - **Locked swarm** (autolock after a Docker restart): the Overview says so and **Unlock...** uses the stored key or one you enter.
  - **Cluster settings:** cluster ID, creation date, address pool, data port, certificate lifetime, task history, autolock with **Show unlock key...** (audited), and **Turn Swarm off...**.
  - Compose projects are not stopped or changed by any of this. Services, stacks, nodes and moving compose projects to Swarm come in the next versions.

---

## [2.24.1] - 2026-11-10

### Added
- **Compose stacks show image updates.** A stack row lists its services that have a newer image ("app: 15.8 -> 15.19", or "newer image pulled" when the tag is already on the server) and its last image update ("app updated 2h ago, 15.8 -> 15.19", or that it failed). An image update or roll back of a compose service is also a row in the stack's **Deploy history** with the service and versions. A newer build of the same version reads "newer build of 15.19".

### Fixed
- **"Update failed: compose exited with code 1" said nothing about why.** The compose output was only in the job log, which the old Update did not show. The error now ends with the line from compose that says why (for example "pull access denied ...", "env file ... not found", "no such service ...", "toomanyrequests ..."), in the notice, the update history and the stack's deploy history. Failed deploy errors there are no longer cut at 80 characters.
- **Edge agent: false "High Error Spike" alerts.** A structured log line that names its own level is now taken at its word. Caddy writes `{"level":"warn", ... "msg":"aborting with incomplete response", ... "error":"reading: context canceled"}` when a visitor closes or leaves a page before the response finished; the word "error" in it made each line count as an error, so busy sites got spike alerts for normal traffic. The same rule now applies in DockGate's log viewer. Agent version 1.1.1 - update the agents from Servers > Edge agent.

---

## [2.24.0] - 2026-11-10

### Added
- **Image update history.** Every image update and roll back started from DockGate is stored: when, from where, which image, the version and digest before and after, the result and the full log.
  - It is kept by server and container name (and compose project/service), so it stays after the container is recreated. The last 50 per container are kept.
  - **Containers > Update history** lists them for the server in use; **Log** opens the stored log.
  - The audit log gets `image_update` / `image_rollback` entries with "1.0 -> 1.1" and the result.
- **Versions instead of digests.** The newer-image check reads the version from the image config (a `<NAME>_VERSION` variable such as `PG_VERSION`, or the OCI version label) for the local image and for the registry's newer one, so the list says "newer image, 15.8 -> 15.19" and the dialog shows the build date. When an image does not say, the digests are shown as before.
- **Roll back.** Before an update DockGate tags the current image `dockgate-rollback/<container>:previous`, so it stays on the server. **Roll back** points the tag at that image again and recreates the container. For a compose service the compose file is not changed: the tag on the server is moved, then `docker compose up -d --no-deps <service>` runs. The next Update pulls the newest image again.
- **Container page: updates.** The Overview shows whether a newer image exists ("15.8 -> 15.19", when it was checked) with **Update...**, **Roll back...** after an update, and a failed last update with its reason. The header has **Update...** when there is a newer image. A new **Updates** tab lists this container's updates with **Log** and **Roll back**.
- **Alerts:** "Image update failed or rolled back" (on by default) and "Image updated" (off by default).

### Changed
- **Update checks the new container and puts the old image back when it fails.** After the recreate DockGate watches the new container for 10 seconds (`IMAGE_UPDATE_WATCH_MS`); one with a healthcheck must turn healthy (up to 90 seconds, `IMAGE_UPDATE_HEALTH_MS`). If it stops, keeps restarting or turns unhealthy, the previous image runs again and the update is marked "Failed, previous image restored" with the last log lines. The update runs as a job: the window shows the steps and the log, can be closed and reopened.
- **A standalone container is not removed before its replacement runs.** Update and Recreate rename and stop the old container, start the new one, and remove the old one only then; if the new one can not be created or started, the old one is put back.
- **Container History tab** finds entries by the container name and every ID it had, so the history no longer disappears after an update or recreate. Container actions are now audited with the container name instead of the short ID.
- **A container that runs an older image than its tag** (another container using the same tag was updated, or the image was pulled by hand) shows "newer image pulled, not recreated" with **Update...**. The check compares the image the tag points at, not the first container's image.

### Fixed
- **Update and Recreate copied the old image's settings onto the new image.** `docker inspect` mixes the image's environment, command, labels and ports into the container's settings; copying them pinned old values such as `PG_VERSION=15.8` or an old start command onto the new image. Only settings that differ from the old image are copied now.
- **With Docker's containerd image store** (the default on new Docker installs) the previous image is removed as soon as its tag moves to the newer one. DockGate now tags it before the pull, so a roll back is possible.

---

## [2.23.1] - 2026-11-10

### Added
- **Edge agent jobs reopen.** Closing a job window only closes the window; the job keeps running on DockGate.
  - **Servers > Edge agent > Agent jobs** lists the recent jobs (install, update, apply settings) with their result, and **Open log** brings the window back with the whole log so far.
  - A running job also shows as a banner on that page with **Open log**.
  - While a job runs, the sidebar shows "▶ 1" on Servers and Edge agent, as Deploy does for compose deploys.
  - A job reopened after it ended shows its result without a new notice.

### Fixed
- **An agent job cut off by a DockGate restart** (for example while DockGate itself was updated) stayed "running" for good. DockGate now closes such jobs when it starts, marked as failed with the reason in the log.

---

## [2.23.0] - 2026-11-10

### Added
- **Ready Edge agent images for amd64 and arm64.** CI publishes the agent as one multi-arch image, `ghcr.io/ali7zeynalli/dockgate-agent:<version>-<build>`. On Install or Update the server pulls it, and Docker takes the variant for that server's CPU, so nothing is built or copied. The tag comes from `agent/build-info.js`, which DockGate and CI both use. For servers to pull it without a login, the `dockgate-agent` package on GitHub must be public, as `dockgate` is. When the pull is not possible (no internet, a private package, or CI not finished yet), DockGate falls back to building the agent, as below.

### Fixed
- **Edge agent on a server with another CPU died with "exec format error".** DockGate built the agent for its own CPU (usually x86_64) and copied that image to every server, so on an ARM64 server (Hetzner CAX, Oracle Ampere, AWS Graviton) it could not start. Now, when the published image cannot be pulled:
  - a server with a different CPU builds the agent itself (it needs internet for node:22-alpine and npm);
  - a server with the same CPU still gets a copy from DockGate;
  - a wrong-CPU image left by 2.22.0 or 2.22.1 is removed and replaced on the next Install or Update;
  - the image is always checked against the server's CPU before the agent is started.
- **A new agent that dies right after starting** fails the job with its last log line. The previous agent is put back. Before, the job said "Completed" while the agent was restarting in a loop.

---

## [2.22.1] - 2026-11-10

### Changed
- **Edge agent image** is built through the Docker Engine API, the same way Builds works, instead of the `docker build` command. The build no longer depends on the docker CLI or its buildx plugin inside DockGate's container. A failed build now shows Docker's own error in the job log.

---

## [2.22.0] - 2026-11-10

### Added
- **Edge agent updates reach the servers.**
  - The agent image tag follows the agent's code (`dockgate-agent:<version>-<build>`), so a new DockGate brings a new agent build.
  - DockGate builds the image itself and copies it to each server over SSH. Nothing is pulled from Docker Hub.
  - **Servers > Edge agent** shows each server's agent version and build, marked "Update available" or "Up to date".
  - When servers run an older agent, a banner offers **Update all servers**. After sign-in, a notice says so once per browser session and opens that page.
  - Updating is safe. The new image is on the server before the old agent stops. The old agent is kept until the new one runs, and comes back if the new one does not start. Old agent images are removed afterwards.
  - Changing notification settings still recreates the agents, but keeps the version they run. Only Install and Update change the agent's code.
- **Edge agent 1.1.0** (install it with Update all servers).

### Fixed
- **DockGate never read the Edge agent on remote servers.** The reply over SSH was read the wrong way, so every query failed. Monitoring > Live, All containers, Log Doctor and the summary used Docker directly instead. This works with already installed 1.0.0 agents as well.
- **Agent alerts could be lost:** when Docker sent several events at once (two containers stopping together), all of them were dropped.
- **The agent's "high error spike" Telegram alert never fired.**
- **Container network in the agent** showed the total bytes since the container started, not bytes per second.
- **Container memory in the agent** counted the file cache as used memory on cgroup v2 hosts (Ubuntu 22.04+, Debian 12+). It now matches `docker stats`.
- **Host log lines (auth, syslog, nginx)** keep the time they were written, not the time the agent read them.
- **Kernel (dmesg) errors** are added once. Before, the same 20 lines were added again every 10 seconds.
- **Agent log levels:**
  - a status code counts only where a status stands: a 512-byte response is not an error, and a 404 is a warning;
  - stderr alone is a warning, not an error, because postgres and nginx write normal lines there.
- **The agent restarting a container's log stream** no longer adds the last 30 seconds twice.
- **The agent's query port** listens on 127.0.0.1 only. Other containers on the same Docker network could read its logs.
- **One log line** keeps at most 8 KB, so 10,000 lines stay inside the agent's 96 MB limit.
- **Agent disk usage** is the server's disk, not the agent container's own layer.
- **Servers > Edge agent** stayed on "Loading servers..." when no notification channel was set up.
- **Log Doctor without the agent** split the log text into single characters.

---

## [2.21.0] - 2026-11-09

### Added
- **One log viewer everywhere.** Every log in DockGate now has the same view and tools:
  - search that highlights matches, with regex and match case, and Enter / Shift+Enter to jump between matches;
  - Error / Warn / Info / Debug chips with counts;
  - source and time-range filters;
  - a per-minute bar chart (errors in red) that shows one minute when clicked;
  - a details panel for a line (JSON is pretty-printed);
  - Live / Pause, Wrap, Copy and Download.
- **How many lines to load:** Last 1,000 / 2,000 / 5,000 / 8,000 / 10,000, remembered per place. Only the visible lines are drawn, so 10,000 lines scroll smoothly.
- Each log says how long it is kept, for example "DockGate keeps the newest 10,000 entries" or "The server keeps these logs".
- The viewer is used in:
  - Observe > Logs: Container, All containers, Host logs;
  - Observe > Events, Audit log and Notifications sent;
  - Server Console > Logs;
  - the container page > Logs;
  - Builds > Logs, with build steps as sources;
  - the Setup run log;
  - Fail2ban > Ban history;
  - Services > Recent log;
  - the Edge agent job log.
- **Fail2ban > Ban history** shows fail2ban's own log, with the jail as source and a "Bans only" button.
- **Services > Recent log** reads the service's journal at the chosen length, and only when the section is opened.

### Changed
- **Notification log moved to Observe > Notifications sent.** Old `#/settings?tab=log` links open it. Settings > Notifications has a "See what was sent" button.
- **Host logs** have one implementation: Observe > Logs > Host logs is the same view as Server Console > Logs.
- Limits raised to 10,000:
  - host logs, from 2,000 lines and a 200,000-character cut (now cut by lines, so a long line never hides the newest ones);
  - container logs (live tail);
  - the audit log (kept and listed, from 1,000);
  - the notification log (from 500);
  - Edge agent log queries (from 1,000; an installed agent returns at most 1,000 until it is updated).
- **Settings > Log timestamps** now shows or hides the time column. Time filters work either way.

### Fixed
- **Pages in Resources, Deploy, Observe and Tools were cleaned up right after opening when they loaded instantly.** For example, Events lost its live stream at once. The section wrapper no longer bumps the navigation id that Router had just set.
- **Events:** when Docker sent several events in one chunk (a replayed time range), all of them were dropped. Each line is now read separately.
- **All containers without the Edge agent** read every running container (not only 8) with Docker's real timestamps. Before, it made up times counting back from now, and split the log text into single characters.

---

## [2.20.1] - 2026-11-09

### Changed
- **Dashboard > Host Metrics** follows Monitoring > Live. Its trend starts empty and keeps a rolling 15 minutes of live samples. Before, it mixed up to 120 stored one-minute samples with 5-second live ones on one time axis.
- **Monitoring -> server table:** the small CPU and memory graphs say what they show ("last 40 min").

---

## [2.20.0] - 2026-11-09

### Changed
- **Monitoring: Live and Last 48 hours** replace the 1h / 6h / 24h / 7d buttons, on the Monitoring page and in Server Console > Monitoring. Those buttons looked like they worked, but without the Edge agent every one showed the same last 300 stored samples: about 5 hours on a server, about 75 minutes on this machine.
  - **Live** (the default) refreshes every few seconds and shows a rolling 15-minute window. It comes from the Edge agent when one runs, otherwise from DockGate reading the server. Nothing is stored.
  - **Last 48 hours** comes from DockGate's own database: one sample a minute per server, drawn as 5-minute averages, with a thin line for the peak inside each 5 minutes. It works the same with or without the agent and survives reboots. While less than 48 hours is stored, the page says since when.
- **Stored history is kept by time (48 hours), not by row count (2000).** It used to be about 33 hours for a server and about 8 hours for this machine.
- This machine is now sampled once a minute instead of every 15 seconds; Live reads it directly.
- **Servers are sampled every minute even when every server-health alert is off.** Before, no history was collected in that case.
- Opening a server's live view no longer adds a stored sample every few seconds.

### Fixed
- **Server Console > Monitoring > Alerts** showed a nonsense date for an unreachable server (for example "no answer since 11/22/58827"). A time in milliseconds was read as seconds.
- **The Monitoring page's container graph** could not read the Edge agent's format. Without the agent, the container graph now also fills while the page is open.

---

## [2.19.0] - 2026-11-09

### Added
- **Fail2ban > Configuration: apply everything at once.** Changes are drafts until you apply them:
  - **Edit all** opens every card for editing; one card still has its own Edit.
  - Changed rows turn amber and show the old value ("was ~~24h~~"); each card header counts its changes. A new allowlist IP shows as an amber chip; a removed one is struck through and can be kept again.
  - A bar at the bottom collects every pending change: **N fail2ban changes not applied yet, Discard, Review & apply all**. Review lists the changes and shows the change to both files. One job then writes, tests (`fail2ban-client -t`) and reloads once, and puts both files back if anything fails. Current bans are kept.
  - **Save this card** applies only that card; the other cards stay pending.
  - A value that cannot work (for example `maxretry = 0`) turns the field red with the allowed range, marks the card "fix the red field", and disables applying until it is fixed.
  - Pending changes survive leaving the tab or the page and coming back, until applied or discarded. They are stored as "what you changed", so a value changed elsewhere meanwhile is not reverted. Closing the browser tab with pending changes asks first.

---

## [2.18.1] - 2026-11-09

### Changed
- **Fail2ban > Banned IPs** is a collapsible card, like the rest of the tab. The header shows how many IPs are banned and holds **Ban an IP**. The card opens by default when something is banned, and the open/closed choice is remembered in the browser. The list shows 25 IPs per page, and the search (IP or jail) covers every banned IP, not just the visible page. Unban and Unban & allow work on every page.
- **Ban history** also shows 25 events per page, newest first.
- New `UI.pager` (shared pager: "26-50 of 340, ‹ Prev, Page 2 of 14, Next ›").
- A fail2ban warning still pointed to the old Jails table; it now points to Configuration > Settings.

---

## [2.18.0] - 2026-11-09

### Changed
- **Fail2ban > Configuration** replaces the Jails table, the Allowlist table, "View files" and the "Advanced: edit jail.local" box. The Advanced box showed an empty editor when `jail.local` did not exist, which is the usual case: DockGate keeps its settings in `jail.d/dockgate.conf`. The new section has two tabs:
  - **Settings:** cards in a fixed order (Allowlist > SSH jail > Repeat offenders > History & log > Other options). Each card has a one-line summary, for example "3 failures within 1d, bans 1d -> 4d -> 8d -> 16d -> 30d, aggressive mode, port 22". Opened, every setting shows DockGate's value, **what fail2ban really runs** (in red when different) and **which file sets it** (DockGate, `jail.local`, a distro file or the default). Each card edits in place with a live "what one IP gets" preview, and Save shows the lines that change before it applies.
  - **Files:** every fail2ban file under `jail.d` and `fail2ban.d`, plus `jail.local` and `fail2ban.local`, each with what it is. It has an editor with line numbers. DockGate's files and yours can be edited; files shipped with fail2ban are read-only. Save shows the change, then backup -> `fail2ban-client -t` -> reload, and the file is put back if the test fails.
- **Other options:** fail2ban options DockGate has no field for (`bantime.rndtime`, `usedns`, `ignorecommand` ...) are kept exactly as written. Add or remove them in the Other options card, or by hand in Files. Until now, saving the form rewrote DockGate's file and dropped them. **Move to DockGate** carries such options over instead of removing them.
- DockGate's own file accepts `[DEFAULT]`, `[sshd]` and `[recidive]` only. Other jails belong in `jail.local`, and the editor says so. Its values are checked like the form's. `logtarget` must stay `/var/log/fail2ban.log`, because recidive reads that file.

Checked against a real fail2ban 1.0.2:
- the file list and roles;
- refused saves: a foreign section, an invalid value, a distro file, a path outside `/etc/fail2ban`;
- a broken `jail.local`: rejected by `fail2ban-client -t` and put back;
- Move to DockGate carrying `bantime.rndtime` over;
- a hand edit of DockGate's file read back into the form;
- a later form save keeping the hand-written options.

---

## [2.17.0] - 2026-11-09

### Added
- **Fail2ban > Move to DockGate.** When `jail.local` (or `jail.d/*.local`, a later `jail.d/*.conf`, `fail2ban.local`) overrides what DockGate manages, one button moves those settings into DockGate's files:
  - values DockGate manages are carried over: sshd failures, window, ban, increment, mode; recidive; allowlist IPs; history kept;
  - a recidive that could never trigger is corrected (for example 5 bans within 1d -> 3 within 30d), with the reason;
  - DockGate's own address is added to the allowlist;
  - lines DockGate writes itself (port, backend, logpath, filter, banaction) are removed with a note;
  - other jails and other `[DEFAULT]` options stay as they are.
  The dialog shows every list and every file before -> after. One job backs up each file (`*.dockgate-backup`), rewrites it, tests with `fail2ban-client -t`, reloads, and puts everything back if the test or the reload fails. Current bans are kept.
- **Fail2ban: longer recidive bans for repeat offenders** (recidive > Edit, off by default): factor and longest ban, with the resulting sequence (for example 7d -> 28d -> 56d -> 90d). DockGate's file now always writes recidive's `bantime.increment`, so a `bantime.*` line under `[DEFAULT]` elsewhere cannot change recidive.
- **Setup puts DockGate's own address in the fail2ban allowlist**, so fail2ban never bans the connection that manages the server.

### Fixed
- **Fail2ban checks use the values fail2ban runs with**, not only DockGate's file. "recidive can never trigger" is now also found when the values come from `jail.local`.
- **Allowlist not in effect**: a `[DEFAULT] ignoreip` in `jail.local` replaces DockGate's allowlist, so IPs added in DockGate could still be banned. This is now reported with the file that causes it.
- **DockGate's address missing from the allowlist** is reported, with an **Add DockGate's IP** button.
- **`fail2ban.local` overriding History kept or the log target** (recidive needs `/var/log/fail2ban.log`) is reported.

Checked against a real fail2ban 1.0.2 with the jail.local sent in chat. Before: 4 problems, each with its cause. After Move to DockGate: no problems, the allowlist in effect, recidive 3 bans / 30d, and recidive banned an IP after three sshd bans. The rest of jail.local was left in place and the backup matches the original.

---

## [2.16.1] - 2026-11-09

### Fixed
- **Fail2ban: "recidive is not reading /var/log/fail2ban.log" now names the real cause.** The warning always said "Save the settings to fix it", but Save cannot help when another file wins. DockGate now reads which files set `[sshd]` / `[recidive]` options and says which of three cases it is:
  - a file read after DockGate's (`jail.local`, `jail.d/*.local`, or a later `jail.d/*.conf`) sets `backend` or `logpath`. The warning names the file and the line, and offers **Edit jail.local** instead of Fix now;
  - DockGate's file does not set `backend = auto` and `logpath = /var/log/fail2ban.log` yet. Fix now writes them, tests and reloads;
  - DockGate's file is right but fail2ban was not reloaded. Fix now reloads it.
  On Ubuntu and Debian, `jail.d/defaults-debian.conf` sets `backend = systemd` for every jail, so a recidive jail without its own `backend` line reads the journal. fail2ban never writes its ban lines there.
- **Fail2ban: recidive on in DockGate's settings but not running** is reported, with the file that switches it off or breaks it, or the reload it needs.
- **Fail2ban: running values that differ from DockGate's file** (maxretry, findtime, bantime of sshd and recidive) are reported with the file that sets them. Until now the Jails table could show DockGate's values while fail2ban ran others.
- The "jail.local also sets options" note names every file that does.

Checked against a real fail2ban 1.0.2 (the Ubuntu 24.04 version): the overriding `jail.local`, the missing lines, the missing reload and the jail that cannot start each give the matching message. After Fix now, recidive reads `/var/log/fail2ban.log` and banned an IP after three sshd bans.

---

## [2.16.0] - 2026-11-09

### Changed
- **Server Console > Setup**: the components table says what each run does. A new **This run** column shows *Will install*, *Will retry*, *Will run*, *Skip, installed* or *Not selected*, and the line under the presets names the components that will run. The ticks stay clickable with a preset chosen: changing one turns the preset into your own list (Custom). Text in the table wraps instead of being cut off.
- **Setup rows open** to show what the component does to the server: the packages it installs, the files it writes, the values it sets (for example `MaxAuthTries 3` for SSH hardening) and the page where it is changed later.
- **Fail2ban > Jails > Edit** shows the file Save will write: **What changes** (the changed lines against the file on the server, updated as you type), **Full file** (with the jail's lines marked) and **On the server now**. The preview is built by the same code that writes the file. Saving still tests the configuration and puts the previous files back if the test fails.
- **Fail2ban > View files**: a read-only view of DockGate's `jail.d/dockgate.conf` and `fail2ban.d/dockgate.conf` as they are on the server.

---

## [2.15.2] - 2026-11-09

### Changed
- **Dashboard**: the server cards show 🔒 next to a server that has an access password, the same as the header picker and Servers.

---

## [2.15.1] - 2026-11-08

### Removed
- **DockGate backup** (Settings > System > Backup, nightly copies, restore) from 2.14.0 is taken out until a better design is chosen: it copied only some files of the data folder (database, master key, SSH keys and, optionally, compose folders without `.git`), so a restore could miss Git deploy keys, `.git` folders or stack metadata. Copies already written to `data/backups/` are left in place; nothing else in the data folder is changed.
- Volume backups (Resources > Volumes and the volume backup task in Tools > Schedules) are not affected.

---

## [2.15.0] - 2026-11-08

### Schedules
- **Tools > Schedules**: tasks DockGate runs by itself on a chosen server - **prune** (build cache, unused images, stopped containers, unused networks; never volumes), **volume backup** (tar.gz into a folder on that server, default `/var/backups/dockgate`, newest N kept) and **Git sync** (DockGate-managed Git stacks are redeployed only when the branch has a new commit, checked with `git ls-remote`).
- Every day, every week or every hour, in the timezone from Settings > General (correct across daylight-saving changes). Each row shows the last result and the next run; an On switch saves at once; **Run now**; Edit and Delete in ⋯.
- New alert rule **Scheduled task failed** (on by default).

### Files on the local machine
- Tools > Files now works on **Local** for folders you share with DockGate under `/host` (for example `- /srv:/host/srv` under the DockGate service's volumes; `FILES_ROOT` changes the root). Every path is resolved with realpath and must stay inside, so `..` and symlinks cannot lead out; the shared folders themselves cannot be deleted. With nothing shared, the page shows how to share a folder. DockGate never opens the whole machine because it runs as root in its container.

### Logs, Events, Dashboard
- **Logs**: a time range next to Tail - last 15 min, 1 hour, 24 hours, 7 days, or from-to. With an end time the logs are shown without following.
- **Events**: keep 100 / 500 / 2000 on the page and **Export CSV** (respects the type filter).
- **Dashboard** shows the host metrics block for the local machine too (it was remote-only).

---

## [2.14.0] - 2026-11-08

### DockGate backup
- **Settings > System > Backup**: download everything DockGate knows (servers and logins, SSH keys, registry logins, notification channels and rules, IP lists, firewall descriptions, audit log, settings and, optionally, the compose folders it manages) as one file encrypted with your password (AES-256-GCM, key from scrypt).
- **Nightly copies** around 03:00 in the data folder; the newest 7 are kept and can be downloaded (encrypted) or restored.
- **Restore** (danger zone): the file is checked first (password, contents), then staged and applied when DockGate starts, before the database opens. The current data is moved to `backups/pre-restore-...` so it can be put back by hand. DockGate restarts by itself when Docker restarts it; otherwise restart the container to finish.

### Newer images
- Each container's tag is compared with its registry (by digest, HEAD requests - Docker Hub does not count them) once a day and with **Check for updates** on Resources > Containers. Containers with a newer image show it and get **Update...**: pull and recreate with the same settings, or only that service in a stack. Stored registry logins are used for private images.
- New opt-in rule **Newer image available** (off by default), announced once per new digest.

### Deploy history
- Every deploy of a stack (folder, Git, sync, Up, Rebuild, editor, image update) keeps the compose files and `.env` it used; the last 20 per stack and server. **Deploy history...** in a stack's ⋯ menu shows them, **Changes** compares a deploy with the one before, **Redeploy this...** puts its files back and runs `up -d` (volumes untouched). If that fails, the files in use before are put back.

### Webhook channel
- A third channel next to email and Telegram: one URL, body shaped for **Slack, Discord, Microsoft Teams, ntfy** or **JSON** (`event, server, title, text, time`). The URL is stored encrypted; every alert of every enabled rule goes there too; Send test and the notification log include it.

---

## [2.13.0] - 2026-11-08

### Server health alerts
- **Server not reachable** after a server has not answered for 3 minutes (once per outage), and **Server is reachable again** with how long it was down.
- **Disk almost full** (any disk above 85%), **Memory high** (above 90% for 5 min) and **CPU high** (above 90% for 10 min, off by default).
- DockGate checks every server once a minute over its existing SSH login (the local machine directly). Remote samples are stored, so Monitoring history keeps filling while nobody has the page open.
- **Per-server limits**: Server Console > Monitoring > Alerts - keep the shared limit, set this server's own, or turn the rule off here.
- Telegram and email messages say what happened, since when, and what the server looked like last; times follow the timezone in Settings.

### Notification rules
- Rules are split into **Server** and **Docker**; a switch saves at once, limits and the quiet period are edited in a dialog (the "Save Rules" button is gone).
- "Disk usage exceeds threshold" is now **Docker uses a lot of disk space**: it always measured Docker's own disk use in GB, not how full the disk is. Its limit (was a fixed 50 GB) can be changed and is passed to the edge agent.

### Search
- **Ctrl/Cmd+K** (or the search box in the header, an icon on phones) opens one search window for containers, images, volumes, networks and stacks on the server in use, every server, every page and common actions (Run container, Deploy stack, Pull image, Prune, Add server, quick terminal).

### Fixed
- **Default shell** now preselects the shell in Tools > Terminal and the quick terminal.
- **Container list** (Table / Cards) now sets how Resources > Containers opens.
- **Log timestamps** now also applies to Observe > Logs.
- Settings load before the first page draws, so these apply right after a refresh too.
- Removed six setting keys nothing used (log tail lines, auto-scroll, wrap lines, terminal font size, date format, confirm destructive); the API now rejects them.

---

## [2.12.1] - 2026-11-08

### Fixed
- **Open** in Servers (and every other way into a server console: Dashboard cards, Monitoring, links) now makes that server the active one, so the server picker in the header always names the server on screen. A server with an access password asks for it first; cancelling keeps the console closed. Before, the console opened while the header still showed the previous server, and a server's access password could be skipped by opening its console.
- Switching servers in the header while a console is open now opens the new server's console on the same tab (or the Servers list for the local machine). Before, the page stayed on the old server.

---

## [2.12.0] - 2026-11-08

The rest of DockGate now follows the same layout as the server pages: a breadcrumb in the top bar, one header per page with its main action, standard tables with a ⋯ menu for rare and destructive actions, and settings that save as you change them. No function was removed; old links still work.

### Navigation
- **Activity is split**: **Observe** (Logs, Events, Audit log) and **Tools** (Terminal, Files).
- **Moved**: Cleanup -> **Resources > Prune**, Registries -> **Deploy > Registries**, Edge agent -> **Servers > Edge agent** (Notifications links to it).
- The top bar shows where you are (`Resources / Containers`). Section pages are picked in the sidebar only, so the second tab bar on the page is gone.
- Old links and bookmarks (`#/activity?tab=logs`, `#/infra?tab=registries`, `#/containers`, `#/cleanup` ...) open the new place.

### Docker pages
- **Containers**: filter chips with counts (adds **Unhealthy**), bulk start / stop / restart / remove, Logs or Start on the row and the rest in ⋯ (details, terminal, restart, stop, remove).
- **Images**: **Used by** column (container names), In use / Unused / Dangling chips, **Remove unused** with the space it frees.
- **Volumes** and **Networks**: **Used by** columns, an Unused filter for volumes, Docker's own networks marked.
- **Builds**: History, Cache, Builders as one switch in the header instead of a second tab bar.
- **Prune**: one table - what each kind of unused data is, what exactly would be removed and how much space it frees; pick rows and prune them together. Volumes are never pre-selected. Full system prune is in a danger zone.
- **Compose stacks**: source (git, folder, adopted, external) and state per stack; **Deploy stack** asks where the stack comes from (compose file, Git, folder, existing on the server, template) and opens that flow. Up / Restart / Sync on the row, everything else in ⋯.
- **App templates**: the whole card opens the details (ports, environment, volumes) with Deploy there; the most common categories as chips.
- **Logs**: one switch for Container, All containers, Host logs, Log Doctor.
- **Events**: filter by type (containers, images, networks, volumes); errors shown above the table.
- **Audit log**: click a row for its details; **Clear** moved into ⋯ and still asks to confirm.
- Registries, Terminal and Files use the same header.

### Settings and Monitoring
- **Settings > General**: each option saves when you change it and confirms with a toast; the page-wide **Save Settings** button is gone. "Auto-Start Service" is now **Start with Docker**, with what it does.
- **Settings > Security**: change the password in a dialog; **Sign out everywhere** in a danger zone.
- **Monitoring** starts with **every server** in one table (state, CPU and memory sparklines, disk), then the live metrics of the server in use. `GET /api/servers/overview?history=N` returns the samples for it and now includes this machine.
- **Dashboard** shows a card per server (state, CPU, memory, disk, setup) when there is more than one.

---

## [2.11.0] - 2026-11-07

Every server page now follows the layout cloud panels use (Hetzner, DigitalOcean, GCP, AWS, Cockpit): a header with one line and the main action, standard tables with row actions, settings rows with their own Edit, and one dialog style. All earlier functions are kept.

### Firewall
- **Inbound and Outbound rule tables** (Hetzner / GCP): Description, Sources/Destinations, Protocol, Port, Action, each rule edited on its own. Sources show as **Any IPv4 / Any IPv6**, IP lists and addresses; one rule is all its UFW entries (v4 and v6) together.
- **Outbound rules** (UFW): allow or deny traffic leaving the server, optionally also for Docker containers (needs Docker port isolation). Outbound route rules are marked so they are never mistaken for container port rules.
- **Port ranges** (`8000-8100`), **any port**, **TCP / UDP / any**, and a **description** per rule (stored by DockGate).
- **Default policies** shown as the last row of each table (as in Azure NSGs) and changeable; blocking incoming traffic is refused unless a rule keeps SSH reachable for DockGate.
- Rule changes run only the difference; changes touching the SSH port run as a lifeline job with rollback. Entries that do not fit the table (app profiles, interface or source-port rules, firewalld services) are listed under **Advanced** with the reason and can be deleted there.
- IP lists shown as a table (like AWS prefix lists).

### Servers
- **Servers list** like DigitalOcean / Hetzner: name, in use, address, login (root / password flagged), setup state, CPU, RAM, disk.
- **Add server** is a 4-step wizard: connection -> login -> **verify** (shows the server's host key fingerprint to compare) -> details. The confirmed host key is pinned when the server is added.
- **Server Console > Settings**: name, description, connection, login (tested before saving), connection test, Docker access, host key (re-trust), access password, alerts, and a **Danger zone** to remove the server. Replaces the old Edit-server modal.
- **Server Console > Monitoring**: CPU, memory, disk and network graphs with a time range, the live view (processes, disks, open ports) and the alerts that apply to this server (mute per server).

### Server Console
- **Overview**: setup and Docker summary, then **Security recommendations** sorted by importance, each linking to the fix.
- **Setup**: a components table (installed / missing / failed with the error / not available, last run), presets, a run plan before anything starts, step-by-step progress, and **run history** with each run's log.
- **Access & SSH**: one settings row per option (root login, password login, port, attempts, login time, dead/idle timeouts, X11, host key), each with its own dialog.
- **Users & keys**: users table plus an **SSH keys** table across all users (download keys DockGate generated, remove with confirmation, add a key for any user).
- **Fail2ban**: Banned IPs, Allowlist and Jails tables (each jail edited in its own dialog with the ban-length preview); history folded away.
- **Services**: one table (state, start at boot, start/stop/restart) - select a service for its settings, config file and log.
- **Logs**: level filter (warnings / errors) and search.

### Other
- **SSH keys** page: table with the Git projects each key is used by; deleting names them.
- **Edge agent**: fleet table.

### Fixed
- The servers list never sent `notifications_enabled`, so muted servers showed as unmuted and the edit dialog always showed alerts on.
- Removed an unused copy of the old server management code from the Settings page.
- Kept from the old screens after a line-by-line check: Start for services whose state cannot be read (no systemd), the 30-second refresh of Docker counts on the Overview, and the agent status pill in "Install on servers..." (it would have stopped that dialog from opening).
- The sidebar lists the new console tabs (Monitoring, Users & keys, Settings).
- **Phones and narrow windows**: the sidebar was always open (260 px) and left about 70 px for the page. Below 900 px it is now a drawer opened with ☰ that closes after navigating, on Esc or when the page behind it is tapped; the header is compact.
- **Errors explained**: 14 places showed only "Error, connect ENOENT /var/run/docker.sock". They now say what happened in plain words (Docker not reachable, login refused, server not answering, host key changed), why, and offer the next step (Retry, Switch server, Open Setup, Open server Settings), with the technical message under Details.
- **Release notes** in Settings > Software Update showed `**bold**` markers literally; bold, code, italics and links are now rendered (escaped first).
- The Files page pointed to "Settings > Servers", which no longer exists; it now points to Servers.
- "Servers" no longer appears three times on the Servers page; the header says "Monitoring" instead of a title that wrapped onto two lines.

### Not tested on a live server
- Outbound rules, default-policy changes and the new rule editing were checked with route tests and `ufw --dry-run` against UFW 0.36 only.

---

## [2.10.0] - 2026-11-07

### Added
- **Who can reach each port.** The Firewall tab's port table now shows the sources of every port in one row: *Anyone (internet)*, IP lists, single addresses and ranges, IPv4 and IPv6 together, with an *IPv4 + IPv6 / IPv4 only / IPv6 only* label. UFW's separate "(v6)" rules are merged into that one row.
- **Edit sources.** *Edit* (or *Allow...*) opens one dialog: choose *Anyone* or *Only these sources*, paste many addresses at once (one per line, spaces or commas; IPv4 and IPv6 mixed), add lists with one click. Before anything runs it shows the exact change: rules added, removed, unchanged, and the commands. Only the difference is applied: new sources are added first, removed ones deleted after, so a source that stays is never interrupted. Addresses are normalised (`10.0.0.5/24` -> `10.0.0.0/24`, compact IPv6).
- **Add port rule** for a port nothing listens on yet.
- **IP lists:** Cloudflare (15 IPv4 + 7 IPv6), GitHub webhooks and UptimeRobot as official lists, plus your own named lists (*Office*, *VPN*...). Official lists are fetched only when you press *Check for updates*; the difference is shown and saved only after you confirm. Ports that still hold the older version show *an older version is applied here* with an *update* link. Pasting exactly a list's ranges offers to use the list instead.
- **DockGate's IP** as a source (the address the server sees DockGate connect from).
- UFW rules carry a comment naming their list (`dockgate:cloudflare`, `dockgate:manual`).
- Works with firewalld too: one rich rule per source, a plain port for *Anyone*.

### Safety
- The SSH port can be restricted only if DockGate's own IP (or a range containing it) stays allowed. The change runs as a lifeline job: rules backed up, rollback armed, a new SSH login tested, restored automatically on failure.
- When UFW has IPv6 switched off (`IPV6=no`), IPv6 sources are refused with an explanation instead of half-applying a list.
- Ports opened by a range, an app profile or a firewalld service are not edited as sources; the dialog explains which rule to delete first.

### Changed
- The full rule list moved under *All UFW rules (n)* (collapsed when long). Specific IPv6 rules can be deleted there individually.

### Not tested on a live server
- Fetching the official lists could not be tried from the development environment (outbound access blocked); it is covered by tests with a stubbed download. The UptimeRobot address list URL is the one UptimeRobot documents; if it moves, *Check for updates* shows the error and nothing changes.

---

## [2.9.0] - 2026-11-07

### Added
- **Firewall tab works with firewalld** (RHEL family). The listening-ports table, *Open to internet*, *Allow one IP...*, *Close*, *Add rule* (allow/deny, from any or one IP/range) and *Delete* now manage firewalld's default zone: plain ports, services (resolved to their ports) and rich rules. Changes are written permanently and applied with `firewall-cmd --reload`. The rule that keeps SSH reachable cannot be deleted. Container ports published by Docker skip firewalld and are shown as such; Docker port isolation stays UFW-only.
- **Auto updates on RHEL family:** a form for dnf-automatic - on/off (timer + `apply_updates`), all updates or security only, reboot when needed. The previous config is backed up and restored if a step fails.
- **Docker port isolation covers IPv6.** When UFW manages IPv6 (`/etc/ufw/after6.rules` exists), the same DOCKER-USER rules are written for ip6tables; both files are backed up and restored together by the automatic rollback.

### Fixed
- **Services on hosts without systemd** (some containers, WSL, sysvinit) showed every service as *inactive*. The state now comes from a process check (sshd, chronyd, dockerd, fail2ban, UFW/firewalld status); start/stop/restart use `service`; boot enable/disable is shown as not available; a service with no way to check shows *state unknown*. Saving a config no longer rolls back just because the state cannot be checked.
- A port opened by a range (`9000:9010/tcp`) is now shown as open; *Close* on such a port explains which rule to delete instead of silently doing nothing.
- **SSH keys follow `DATA_DIR`.** They were always stored under `<app>/data/ssh-keys` even when `DATA_DIR` pointed elsewhere. Keys stored there by older versions are still found.

### Changed
- Compose routes split into `compose.js`, `compose-shared.js` and `compose-files.js`; the Firewall tab moved to `firewall-panel.js`. No behaviour change.
- New route integration tests (firewall UFW + firewalld, confirm gates, auto updates, compose Files API). 144 tests.

### Not tested on a live server
- firewalld changes, IPv6 isolation and the dnf-automatic form were tested with unit/route tests and command checks only (the config edits were run against sample files); please try them on a test server first.

---

## [2.8.0] - 2026-11-07

### Security
- **Dependencies:** all 10 known vulnerabilities fixed (`npm audit`: 0) - express 4.22.3, body-parser, qs, socket.io / engine.io / ws, proxy-addr, and **nodemailer 10.3.1** (major upgrade; the mail API DockGate uses is unchanged).
- **Client IP can no longer be spoofed.** `trust proxy` was on for every hop, so any client could send `X-Forwarded-For` to dodge the login rate limit and fake the audit IP (the WebSocket audit read the header unconditionally too). Now nobody is trusted by default; set `TRUST_PROXY` (e.g. `loopback`) when DockGate sits behind a reverse proxy. HTTP and WebSocket use the same rule.
- **First-run setup is protected.** Until an admin password exists, setting it from outside the local network needs a one-time setup token that DockGate prints in its log (`docker logs ...`). From the same machine or a private network nothing changes. `DG_SETUP_TOKEN` sets your own token and makes it always required.
- **Sessions can be revoked.** Changing the password signs out every other browser/device (this one stays logged in). New **Settings > Security > Sign out everywhere** ends all sessions.
- **Node.js 22 LTS** in the image and CI (Node 18 no longer receives security fixes). `engines` now `>=20` (nodemailer 10 needs it).

### Upgrade notes
- Behind a reverse proxy, add `TRUST_PROXY=loopback` (proxy on the same host) or the proxy's address - otherwise audit entries show the proxy's IP and all clients share one login rate-limit bucket.

---

## [2.7.0] - 2026-11-07

### Added
- **Overview > Security status** shows fail2ban: not installed, installed but stopped, settings that cannot work, or running with the number of banned IPs - with a link to the place that fixes it.
- **Services > Time sync:** choose chrony's NTP sources (pool or server; host names and IPs validated) or go back to the distro's own. The distro's lines are kept (commented) and restored exactly; the change is validated with `chronyd -p` and restored if chrony fails to restart.
- **Firewall > Turn the firewall on/off.** Switching UFW on allows the SSH port(s) - and 80/443 if kept - first, arms a server-side rollback, tests a new SSH login, and switches UFW off again by itself on failure. Refused on firewalld servers.
- **Deploy user offer:** adding a server that DockGate reaches as root or with a password offers the deploy-user wizard straight away.
- **Setup > Deploy user name** can be chosen (default `deploy`).

### Changed
- Every risky action (reboot, lock/unlock user, open/close port, delete rule, reload/switch off the firewall, ban, unban + whitelist, Docker settings, NTP defaults, raw config save, stopping a service) now uses the same confirm dialog: what changes, what protects you, how to undo.

### Fixed
- In Server Console, confirm dialogs named the header's active server (often "Local") instead of the server being changed. They now name the console's server.

---

## [2.6.0] - 2026-11-07

### Added
- **Fail2ban tab** (Server Console): banned IPs with ban and expiry times, unban, unban + whitelist, manual ban; whitelist (`ignoreip`) with a one-click "DockGate's IP"; settings form (failures, counting window, first ban, longer bans for repeat offenders, growth factor, longest ban, history kept, detection mode, recidive) with a live preview of the ban lengths fail2ban really uses (`bantime × 2^n × factor`, capped); ban history from `/var/log/fail2ban.log`; `jail.local` as an advanced editor.
- **Fail2ban problem detection:** a recidive jail that can never trigger (its window shorter than the time N sshd bans take), recidive reading the journal instead of fail2ban's log file, the sshd jail watching another port than SSH, a ban memory shorter than a week (`dbpurgeage`), DockGate's own IP being banned, `jail.local` overriding DockGate's values. Problems that settings can fix have a *Fix now* button.
- **Services sub-pages:** Docker (log size limit, files kept, live-restore; engine details and disk usage), Time sync (sync state, offset, NTP sources), Auto updates (on/off, automatic reboot and its time, pending updates, next/last run). Each with service state and actions, a guarded raw-config editor and the recent log.
- **Firewall:** UFW service state and *Reload rules*; after every firewall change DockGate compares fail2ban's bans and the running containers before and after, and warns if a change dropped either.
- **Access & SSH:** login grace time, a real **idle session timeout** (`ChannelTimeout` / `UnusedConnectionTimeout`, OpenSSH 9.2+), sshd service state, and the drop-in as an advanced editor.

### Changed
- Settings written by DockGate for fail2ban: the admin's values are kept as defaults (3 failures in 1 day -> 24 h ban, ×2 growth up to 30 days); **recidive now works** (reads `/var/log/fail2ban.log`, 3 bans in 30 days -> blocked on all ports for 1 week); ban history kept 30 days (`dbpurgeage`, in `fail2ban.d/dockgate.conf`); the sshd jail always targets the port SSH really listens on. Setup > Fail2ban writes the same configuration.
- Fail2ban changes **reload** instead of restart, so current bans are kept.
- An SSH port change now also moves fail2ban's sshd jail to the new port.
- All SSH settings live in **one** file, `/etc/ssh/sshd_config.d/10-dockgate-access.conf`. The old `99-dockgate.conf` (Setup > SSH hardening) is merged into it and removed; Setup now adds only values that are not set yet.
- UFW, SSH hardening and fail2ban moved out of Services into their own tabs (no more two places editing the same thing).

### Fixed
- Access & SSH "Idle timeout" was really `ClientAliveInterval`, which drops dead connections but never logs out an idle session. It is now labelled *Dead connection timeout*; the real idle limit is a separate field.
- Generated ed25519 keys: ssh2's generator occasionally (~1 in 200) emits a truncated public key that can never log in. DockGate now verifies each generated pair and rejects truncated public keys anywhere.
- Fail2ban refused to start when recidive was enabled and its log file did not exist - the file is now created first.

### Removed
- `public/js/service-manager.js` (replaced by the Access & SSH, Firewall, Fail2ban and Services pages).

---

## [2.5.1] - 2026-11-07

### Added
- **Automatic GitHub Releases:** when a push to `main` changes the version in `package.json`, the publish workflow now also creates the matching GitHub Release (`v<version>` tag on that commit), with that version's CHANGELOG section as the notes and the Docker image tag. Nothing happens if the release already exists.
- **Manual release workflow** (*Actions > Create GitHub Release (manual) > Run workflow*): creates the release for an older version from its CHANGELOG section at a chosen commit - for versions published before the automatic step existed.

---

## [2.5.0] - 2026-11-07

### Added
- **Deploy user** (Server Console > Overview -> *Create deploy user*, and the *Deploy user* item in Setup): creates a non-root user with passwordless sudo (`/etc/sudoers.d/90-dockgate-<user>`, checked with `visudo`) and Docker group membership, generates an ed25519 key pair (optionally also installs your own public key), proves the key login works with a **new** SSH connection, and only then switches DockGate's connection to that user. Password login is not touched here.
- **Access & SSH** tab: root SSH login (allowed / key only / blocked), password login, SSH port and hardening (MaxAuthTries, idle timeout, X11), written to DockGate's own `/etc/ssh/sshd_config.d/10-dockgate-access.conf` (loaded before cloud/distro drop-ins, so its values win). Each change runs as a **lifeline job**: `sshd -t` -> automatic 120 s rollback armed on the server (systemd-run, or a detached loop without systemd) -> reload -> a NEW SSH login is tested -> keep, or restore immediately. A port change opens the new port in UFW / firewalld (and SELinux) first and closes the old one only after the test. Restricting root or password login is refused until DockGate connects as a non-root user with a key.
- **Users** tab: list human accounts with sudo / docker / keys / password-login / locked state; add, lock / unlock (account expiry, blocks key logins too), delete (optionally with home), change sudo and docker membership, add / remove SSH keys (paste or generate) and download a DockGate-generated private key after re-entering the admin password. Server-side guards: DockGate's own user and key cannot be locked, deleted or removed; the last sudo user keeps sudo; the last key cannot be removed while password login is off.
- **Firewall** tab: every listening port with where it is reachable from (public / one IP / internal only / this server only / bypasses UFW); **Docker port isolation** (DOCKER-USER rules in `/etc/ufw/after.rules`) so published container ports stop bypassing UFW, asking which ports stay public (80/443 pre-selected); open a port to everyone or one IP, close it, add / delete UFW rules (with their IPv6 twin). The SSH port can never be closed or denied here.
- **Security status** card on the Server Console Overview (deploy user, password login, root login, firewall, Docker ports, host key) with links to the fix, plus a **Reboot required** notice and a Reboot button.
- **SSH host key pinning** (trust on first use) for every connection to a managed server - panel, pooled SFTP, terminal, Docker client, event monitor, all forked workers, and the Docker CLI (`known_hosts` + `StrictHostKeyChecking=yes`). A different key is refused with a clear message; *Re-trust* in Access & SSH after a rebuild. Changing a server's host clears its pin.
- **Docker log limits** provisioning item: json-file logs capped at 10 MB × 3 and `live-restore` (skipped in swarm mode), merged into an existing `daemon.json` (backup kept).
- Provisioning **Cancel** (stops before the next item) and **reboot-required** detection.

### Fixed
- **Security:** `GET /api/meta/settings` returned the session signing secret and the admin password hash + salt to the browser. They are now never returned.
- Provisioning on a root login without `sudo` installed (minimal Debian images) failed every step - commands now drop `sudo` as root and use `sudo -n` otherwise, with a clear pre-flight error when passwordless sudo is missing.
- Provisioning on a fresh cloud VPS failed on the dpkg lock held by cloud-init / unattended-upgrades - the run now waits for cloud-init and apt waits up to 5 minutes for the lock.
- `apt-get upgrade` could stop at the "keep or replace this config file?" prompt - locally modified files are kept (`--force-confdef --force-confold`).
- Two provisioning runs on the same server could start in parallel - a second run is refused (409).
- RHEL / firewalld only opened the `ssh` service (port 22) before enabling the firewall - a server on another SSH port was locked out. The current SSH port is opened first.
- Fail2ban overwrote `/etc/fail2ban/jail.local`; it now writes `/etc/fail2ban/jail.d/dockgate.conf` and counts as installed only when the service is active.
- Fail2ban on RHEL (EPEL via the upstream RPM when `epel-release` is unavailable) and Docker on Amazon Linux (distro package + compose plugin).
- Swap: sized to RAM (2 GB under 2 GB RAM, otherwise RAM up to 4 GB), refuses when the disk lacks room, and removes a leftover `/swapfile` first.
- Services tab commands on a root login without `sudo` installed.
- `package-lock.json` root package version was stale (2.3.1).

---

## [2.4.5] - 2026-08-28

### Added
- **Global Quick Terminal (Floating & Minimizable Modal)**:
  - Added a global Terminal launcher button (`>_ Terminal [Ctrl+\`]`) directly in the header navigation bar.
  - Global hotkeys: press `Ctrl+\`` (or `Alt+T`) anywhere in the application to toggle the Quick Terminal without leaving your active workflow.
  - **Side-by-Side Split View (Dual Terminals)**:
    - Added `[ ◫ Split ]` button in the terminal titlebar to open a second independent terminal pane side-by-side.
    - Run any combination concurrently: Container 1 on Left + Container 2 on Right, or Container + Host SSH shell, or dual Host shells.
    - Slot-aware backend streaming (`terminal:*` and `hostterm:*` channels) prevents stream collisions across split panes.
  - **Window Controls (Minimize / Maximize / Restore / Close)**:
    - **Minimize (`_`)**: Collapses the terminal into a sleek, floating status pill at the bottom-right of the screen.
    - **Cross-Page Session Continuity**: Terminal sessions remain connected and active in the background even when navigating between different sections (Dashboard, Containers, Compose, Files, Settings, etc.).
    - **Restore / Maximize (`□` / `⤢`)**: Click the floating pill or use the header button to restore or maximize the window to full size.
  - **Dual Mode Support**:
    - 🐳 **Container Exec**: Live dropdown of running containers with instant shell execution (`/bin/sh`, `/bin/bash`, `/bin/zsh`), buffer clearing, and reconnect.
    - 💻 **System (Host) Shell**: Direct interactive SSH shell into the active server (local container or remote host).

---

## [2.4.3] - 2026-08-28

### Added
- **Bulk Delete Compose Projects**: Added the ability to select multiple compose projects using checkboxes in the UI and delete them all at once. The bulk delete modal safely confirms the action by requiring the user to type `DELETE` and displays live progress for each project being removed.

---

## [2.4.2] - 2026-08-28

### Changed
- **Pull All UI Enhancement**: "Pull All" now displays a detailed summary modal for each project, showing the number of changed files and up to 50 commits, identical to the single-project git pull output.

### Fixed
- **SSH Key Path Quoting**: Fixed an issue where `git pull` from the terminal would fail if the absolute path to the deploy key contained spaces. The path is now strictly quoted in `.git/config` (`core.sshCommand`), and Windows backslashes are converted to forward slashes to ensure Git parses it safely on all environments.

---

## [2.4.0] - 2026-08-28

### Fixed - Persistent SSH Key Config for Git Pull (v2.4.0)
- **Root Cause**: Git repos cloned via SSH deploy key had no permanent link between the repo and the key. DockGate used a temporary `GIT_SSH_COMMAND` env var that was discarded after each operation, so subsequent `git pull` (both from UI and from server terminal) failed with `Permission denied (publickey)`.
- **SSH Key Persistence (`ssh-keys.js`)**:
  - Added `persistDeployKey(id)` - writes the deploy key to a permanent file (`data/git-deploy-keys/dg_key_<id>`) on local servers, so it survives across operations.
- **Remote Server Key Binding (`remote-compose.js`)**:
  - Added `persistGitSshConfig(server, repoRoot, keyId)` - uploads the key to `~/.dockgate/keys/` on the remote server and writes `core.sshCommand` into the repo's `.git/config` with the resolved absolute key path.
- **Automatic Config on Clone & Pull (`compose.js`)**:
  - After every `git clone` (both local and remote deploy), the SSH config is now automatically persisted into the repo.
  - Before every `git pull` and `gitRedeploy`, the SSH config is refreshed/ensured.
  - **Result**: `git pull` now works reliably from DockGate UI, AND from a manual terminal session on the server - no extra setup needed.

---

## [2.3.3] - 2026-08-28

### Changed - Native Git Pull Behavior (v2.3.3)
- **Git Operations (`server/routes/compose.js`)**:
  - The standard **"Pull"** action (without force) now uses a traditional, native `git pull` command under the hood, instead of forcing `git fetch` and `git merge --ff-only` with explicit origin branches.
  - This respects the repository's existing upstream branch tracking configuration ("onsuzda yaddasinda qalib") natively on the server.
  - If a standard pull fails due to conflicts, it safely stops and prompts the user to resolve them or use **"Force Pull"** (which retains the `git fetch` + `git reset --hard` behavior to discard local changes).

---

## [2.3.2] - 2026-08-27

### Fixed - Agent Metrics-Only UI Install Logic (v2.3.2)
- **Frontend UI (`public/js/edge-agent-panel.js`)**:
  - Fixed a UI bug where the Agent deployment table and "Install on servers" button were hidden if no SMTP or Telegram channel was configured.
  - The UI now always renders the agent management table, allowing users to successfully deploy the agent in **metrics-only mode** (for telemetry and log aggregation) without requiring notification channels.
  - Added a clear UI warning badge (`⚠ No notification channel configured...`) when operating in this mode.

---

## [2.3.1] - 2026-08-27

### Changed - Global rename to DockGate Agent (v2.3.1)
- **Agent Rebranding (`agent/`)**:
  - Renamed the edge component from `notifier-agent` to **`dockgate-agent`** to better reflect its expanded capabilities (metrics collection, log aggregation, observability).
  - The agent deployment now runs under the image `dockgate/agent:1.0.0` and container name `dockgate-agent`.
- **UI & Settings Updates (`public/js/edge-agent-panel.js`)**:
  - Renamed the UI panel and all visual labels from "Edge Notifier" to **"Edge Agent (observability)"**.
  - The Agent deployment section in Settings is now **always visible**, making it intuitive to deploy the agent in metrics-only mode even before setting up notification channels.

---

## [2.3.0] - 2026-08-27

### Fixed & Enhanced - Monitoring Metrics Accuracy & Agent Metrics-Only Install (v2.3.0)
- **Fixed DB Column Name Mismatch in Monitoring (`server/routes/monitoring.js`)**:
  - Corrected `host_metrics` column mappings: `created_at` -> `ts`, `cpu_pct` -> `cpu`, `net_rx_bytes_sec` -> `net_rx`, `net_tx_bytes_sec` -> `net_tx`. Previously all CPU and Network values read as `undefined` and displayed as 0%.
- **Fixed Hardcoded Zero Container Resource Metrics (`server/routes/monitoring.js`)**:
  - `GET /api/monitoring/:serverId/summary` now fetches real container stats via `dockerService.getContainerStats()` using `Promise.all` instead of returning hardcoded `cpuPercent: 0, memUsageBytes: 0, memPercent: 0`.
  - Container Resource Matrix table and Container CPU Distribution chart now display accurate live data.
- **Added Live Container Stats to `/metrics` Endpoint**:
  - Both `db-fallback` and `live-fallback` sources now collect and return per-container CPU/Memory data in the `containers` and `latestContainers` response fields, populating the Container CPU Distribution chart.
- **Fixed Network I/O Missing from Stat Cards**:
  - Added `netRxBytesSec` and `netTxBytesSec` to `host.latest` in all fallback responses so Network I/O stat cards display real bandwidth values.
- **Added Background Local Host Metrics Sampler (`server/index.js`)**:
  - New 15-second background interval collects local daemon CPU, Memory, Disk, Network, and Load metrics, persisting them to `host_metrics` table. The local server now has full historical time-series charts instead of single-point live polling.
- **Enabled DB-Fallback for Local Server**:
  - Removed the `serverId !== 'local'` guard so the local daemon also benefits from stored historical metrics in the monitoring dashboard.
- **Agent Install Without Notification Channels (`server/agent/deployer.js`)**:
  - Removed the hard `envHasChannel` requirement that blocked agent installation when no Telegram or SMTP channel was configured. The agent now installs in **metrics-only mode** with a warning log, and notification channels can be added later via reconfigure.

---

## [2.2.9] - 2026-08-25

### Fixed & Enhanced - Standalone In-Place Git Pull Across All Modals & Deploy-Free Repo Staging (v2.2.9)
- **Standalone In-Place Git Pull in Project Details Modal (`public/js/pages/compose.js`)**:
  - Eliminated legacy ephemeral staging calls from the Project Details Modal (`#cd-pull`, `#cd-redeploy`, `#xg-pull`, `#xg-redeploy`).
  - Pulling from the modal now routes directly to `POST /api/compose/:project/git-pull`, updating repository files directly on the server filesystem while leaving running containers completely untouched.
  - Displays newly pulled commit logs and changed files with a clean message confirming containers are unaffected, giving DevOps/Admins full autonomy over how and when to deploy.
- **Deploy-Free Git Repository Cloning & Staging (`server/routes/compose.js`, `public/js/pages/compose.js`)**:
  - `📦 Clone only (Stage)` now allows cloning and registering Git repositories on the server even before any `docker-compose.yml` file exists.
  - Initializes basic stack registration so developers can pull repository code, edit files with DockGate's Web Editor, open interactive Web Terminals, and deploy when ready.
- **Direct 1-Click Sync/Redeploy Integration**:
  - Synchronized redeploy action in details modal directly to the live streaming deployment pipeline (`POST /api/compose/:project/git-sync`).

---

## [2.2.8] - 2026-08-25

### Fixed & Enhanced - Unified Git Context Engine, Files-Only Git Pull, Subdirectory & SSH Auth Resolution (v2.2.8)
- **Unified Git Context Engine & Root Directory Resolver (`server/routes/compose.js`)**:
  - **Decoupled Repo Root from Stack Directory**: Resolved path mismatch issues in monorepos and subdirectories (e.g. `services/api/` or `deploy/docker-compose.yml`). Git commands (`fetch`, `pull`, `reset`, `diff`) now always operate in the true Git root (`repoRoot`), while Docker Compose commands target the specific stack directory.
  - **Unlocked Adopted Git Projects**: Eliminated the exclusionary check that blocked on-server adopted folders (`source: 'adopt'`) from performing Git operations. Adopted Git projects now enjoy full 1-click Git Pull, Git Sync, commit logs, and update badges.
  - **Offline & Staged Project Discovery**: Global Git Pull and Global Git Sync now discover all registered Git projects (both running containers and stopped/staged stacks in `COMPOSE_DIR`).
- **Strictly Isolated "Files-Only" Git Pull (`server/routes/compose.js`, `public/js/pages/compose.js`)**:
  - `POST /api/compose/:project/git-pull` and `POST /api/compose/git-pull-all` strictly pull source code updates and calculate diffs without restarting or recreating containers.
  - UI modal displays the list of newly pulled commits, changed files, and offers an optional `⚡ Deploy now` button to rebuild when ready.
- **SSH Key Store Integration & Auth Fallbacks (`server/routes/compose.js`, `server/remote-compose.js`)**:
  - Properly propagates DockGate's encrypted SSH Key Store (`keyId`) and `GIT_SSH_COMMAND` throughout all Git fetch/merge/reset operations across local daemon and remote SSH hosts.
- **Custom Path Git Modal Flexibility (`public/js/pages/compose.js`)**:
  - Added a toggleable **"Deploy containers after pull"** checkbox in the custom server path Git modal, allowing users to choose between pure files-only pull or pull + automatic `docker compose up -d --build`.

---

## [2.2.7] - 2026-08-25

### Added & Enhanced - Global Git Pull & Sync Hub, Header Actions, Directory In-Place Deploy & Auto-Detection (v2.2.7)
- **Top Header Global Git Pull / Sync Menu (`public/js/pages/compose.js`)**:
  - **Prominent Header Action**: Positioned right next to the `+ Deploy ▾` button, a unified **`⤓ Git Pull / Sync ▾`** dropdown provides one-stop access to all Git operations across the server with an active Git project counter.
  - **`⚡ Sync & Deploy All Git Projects`**: Single-click bulk redeploy that iterates all Git-connected projects across their respective directories on the server, fetches newest code, and runs `docker compose up -d --build --force-recreate` with live streaming deploy console.
  - **`⤓ Pull All (Files only)`**: Fast-forwards all Git repositories on the server to their latest commits without touching containers, and displays a comprehensive multi-repo results matrix with a 1-click `⚡ Deploy All Now` button.
  - **`📋 Manage & View All Git Repos...`**: Centralized Git repository hub modal listing all Git projects, branches, and exact host directory paths with individual and batch Pull/Sync/Force controls.
  - **`📁 Pull & Deploy Specific Server Path...`**: Point directly to any directory on the host or remote server; DockGate auto-detects the Git repository in that folder, pulls the latest commits in-place, and executes `docker compose up -d --build`.
- **Direct 1-Click Git Actions in Compose Table (`public/js/pages/compose.js`)**:
  - **Dynamic Git Visibility**: If a Compose project is connected to Git (DockGate-managed or external checkout), Git actions and branch indicators are prominently displayed in the main table. If not connected to Git, all Git affordances remain cleanly hidden.
  - **`⤓ Pull`**: Pulls the latest commits directly from Git without restarting containers; presents a modal diff with pulled commit log and changed files, plus a 1-click `⚡ Deploy now` button.
  - **`⚡ Sync`**: 1-click instantaneous Git pull + `docker compose up -d --build --force-recreate` execution with real-time streaming deploy console.
  - **`⚠️ Force Pull & Rebuild`**: Discards uncommitted or diverged local server changes (`git reset --hard origin/<branch>`) and performs a clean build & restart.
  - **Interactive `UPDATE ↻` Badge**: Renders an actionable badge next to project names when newer remote commits are detected via `git ls-remote`, enabling 1-click sync directly from the project row.
- **Unified Backend Git Engine & In-Place Deployments (`server/routes/compose.js`)**:
  - Added `POST /api/compose/git-pull-all`, `POST /api/compose/git-sync-all`, and `POST /api/compose/git-pull-path` supporting both local host and remote SSH targets.
  - Fixed an issue in local deployment engine where containers were created without `--build --force-recreate`, ensuring all newly pulled source code and Dockerfile changes are immediately rebuilt into running containers.
  - Added smart sync prompts in `Deploy from Git` modal when deploying an already registered project name instead of failing with a 409 error.

---

## [2.2.5] - 2026-08-25

### Fixed & Revamped - High-Performance 4-in-1 Logs Explorer, Zero-Lag Streaming & Linux Host Discovery (v2.2.5)
- **High-Performance 4-in-1 Logs & Diagnostics Explorer (`public/js/pages/logs.js`)**:
  - **Zero Browser Freezing & Low RAM Usage**: Eliminated DOM reflow thrashing and memory spikes by replacing periodic 5s whole-DOM replacements with a strict **circular DOM ring buffer (`maxLines: 1000`)** and **`requestAnimationFrame` micro-batching (60 FPS smoothness)**.
  - **🐳 Real-Time Container WebSocket Streaming**: Restored continuous Socket.IO streaming (`logs:subscribe`) with live container picker, Connect/Disconnect toggle, Pause/Resume, Tail lines selector (100, 200, 500, 1000, 2000), Timestamps toggle, Auto-scroll, Search filtering, and **`.log` Export Download**.
  - **🐧 Linux Host & System Logs Explorer**: Discovers and live-streams real host logs (`journalctl`, `kernel/dmesg`, `auth.log`, `syslog`, `/var/log/*`, and systemd service units) on both **Local Daemon** and **Remote SSH Servers** with auto-refresh and customizable line counts.
  - **🩺 Log Doctor & Autonomous Diagnostics**: Comprehensive Health Score (0-100) card with automatic detection of Kernel OOM kills, Nginx 502/504 Bad Gateways, SSH brute-force attacks, and port collisions with 1-click action buttons.
  - **🌐 Cross-Container Search**: Instant multi-container error/warn aggregator and search across all container buffers simultaneously.
- **Native Local Execution for Host Logs (`server/host-logs.js`, `server/routes/servers.js`, `server/routes/monitoring.js`)**:
  - `hostLogs.runWorkerCmd()` now directly executes local diagnostic commands via `child_process.exec` when `serverId === 'local'`, enabling full systemd discovery and journald reading without SSH overhead.
  - Added direct fallback for Linux host log sources (`system`, `auth`, `kernel`, `nginx`) in `/api/monitoring/:serverId/logs`.
- **Tests**:
  - Added unit test in `test/unit/host-logs.test.js` validating local daemon host log reading. All 64 unit tests pass cleanly in ~800ms.

---

## [2.2.4] - 2026-08-25

### Test Update - Live In-App Update Verification (v2.2.4)
- **Live Update Pipeline & Badge Verification**:
  - Verification of the new Software Update Center live version detection, GitHub raw cache-busting (`?_t=timestamp`), and sidebar update badges.
  - Validates that the orange `v2.2.4 UPDATE` badge renders on the main Settings menu item and `● NEW` renders in the Software Update tab.
  - Validates 1-click update deployment, zero-downtime auto-reconnect heartbeat, and post-update celebration toast (`🎉 DockGate updated to v2.2.4!`).

---

## [2.2.3] - 2026-08-25

### Fixed & Enhanced - Out-of-the-Box Observability, Log Doctor Harvester & Sidebar Update Badges (v2.2.3)
- **Sidebar Software Update Badges & Navigation Fix (`public/js/app.js`, `public/js/pages/settings.js`)**:
  - Fixed an issue where update notification badges were missing from the DOM when `Settings` was restructured into a collapsible `nav-parent` section.
  - Added parent `badge-settings` (`v2.2.3 UPDATE`) indicator on the sidebar main item as well as `● NEW` indicator on the `Software Update` sub-tab.
  - Fixed an `item is not defined` reference error in `initMacSidebar` that prevented the app shell from initializing.
  - Automatically updates and displays live update badges without requiring the user to navigate to the Settings page first.
- **Instant Out-of-the-Box Observability & Monitoring (`server/routes/monitoring.js`, `server/host-stats.js`, `public/js/pages/monitoring.js`)**:
  - Implemented direct Host & Docker fallbacks for `GET /api/monitoring/:serverId/metrics` and `GET /api/monitoring/:serverId/summary`.
  - Even when the separate edge agent is not installed on `local` or remote hosts, the **Monitoring** page immediately displays live CPU, RAM, Disk, and Network RX/TX graphs alongside the active container matrix.
  - Added `hostStats.collectLocalStats()` for local direct snapshot gathering without SSH overhead.
  - Added smooth client-side time-series buffer accumulation so canvas graphs render live curves in polling fallback mode.
- **Centralized Log Explorer & Log Doctor Harvester (`server/routes/monitoring.js`, `public/js/pages/logs.js`)**:
  - Added direct multi-container log aggregation fallback for `GET /api/monitoring/:serverId/logs` when agent is absent.
  - Slices, multiplexes, and chronologically sorts recent logs across all running Docker containers and Linux OS logs in under 50ms.
  - Fixed property mapping (`c.name`, `c.id`, `c.shortId`) in Docker service queries to prevent `TypeError: undefined replace`.
- **Edge Notifier & Observability Agent Hardening (`notifier-agent/src/health.js`, `notifier-agent/src/storage.js`)**:
  - Added `source` multi-layer filtering (`container`, `nginx`, `system`, `auth`, `kernel`) directly into `storage.getLogs()` and `/logs` query server.
  - Enhanced `queryAgent()` to support lightning-fast internal `docker exec` queries for local agents without requiring exposed host ports.
  - Verified ring buffers, downsampling buckets (10s, 1m, 15m), and FIFO caps to maintain strict memory efficiency (~25-35 MB RAM).
- **Tests**:
  - All 63 unit tests pass cleanly in ~600ms across diagnostics, metrics downsampling, and agent log storage.

---

## [2.2.2] - 2026-08-25

### Test Update - Software Update Verification (v2.2.2)
- **Live Update Pipeline Verification**:
  - Verification of the new **Software Update Center**, live GitHub raw fetch with cache busting (`?_t=timestamp`), and automatic post-update reload notifications.
  - Validated that release notes, version comparison (`v2.2.1 -> v2.2.2`), and 1-click update buttons render smoothly.

---

## [2.2.1] - 2026-08-25

### Added & Fixed - Autonomous Log Doctor Diagnostics & Revamped Software Update Center (v2.2.1)
- **Log Doctor Autonomous Diagnostic Engine (`server/diagnostics/log-doctor.js`)**:
  - Automatically analyzes multi-layer server and container logs, outputs an overall **Server Health Score (0-100)**, and flags critical issues.
  - **Kernel OOM Killer:** Detects Linux kernel memory terminations and suggests adjusting container memory limits.
  - **Nginx 502/504 Bad Gateway:** Detects upstream connection refusals (`111: Connection refused`) and offers 1-click backend restart.
  - **Port Collisions & Storage Exhaustion:** Flags `EADDRINUSE` conflicts and `No space left on device` with direct 1-click Docker prune.
  - **SSH Brute-Force Detection:** Tracks repeated attacker IPs from `auth.log` and suggests firewall & SSH hardening.
- **3-Layer Full-Stack Log Harvester (`notifier-agent/src/host-log-harvester.js`)**:
  - Live delta-harvesting across Linux Host OS (`syslog`, `auth.log`, `dmesg`), Web Proxies (`/var/log/nginx/error.log`, `caddy`), and Docker container logs.
- **Revamped Software Update Center (`public/js/pages/settings.js`)**:
  - **Bypassed GitHub Raw CDN 5-minute Cache:** Added dynamic timestamp cache-busters (`?_t=Date.now()`) to ensure instant live version detection.
  - **Live In-App Release Notes Dashboard:** Displays the latest changelog and what's new directly in the UI for both new updates and current version.
  - **Force Re-Pull Support:** Added `⚡ Re-pull Latest Image` button to re-deploy the latest container anytime even if version tags match.
  - **Zero-Downtime Heartbeat Auto-Reconnect:** Automatically detects container recreation via `/api/auth/status` and refreshes the browser with a celebratory toast (`🎉 DockGate updated to v2.2.1!`).
- **Tests**:
  - Added comprehensive diagnostic unit tests in `test/unit/log-doctor.test.js`. All 63 unit tests passing.

---

## [2.2.0] - 2026-08-25

### Added - Unified Observability Engine: Native Metrics & Centralized Log Explorer (v2.2.0)
- **All-in-One Observability Agent (~40 MB RAM)**:
  - Replaced the need for heavy external stacks (Prometheus + Grafana + Loki / ELK consuming 1.5-4 GB RAM) with a native, single-container Edge Observability Engine.
  - **Metrics Engine**: Samples host (CPU%, RAM, Disk I/O, Network RX/TX, Load) and per-container metrics every 10 seconds.
  - **Auto-Downsampling Ring Buffer**: Capped at <50 MB disk/RAM (10s raw samples for 1h, 1-minute averages for 24h, 15-minute averages for 7d).
  - **Centralized Log Explorer (Loki-Style)**: Unified multi-container log aggregator with live multiplexing, log level classification (`🔴 Error`, `🟡 Warn`, `🟢 Info`), keyword filtering, and automatic error spike anomaly alerts (>30 errors/min).
  - **Grafana-Style Native Monitoring Dashboard**: Interactive Canvas/SVG time-series charts with smooth bezier curves, hover tooltips, live refresh toggles (5s/10s/30s), and per-container resource breakdown table.
- **REST Endpoints (`/api/monitoring/*`)**:
  - `GET /api/monitoring/servers` - Server fleet agent status and health.
  - `GET /api/monitoring/:serverId/metrics?range=1h|6h|24h|7d` - Downsampled time-series datasets.
  - `GET /api/monitoring/:serverId/logs?container=&level=&search=&limit=` - Centralized log querying.
  - `GET /api/monitoring/:serverId/summary` - Real-time host & container resource matrix.
- **Tests**:
  - Added unit test suites for metrics storage/downsampling (`test/unit/agent-metrics.test.js`) and log classification/search (`test/unit/agent-logs.test.js`). All 58 unit tests passing.

---

## [2.1.49] - 2026-08-24

### Fixed - Servers: Destructure `notifications_enabled` in POST /api/servers
- **Remote Server Registration Fix**:
  - Resolved `ReferenceError: notifications_enabled is not defined` when registering a new remote SSH server.
  - Properly destructure `notifications_enabled` from `req.body` in `server/routes/servers.js` so server creation succeeds without 500 errors.

---

## [2.1.48] - 2026-08-24

### Enhanced - Notifications: Edge Notifier Agent Auto-Sync on Host Mute
- **Edge Notifier Power Synchronization**:
  - Toggling a server's notification mute in **Settings ▸ Notifications** now automatically synchronizes any on-host **`notifier-agent`** container (`dockgate-notifier`).
  - When a host is muted, its Edge Notifier agent is automatically stopped; when unmuted, it is automatically resumed.
  - Ensures 100% silencing of outbound alerts across both central and distributed notification engines.

---

## [2.1.47] - 2026-08-24

### Added - Notifications: Host-Level Notification Muting (Local Daemon & Remote Servers)
- **Per-Host Notification Muting (`EventMonitor.isNotificationEnabled`)**:
  - You can now mute or unmute alert notifications individually for any remote SSH server and for the Local Daemon.
  - Muting a host suppresses all its outgoing incident alerts (container die, restart, OOM, disk threshold, unhealthy) via Email/Telegram, while all containers, deployments, builds, and monitoring continue running completely normally.
- **Settings ▸ Notifications UI ("Monitored Hosts & Server Muting")**:
  - Added a dedicated section in **Settings ▸ Notifications** with live toggles for the Local Daemon and every registered remote host.
- **Servers Page Integration**:
  - Servers table displays a `🔕 Muted` status badge when a server's notifications are disabled.
  - Server Add and Edit modals now include a `🔔 Send alert notifications for this server` checkbox.
- **Unit Tests**:
  - Added test suite in `test/unit/host-notifications.test.js` validating muting behavior for local and remote monitors.

---

## [2.1.46] - 2026-08-24

### Added - Compose: Server-Native Git Deploy & Multi-Server Redeploy Routing (100% SFTP-Free)
- **Native Remote Git Operations (`remoteCompose.runGitOnRemote`)**:
  - `POST /compose/deploy-git-prepare` now executes `git clone`, `git fetch`, `git reset`, `git diff`, and `git rev-parse` directly on the target remote server instead of cloning to master and slowly uploading via SFTP.
  - Remote compose files are scanned directly on the target host using `remoteScanComposeFiles`.
  - Deployment completes in ~1-2 seconds utilizing the remote server's high-speed network.
- **Secure Remote Deploy Key Provisioning (`remoteCompose.ensureRemoteKey` & `removeRemoteKey`)**:
  - Automatically provisions decrypted SSH deploy keys to `$HOME/.dockgate/keys/dg_key_<keyId>` with strict `0600` permissions on demand.
  - Keys remain securely centralized in Dockgate's encrypted database (AES-256-GCM) and are removed from target servers when deleted from **Servers > SSH Keys**.
- **Multi-Server Project Routing (`serverId` tracking)**:
  - Both `.dockgate-git.json` and `.dockgate-deploy.json` now record the project's target `serverId`.
  - `gitRedeployJob` and `webhook/:project` automatically route redeploys and Git pulls to the project's specific host without relying on the browser's active UI header session.
- **Custom Remote Folder Support**:
  - Custom target folders selected in the UI are preserved across redeploys, webhook triggers, and Git diff comparisons.
- **UI Enhancements - Dedicated "Clone only" vs "Clone & Deploy"**:
  - Added **`📦 Clone only (Stage)`** action: clones the repository and registers the project without starting containers (ideal for configuring `.env` or manual inspection).
  - Added **`🚀 Clone & Deploy...`** action: clones and immediately brings up the containers via `docker compose up -d`.

### Security & Reliability
- Added `secrets.decryptStrict()` to fail fast on corrupted or mismatched master key secrets instead of passing unauthenticated ciphertexts.
- Added comprehensive unit tests in `test/unit/remote-compose.test.js` and updated `test/unit/auth.test.js` (51 unit tests passing).

---

## [2.1.45] - 2026-08-05

### Added - Containers: read-only **Topology** view (visualize the running stack)
- New third view on the **Containers** page (next to Table/Card): a **📐 Topology** button that draws a **read-only graph of the running containers** - so you can see how a stack is wired without opening a single compose file. Nodes are grouped by **Compose project**; each card shows the service/name, image, live state dot, and its custom networks.
- **Edges are derived, not guessed at deploy-time.** Connections come from the Compose `depends_on` label (directed, data-flow arrows); when a stack has none, it falls back to linking app -> datastore containers that share a custom network. Containers with a **published host port** are flagged **public** (green `🌐 :port` marker + left accent). Columns read left -> right as **edge, app, data**.
- **Nothing new is fetched or changed.** It reuses the container list the page already loads (`GET /api/containers`, which carries ports/networks/labels/compose metadata) - no backend change, no container is touched. Clicking any node opens that container's existing **detail** page. Theme-aware (light/dark) via the design tokens.

---

## [2.1.44] - 2026-07-31

### Added - Compose: "Adopt from server" - register existing on-server compose folders in place (multi-select)
- New **Adopt from server (existing folder)** entry in Compose ▸ **+ Deploy** (shown when a remote SSH server is active). Browse the server's filesystem, **Scan** a folder, and DockGate finds every existing `docker-compose` file under it (name-agnostic, subfolders included). **Multi-select** the ones you want and add them all as managed projects at once.
- **In place, not copied.** Each adopted stack is registered with a pointer at its OWN folder (`source: 'adopt'`); `docker compose` runs there over SSH, so bind-mounts and relative `.env` resolve exactly as a manual `docker compose up` in that folder would - no upload, no duplicate data, no drift from a git checkout. Reuses the same scan/pick picker, SSH connection pool, and live deploy-log as folder/git deploy.
- Two finish actions: **Add (track only)** - the default - registers without touching containers (ideal when the folder is already running), and **Add & Deploy** runs `up -d`. The scan reuses a project already running in a folder as its exact `-p` name (so Up/Down hit the same containers) and auto-suffixes name collisions. Adopted projects then support Up/Down/Rebuild/Edit-YAML/Files like any other, and external networks a stack declares are offered for pre-creation.

### Security
- **Adopted folders are never deleted.** Because an adopted pointer targets the user's OWN folder, Delete is forced to keep the files (`down` + untrack only), and the "Update from folder" clean-replace path refuses adopted projects - closing every code path that could `rm -rf` a user-owned folder. All browsed paths and compose-file paths are `isSafeHostPath`-validated and shell-quoted; the folder scan is one bounded remote command (depth/count-limited, `timeout`).

---

## [2.1.43] - 2026-07-30

### Fixed - Dashboard: Host Metrics no longer fully re-renders (skeleton flash) on the 30s refresh
- The dashboard auto-refreshes every 30s by rebuilding its whole `innerHTML`, which **destroyed and re-mounted** the embedded Host Metrics section every time - so the live section flashed back to skeletons / "connecting...", rebuilt its trend chart, and lost scroll position every 30s, even though it already updates itself in place every 5s.
- The Host Metrics node is now **mounted once and preserved across refreshes**: the dashboard reattaches the still-polling node instead of tearing it down, and only mounts a fresh monitor when there is none yet or the **active server changed**. The 5s in-place metric updates continue uninterrupted; no more full re-render.

---

## [2.1.42] - 2026-07-30

### Docs - README: document the File Manager Explorer and fix the alert-rule count
- The README described the file feature only as an "SFTP file manager" and never mentioned the **Explorer** built across v2.1.31-2.1.41. The Files entry now documents the opt-in **⇆ Explorer** mode: two-pane FileZilla-style transfer between your computer and the server (any Windows/macOS/Linux browser), whole-folder upload, parallel transfers (7 concurrent), pre-upload conflict detection (Overwrite/Keep-both/Skip), a live transfer panel (`active, done, failed, cancelled / total`) with Retry-failed, and cancel of in-flight uploads/downloads.
- Fixed the **"Alert rules (9)"** miscount - eight rule types are listed (`container_die` surfaces as Stopped/Crashed/OOM), so the heading now reads **(8)**.

---

## [2.1.41] - 2026-07-04

### Added - File Manager Explorer: FileZilla-style transfer summary + Retry failed
- The Transfers panel header now shows a **live breakdown** - `N active, ✓ done, -> browser handed, ✗ N failed, ✕ cancelled / total` - instead of a single "in progress / finished" line.
- A **↻ Retry failed** button appears whenever a transfer failed; it re-runs the failed uploads/downloads with bounded concurrency (re-ensuring remote directories first). Each transfer now remembers its operation (`op`) so it can be replayed without re-picking the files.

---

## [2.1.40] - 2026-07-04

### Changed - SSH connection pooling (the FileZilla model): connect once, reuse for many operations
- The File Manager opened a **fresh SSH connection for every operation** - each list/mkdir/upload/download paid a full TCP + key-exchange + auth handshake, then closed it. Now a per-server **connection pool** (`server/ssh-pool.js`) keeps a bounded set of warm connections and reuses them, exactly how FileZilla / WinSCP / OpenSSH work.
- Pool: up to `POOL_MAX` (8) live connections per server, keyed by server id + auth material; SSH keepalive (15 s) detects dead links; idle connections evicted after 60 s; a borrow that finds a dead connection reconnects; metadata ops retry once on a transport error; streaming upload/download **release** the connection on a clean end and **destroy** it on error/abort (a half-streamed channel is never returned to the pool).
- `withSftp` keeps its signature so every metadata caller is unchanged; `uploadFrom`/`downloadTo` borrow pooled leases; `archiveDirTo` keeps its own exec connection. Pooled connections are **invalidated on server edit/delete** (changed credentials take effect; a removed server keeps no live session) and **drained on shutdown** (no zombie sessions).
- Verified against a throwaway sshd: 10 sequential ops ran over **one** reused connection (~4 ms/op), and the server accepted only **8** connections for ~21 operations (vs 21 without pooling).

---

## [2.1.39] - 2026-07-04

### Changed - Explorer uploads now run in parallel (7 concurrent), not one file at a time
- The upload loop was strictly sequential (upload one file, wait, next), so a folder of many files was slow. It now runs a **bounded pool of 7 concurrent workers** pulling from the queue - roughly proportional wall-clock savings for many files.
- Supporting changes: Cancel / close now aborts **all** in-flight upload XHRs (a Set, not a single slot); `ensureRemoteDir` caches the `mkdir` as a **promise per directory**, so concurrent workers dedupe it and parent-before-child ordering holds (safe on top of the v2.1.38 idempotent mkdir).
- Concurrency is one tunable constant (`UPLOAD_CONCURRENCY = 7`). Note: without SSH connection pooling each worker opens its own connection, so keep it clear of a typical sshd's `MaxStartups` (~10); lower it if a server refuses connections under load. A connection pool (reuse one connection for many ops) is the larger, separate follow-up.

---

## [2.1.38] - 2026-07-04

### Fixed - Folder upload no longer 500-spams mkdir for directories that already exist
- Re-uploading a folder printed dozens of `POST /api/files/mkdir 500` errors: the upload blindly created every ancestor directory, and `sftp.mkdir` on an existing directory fails (SFTP v3 returns a generic `FAILURE`, indistinguishable by code), so each existing directory became a 500. The frontend swallowed them so the upload still worked, but the console filled with red errors.
- `mkdir` is now **idempotent for the upload path**, matching how FileZilla / OpenSSH / WinSCP / lftp / ssh2-sftp-client all work: when the folder-upload flow passes `ensure: true`, a failed `mkdir` is confirmed with `stat()` - an existing **directory** is treated as success (HTTP 200), an existing **file** of the same name returns a clear **409**, and a genuine failure returns the real error. The manual **+ Folder** button stays strict (creating an already-existing folder still errors), and the audit log no longer records a mkdir for a directory that already existed.

---

## [2.1.37] - 2026-07-04

### Changed - Explorer "Checking..." (pre-upload conflict check) now runs in parallel
- The conflict check walked the destination directories **serially**, and the backend opens a **fresh SSH connection per `/api/files` request**, so each listing paid a full SSH handshake and they stacked up - "Checking..." could take several seconds. Listings are now cached as promises and the per-directory walks run in **parallel** (`Promise.all`): a shared ancestor is fetched once and independent directories list concurrently. Combined with v2.1.36 (only existing directories are listed), the check is typically **one round-trip** for a new folder.
- Note: the underlying per-request SSH handshake (no connection pooling) still makes general remote browsing slower than needed - a backend SSH connection pool is the larger, separate win.

---

## [2.1.36] - 2026-07-04

### Fixed - Explorer upload conflict check no longer spams 500s for a new folder
- Uploading a brand-new folder made the pre-upload conflict check `GET /api/files` for every destination sub-directory - none of which exist yet - so each returned a 500 (`listDir` throws on a missing path), flooding the console and adding latency, even though a new folder can't have conflicts.
- `detectConflicts` now lists **only directories that actually exist**: it walks top-down from the current remote folder and descends into a sub-directory only when the parent listing already contains it. A new folder is never listed (zero 500s, faster), while a merge into an existing tree still detects real conflicts. The folders themselves are still created on upload via `mkdir`.

---

## [2.1.35] - 2026-07-04

### Fixed - Explorer transfer hardening (static code-review findings)
- **Ghost upload / double-submit eliminated.** The upload pre-flight (conflict check + prompt) now takes a synchronous `preparing` lock (counts as "active", disables the button) and bails after each `await` if the modal was closed - so closing mid-prompt no longer resumes a hidden upload against a detached overlay, and a second click can't fork a parallel pipeline over a shared XHR.
- **"Keep both" no longer overwrites a batch sibling.** The rename reservation now also reserves every job's own basename in its destination, so a generated `name-1.ext` can't silently collide with an unchanged sibling (was data loss).
- **Child dialogs tear down with the Explorer.** The z-1300 conflict / close-confirm dialogs are removed - and a pending conflict prompt is resolved as "cancel" - on close, instead of being orphaned on screen.
- **Downloads track all in-flight controllers** (a Set), so Cancel/close aborts every one; per-row and batch downloads no longer clobber a single slot.
- **`beforeunload` now arms for a per-row download too** (gated on any active transfer, not just the batch flags).
- **The Explorer tears down on route navigation** (via a returned cleanup) instead of leaking a fixed overlay + document listeners onto the next page.
- Repeated Esc no longer **stacks** close-confirm dialogs; browser-handed downloads are **counted/worded honestly** ("N handed to browser"); a finished batch download now **clears the remote selection**.

---

## [2.1.34] - 2026-07-04

### Fixed - Explorer close-confirmation dialog was hidden behind the overlay
- The "abort transfer & close?" confirm added in v2.1.32 used the app's `showConfirm` modal (z-index 1000), which sits **below** the Explorer overlay (z-index 1200) - so it was invisible and the user got stuck when closing mid-transfer. Replaced it with a dedicated confirm at z-index 1300 (matching the upload-conflict dialog).

---

## [2.1.33] - 2026-07-04

### Added - File Manager Explorer: upload conflict prompt (Overwrite / Keep both / Skip)
- Uploading a file whose name already exists on the remote no longer **silently overwrites** it. Before the upload the Explorer lists each destination directory and, if any names collide, asks: **Overwrite** (replace), **Keep both** (upload as an auto-suffixed `name-1.ext`), **Skip** (keep the existing ones, upload the rest), or **Cancel** the whole upload. Applies across the batch, including files nested in sub-folders. Frontend-only - reuses the existing listing + upload endpoints.

---

## [2.1.32] - 2026-07-04

### Fixed - File Manager Explorer: transfer safety & completion accuracy
- **Accidental close no longer loses a transfer.** While an upload/download runs, closing the Explorer (✕ / Esc / backdrop) asks to confirm and aborts cleanly; the backdrop now needs a real click and is disabled mid-transfer; a `beforeunload` prompt guards a tab close/reload; and re-opening focuses the running instance instead of forking a second (duplicate-upload) pipeline.
- **Folder / unknown-size downloads no longer buffer into memory.** They carry no `Content-Length`, so they bypassed the 512 MB guard and could OOM the tab - they now go straight to the browser downloader.
- **Browser-handed downloads are reported honestly** as " -> browser" (check your Downloads) instead of a false green ✓.
- **Session expiry (401/403) mid-transfer is detected**: uploads/downloads stop immediately with a "session expired" prompt instead of flooding doomed requests or silently saving the login page as your file.
- A cancelled/failed upload now **warns that the remote file may be partially written** (an atomic temp-file-then-rename upload is a planned backend follow-up).

---

## [2.1.31] - 2026-07-04

### Added - File Manager Explorer: live transfer panel with per-file progress
- The Explorer gains a **Transfers** panel at the bottom listing every upload/download with a **live per-file progress bar**, byte count, and status (active / ✓ done / ✗ failed / ✕ cancelled), plus a **Clear finished** button.
- **Uploads** now report real progress via `XMLHttpRequest.upload.onprogress`. **Downloads** stream with progress (`ReadableStream`) before saving; payloads over 512 MB are handed to the browser's own downloader (never buffered in memory).
- Cancel acts on the live transfer (upload XHR aborts; download fetch aborts). No backend change; the default single-pane File Manager is untouched.

---

## [2.1.30] - 2026-07-03

### Added - Cancel an in-progress transfer in the File Manager Explorer
- Both the Explorer **upload** and the batch **download** can now be **cancelled mid-flight**: the `Upload -> ` / `← Download` button turns into **✕ Cancel** while a transfer runs.
- **Upload** cancel truly aborts - the in-flight file's request is `AbortController`-aborted and the remaining queue stops; the toast reports how many completed.
- **Download** cancel stops starting further files; downloads the browser has already begun keep going (a browser cannot recall them) - stated honestly in the toast.

---

## [2.1.29] - 2026-07-03

### Changed - File Manager Explorer: full FileZilla-style browsable local tree + swapped panes
- The **YOUR COMPUTER** pane is now a **browsable folder tree** (FileZilla-style), not a flat list: pick or drop a folder and navigate into it (breadcrumb + up) with per-item checkboxes. Panes are **swapped** - your computer on the **LEFT**, the remote server on the **RIGHT**.
- **Upload is structure-preserving** ("what you see uploads here"): ticked files/folders upload into the remote current dir keeping their sub-tree; if nothing is ticked, the whole current folder uploads. The remote pane gains **checkboxes + a batch "← Download"** (to your browser's Downloads; folders as `.tar.gz`) alongside the per-row download.
- Still cross-platform (Windows/macOS/Linux, Chrome/Edge/Firefox/Safari), POSIX remote paths, **no backend change**, and the default single-pane File Manager is untouched. The tree is derived from the picked items - a browser can only show what you pick, not the whole disk (File System Access API deferred: Chromium + secure-context only).

---

## [2.1.28] - 2026-07-03

### Added - File Manager "Explorer" mode: two-pane transfer between your computer and the server
- The File Manager gains an opt-in **⇆ Explorer** button. The default single-pane view is unchanged; clicking Explorer opens a **two-pane** overlay: **LEFT** = the remote server (browse folders, **download** files/folders to your computer), **RIGHT** = **your computer** (drag-drop or pick **files and whole folders** -> **upload** into the remote folder shown on the left, with per-item progress).
- **Cross-platform by design** - the "your computer" side uses only browser file APIs (identical on **Windows / macOS / Linux**), and every remote path is POSIX (`/`); a Windows client's back-slashes are normalized so they never reach the Linux host. Dropped folders keep their structure (each sub-directory is `mkdir`-ed on the remote before its files upload).
- Reuses the existing file endpoints (`/files/upload`, `/files/download`, `/files/download-folder`, `/files/mkdir`) - no backend change. Closes on Esc / background click / ✕.

---

## [2.1.27] - 2026-06-27

### Changed - Rebuild picker shows the full compose-file path
- The Rebuild "scan & pick" dialog now shows **where each compose file actually lives** - the full absolute path (e.g. `📁 /root/prod/docker-compose.yml`) under each file, and the **scan root** in the header (`...under /root/prod`) - so on a remote host you can see exactly which file in which directory will be rebuilt, not just its bare name.

---

## [2.1.26] - 2026-06-27

### Fixed - Compose actions now pass `-f` (non-standard / subdir / multi compose files) + Rebuild "scan & pick"
- **The bug:** every per-project Compose action (Rebuild, Up, Build, Pull, Down, Restart) ran `docker compose -p <project> <action>` in the working dir **without `-f`**, so docker only auto-found the 4 standard filenames. A project whose compose file has a non-standard name (`docker-compose.greennec.yaml`) or lives in a subdir (`deploy/...`) failed with **`no configuration file provided: not found`**.
- **The fix:** a single `resolveComposeFiles()` resolver now drives every action - precedence: deploy metadata -> git metadata -> docker `config_files` label (CSV -> multiple `-f`; validated, since labels are untrusted) -> filesystem discovery -> fail-closed. Each action is run with the resolved `-f <file>` (cwd normalized to the file's own dir so relative build contexts / bind-mounts resolve as at deploy time). Fixes Rebuild/Up/Build/Pull/Down/Restart + Delete for non-standard, sub-folder, and **multi-file (override)** projects, local and remote.
- **Rebuild is now "scan & pick":** clicking **Rebuild** scans the project's tree (git repo root, or the working dir) for **all** compose files - *any* `*.yml`/`*.yaml` with a `services:` block, regardless of name or location - and shows a picker listing each file (sorted, the running one badged **current**) with its services, plus a **live command preview** (`docker compose -p ... -f ... up -d --build ...`). You choose **which services in which file** to rebuild, with optional **force-recreate** and **no-cache** (clean build). If nothing can be resolved it blocks with a clear message instead of the cryptic docker error.
- Works on the active server, **local or remote SSH** (remote scan uses a portable `find`-based probe that runs on busybox/Alpine too). Verified e2e against a repo with three compose files in different locations/names (`deploy/docker-compose.greennec.yaml`, `stacks/monitoring.yml`, `prod.yaml`): scan found all three with their services + the current badge; the picker preview and multi-file selection worked; plan-rebuild and the default (`-f`-injected) Rebuild/Build both succeeded where the old code failed.

---

## [2.1.25] - 2026-06-27

### Added - Adopt EXTERNAL git projects: Pull / Redeploy a checkout DockGate didn't deploy
- Until now the git badge + **⤓ Pull** / **↻ Redeploy** only appeared for projects deployed *through* DockGate. If you'd SSH'd into your server, `git clone`d a repo yourself, and run `docker compose up` by hand, DockGate listed the project but offered no git actions. Now it **detects** that case: when you open a project's detail and its working directory is a git checkout DockGate doesn't manage, a **"Git (detected)"** card appears with **⤓ Pull** and **↻ Redeploy**.
- **Strictly non-destructive.** Pull runs **plain `git` in your own checkout** (your already-configured remote + credentials - DockGate injects no token, overrides no SSH key) and is **fast-forward only** (`fetch` + `merge --ff-only`). It **never** runs `reset --hard` or `clean`, so it can't overwrite your files. If the working tree has uncommitted changes, is on a detached HEAD, has no upstream, or isn't a clean fast-forward, it **refuses and changes nothing**, telling you why. Redeploy then runs `docker compose -p <project> -f <configFile> up -d --build` in the working dir (one-shot/stateful services are **not** force-recreated).
- Works for the **active server** - local Docker **or** a remote SSH host (git + compose run over the same SSH channel). Detection is **lazy** (only when the detail modal opens, 90s-cached) so the project list does zero git/SSH work. DockGate-managed projects are excluded (no double-handling).
- **Security:** Docker `working_dir`/`config_files` labels are treated as untrusted - every path is validated (absolute, no `..`, no newline/NUL, strict charset) and shq-quoted before reaching a shell; git runs via `git -C <dir>` resolved through `rev-parse --show-toplevel`.
- Verified e2e (local) against a real external checkout with an upstream: detect -> fast-forward pull (files updated in place) -> redeploy (`up -d --build`, container recreated) -> **dirty tree refused (409, files untouched)** -> non-git and DockGate-managed projects correctly offer nothing. Remote SSH path's command construction + injection-rejection verified separately.

---

## [2.1.24] - 2026-06-27

### Added - Project Terminal: resizable (Normal / Large / Full screen)
- The per-project **Terminal** modal (Compose -> 🖥) now has a **Size** control with three presets - **Normal**, **Large**, and **⛶ Full screen** - so you can give an interactive shell as much room as you need. Switching size resizes both the terminal area and the modal, then re-fits xterm so the shell's columns/rows track the new size. The choice is remembered per browser.
- Verified e2e: Normal (52vh / 520px modal) > Large (72vh / 1000px) > Full screen (82vh / 97vw), with the active size highlighted and the terminal reflowing on each change.

---

## [2.1.23] - 2026-06-25

### Fixed - Git/folder Compose deploys: Pull/Redeploy now show, and Delete actually removes the folder
A cluster of bugs meant a **locally** git-deployed project lost its Git affordances and left files behind. All were the same three gaps; fixed together:
- **⤓ Pull / ↻ Redeploy / git-badge were missing on local deploys.** The project list never tagged a *running, local* project with its deploy source - the annotation loop was remote-only and the "down project" merge skipped anything already running. A running local git/folder project now gets its `deploySource` from the saved deploy-pointer, so the git badge, **⤓ Pull**, **↻ Redeploy**, and folder **Update** appear as they already did for remote deploys.
- **Local git deploys didn't record a deploy-pointer at all.** `.dockgate-deploy.json` was written only on the *remote* branch of the git-deploy worker (and the single-file local finish), so a local git project was never recognized as Git-managed. Both local paths now write the pointer (`mode:local, source:git`).
- **Delete project left the folder on disk.** The folder was removed only when a *standard-named* compose file sat directly in the managed dir - so a repo whose compose file is in a subfolder or has a non-standard name (e.g. `deploy/docker-compose.greennec.yaml`) kept its folder forever. The managed dir is always under DockGate's compose dir, so it's now removed whenever you ask to delete files, regardless of the compose file's name or location. `down` also resolves its working dir from the deploy-pointer so stopped projects tear down cleanly.
- **Git deploys with non-standard / nested compose files now work.** The simple git-deploy path only matched the 4 standard compose names at the repo root; it now falls back to any `*.yml`/`*.yaml` declaring `services:` (the same name-agnostic scan the picker uses) and passes the resolved file with `-f` so it actually starts.
- Verified e2e against a real (gartenmeister-shaped) repo whose compose file is `deploy/docker-compose.greennec.yaml`: clone -> scan finds the nested file -> deploy writes `source:git` -> the running project shows `deploySource:git` (badge + Pull) -> **Delete removes both the container and the folder**.

---

## [2.1.22] - 2026-06-25

### Changed - Compose folder deploy: upload limit raised from 50 MB to 1 GB
- The **Deploy from folder** upload was capped at **~50 MB**; a project folder is now accepted up to **~1 GB** (uploaded file-by-file with live progress). Raised everywhere the old limit lived so it's consistent: the per-file/total server checks (`UPLOAD_MAX_BYTES` + the single-shot guard), the Express body-parser for the `deploy-folder*` routes (`100 MB -> 600 MB`), the 413 message, and the frontend's own pre-upload guard + the two help texts.
- **Single-file ceiling ~384 MB:** files travel as base64 inside a JSON body, which `JSON.parse`/V8 caps near ~384 MB per file (a base64 string can't exceed V8's ~512 MB max). The total project can still reach 1 GB because the UI uploads one file at a time. The picker now catches an oversized single file up front with a clear message ("over ~380 MB - use a pre-built image or git deploy") instead of letting it fail with a cryptic server error.
- Verified e2e in a container: a **60 MB** file (previously rejected at the 50 MB cap) and a **~120 MB** two-file total both upload successfully.
- **Note:** if you run DockGate behind your own reverse proxy (nginx/Caddy/Traefik), that proxy has its own body-size cap - e.g. nginx defaults `client_max_body_size` to 1 MB - so raise it there too for large uploads to reach DockGate.

---

## [2.1.21] - 2026-06-25

### Added - GitHub-style "type to confirm" on every delete
- Every destructive action now requires you to **type a confirmation phrase** before the red button activates - the same safety pattern GitHub uses for deleting a repo. A misclick can no longer delete the wrong thing: the **Delete** button stays disabled until what you type matches.
- **For a single named resource** (a container, image, volume, network, server, SSH key, registry, file, or compose project) you retype that resource's **own name/id** - so you literally confirm *which* one you're deleting. **For bulk / prune / clear-all** actions (no single name) you type the word **`delete`**.
- New shared `showDeleteConfirm()` helper in the UI; all confirmation dialogs were swept to use it. Coverage: Remove Container (single + bulk), Remove/Force-Remove Image, Remove Volume(s), Remove Network(s), Delete Server (Servers list + Settings), Delete SSH key, Delete registry, Delete file(s), Compose **Down** and **Delete project** (the project-delete modal keeps its volumes/files options and the server banner, now gated on the project name), Build-record deletes / Clear-all / Prune build cache, Cleanup **Prune** and **Full System Prune**, Clear audit log, and the notifier-agent **Remove** (was a bare browser `confirm()` - now the typed gate, keyed on the server id). The notification-settings **Clear SMTP / Clear Telegram / Clear notification-log** buttons - which previously deleted saved config with *no* confirmation at all - are now gated too.
- The existing **server-context banner** (🖥 Local / 🔐 remote host) still shows at the top of each dialog, so you also see *where* the delete will land. Non-destructive actions (Start/Stop/Restart, Grant Docker, Update, Save config, Hide-from-history) are intentionally left as one-click confirms.
- Built and audited by a parallel sweep across all 14 page files plus a completeness pass; verified e2e in a container - the keystone gate (disabled -> stays disabled on a wrong phrase -> enables on exact match -> fires -> closes) and a real wired delete (Delete Server, keyed on the server id, actually removes the server) both pass.

---

## [2.1.20] - 2026-06-25

### Added - Per-server access password (a 2nd gate to switch servers)
- A server can now carry an **access password** - a second factor *on top of* the DockGate login. Even when you're already signed in, switching the active server to a protected one prompts for that server's password first. Useful when several people share one DockGate but only some should reach a given production host.
- **Settable when adding** an SSH server (new optional field) **and later in Edit**. In Edit you can **set**, **change**, or **remove (unlock)** the gate - but **changing or removing requires entering the current access password**, so nobody can simply edit the server to strip its protection.
- A **🔒 badge** marks protected servers in the header server-switcher and in the Servers list.
- **Enforced server-side**, not just in the UI: `POST /servers/active` rejects a switch to a gated server unless the correct password is supplied, returning **403** (deliberately *not* 401 - a 401 would be mistaken for session-expiry and bounce you to the login screen). The password is stored **hashed** (scrypt `salt:hash`, the same primitive as the login password) - it is a gate, never recoverable plaintext - and the hash is never sent to the browser (the list only exposes a `hasAccessPassword` boolean).
- Verified e2e against a fresh container: add-with-password stores it (hash not leaked); switching with **no** / **wrong** password is refused (403, no logout) and the UI shows the unlock prompt; the **correct** password connects; Edit **change**/**remove** is refused without the current password and succeeds with it; the old password stops working after a change.

---

## [2.1.19] - 2026-06-24

### Added - File Manager: extract uploaded archives (📦) safely
- Upload a `.zip` / `.tar` / `.tar.gz` (`.tgz`) / `.tar.bz2` / `.tar.xz` / `.gz` and **extract it in place** with a new **📦** action on archive rows. The Extract dialog shows the **server-context banner** (which remote host it writes to), the **detected format**, and a destination choice - **into a new subfolder** named after the archive (default, safest) or **here** - plus optional *overwrite* and *delete-archive-after* toggles. On success the listing auto-refreshes to reveal the extracted files.
- Extraction runs **on the server** over SSH (no bytes streamed through the panel), reusing the existing `execRemote`+`shq` pattern. New `fm.extract()` + `POST /api/files/extract`.
- **Security (verified against a real busybox/Alpine remote):** extracts into a confined target dir; **tar's built-in `..`-rejection** stops path-traversal (a crafted `../escapee.txt` did not escape the parent); a **post-extract symlink-containment scan** blocks (and cleans up) any archive that drops a symlink pointing outside the target; format is checked by extension with a `file --mime-type` magic-byte fallback; a **10-minute `timeout`** wraps the extractor; zip uses only sanitizing extractors (`unzip` -> `python3 -m zipfile` -> `bsdtar`, never an unguarded 7z/jar) with a clear "install unzip / upload a .tar.gz" message when none exist; non-empty target subfolders are refused unless overwrite is chosen.
- Verified e2e: 📦 appears on archive rows, the modal shows the remote banner + subfolder default, and extracting a `.tar.gz`/`.zip` produces the new folder; traversal and out-of-tree-symlink archives are blocked. (Remote-only - local-host File Manager is still the open gap. A symmetric "Compress" action is a possible follow-up.)

---

## [2.1.18] - 2026-06-24

### Fixed - Compose "Delete project" now shows the server context too
- The server-context banner from v2.1.17 covered every `showConfirm` dialog, but Compose **"Delete project"** uses its own custom modal, so it had no banner. The banner logic is now a reusable global `serverContextBanner()` helper, and the Delete-project modal shows it - so deleting a whole stack (containers + files + optionally volumes) clearly states **🖥 On Local Docker** or **🔐 On remote server: `<name>`, `<host>`** (amber) first. Verified the helper is global and renders both states.

---

## [2.1.17] - 2026-06-24

### Added - Every confirm/delete dialog now shows WHICH server it targets
- It was possible to think you were on Local but actually be on a remote host and delete the wrong thing. Now **every confirmation dialog** (`showConfirm` - used by ~35 delete/destructive actions across containers, images, volumes, networks, compose, servers, registries, ...) shows a server-context banner at the top: **🖥 On Local Docker** (neutral) or **🔐 On remote server: `<name>`, `<host>`** in **amber** so a remote target stands out. One shared change covers them all.
- Verified e2e: the banner reads "On Local Docker" (grey) for the local socket and "On remote server: Production, 10.0.0.5" (amber) for a remote server, using the server's display name.

---

## [2.1.16] - 2026-06-24

### Fixed - Compose Pull "first pull - baseline recorded" was a no-op (stuck forever)
- For a Git project deployed **before** commit-tracking existed (no `deployedCommit` on record), every `⤓ Pull` showed *"First pull - baseline recorded"* and **nothing else - forever**, because `redeploy-prepare` never actually saved a baseline. So pulls could never show what changed. Now the first pull **persists the current commit as the baseline** (writes `deployedCommit` to the project's `.dockgate-git.json`, the same file the next pull reads), so the **next** pull correctly diffs against it and shows the new commits & changed files.
- The first-pull message is clearer about why nothing shows yet (there was no earlier commit to compare against) and notes you can `↻ Redeploy` to sync if the server might be on an older commit.
- Verified: `gitMetaPath` (write) and `readGitMeta` (read) resolve to the same `.dockgate-git.json`, and the write preserves the existing meta fields while setting `deployedCommit`. (Full live two-pull cycle needs a deployed git project + a push; the persist logic and the diff/log logic were each verified independently.)

---

## [2.1.15] - 2026-06-23

### Improved - Compose "⤓ Pull" now shows what & how it pulled (commits), and errors clearly
- The Git **⤓ Pull** in a Compose project's detail modal used to only list the changed *files*. It now shows the **actual commits pulled** - `<short-sha>  <date>  <subject>  - <author>` for each commit between your last-deployed commit and the latest - plus the explicit **`from -> to`** SHAs, then the changed files. So you can see *what* came in and *how far* it moved, not just which files differ.
- Backend `redeploy-prepare` now returns a `commits` array (best-effort `git log fromSHA..toSHA`, after deepening the shallow clone so the range is walkable; wrapped in try/catch so it never breaks the pull).
- **Pull failures are now shown in a modal** with the reason (e.g. clone/auth/network failure) instead of a brief toast that's easy to miss.
- Verified: the `git log` format + parsing produce the right commit list on a real repo, and the result modal renders the commits, the from -> to SHAs and the changed files.

---

## [2.1.14] - 2026-06-23

### Added - Servers can have an editable display name (the ID stays permanent)
- A server's **ID** is its permanent internal key (it names the SSH-key file and is referenced by the active-server setting, provisioning history, audit log and per-server monitors - so it can't be renamed). Previously that meant there was **no way to rename a server** at all. Now servers have an optional **display name** you can set when adding and **change any time** in Edit - the list shows the name (with the ID as a small secondary label), and the header SRV dropdown uses it too. Clearing the name falls back to showing the ID.
- Schema migrates additively (`servers.name`); add/edit/list all carry it. Verified e2e: add with a name -> list shows it; rename via Edit -> updates while the ID/host stay intact; clear -> falls back to the ID.

---

## [2.1.13] - 2026-06-23

### Fixed - Row action buttons no longer overflow off-screen (Servers + Registries)
- The **Servers** table's action cell (Use, Test, Manage, Grant Docker, Edit, 🗑) was a plain `<td>` with no wrapping, so on a wide table its 6 buttons pushed the Actions column off the right edge (you had to scroll horizontally to reach them). The buttons now sit in a `flex-wrap` group (capped width) so they **wrap to multiple rows** and the column stays compact - verified: at desktop width the table no longer overflows; at laptop width the 6 buttons wrap to ~4 rows in a ~120px column.
- Audited every other table for the same problem. **Registries** had the identical anti-pattern (a `white-space:nowrap` action cell with Test, Edit, Delete) and got the same wrap fix (table overflow at 1024px dropped 241 -> 153px). Every other table (Images, Containers, Volumes, Networks, Compose, Files) already uses the shared `.td-actions` class, which has `flex-wrap` - so their actions already wrap; single-button cells can't overflow.
- Note: very wide tables can still scroll horizontally at narrow laptop widths (intended `overflow-x:auto`), but that is now driven by the info columns, not the action buttons.

---

## [2.1.12] - 2026-06-23

### Fixed - Server Setup now NAMES the missing component (not just a count)
- The server console's **Overview** said "⚠ Needs setup, 7 installed, 1 missing" but never told you **which** item was missing, and the component that was missing rendered in muted gray (○) - easy to miss among the green ✓ installed rows. Now the readiness banner adds a **"Missing: \<names\>"** line (e.g. *Missing: Fail2ban*) and the missing items render in **amber** (● in the Overview component list, amber pill in the Setup panel) so they stand out at a glance.
- Verified e2e (mocked scan: 8 installed / fail2ban missing): the banner shows "Missing: Fail2ban" in amber, and the Fail2ban component row's icon is amber - both `#f59e0b`.

---

## [2.1.11] - 2026-06-23

### Fixed - "Test Connection" now tests SSH first (not Docker), with clear messages
- **Test Connection used to fail on a fresh server even when SSH worked.** It called the Docker API (`version()`/`info()`) over SSH, so a host where you could log in fine but hadn't installed Docker yet returned a cryptic **"socket hang up"** (that was the *Docker* socket, not SSH). `testServerConnection` now does it in two steps: **(1)** a real SSH connect + auth check on its own (raw ssh2, no Docker), then **(2)** a separate, non-fatal Docker probe. A fresh server now reports **"✓ SSH connection OK - Docker not installed/running yet. Add it, then install Docker from Setup"** (success, addable) instead of failing - fixing the chicken-and-egg where you couldn't add a server to *then* provision it.
- **Friendlier connection errors** everywhere (Test buttons on the add form, edit modal, and per-row): raw ssh2/net errors are translated - `socket hang up` -> "connection reset (wrong port/firewall, or IP temporarily blocked after failed logins)", `ECONNREFUSED` -> "nothing listening on that port", `ETIMEDOUT` -> "host unreachable", auth failures -> "check the username and password/SSH key", and the first-login "password change required / no TTY" case -> "log in once over SSH to set a password, or use an SSH key".
- Verified e2e against a real SSH-only container (no Docker): SSH-OK/no-Docker -> amber "SSH OK, Docker not installed"; bad host -> "Host unreachable"; wrong password -> "Authentication failed"; local -> "✓ Docker <version>".

---

## [2.1.10] - 2026-06-21

### Added - Registries: richer table + Browse/Inventory + Dashboard card (Registries plan, Phase C+D+E)
- **Phase C - richer Registries table.** Each registry now shows a **Type** badge (GitHub / GitLab / Docker Hub / Quay / Custom), a **Status** pill (Connected / Auth failed / Untested - cached from "Test login", persisted in `last_test_status`), and a **repo count** button. Password column dropped (it was always masked).
- **Phase D - Browse / Inventory ("how many images").** A per-registry **Browse** modal lists the repositories tracked under it and, per repo, lists **tags** via the registry's v2 API with a generic **token-dance** auth client (`server/registry-browse.js`) that works on ghcr.io, registry.gitlab.com, quay.io and self-hosted `registry:2`; digest + size are fetched lazily per tag. Repos are populated **automatically on push** (`tracked_repos` table) - the portable path that works even where `/v2/_catalog` is unavailable (Docker Hub, GHCR) - and can be pinned/untracked manually. New endpoints: `GET/POST/DELETE /api/registries/:id/repos`, `GET /api/registries/:id/tags`, `GET /api/registries/:id/manifest`.
- **Phase E - Dashboard card.** A "Registries" summary card shows the count (and "N connected") and links to Servers > Registries.
- **Security hardening (from an adversarial review of the new code):** the browse client only sends the stored password/PAT to a token-auth realm that is **HTTPS and on the same domain** as the configured registry (so a malicious/compromised registry can't redirect the credential elsewhere, least of all over cleartext); and the global `escapeHtml()` now also escapes `"`/`'` so remote-registry tag names can't break out of quoted HTML attributes. Browse calls have 12s timeouts and capped pagination.
- Verified e2e: enriched table (badges/status/count), Browse modal lists auto-tracked repos, the tag token-dance executes against real ghcr.io (and surfaces auth errors cleanly), track/untrack + test-status persistence via the API, and the Dashboard card. Schema migrates additively (`tracked_repos`, `last_test_status`, `last_test_at`).

---

## [2.1.9] - 2026-06-21

### Added - Push: which-registry hint + post-push result card (Registries plan, Phase A+B)
- The **Push image to registry** modal now shows, live as you type the target reference, **which stored credential will be used**: "✓ Will authenticate as `<name>` (`<host>`)" when a registry matches the host, or "⚠ No stored credential for `<host>` - push is anonymous" otherwise (Docker Hub aliases handled). No more guessing which registry a push lands in.
- After a successful push, a **result card** shows the pushed **tag**, the **digest** (`sha256:...` with a Copy button), the **compressed size**, the **registry**, and a **"View in registry"** deep-link to the provider's web UI (GHCR -> `github.com/<owner>/<repo>/pkgs/container/...`, Docker Hub -> `hub.docker.com/r/...`, GitLab -> `.../container_registry`, Quay -> `quay.io/repository/...`).
- Backend: `image:push:done` now carries the daemon's final `aux` (Tag/Digest/Size); the UI also parses the `...: digest: sha256:... size: ...` status line as a fallback for daemons that don't emit `aux`.
- Verified e2e against a real registry: pushing `ghcr.io/.../dockgate:latest` streamed the push and rendered the card with the real digest, `2.2 KB` compressed size, and a working GHCR link; the host hint resolved `ghcr.io` vs `docker.io` correctly.
- This is **Phase A+B** of the [Registries full-plan](docs/) - next up (not yet built): richer Registries table (type/status/counts), per-registry **Browse** (tracked repos + auto-track-on-push), Dashboard registries card.

---

## [2.1.8] - 2026-06-21

### Added - Push images to a registry from the UI (live console)
- **Images** (Resources > Images) now has a **⤴ Push** action on every tagged image, and **Builds** has the same on each built image in history. It opens a "Push image to registry" modal: confirm/edit the **target reference** (to push a local image, change it to a full registry path - DockGate re-tags it for you first), then watch a **live progress console** stream the push layer-by-layer.
- The backend already supported push; this wires it to a **streaming Socket.io channel** (`image:push` -> `pushImageStream` -> `image:push:progress/done/error`) so progress is live, like builds. The credential is still **auto-matched by registry host** (no picker) - add it under **Servers > Registries** with write/push access. Every push is audit-logged.
- Verified e2e in a real browser: the Push button appears on tagged images, the modal pre-fills the image's ref, and clicking Push streams `Pushing... > The push refers to repository [...] -> digest: sha256:... -> ✔ Pushed` into the console, with the button flipping to "Push again".

---

## [2.1.7] - 2026-06-21

### Added - Server Console shows its sub-tabs in the sidebar
- **Server Console** is now a collapsible sidebar section like the others: when you open a remote server's console, the sidebar shows its tabs as sub-items - **Overview, Setup, Manage, Logs** - and the active one is highlighted (two-way synced with the in-page tab bar). Clicking a sub-item jumps straight to that tab on the active server.
- Because the console needs a server, each sidebar item injects the **active remote server's id** automatically. With no remote server active yet, clicking Server Console (header or a sub-item) shows the hint "Add a remote server first - a console needs one" and takes you to **Servers**.
- Verified e2e: 4 sub-items render; with no active server -> hint + redirect to Servers; with an active server -> `server-console?id=...&tab=...`, section auto-expands and highlights the right sub-item; header click opens Overview.

---

## [2.1.6] - 2026-06-21

### Changed - Nav reshuffle: one "Servers" hub (Servers + SSH Keys + Registries); Cleanup > Activity
- **Infrastructure is now "Servers"** and hosts everything for connecting to hosts & registries in one place: **Servers, SSH Keys, Registries**. SSH Keys and Registries both moved out of Settings to sit next to Servers (they're all set-once connection/credential setup). This supersedes v2.1.5's "Registries > Settings".
- **SSH Keys** rendering was extracted from `settings.js` into a global `renderSshKeysInto()` (new `public/js/pages/ssh-keys.js`) so it can be embedded in the Servers section. All of its behavior is unchanged - generate (ed25519/RSA), import, copy public key, delete, the "How SSH keys work" explainer, encrypted-at-rest private keys.
- **Cleanup moved to the Activity section** (Logs, Terminal, Events, Files, Audit Log, **Cleanup**), out of Infrastructure. The Dashboard / host-monitor "Cleanup" links + the `#/cleanup` deep-link now point there.
- **Settings is app-config only** again: General, Notifications, Notification Log, Software Update, System, Security.
- Backward-compatible deep-links: `#/registries` > Servers ▸ Registries, `#/cleanup` > Activity ▸ Cleanup. Help text that said "Settings > SSH Keys" now says "Servers > SSH Keys".
- Verified e2e: sidebar groups (Servers = servers/sshkeys/registries; Activity = .../cleanup; Settings = 6 app tabs), SSH Keys Generate modal + list load in the new home, Registries + Cleanup render in their new homes, dashboard Cleanup button lands on Activity ▸ Cleanup. No functionality removed.

---

## [2.1.5] - 2026-06-21

### Changed - Registries moved from Infrastructure to Settings (next to SSH Keys)
- The **Registries** credential store now lives in **Settings > Registries** (the 8th tab, right after SSH Keys) instead of **Infrastructure > Registries**. Rationale: both Registries and SSH Keys are *credential vaults* you set once and DockGate uses automatically - grouping them together is more consistent than mixing Registries in with Servers/Cleanup. Infrastructure is now just **Servers + Cleanup**.
- Fully backward-compatible: the old `#/registries` deep-link now redirects to `#/settings?tab=registries`. The Registries page itself (add/edit/delete/Test login, encrypted-at-rest passwords, audit logging) is unchanged - only its location moved.
- Verified e2e: Infrastructure shows only Servers/Cleanup (sidebar + page tabs), Settings shows 8 tabs incl. Registries (sidebar sub-item highlights, table + "Add Registry" render inside Settings), and the legacy `#/registries` redirect lands on Settings.

---

## [2.1.4] - 2026-06-21

### Added - Collapsible sidebar sections (tabs as sub-items) + Server Console always visible
- **Sidebar sections are now collapsible.** Each tabbed section - **Resources** (Containers/Images/Builds/Volumes/Networks), **Deploy** (Compose/App Templates), **Activity** (Logs/Terminal/Events/Files/Audit Log), **Infrastructure** (Servers/Registries/Cleanup) and now **Settings** (General/Notifications/Notification Log/Software Update/System/Security/SSH Keys) - shows its tabs as **sub-items directly in the sidebar**. Clicking a section header opens its default tab and expands it; clicking a sub-item jumps straight to that tab. The active section auto-expands and its active sub-item is highlighted; the others collapse. A small caret (▸ -> ▾) marks the expanded one.
- **In-page tab bars stay** - each section's page still has its own tab bar, and clicking an in-page tab now also moves the sidebar highlight (two-way sync via the hash). Bare section deep-links (e.g. `#/settings`) highlight the section's default sub-item to match what the page shows. Back/Forward and refresh stay in sync.
- **Settings is now a section too** - its 7 tabs appear as sidebar sub-items, consistent with the Docker/Server sections (previously Settings was a plain item whose tabs only showed inside the page).
- **Server Console is always visible** in the sidebar (Server group) - it was previously hidden until a remote SSH server was registered. Clicking it opens the active remote server's console; with no remote server yet it shows a hint ("Add a remote server first - a console needs one") and takes you to **Infrastructure > Servers** to add one.
- Verified end-to-end in a real browser: section expand/collapse, header -> default-tab, sub-item -> tab, in-page-tab -> sidebar sync, bare-URL default highlight, Settings 7 sub-items, Server Console visibility + no-remote hint/redirect. No existing functionality removed.

---

## [2.1.3] - 2026-06-21

### Added - "How SSH keys work" explainer in Settings > SSH Keys
- The SSH Keys section now has a collapsible **"ⓘ How SSH keys work - generate / import / export / use"** guide explaining the whole flow: **① create** (Generate ed25519/RSA, or Import an existing private key - public key + fingerprint derived automatically), **② add the public key** to your Git host (one repo > Deploy keys, many repos -> a machine-user account), **③ use it** in Deploy-from-Git (Auth = SSH key, SSH URL, Test key↔repo), and **export/security** (only the public key is copyable; the private key is never shown/downloadable - AES-256-GCM at rest, only a temp 0600 file during a deploy, then shredded, never leaves the server). Verified in a real browser

---

## [2.1.2] - 2026-06-21

### Reverted - View modal is plain again (no tabs)
- The "View services" modal dropped the **Overview / Source / Tools / Danger tab bar** - it's back to just showing the project: the **Git card** (repo, ⤓ Pull, ↻ Redeploy, webhook, for git projects) + **Working Directory / Config Files** + the **services table**. The Tools/Danger tabs were redundant now that Edit / Files / Terminal / Delete are visible buttons in the row again. Verified in a real browser: no tabs, services table + working dir/config show, git card's Pull/Redeploy still wired

---

## [2.1.1] - 2026-06-21

### Fixed - project Files browser is fast now (lazy, one folder at a time)
- The per-project **Files** modal was slow because it **recursively walked the whole project tree** over SFTP in one shot (a separate SSH round-trip per subfolder), happily descending into `node_modules`, `.git`, and runtime data-volume dirs (`postgres_data`, ...) - thousands of round-trips. The standalone File Manager (Activity > Files) was fast because it lists **one folder at a time** (`listDir`); the project browser used the recursive `listTree`. Now the project Files modal uses the **same lazy, one-folder approach**: it lists only the current folder (a single `readdir`), you click into folders to go deeper, and an **⬆ Up** button + breadcrumb navigate - so it's fast even with a huge `node_modules` or data dir
- New `GET /compose/:project/dir?sub=<relpath>` (jailed to the project folder, traversal-guarded) backs it; Edit / Delete / + New file still work (now scoped to the current folder). DockGate's own `.dockgate-deploy.json` / `.dockgate-git.json` meta files are hidden from the browser. Verified end-to-end: top level lists folders without walking `node_modules` (800 files untouched), clicking `backend/` shows its `Dockerfile`, Up returns to root, and `../../etc` traversal is rejected

---

## [2.1.0] - 2026-06-21

### Versioning - moving to 2.1.x
- Jumped to **v2.1.0** to mark the milestone after the Compose-section redesign (tabbed Project hub, visible row actions, live-deploy banner, "+ Deploy ▾", git **UPDATE** badge) and the **change-aware Git redeploy** (pull -> diff -> deploy only what changed) + dedicated **⤓ Pull**, plus the **full remote File Manager**, **per-project Terminal**, and the **Slate blue-grey theme** for light & dark
- **New version scheme:** the patch number runs **0 -> 99**, then rolls into the next minor - e.g. `2.1.0 -> 2.1.1 -> ... -> 2.1.99 -> 2.2.0`

---

## [2.0.185] - 2026-06-21

### Reverted - Compose row actions are visible buttons again (the "⋯ More" menu felt more confusing)
- Per feedback, the per-project action buttons are back **visible in the row** (Up, Down, Restart, Rebuild, Update, Edit, Files, Terminal, View, Delete) instead of tucked behind a "⋯ More" dropdown - having to open a menu to reach them was more confusing, not less. All handlers are unchanged. The git-branch / **UPDATE** badges, the tabbed Project hub, the "+ Deploy ▾" dropdown, and the live-deploy banner all stay. Verified in a real browser: all nine row actions render and View still opens the hub

---

## [2.0.184] - 2026-06-21

### Added - "UPDATE" badge on git projects that have newer commits
- A git-managed Compose project now shows a small **UPDATE** badge next to its name in the list when its **repo has commits newer than what you last deployed** - so at a glance you know which projects are out of date and worth a Redeploy/Pull
- Backed by a cheap new `GET /compose/:project/git-status` - a `git ls-remote` (no clone) comparing the branch's remote HEAD to the recorded `deployedCommit`, **cached 5 minutes per project** so the list can poll it without hammering the remote (`?fresh=1` to force). The list checks each git row asynchronously after render. Verified end-to-end against a real repo: with the repo one commit ahead, `git-status` returns `behind:true` and the **UPDATE** badge appears on the row

---

## [2.0.183] - 2026-06-21

### Changed - "+ Deploy ▾" dropdown + collapsible Deploys (Phase 3 - Compose cleanup done)
- The three top buttons (New Project / Deploy from Git / Deploy from folder) are grouped into one **"+ Deploy ▾"** dropdown (New compose project, Deploy from Git, Deploy from folder), with **Refresh** alongside. The handlers are unchanged - same IDs, just tidier
- The bottom **Deploys** console is now **collapsible** (click the header to fold/unfold; state remembered in localStorage), with a count next to the title
- Verified end-to-end in a real browser: the dropdown opens with all three items and launches them (folder modal opens), and the Deploys header collapses/expands. This completes the Compose section cleanup (rows > Up/Down/⋯, tabbed Project hub, live deploy banner + global badge, deploy dropdown + collapsible) - **all without removing any functionality**

---

## [2.0.182] - 2026-06-21

### Added - live deploy process is now front-and-center (Phase 2.5 of the cleanup)
- **Prominent "Deploying..." banner** at the top of the Compose page whenever a deploy is in progress: a spinner, the **current step** ("docker compose up -d (2/3)"), a **live progress bar**, and a **👁 Watch** button that opens the live console. A running deploy is now impossible to miss - and it auto-surfaces deploys started anywhere (e.g. by a webhook), not just ones you click
- **Global "▶ N" indicator** on the **Deploy** nav item (sidebar), so a running deploy is visible **from any page**; clicking it lands on Compose where the banner + console are
- The bottom **Deploys** history table now shows an **inline progress bar** on running rows too
- All additive (polls the existing `/compose/deploy-jobs`); nothing else changed. Verified end-to-end in a real browser (mocked a running job): banner shows the step + progress + Watch, and the nav badge reads "▶ 1"

---

## [2.0.181] - 2026-06-21

### Changed - one tabbed "Project hub" modal instead of scattered modals (Phase 2 of the cleanup)
- Opening a Compose project (View services) now shows **one organized modal with tabs** - **Overview, Source, Tools, Danger** - so it's clear what a project can do, all in one place (no more "which modal has what?"):
  - **Overview:** status + services table + working dir/config files + quick **Up, Down, Restart, Rebuild**
  - **Source** (git projects): the repo line, **⤓ Pull**, **↻ Redeploy...**, and the auto-deploy webhook
  - **Tools:** **Edit YAML, Project files, Terminal** (these launch the existing, unchanged editors/browser/terminal - nothing was rewritten or removed)
  - **Danger:** **Delete project**
- All actions reuse the existing functions/handlers, so **no functionality was lost or changed** - just consolidated. Verified end-to-end in a real browser: all four tabs render, tab-switching works, the Source tab keeps Pull/Redeploy wired, and the Tools buttons launch their tools

---

## [2.0.180] - 2026-06-20

### Changed - Compose list rows decluttered: Up, Down, "⋯ More" menu (Phase 1 of the cleanup)
- Each Compose project row had **~10 buttons** crammed in. Now it's just **▶ Up, ⏹ Down, ⋯** - the rest (Restart, Rebuild, Update-from-folder, Edit YAML, Project files, Terminal, View services, Delete) moved into a tidy **"⋯ More" dropdown**. **Nothing was removed** - every action is still one click away, the row is just clean
- The menu is `position: fixed` so the table's horizontal scroll can't clip it; items keep their `data-*` attributes so **all the existing handlers fire unchanged** (verified: View opens the detail modal, Edit opens the editor, menu closes on item-click and on outside-click). Verified end-to-end in a real browser - no functionality lost

---

## [2.0.179] - 2026-06-20

### Added - "?" help for the build flags in the deploy picker
- Each stack's flag row in the **"Choose what to deploy"** picker now has a **"?" icon** that opens a short explainer for **build / no-cache / pull / no-deps** (what each does + when to tick it - e.g. *no-deps* = touch only the selected service, don't restart its dependencies, protects data). Each flag also got a **hover tooltip**. Verified in a real browser: the "?" renders per stack and opens the "Build flags - what they mean" modal

---

## [2.0.178] - 2026-06-20

### Added - a dedicated "⤓ Pull" button + a git badge in the compose list
- **"⤓ Pull" button** in a Git project's detail modal (next to Redeploy): pulls the latest and **shows exactly what changed** since your last deploy (the changed file list) **without deploying anything** - your running containers stay untouched. If there are changes, a **"↻ Deploy these..."** button takes you straight into the change-aware picker (reusing the same pull, no second clone). Closing the modal drops the staged clone
- **Git badge in the list:** git-managed compose projects now show a small **git-branch icon next to their name** (tooltip "Git-managed"), so you can tell at a glance which projects come from a repo. The "view" (eye) action is unchanged - it's for all projects
- Verified end-to-end against a real repo: the git badge renders next to the git project, **⤓ Pull** opens a modal listing `frontend/app.js` changed with "nothing was deployed - containers untouched" + a "Deploy these..." path

---

## [2.0.177] - 2026-06-20

### Added - change-aware Redeploy: pull -> pick -> deploy only what changed (no more rebuilding everything)
- **Redeploy no longer auto-rebuilds the whole project.** Clicking **Redeploy** now: pulls the latest -> shows **what changed** -> opens the **same "Choose what to deploy" picker** as the first deploy, but **pre-selects only the stack(s) whose files changed**. Unchanged stacks (e.g. a backend with its database) start **unticked -> "no change, untouched"**, so their containers + data are never recreated. Tick/untick freely; the final call is yours
- **Pull-only is built in:** in that picker, **"Stage (deploy later)"** = pull the new files but **don't run anything** - then `Up` each stack from the list when you're ready. **"Deploy now"** = deploy just the selected stacks (`--no-deps`-friendly)
- Works the **same for Git and Folder** projects (reuses the shared picker + `deploy-folder-finish`); new `POST /:project/redeploy-prepare` clones with the project's stored creds, scans all compose files, and diffs against the last-deployed commit to map changed files -> affected stacks
- Verified end-to-end against a real git repo (backend/ + frontend/ each its own compose): a frontend-only change -> `redeploy-prepare` returns `affectedStacks: [frontend]` only; the browser picker opens with **frontend ☑ "● changed"** and **backend ☐ "no change, untouched"**. First redeploy after upgrading has no baseline yet -> all stacks selected (baseline recorded for next time)

---

## [2.0.176] - 2026-06-20

### Added - git-branch icon on the project detail modal's Git card
- The **Git** line in a compose project's detail modal (opened via the "View Services" eye) now shows a small **git-branch icon** before the `repo @ branch` text, so the Git source is visually clear at a glance

---

## [2.0.175] - 2026-06-20

### Changed - light theme shifted toward soft sky-blue (less grey)
- Pushed the light surfaces from neutral grey-blue toward a clearer **sky-blue tint** (more blue, less grey): page `#e2e8f1 -> #e0e9f6`, card/secondary `#e8edf5 -> #e8eff9`, hover `#d9e4f4`, elevated/modal `#eff4fc`, sidebar/header glass `rgba(214,222,234,.9) -> rgba(206,220,240,.92)`, sidebar var `#ccdcf0`. The blue channel now leads the red by ~22-34, so it reads blue rather than grey. Verified in a real browser: page `#e0e9f6`, sidebar `rgba(206,220,240,.92)`

---

## [2.0.174] - 2026-06-20

### Changed - light theme a touch deeper (calmer)
- Nudged the whole light palette ~3% deeper for a calmer feel: page `#e9eef5 -> #e2e8f1`, card/secondary `#eef2f8 -> #e8edf5`, hover `#dde4ee`, elevated/modal `#edf1f8`, sidebar/header glass `rgba(223,230,240,.88) -> rgba(214,222,234,.9)`. Depth hierarchy kept (sidebar/header darkest -> page -> cards lightest); text and inputs unchanged. Verified in a real browser: page `#e2e8f1`, sidebar `rgba(214,222,234,.9)`

---

## [2.0.173] - 2026-06-20

### Changed - light theme: soften the still-too-white sidebar, header & cards
- The light **sidebar and header were still near-white** - they use `--glass-bg` (not `--bg-sidebar`), which was `rgba(248,250,252,0.85)`. Toned it to a soft slate `rgba(223,230,240,0.88)` so the sidebar/header read as gentle blue-grey panels, not bright white
- **Card surfaces toned down** too (the stat cards, etc.): `--bg-card`/`--bg-secondary` `#f8fafc -> #eef2f8`, hover `#e5ebf3`, elevated/modal `#f2f5fa` (kept a touch lighter to pop above cards). Sidebar var `#dfe6f0`, header `rgba(223,230,240,0.85)`. Inputs stay white for clarity
- Net: nothing in light mode is bright white anymore - a calm, cohesive blue-grey with subtle depth (sidebar/header < page < cards). Verified in a real browser: sidebar/header `rgba(223,230,240,0.88)`, cards `#eef2f8`

---

## [2.0.172] - 2026-06-20

### Changed - light theme is now a soft blue-grey (Slate) too, no harsh white/black
- Reworked the **light theme** to match the new Slate family: **no pure white** anywhere and **no near-black text**, so it's far easier on the eyes. The page is a soft cool off-white (`#e9eef5`), card/modal surfaces are slate-50 (`#f8fafc`) - slightly lighter than the page for gentle depth - the sidebar a touch deeper (`#e3e9f1`), inputs stay white for clarity, text moves to slate tones (`#1e293b` / `#475569` / `#64748b`), and borders/glass pick up a slate tint. The blue accent (`#2563eb`) is unchanged. Light and dark now share one cohesive blue-grey look
- Verified in a real browser (forced `data-theme="light"`): page `#e9eef5`, text slate-800, soft and readable

---

## [2.0.171] - 2026-06-20

### Changed - dark theme is now a softer blue-grey (Slate), easier on the eyes
- Replaced the near-black, neutral dark palette with a balanced **blue-grey (Tailwind Slate)** one - a proper dark mode that isn't pure black, so it strains the eyes less. Main content is **slate-900 `#0f172a`**, the sidebar a touch darker (`#0b1120`) for subtle depth, card/modal/input surfaces **slate-800 `#1e293b`** family, and text shifts to slate tones (`#e2e8f0` / `#94a3b8` / `#64748b`). The blue **accent** (`#3b82f6`) is unchanged - Slate + Blue is a natural pair. Light theme untouched. Tunable lighter/darker/cooler on request

---

## [2.0.170] - 2026-06-20

### Changed - softer main content background (less eye strain)
- The main content area was near-black (`--bg-primary: #09090b`), which is harsh against light text. Lifted it **~3%** to `#101013` (rgb 9,9,11 -> 16,16,19) so it's easier on the eyes. The **sidebar stays darker** (its own `--bg-sidebar` is unchanged) for a subtle, pleasant contrast; the light theme and other surfaces are untouched

---

## [2.0.169] - 2026-06-20

### Fixed/Changed - deploy log console: no more black screen on re-open, bigger + readable
- **Fixed the black screen.** Re-opening a *finished* deploy's "view log" used to show the log for a split second then go blank - the poll loop wrote the log, broke, and **immediately disposed the terminal**. Now the terminal is disposed **only when the modal is actually closed** (X / backdrop / Close), so a finished job's log stays on screen
- **Bigger, more readable console.** The modal is now wide (`min(1080px, 95vw)`) with a **58vh** terminal (was a narrow ~600px box with 44vh), slightly larger font, and 50k-line scrollback
- **New toolbar:** **⛶ Fullscreen** toggle (fills the viewport + refits), **⬇ Download** the whole log as `<project>-deploy.log`, and **📋 Copy** the log - so long logs are read/searched/saved instead of squinting
- Verified end-to-end in a real browser: re-opened a finished job -> terminal stays alive (`#dl-term .xterm` present), log visible, modal 1080px, all three toolbar buttons present
- Note: logs still live in memory (30-min TTL, cleared on restart). **Persisting deploy logs to SQLite** (survive restart/TTL + a deploys history) is a separate follow-up

---

## [2.0.168] - 2026-06-20

### Added - redeploy now auto-shows what changed (which files were pulled)
- When you **Redeploy** a Git-managed compose project, the live console now **automatically prints what was pulled** - a `📦 Changes pulled (oldSHA -> newSHA)` block listing the changed files (`✚ added, ✎ modified, 🗑 deleted`) plus a `N files changed, +X −Y` stat - **before** the deploy steps run. No extra button; it's part of the redeploy.
- How: each Git deploy now records the **deployed commit SHA** in the project's git metadata (`.dockgate-git.json` -> `deployedCommit`). On the next redeploy DockGate clones the new HEAD, fetches the previously-deployed commit's tree, and runs `git diff --name-status` / `--shortstat` between them - streamed into the deploy log. Works for local **and** remote deploys (the diff is computed in DockGate's staging clone, independent of the deploy target), over both SSH-key and token auth.
- Graceful: the **first** redeploy after upgrading just records the baseline ("changed files will show from the next redeploy"); already-latest shows "nothing new pulled"; a force-push/rebase that removes the old commit falls back to a clear note. Best-effort - never blocks the deploy. This SHA tracking is also the foundation for a future **Rollback**.

---

## [2.0.167] - 2026-06-19

### Changed - update check runs every 5 minutes (was 24h)
- The sidebar **UPDATE** badge check now runs every **5 minutes** instead of once per 24 hours - both the `setInterval` and the localStorage cache TTL (`dcc_update_last_check`) were 24h, so both moved to 5 min. This makes the badge **self-heal within 5 minutes** after a transient GitHub fetch failure (which previously cached "no update" and hid the badge for a full day), and surfaces a freshly published version much sooner. (The silent-on-fetch-error behaviour still writes a transient "false" but now expires in 5 min, not 24h)

---

## [2.0.166] - 2026-06-19

### Changed - per-project Terminal moved to the row action buttons
- The **🖥 Terminal** (open a shell in the project's folder) is now a button **in the Compose list's action row** (next to Edit YAML / Files / View Services), not buried inside the detail modal - one click from the list. Same behaviour (interactive shell `cd`'d into the project's working dir on the active server); cwd comes from the row's `workingDir`

---

## [2.0.165] - 2026-06-19

### Added - File Manager UI: edit, copy/cut/paste, move, folder download, recursive delete, multi-select
- The **Files** page (Activity > Files) is now a real file manager on the remote SSH server:
  - **Clickable breadcrumb** instead of a bare path box
  - **Open / edit a file in place** - click a file (or ✎) -> text editor modal > Save (binary/>2 MB -> download instead)
  - **Copy / Cut / Paste** - per-row 📋/✂ or via multi-select; Paste lands in the current folder (copy = `cp -a`, cut = `mv`); pasting into a file's own folder auto-names `-copy`
  - **Move** - Cut a file/folder, navigate, Paste (cross-directory move)
  - **Download a whole folder** as `.tar.gz` (↓ on a folder); files download as before
  - **Recursive delete** - deleting a folder removes it **with all contents** (root-owned Docker data dirs handled via the root-container fallback), with a clear confirm
  - **+ File** to create a new (then editable) file; **multi-select** checkboxes + a bulk bar (Copy / Cut / Delete selected)
- Verified end-to-end against a real SSH server: backend ops (list/read/write/copy/move/recursive-delete/`.tar.gz`/`/`-guard - 8/8) and the browser UI (navigate, breadcrumb, open editor loads file content, copy -> paste lands the item). Local-host file browsing is still the remaining gap (separate, needs a path jail)

---

## [2.0.164] - 2026-06-19

### Added - File Manager backend: copy, move, recursive delete (root-aware), edit, folder download
- Toward a **full** file manager, new SFTP/SSH backend operations + routes (`/api/files/*`):
  - **Read / Write** - `GET /read` + `POST /write` expose the existing `readFileText`/`writeFileText` so a file can be **opened and edited in place** (binary/oversized -> metadata only, 2 MB cap)
  - **Copy** - `POST /copy` (`cp -a`, recursive + preserves attrs); pasting into a file's own folder auto-suffixes `-copy`
  - **Move** - `POST /move` (`mv -f`, works across directories)
  - **Recursive delete** - `DELETE ?recursive=1` removes non-empty folders; when **root-owned** Docker data dirs block the SSH user it falls back to a throwaway **root container** (`docker run --rm -v <parent>:/t alpine rm -rf`), guarded to ≥3-segment paths so a system/home root can never be wiped
  - **Folder download** - `GET /download-folder` streams a whole directory as a `.tar.gz`
- All shell ops reuse `remote-compose`'s `execRemote` + `shq` (single-quoted, injection-safe - verified). Frontend wiring (edit modal, copy/cut/paste, move, folder download, breadcrumb) lands next

---

## [2.0.163] - 2026-06-19

### Fixed - "Password field is not contained in a form" on Settings > Security
- The **Change Password** fields (current / new / confirm) were rendered loose on the page, so Chrome logged **"Password field is not contained in a form"** three times. They're now wrapped in a real `<form>` with a hidden `username` field (`autocomplete="username"`) so the browser's password manager can associate the change, and submit is handled in JS (`preventDefault`) so it never reloads. The earlier `showModal` form-wrap only covered modal fields; this was the one inline page form left

---

## [2.0.162] - 2026-06-19

### Added - per-project terminal: open an interactive shell right in a project's folder
- **Compose project detail modal now has a "🖥 Terminal (in this folder)" button.** Click it -> an interactive shell opens **in that project's working directory** on the active server: remote project > SSH shell `cd`'d into the remote folder; local project -> a PTY in the DockGate container `cd`'d into the working dir. So you can run `docker compose`, `ls`, `git`, edit files, etc. right where the project lives, instead of navigating there by hand
- Reuses the existing host-terminal socket channel (`hostterm:*`); `hostterm:start` now accepts an optional `cwd` - local validates it's a real dir (else falls back to home), remote `cd`'s into it on open with the path **single-quoted** so it can't break out of the command (injection-safe). Verified end-to-end through the real browser socket (pty starts in the target folder) + injection-safety of the remote `cd` quoting

---

## [2.0.161] - 2026-06-19

### Fixed - redeploy no longer wipes remote data, root-owned cleanup, DOM autocomplete warning
- **Remote redeploy no longer deletes the project folder first.** It used to `rm -rf` the remote folder for a "fresh" clone - but that folder holds the project's **runtime bind-mount data** (`./docker/volumes/postgres_data`, `caddy_data`, `redis_data`, ...) created by containers running as **root**, so the delete (a) would have **destroyed live data** and (b) failed with `Permission denied` because the SSH user doesn't own those root-created files. Redeploy now re-uploads the source over the existing folder -> **code changes land, runtime data survives, no permission error**
- **Explicit Delete / "Clean replace" now handle root-owned files.** When the SSH user can't `rm` a root-owned data dir, `removeRemoteDir` falls back to a throwaway **root Docker container** (`docker run --rm -v <parent>:/t alpine rm -rf ...`) - the Docker daemon runs as root, so it removes what `sudo` would, without needing sudo
- **DOM warning gone:** every input/textarea/select inside a modal form now gets `autocomplete="off"` (side-effect of the earlier password-in-form fix - Chrome then warned "inputs should have autocomplete attributes" on fields like `#gd-rpath`). One line in `showModal` sets it on all fields lacking it

---

## [2.0.160] - 2026-06-16

### Changed - clearer deploy console (visual stepper) + honest webhook section
- **Deploy console is now a visual stepper:** each stage is a numbered/status circle (① pending -> ● running, pulsing -> ✓ done -> ✗ failed) connected by a line, with the running step highlighted - so the sequence is obvious for both Git (`Clone > Transfer > Ensure network > Deploy stack(s)`) and folder (`Upload > Ensure network > Deploy stack(s)`), with the live terminal below
- **Webhook section is now honest + optional:** collapsed under "Auto-deploy webhook - optional", with a clear note that **manual Redeploy is the alternative**, and a **warning when the URL is localhost/LAN** ("GitHub can't reach it - needs a public URL"). So you know it won't fire on localhost, and that nothing auto-deploys unless you opt in

---

## [2.0.159] - 2026-06-16

### Added - "Stage (deploy later)" - upload/clone now, deploy when YOU click
- The "Choose what to deploy" picker (folder **and** Git) now has two buttons: **Deploy now** and **Stage (deploy later)**. **Stage** places the files (uploads to the server / promotes locally) and creates the networks, but **starts nothing** - each selected stack shows up in the Compose list as **down**, and you start it with **Up** (live console) whenever you're ready
- So nothing deploys "suddenly" - you control when each stack goes up, manually
- Backend: each selected stack is now **tracked even when not run** (per-stack deploy pointer, local or remote), the Compose list **merges down/staged local projects too** (not just remote), and `execComposeAction` resolves a staged local stack's working dir from its pointer. Verified live: staging returns `done`/`staged`, writes the per-stack pointer, runs nothing

---

## [2.0.158] - 2026-06-16

### Added - Git deploy is now the full folder-deploy experience (multi-stack picker)
- **Deploy from Git** no longer guesses a single compose file. It now: **clone -> scan -> "Choose what to deploy" picker** - exactly like Deploy from folder. You see every compose file in the repo and pick which one(s), which services, build/no-cache/pull/no-deps, reorder, and deploy **several as separate stacks** - all over the shared deploy pipeline (transfer to the chosen server folder + live console)
- Backend: new `POST /deploy-git-prepare` (clone into a staging session + scan) -> the existing `POST /deploy-folder-finish` with the plan. `runDeployJob` writes the git metadata (repo + the deployed plan) so **Redeploy / webhook re-clone and re-apply the same multi-stack plan** (`gitRedeployJob`), with a fresh remote folder each time
- Verified live: prepare cloned a real multi-compose repo and scanned all 4 compose files; finish ran the plan through the pipeline with per-step status
- The old single-shot `deploy-git` + `deploy-git-scan` endpoints remain for API/back-compat; the UI now uses the unified flow

---

## [2.0.157] - 2026-06-16

### Added / Fixed - Git deploy target folder, live transfer progress, DOM password warning
- **Git deploy now lets you choose the server folder.** When a remote host is active, Deploy-from-Git shows a **Folder on the server** input + **📁 Browse** (just like Deploy-from-folder) instead of always using `~/.dockgate/projects/<project>` - so it deploys where you pick. `deploy-git` accepts `remotePath`
- **The SFTP transfer step now streams progress** (`uploaded X/N files`) for both Git and folder remote deploys, so a big upload no longer looks frozen / "lost in between"
- **Fixed the `[DOM] Password field is not contained in a form` warning** globally: every modal body is now wrapped in a (layout-neutral) `<form>` with submit suppressed, so password fields (Git token, registry, SSH passphrase, etc.) are in a form without Enter reloading the page

### Note
- Full **multi-stack Git deploy** (after scan, the "Choose what to deploy" picker with per-service/build selection and several stacks - exactly like folder deploy) is the next step; this release adds the target-folder + transfer visibility.

---

## [2.0.156] - 2026-06-16

### Added - Git deploy: scan the repo and pick which folder/compose to deploy
- Deploy-from-Git no longer makes you guess the **Subdir**. A new **🔍 Scan repo for compose files** button does an ephemeral shallow clone and lists **every** compose file in the repo (with its services + whether it builds); pick one and it sets the subdir for you - so monorepos / repos with multiple compose files are obvious instead of blind
- Backend `POST /compose/deploy-git-scan` (clones to a temp dir, scans with the same name-agnostic detector as folder deploy, then cleans up). Verified live: scanned a public repo and found all 4 compose files with their services
- (Full multi-stack git deploy - deploy several of the detected compose files as separate stacks, like folder deploy's "Choose what to deploy" - is a follow-up; this ships single-stack pick first.)

---

## [2.0.155] - 2026-06-16

### Added - live console for compose lifecycle actions (no more silent freeze)
- **Up, Pull, Build, Rebuild** (and **Git Redeploy**) on a compose project used to block on a spinner/toast with no feedback - a rebuild could churn for minutes silently. They now run as **background jobs with the same live console** as deploy: a step that goes `⏳ running -> ✓/✗`, the real `docker compose` (and `git fetch`) output **streamed** into an xterm terminal, re-openable from **Deploys**, and survives closing the modal
- **Down / Restart** stay instant (toast) since they're fast
- Runtime-verified: the action endpoints return a job id, the job runs streamed and reports per-step status + errors. (Image pull on the Images page is a separate follow-up.)

---

## [2.0.154] - 2026-06-16

### Changed - "New Compose Project" is now self-explanatory
- The New Compose Project modal was unclear about what it actually does. It now opens with a one-line explainer: it **writes a docker-compose.yml from scratch and runs `docker compose up -d` on the active host** (named), the guided **+ Add a service** form **appends to the YAML**, and **the YAML box is what gets deployed** - with a pointer to use Deploy-from-folder / Git for existing projects
- Small label hints (project = the stack name; the YAML = what gets deployed). Edit/template modes are unchanged

---

## [2.0.153] - 2026-06-16

### Added - Git deploy now has a live console (per-step status + terminal)
- "Deploy from Git" used to just freeze on **"Cloning & deploying..."** with no feedback. Now it runs as a **background job** with the same **live console** as folder deploy: per-step status (**git clone -> transfer to server -> docker compose up**, each `- -> ⏳ -> ✓/✗`) and the real-time output in an **xterm.js terminal** - so you see the clone progress, the SFTP transfer, and the compose output as they happen, and can close the modal while it keeps running
- `git clone --progress` is **streamed** live (verified); the deploy survives closing the modal and is re-openable from **Deploys -> view log**
- The auto-redeploy **webhook** is still created (copy it from the project ▸ details)

---

## [2.0.152] - 2026-06-16

### Added - "Test key ↔ repo" before deploying
- New **`POST /api/ssh-keys/:id/test`** + a **Test** button in the Git-deploy modal (SSH-key mode): runs `git ls-remote` with the selected key against the repo URL - no clone, no side effects - and tells you **"✓ repo reachable"** or **"key not authorized - add the public key"** so you confirm the key works *before* deploying
- Verified live against real GitHub: an unauthorized key is cleanly classified as auth-failed (and this proves the whole SSH-key transport - materialize -> `GIT_SSH_COMMAND` -> git-over-SSH - reaches GitHub correctly; an authorized key would clone)

---

## [2.0.151] - 2026-06-16

### Added - Git deploy via a stored SSH key + transfer-to-server (Model A)
- **Deploy from Git** now has an **Auth** selector: **SSH key (from the store)** or access token. Pick a named key (v2.0.149/150) and clone over SSH with `git@host:owner/repo.git` - no PAT pasted, no token in the URL. The key is materialized to a temp 0600 file only for the clone, then shredded; `keyId` (not a token) is stored in the project's git meta and reused for redeploy/webhook
- **Remote git deploy now transfers the files to the server (Model A):** when a remote SSH host is active, DockGate clones in its own container, **SFTPs the tree to the host, and runs `docker compose up` there** - so bind-mounts and build contexts resolve on the remote, fixing the old `DOCKER_HOST=ssh` path where the cloned files stayed on DockGate. Redeploy re-transfers + rebuilds. Local deploys are unchanged
- Backward compatible: token-based and public-repo deploys still work

> **Note:** the SSH-key clone + remote transfer are verified for the key-store mechanics (encrypted-at-rest, 0600, shred), syntax, and the SSH command shape - but the **end-to-end private-repo clone + transfer must be tested live** against a real private repo + remote server.

---

## [2.0.150] - 2026-06-16

### Added - SSH Keys management UI (Settings > SSH Keys)
- New **Settings > SSH Keys** tab to manage the named key store from v2.0.149: **Generate** a keypair (ed25519 / RSA-4096), **Import** an existing private key, **view/copy the public key** (with guidance - add to a machine account for many repos, or a single repo's Deploy Keys), and **delete**
- After generating/importing, the public key is shown immediately with a one-click Copy, so you can paste it into GitHub/GitLab/Gitea right away
- The private key is never shown or downloadable - only the public key + fingerprint
- Next: wire these keys into Git deploy (clone in DockGate -> transfer to the server -> deploy)

---

## [2.0.149] - 2026-06-16

### Added - named SSH key store (backend, Coolify "Private Keys" model)
- New reusable **SSH key store** so you create named keypairs once and reuse them (git deploy keys / machine-user keys for many repos) instead of pasting a token per project
- New module `server/ssh-keys.js` + `ssh_keys` table + `/api/ssh-keys` routes: **generate** (ed25519 default, rsa-4096 fallback - via `ssh-keygen`, so the key is in the OpenSSH format git/ssh need), **import** an existing private key (derives the public key), list, rename, delete
- **Security:** the private key is **AES-256-GCM encrypted at rest** (reuses `auth/secrets.js`), **never returned by the API** (only public key + fingerprint), and only ever written to a temp **0600** file during use, then **shredded** (overwrite + unlink). Verified end-to-end: ed25519 generates a usable key, stored as `enc:v1:...` (not plaintext), materialized at mode 600, shredded after
- The management UI + git-deploy-via-key (clone in DockGate -> transfer to the server) land in the next releases

---

## [2.0.148] - 2026-06-16

### Added - per-service rebuild/update + reorder stacks in the deploy picker
- **Rebuild one service, not the whole project.** The Compose row **Rebuild** button now asks *which* services to rebuild (checkboxes from the project's services, all ticked by default). Picking a subset runs `docker compose up -d --build --force-recreate --no-deps <svc>` - so only that service is rebuilt+recreated and the others are left running, untouched (verified: the chosen service gets a new container, the rest keep the same one)
- **Same for Update-from-folder.** After re-uploading the folder, you choose which services to rebuild - re-upload everything, rebuild only what you picked
- Backend: `POST /compose/:project/rebuild?services=a,b` and the folder-update flow accept a service list (validated, safe charset, `--no-deps`)
- **Reorder stacks in "Choose what to deploy".** Each compose-file card now has ▲/▼ buttons - the deploy order (top -> bottom) follows how you arrange them, so the "3 folders, deploy in my order" case is fully controllable

---

## [2.0.147] - 2026-06-16

### Fixed - three issues with remote folder-deployed projects + the action buttons

- **Edit Compose came back empty for remote projects.** `GET/PUT /compose/:project/file` only read DockGate's local managed dir - which for a remote folder-deploy holds just the `.dockgate-deploy.json` pointer, not the compose file (that lives on the server). Now both are **remote-aware**: the compose YAML is read/written **over SFTP on the server**, validated and (re)applied there - matching how the Files browser already worked
- **Files browser failed with "permission denied".** `listTree` aborted the whole listing the moment any subdirectory couldn't be read (a root-owned bind-mount dir, `.ssh`, etc.). It now **skips an unreadable subdirectory and keeps listing the rest** - one restricted folder no longer kills the browser. (If a project was deployed into a home directory like `/home/ubuntu` rather than a dedicated subfolder, re-deploy it to its own folder so the browser isn't walking the whole home dir.)
- **Action buttons overflowed/overlapped the status column.** The Compose row packs 9 actions (Up/Down/Restart/Rebuild/Update/Edit/Files/View/Delete) into `.td-actions`, which was `display:flex` with no wrap - so on narrower widths they spilled over and hid behind neighbouring cells. Added **`flex-wrap: wrap`** so they wrap cleanly instead

---

## [2.0.146] - 2026-06-16

### Added - in-app "?" help for folder deploy
- Clickable **"?" help badges** in the **Deploy from folder** modal and the **Choose what to deploy** picker open a full step-by-step **guide**: how upload works (local vs remote, the ~50 MB limit), what each picker option does (include/exclude, services, build / no-cache / pull / no-deps, stack name, external networks), the multi-stack "3 folders each with its own compose" flow, and tips (unresolved `${VAR}`, re-deploy, secret-handling caveat)
- No need to guess what a toggle does - click the badge and read it

---

## [2.0.145] - 2026-06-16

### Added - folder deploy: "Choose what to deploy" selection UI
- After you upload a folder, DockGate now **scans it and shows a picker** (instead of silently auto-running the first `docker-compose.yml`): every detected compose file is a card you can include/exclude, with **per-service checkboxes** (deploy all or just some), **build / no-cache / pull / no-deps** toggles, and an editable **stack name**
- **Multiple compose files = multiple stacks** - exactly the "I upload 3 folders, each with its own compose" case: each file deploys as its own project from its own directory, top -> bottom, with **external networks created first** (collected from the scan, each with a create checkbox)
- The deploy runs through the live **per-step status + terminal** from v2.0.142-144, so you watch each network and each stack go green in order
- Update-from-folder is unchanged (re-uploads the existing remote project); cancelling the picker drops the staged upload

---

## [2.0.144] - 2026-06-16

### Added - folder deploy: scan for ALL compose files + a multi-stack deploy plan (backend)
- New **`POST /compose/deploy-folder-scan`**: after an upload, scans the whole staged tree (recursive, **name-agnostic** - any `*.yml`/`*.yaml` with a `services:` key, so `docker-compose.app.yml`, `infra/stack.yml`, etc. are found, not just the 4 standard names) and returns each compose file's **services, external networks, and whether it builds** (via `docker compose config --format json`). Skips `node_modules`/`.next`/`dist`/`.git`
- **`POST /compose/deploy-folder-finish`** now accepts an optional **`plan`**: `{ createNets[], stacks: [{ name, composeFile, services[], build, noCache, pull, noDeps }] }`. Each stack deploys as its **own compose project** from **its own directory** (so relative paths/build contexts resolve), with the chosen services + build flags, in order - answering "3 folders, each its own compose"
- External networks in `createNets[]` are **ensured (idempotent) before** the stacks come up, so `external: true` networks no longer fail the deploy
- Each plan step (`ensure network ...`, `deploy <stack>`) is a tracked **status step** + streams live (builds on v2.0.142/143). Fully backward compatible - no `plan` -> the existing single-compose auto-detect path is unchanged
- The selection **UI lands in the next release** (this is the backend)

---

## [2.0.143] - 2026-06-16

### Added - deploy console shows per-step status + a real terminal
- The re-openable **"view log"** (Deploys console) now renders the job's **per-step status** - `clean / upload / deploy`, each with a live `- pending -> ⏳ running -> ✓ done / ✗ failed` indicator - so you can see exactly **where** a deploy/update is, not just a phase word
- The log itself now renders in a real **xterm.js terminal** (instead of a plain `<pre>`), so docker's `\r` progress bars and ANSI colors display correctly instead of piling up as garbled lines; falls back to a `<pre>` if xterm isn't loaded
- The Deploys console row now shows a compact **step progress** count (e.g. `up (2/3)`)
- Builds on v2.0.142's live streaming - together: live, terminal-accurate output **with** step indicators

---

## [2.0.142] - 2026-06-16

### Fixed - deploy "view log" now streams live instead of freezing then dumping
- A folder deploy/update ran `docker compose up` with a **buffered** call (`execFileAsync` / SSH exec collected-then-returned), so the deploy console showed `Running docker compose up...` and then **nothing for the whole build** (looked frozen), then dumped the entire output at once at the end
- Compose output now **streams line-by-line into the job log as it arrives** (local via `spawn`, remote via the SSH exec `data` handler), so the existing log viewer shows build/pull progress live. The buffered path stays unchanged for every other caller (create/edit/git/up/down/restart)
- Backend also now tracks **per-step status** on each deploy job (`steps[]` = clean / upload / deploy, each `pending -> running -> done/failed`) and returns it from `GET /compose/deploy-job(s)` - the UI status indicators land in the next release

---

## [2.0.141] - 2026-06-13

### Fixed - cooldown 0 now means "alert on every occurrence" (consecutive events were dropped)
- Each alert rule has a per-event **cooldown** that suppresses repeats of the same event for the same container (anti-spam, so a crash-loop doesn't flood you). But **0 didn't actually disable it** - a chain of `|| 5` / `Math.max(1, ...)` / `min="1"` turned 0 back into 5, so doing the same thing several times in a row sent only the first alert and silently dropped the rest
- Now **cooldown = 0 -> no throttle, every occurrence is sent.** Fixed end-to-end: the monitor's throttle check (central + agent), the rules API (accepts 0), and the Alert Rules input (`min=0`, with a "0 = every" hint). Non-zero cooldowns still throttle exactly as before (verified)

---

## [2.0.140] - 2026-06-13

### Added - notifications for start / pause / unpause
- The monitor only watched die/restart/unhealthy, so **pause, unpause and start produced no alert**. Added three new rules - **Container Started**, **Container Paused**, **Container Resumed** - visible (and toggleable) under Settings > Notifications > Alert Rules
- **Container Started is debounced** (~3s) and cancelled by a following `restart`, so a `docker restart` is still a single "Restarted" alert - not Started + Restarted. Verified on a real daemon: start -> 1, pause+unpause -> 2, restart -> 1
- Applied to both the central monitor and the agent. Note: *Container Started* fires on every container start (including each `docker run`/deploy), so it can be chatty - disable that one rule if you only want stop/crash/restart
- New rules auto-propagate to installed agents via the existing Save Rules -> sync (v2.0.137)

---

## [2.0.139] - 2026-06-13

### Added - change the admin password from the UI
- New **Settings > Security > Change Password** (current + new + confirm). Until now the admin password could only be set once at first-run setup - there was no way to change it short of editing the database
- Backend `POST /api/auth/change-password` verifies the active session and the current password (scrypt), enforces the 8-char minimum, re-issues the session cookie so you stay logged in, and is rate-limited + audit-logged. Single-admin model unchanged (still one password, no usernames yet)

---

## [2.0.138] - 2026-06-13

### Fixed - a container restart is now ONE alert, not "Stopped" then "Restarted"
- `docker restart` emits `die -> ... -> restart` (and an unresponsive container is SIGKILLed = exit 137), so a single restart used to arrive as **two** notifications: *Stopped/OOM* then *Restarted*. The `die` alert is now **debounced ~3s**; if a `restart` event for the same container follows, the die alert is cancelled and only **Restarted** is sent
- A real stop / crash / OOM (no restart follows) still alerts - just ~3s later. Fixed a race where the die handler's log-fetch ran before the debounce was registered (logs are now fetched lazily when the debounce fires, so the cancel is reliable)
- Applied to both the central monitor and the agent; **runtime-verified on a real daemon**: restart (graceful & SIGKILL'd) -> 1 alert, plain stop -> 1 alert

---

## [2.0.137] - 2026-06-13

### Added - central rule/channel changes now auto-propagate to installed agents
- Agents bake their rules + channel into env at deploy time, so a central edit didn't reach them until you manually re-pushed each one. Now **saving Alert Rules / SMTP / Telegram automatically re-pushes the new settings to every installed agent** (`POST /api/agent/sync` -> reconfigures only the hosts that actually have an agent running) with a live progress modal. No per-agent clicks
- Silent when no agents are installed. So e.g. disabling **Container Unhealthy** centrally now takes effect on the agents too, not just the central SSH monitor

---

## [2.0.136] - 2026-06-13

### Fixed - notifier deploy modal now has a Close button + a clear finished state
- The "Notifier agent - deploy" log modal always shows a **Close** button (highlighted when the job ends), and the status line turns a bold **green ✓ Completed** / **red ✗ Failed** / **amber ⚠ Completed with errors** so it's obvious the deploy finished - previously the footer was empty and the status was a muted, easy-to-miss line

---

## [2.0.135] - 2026-06-13

### Fixed - notifier agent now installs with zero manual steps (runtime-tested)
- **DockGate auto-builds the agent image on first install** - if `dockgate/notifier-agent:1.0.0` isn't on a registry or DockGate's local daemon, the deployer builds it from the bundled `notifier-agent/` context, then ships it to the target via save -> load over SSH. No more "image does not exist / build it first" - you never run `docker build` by hand
- **Agent runs as root** so it can read the host Docker socket. Runtime testing surfaced `EACCES /var/run/docker.sock` under the previous non-root `USER node` (the `node` user isn't in the host's `docker` group, which varies per host). The socket stays mounted read-only with `no-new-privileges` + memory/cpu caps and no published ports
- **Verified end-to-end on a real daemon:** image builds (251 MB), container starts, connects the Docker event stream (`/healthz` -> 200 `streamConnected:true`), and a real container crash is classified and dispatched to the channel (the only failure in the smoke test was the dummy Telegram token, as expected)

---

## [2.0.134] - 2026-06-13

### Added - notifications now include the container's recent logs (the WHY)
- **Crash, OOM and Unhealthy alerts now carry the last ~40 lines of the container's logs** - so you can see *why* it failed without SSHing in. Email gets a dark "Recent container logs" block; Telegram appends a trimmed `<pre>` snippet. Logs are HTML-escaped, size-capped, and only fetched for failures (a clean exit-0 stop adds none)
- Applied to **both** the central monitor (`event-monitor.js`) and the on-host **agent** (`notifier-agent/`), kept byte-in-sync
- Note on "Container Unhealthy, Failing Streak N": this fires when the container's **Docker HEALTHCHECK** command fails N times in a row - the app may still serve traffic while the *healthcheck itself* is misconfigured (wrong port/path, missing curl/wget, too-short start period). The attached logs + the existing health-check output are there to diagnose exactly that

---

## [2.0.133] - 2026-06-13

### Changed - Edge Notifier: "Install on servers..." now lets you pick which servers
- The single **Install on servers...** button opens a server picker (checkbox list, with each server's current agent status + a "Select all"), so you choose exactly which servers to deploy to - instead of an all-or-per-row-only flow. Already-installed servers start unchecked. Installs the selected set via the existing `serverIds` fan-out

---

## [2.0.132] - 2026-06-13

### Added - Edge Notifier agent (outbound-only per-server notifications)
- **New `notifier-agent/` image** - a tiny, **outbound-only** container DockGate deploys onto each managed server. It mounts that host's `/var/run/docker.sock` **read-only**, watches the local Docker events, and sends alerts **directly** to Telegram/SMTP (the same channels you configured in DockGate). It's a faithful DB-free port of DockGate's own notification engine (`event-monitor`/`templates`/`telegram`/`mailer`), config injected as container ENV. **No inbound ports** (only a loopback healthcheck), works **behind NAT**, and keeps alerting even if DockGate is offline
- **Settings > Notifications > Edge Notifier** - a per-server table: **Install / Start-Stop / Update / Remove**, plus **Install on all servers** (fan-out with a live, re-pollable deploy log). Shown only when a channel is configured
- **Per-server channel override** - a different Telegram bot/chat or SMTP per host (or fall back to the global channel). Saving recreates that host's agent to apply the change. Stored encrypted at rest
- **One watcher per host, never two** - installing the agent on a host stops DockGate's central `EventMonitor` for it (no duplicate alerts); removing/stopping it resumes the monitor
- Backend: `/api/agent/*` (status/install/update/reconfigure/install-all/remove/power/job/channel), a per-host deployer (`createSshClient` -> pull or airgapped save -> load -> recreate with the read-only-socket spec), and re-openable jobs (`agent_jobs`)

### Security
- **`smtp_config` secrets are now encrypted at rest** - the Telegram bot token and SMTP password join SSH/registry passwords under AES-256-GCM (`auth/secrets`). Decrypt-on-read, encrypt-on-write; idempotent and plaintext-safe, so existing configs keep working. Per-server channel overrides are encrypted too
- The agent runs non-root with `no-new-privileges`, a read-only Docker socket, memory/CPU caps and **no published ports**

---

## [2.0.131] - 2026-06-13

### Fixed - template logo proxy: fewer 400/502 console errors
- **Backend** (`/api/templates/logo`): the server-side fetch now sends a real browser **`User-Agent`** (and a broader `Accept`). Hosts that `403` a bare server fetch - Twitter/X CDN (`pbs.twimg.com`) and a few app sites - now serve their logo, so those **502s are recovered**
- **Frontend** (App Templates): `logoSrc()` now validates the logo URL with `new URL()` first and returns nothing for a **malformed entry** (e.g. a catalog logo like `https://].io/...`) - so DockGate no longer fires a doomed request that logged a **400**; the card falls back to the generic template icon instead
- Remaining 502s are genuinely unreachable third-party logos (404 / DNS / >8s timeout) and are still hidden cleanly by the `<img onerror>` handler - these are external-host issues, not a DockGate fault

---

## [2.0.130] - 2026-06-13

### Removed - Docker Swarm (entirely)
- **Docker Swarm support is fully removed** - no one was using it and it could not work for the common topology (a local/NAT'd manager that internet VPSes can't reach). Gone: the Deploy -> **Swarm** tab and the whole swarm page (Services, Stacks, Nodes, Secrets, Configs, Initialize, Join-a-node), the **New Swarm Service** modal, and the cross-module "Deploy to Swarm" / "Deploy as Stack (Swarm)" handoffs in the Run modal, Images, Compose editor and App Templates
- **Backend:** removed the entire `/api/swarm/*` route module and all 23 swarm/service/node/stack/secret/config functions from `server/docker.js` (plus their exports and the swarm-only `getActiveServerHost` helper). Shared infrastructure (`createSshClient`, `getActiveServerId`, `buildCliEnv`, `invalidateCache`, the docker Proxy) is untouched - Compose, remote SSH hosts, provisioning and every other feature keep working
- **Files deleted:** `server/routes/swarm.js`, `public/js/pages/swarm.js`, `public/js/swarm-service-modal.js`. The overlay-network note on the Networks page was reworded to drop the Swarm framing (the `overlay` driver itself stays)
- Zero swarm remnants remain (`grep -ri swarm` over `server/` + `public/` is clean); all 40 pure-logic unit tests still pass and every edited file is syntax-clean

---

## [2.0.129] - 2026-06-13

### Added - tests for the new log/catalog logic + audit-coverage verified
- New unit tests: host-logs path/unit **validators** (injection + traversal rejection, `/var/log`-only), the **optional**-item flag (swap / docker-group), **alwaysRun** (System update), and that **SSH hardening is safe** (no `PasswordAuthentication`/`PermitRootLogin` disable, sets `MaxAuthTries`/`X11Forwarding`). **40 pure-logic tests** total (was 33)
- Verified that **every mutating server-management action is written to the audit log** - provisioning (start/finish), service start/stop/restart/enable/disable, config write, fail2ban/ufw ops, grant-docker, and server add/edit/delete/switch. No gaps (only the read-only connection test is, correctly, not audited)

---

## [2.0.128] - 2026-06-13

### Fixed - optional steps no longer nag as "missing" (swap, docker-group)
- **Swap** (an OOM safety net - most cloud VPSes ship without it) and **docker-group** (sudo-less `docker` convenience; pointless when you connect as root) are genuinely optional, but were shown perpetually as "missing" with a "Set up N missing -> " nag - the same problem System update had
- They're now marked **optional**: rendered as "optional, not installed" (neutral), excluded from the missing count and the Needs-setup banner. Provisioning still installs them when a preset includes them (Full / Custom). If your "missing" item is a *required* one that's wrongly flagged, it's likely a passwordless-sudo detect issue - check the Components list

---

## [2.0.127] - 2026-06-13

### Improved - console Overview: zoned grid layout + auto-refresh (P4.15, P4.20)
- The Overview is now organised into clear **zones** instead of one long stack: a readiness banner on top, a **two-column row (Docker | Components)**, then the live host-metrics dashboard full-width below. Components render as compact rows (status icon + label + state) rather than a wall of cards - much tidier
- The **Docker counts auto-refresh every 30s** (self-terminating when you leave the view; skipped while a modal is open or you're typing); host metrics keep their own 5s tick. The readiness scan stays one-shot (slow + rarely changes)

---

## [2.0.126] - 2026-06-13

### Changed - SSH hardening is now lockout-proof (no password / root-login disable)
- "SSH hardening" no longer disables password authentication or root login - those lock out password-based servers (e.g. a default DigitalOcean root+password VPS) and were the feature's main footgun (a full adversarial review confirmed the lockout vectors). It now applies only **non-lockout** hardenings: `MaxAuthTries 3`, `LoginGraceTime`, `PermitEmptyPasswords no`, `X11Forwarding no`, and an idle timeout (`ClientAliveInterval`/`ClientAliveCountMax`)
- It runs on **key OR password** servers and can never cut your login; brute-force is covered by the fail2ban step. The drop-in **self-cleans** if `sshd -t` rejects it; detect/verify now key off our own directive (`MaxAuthTries 3`) so a partial/external state can't false-report; and RHEL gets the same directives as Debian. No longer `requiresKey`; risk downgraded to **low**. (Daemon start/stop/restart and the raw config editor in the Manage tab stay key-gated.)

---

## [2.0.125] - 2026-06-13

### Added - console Logs: view ANY log on the host (discovered)
- The Logs tab dropdown is no longer a fixed list of four. It now **discovers** and offers every **systemd service unit** (`journalctl -u`, e.g. fail2ban / docker / ssh) and every **file under `/var/log`** (`tail`, e.g. fail2ban.log / ufw.log / nginx), grouped under Services / Files - plus the curated System quick-picks (journald / kernel / auth / syslog / boot)
- `GET /:id/host/log-sources` discovers them; the read endpoint accepts `source` / `unit` / `file`. Unit names are validated to a no-metacharacter charset and file paths to a `/var/log`-only, no-traversal pattern before being used (injection-safe)

---

## [2.0.124] - 2026-06-13

### Improved - clearer selection in Setup (✓ badge instead of a faint checkbox)
- Selected items were marked only by a disabled native checkbox, which renders greyed/faint - you couldn't tell what was selected. Selected items now show an **accent ring + tinted background + a "✓ selected" badge** (under a preset, where selection is read-only); in **Custom** the checkbox is shown with an accent colour and stays interactive. The selection is now unmistakable

---

## [2.0.123] - 2026-06-13

### Improved - Setup presets show which items they install
- Selecting a preset (Just Docker / Secure baseline / Full) now **ticks and rings the exact component cards** that preset will install, so you see the selection before running - not just an opaque preset name. Items are read-only under a preset; switch to **Custom** to choose individually (the current ticks carry over as a starting point). The risky-steps confirmation reflects the ticked high-risk items

---

## [2.0.122] - 2026-06-13

### Fixed - server dropdown unreadable in dark mode
- The header server switcher's open dropdown showed its options on the OS-default (white) background - unreadable in dark mode, made worse by the select being transparent. The options now use the theme's card background + primary text colour, so the server list reads correctly in both dark and light themes

---

## [2.0.121] - 2026-06-13

### Changed - header server count + Infrastructure Servers/Add split into tabs
- The header server switcher now shows a **count badge** (total registered servers, with a remote breakdown in the tooltip) next to a wider, cleaner dropdown
- **Infrastructure > Servers** is now two tabs - **Servers (N)** (the list) and **+ Add SSH server** (the form) - so the add form no longer sits permanently open beneath the table. Both views stay in the DOM (visibility toggle), so the existing handlers keep working

---

## [2.0.120] - 2026-06-13

### Fixed - "System update" no longer shows as "missing"
- The **System update** step always read "missing" in the Setup / Overview scan because it has no detectable installed state - its `detect` is intentionally `false` so it always runs (you cannot idempotently detect a fully-upgraded system, new upgrades appear constantly). It is now marked as an **action** (`alwaysRun`) and shown as **"runs every time"** (neutral info badge), and excluded from the missing count. Provisioning still always runs it

---

## [2.0.119] - 2026-06-13

### Fixed - host metrics refresh in place (no full page rebuild every 5s)
- The live host monitor rebuilt its entire DOM subtree on every 5-second poll, which made the whole section flicker, jumped the scroll position and collapsed any expanded part on each refresh
- It now builds the structure **once** and on each tick only **updates the values in place** - KPI tiles (value + threshold colour), usage bars (width + colour + label), the System grid, network footer and the trend chart. Only the genuinely variable lists (open ports / disks / top processes) re-render, and each in its own isolated container. The page no longer flickers when metrics refresh

---

## [2.0.118] - 2026-06-13

### Changed - dashboard reflects the active server: host metrics + Docker (not just Docker)
- When the **active server** (header SRV dropdown) is a remote SSH host, the Dashboard now leads with that server's **host metrics** - CPU / memory / disk / swap / load / uptime, the trend chart, open ports and top processes - above the existing Docker overview. So the dashboard shows the *whole* active server (host + Docker), matching DockGate's server-management direction
- It shows **only the active server** (switch servers in the header to change it), not a fleet. Local stays Docker-only (host metrics need the `/proc` mount, deferred). Reuses the console's host monitor (its own 5s poll, self-terminating); the subtitle names the active server

---

## [2.0.117] - 2026-06-13

### Changed - nicer tabs everywhere (segmented control)
- The tab component (used by the consolidated sections, the server console, Infrastructure, Settings, Builds, Swarm, container detail, terminal...) was a small, flat underline. Redesigned as a **segmented control**: a rounded track with the active tab raised as a pill (accent text + card background + soft shadow), larger text (13.5px / 600 weight) and a subtle hover background
- `.tabs/.tab` and `.tab-bar/.tab-btn` now share a single definition, so every tab bar in the app looks consistent

---

## [2.0.116] - 2026-06-13

### Changed - sidebar consolidated: 17 entries -> 7 (tabbed sections)
- The nine separate Docker sidebar items are now three **tabbed sections**: **Resources** (Containers / Images / Builds / Volumes / Networks), **Deploy** (Compose / App Templates / Swarm), **Activity** (Logs / Terminal / Events / Files / Audit). Sidebar is now **Overview** (Dashboard), **Docker** (Resources / Deploy / Activity), **Server** (Infrastructure / Server Console), **System** (Settings) - keeping server-management visually balanced against Docker instead of buried under a 9-item list
- A generic `renderTabbedSection` wrapper hosts the existing page routes as tabs **without rewriting any page**: it invokes each route's handler into a sub-container, runs that handler's cleanup on tab switch, deep-links the sub-tab (`#/resources?tab=images`), and bumps the nav id on switch so the previous tab's pollers self-stop. Cross-section links and boot/restore remap onto the section + tab

---

## [2.0.115] - 2026-06-13

### Added - Docker resource counts in the console Overview (PHASE 4)
- The server console Overview now shows the remote server's **Docker** counts (Containers / Running / Images / Volumes / Networks) via `GET /api/servers/:id/docker/summary` (a per-server dockerode client - does not change the active server)
- Best-effort: a separate fetch with a 12s timeout that doesn't block the readiness + host-metrics view, and is omitted if the remote Docker isn't reachable

---

## [2.0.114] - 2026-06-13

### Added - monitoring insight bridges (PHASE 4)
- The host monitor now surfaces actionable insight cards from the live readings: **disk ≥ 85%** -> click to open Docker Cleanup; **memory ≥ 90% with no swap** -> click to open Setup (add a swap file); **CPU ≥ 90%** -> points to the Top Processes table. Each turns a high reading into the next step

---

## [2.0.113] - 2026-06-13

### Added - Servers list enrichment + batched overview (PHASE 4)
- New `GET /api/servers/overview` - a **DB-only** batched snapshot (no SSH): each server's provisioning readiness (from the latest matrix) + its most recent stored host metric
- The Servers list (Infrastructure > Servers) now shows, per remote server, a **Readiness** badge (ready / needs setup / not scanned) and a **Health** mini-bar (CPU / MEM / DSK from the last sample) - fetched in one batched call alongside the list, so N servers cost one extra request

---

## [2.0.112] - 2026-06-13

### Added - host metrics history + trend chart (PHASE 3)
- A `host_metrics` time-series table stores a compact sample (CPU / memory% / disk% / swap% / load / net / processes) each time the live monitor fetches `/host/stats` - **opportunistic sampling** (no always-on background poller hammering every server). `GET /api/servers/:id/host/metrics?limit=` returns the stored series (kept to ~2000 rows per server; cleared when the server is deleted)
- The Monitoring view now leads with a **Trend chart** (chart.js) of CPU / Memory / Disk over time - seeded from the stored history on open, then appended live on each 5s tick

---

## [2.0.111] - 2026-06-13

### Added - host logs in the console (PHASE 3)
- The server console gains a **Logs** tab: the last N lines of **journald / auth / syslog / dmesg** over SSH, with a source selector, line count (200/500/1000), manual refresh and an auto-5s toggle
- The log command is built from a server-side allowlist (the client only picks a source key + a clamped line count - no free shell) and runs read-only via an isolated worker. `GET /api/servers/:id/host/logs?source=&lines=`. auth/syslog/dmesg need passwordless sudo

---

## [2.0.110] - 2026-06-13

### Added - fail2ban + firewall rich operations (Manage UI)
- The Manage tab's **fail2ban** card now expands to show each jail and its banned IPs - click an IP to unban it - plus a "Ban IP" form (jail + IP)
- The **firewall** card shows the live `ufw status numbered` (or `firewall-cmd --list-all`) output and gives Allow / Deny / Delete-rule forms
- Lockout-capable operations (ban an IP, deny or delete a firewall rule) prompt for confirmation; all inputs go through the validated, injection-safe backend ops

---

## [2.0.109] - 2026-06-13

### Added - fail2ban + firewall rich operations (backend, PHASE 5b)
- New parameterised service operations: **fail2ban** - list jails + banned IPs, ban an IP, unban an IP (per jail); **firewall** - list current rules, allow a port, deny a port, and (ufw) delete a rule by number (firewalld add/remove port on RHEL)
- `GET /api/servers/:id/services/:itemId/ops` lists current state; `POST /api/servers/:id/services/:itemId/op {opId,params,confirm}` runs an operation
- Every param (IP/CIDR, port, protocol, jail, rule number) is validated to a charset that **cannot contain shell metacharacters** - both at the route and again in the worker - before it is interpolated into the catalog command. Lockout-capable ops (ban an IP, deny/delete a firewall rule) require confirmation; every op is audited. +2 unit tests (33 total). The Manage-tab UI for these lands next

---

## [2.0.108] - 2026-06-13

### Security - PHASE 5 service-management hardening (adversarial-review follow-up)
- **Lockout symmetry:** stopping or disabling SSH over a password login is now refused (it was only confirm-gated) - that is a worse lockout than editing the SSH config, which was already refused. `restart` (which maps to `reload` for SSH and keeps the connection) stays allowed
- **Timer health check:** a config write now always probes `is-active` after applying - including timer units like auto-updates, which previously skipped the check - so a write that fails to come back is caught and auto-restored. Added an `apt-config` validator for the auto-updates config
- **Verified rollback:** after an auto-restore the worker re-probes and reports whether the service actually recovered (vs "still down - manual intervention needed")
- **Backup retention:** only the 5 most recent `.dockgate.bak.*` files per config path are kept (was unbounded under `/etc`)
- **Read errors:** a failed config read returns a fixed message instead of echoing raw `sudo` stderr
- +1 unit test (31 total)

---

## [2.0.107] - 2026-06-13

### Changed - sidebar regrouped: Docker vs Server management
- The navigation is now split into clear domains so server-control is no longer mixed in with Docker: **Docker** (Dashboard, Containers, Images, Volumes, Networks, Builds, Compose, Templates, Swarm), **Activity** (Logs, Terminal, Events, Files, Audit), **Server** (Infrastructure, Server Console), and **System** (Settings)

---

## [2.0.106] - 2026-06-13

### Fixed - Software Update check never worked on Alpine (always showed "up to date")
- The update check fetched GitHub with `wget --timeout=5`, but the runtime image is `node:18-alpine` -> **busybox wget**, which does not accept the GNU `--timeout=` long flag, so the fetch failed on every deployed instance. Switched to `-T 5` (supported by both busybox and GNU wget)
- The failure was also **silent**: `/update/check` swallowed the error and returned `updateAvailable:false`, and the UI rendered "DockGate is up to date" regardless. The Software Update tab now shows **"Could not check for updates"** (with the reason) when the check fails, instead of falsely claiming it's current

---

## [2.0.105] - 2026-06-13

### Changed - Setup tab decluttered
- Removed the long per-item "How it works - detect / install / verify" command dump at the bottom of the Setup tab (it was tiring to scroll). The component status cards already show each item's name, description and install state; the detect-first behaviour is noted next to the Run button

---

## [2.0.104] - 2026-06-13

### Added - Manage tab: guarded config editor (completes PHASE 5 service management)
- Each manageable service now has an **Edit config** panel that reads its allowlisted config file over SSH into an editor
- Saving runs a strict, guarded sequence in the isolated worker: re-check the path against the allowlist -> back up the file (timestamped) -> write via base64 (raw bytes never touch the command line) -> validate where possible (`sshd -t` / `fail2ban-client -t` / `firewalld --check-config`) -> on validation failure restore the backup -> restart/reload -> if the service fails to come back active, restore the backup and re-apply. **A service is never left with a broken config.**
- Editing the SSH config over a password login is refused (lockout); firewall / SSH edits show a lockout warning and require explicit confirmation. Every write (success and failure) is audited

---

## [2.0.103] - 2026-06-13

### Added - Manage tab: service control (start / stop / restart / enable / disable)
- The console's **Manage** tab now lists each manageable service as a card - live active / enabled-at-boot status, unit name, editable config paths - with action buttons
- Start / stop / restart / enable / disable run over SSH via the isolated worker; the concrete command is resolved from the catalog (never free shell). **Destructive actions on a high-risk service (firewall / SSH) or on Docker require confirmation** - the backend returns 409 first (no change is made), then a confirm dialog resends with `confirm:true`. Every action (success and failure) is written to the activity audit log

---

## [2.0.102] - 2026-06-13

### Added - service status backend (read-only, PHASE 5)
- A new isolated `server/service-ctl-worker.js` (forked, like the host-stats worker, so SSH never contends with the live monitors) reads the **live status of the 6 manageable services** over SSH - for each it runs the catalog's `is-active` / `is-enabled` commands and reports active / enabled-at-boot / unit / editable config paths
- `GET /api/servers/:id/services/status` returns it (auth-gated, remote-only); the provisioning catalog endpoint now also lists which items are manageable. Read-only - no mutation yet. Every command is resolved from the catalog and any config path is re-checked against the allowlist inside the worker

---

## [2.0.101] - 2026-06-13

### Added - service-control catalog matrix (PHASE 5 groundwork)
- `server/provision/catalog.js` gains an **additive** per-distro `service` block for the 6 manageable services (Docker, fail2ban, firewall, SSH, time sync, auto-updates): the systemd/openrc unit, lifecycle action commands, and an **allowlist** of editable config paths
- Pure helpers - `serviceFor` / `serviceAction` / `manageableItems` / `isConfigPathAllowed` / `guardedServiceAction` - resolve every command from catalog constants, so the UI can only pass an item id + an action (never free shell, never a path). The guard refuses an SSH-config edit over a password login (lockout) and requires confirmation for config writes + destructive actions on high-risk services / Docker. +8 unit tests
- No SSH or endpoints yet - the read-only status worker and the Manage UI land in the next versions

---

## [2.0.100] - 2026-06-13

### Docs - backfilled the changelog for v2.0.72 -> v2.0.99
- Reconstructed a changelog entry for **every released version from v2.0.72 through v2.0.99** (auth + hardening, the Infrastructure refactor, the provisioning system, host monitoring, and the per-server console) - the changelog had stopped at v2.0.71. README version + changelog badges bumped to match. Going forward, every version gets a changelog entry as part of its commit

---

## [2.0.99] - 2026-06-13

### Improved - Setup tab: component status cards + a clean "How it works"
- The flat checkbox list is now **grouped component status cards** (Base / Security / System), each with an on-card **status pill** (installed / missing / n-a) and a colour-coded left border - always visible as a live preview of what's already on the server
- Checkboxes are interactive **only in the Custom preset** (a hint line explains this); the other presets show the cards read-only
- The raw `<pre>` detect/install/verify dump became a per-item **"How it works"** built from clean `detail-grid` rows (Detect / Install / Verify). Preset cards, the risky-steps confirm, Run and the live-run view are unchanged

---

## [2.0.98] - 2026-06-13

### Improved - console: Overview + Monitoring merged into one Dashboard-grade view
- The console drops from 4 tabs to **[Overview | Setup | Manage]**: Monitoring is folded into Overview, the Logs placeholder is removed, and a Manage stub is added (service control lands next)
- Overview now shows a compact **readiness banner** (Ready / Needs setup + installed/missing counts + "Set up N missing -> "), then the **full live host-metrics dashboard**, then the per-group component cards - one comfortable view
- A single catalog+scan feeds the banner and cards; the embedded host monitor keeps its own self-terminating 5s poll (no double-scan, no leak). Old `?tab=monitoring` / `?tab=logs` deep-links fall back to Overview

---

## [2.0.97] - 2026-06-13

### Improved - console UI now matches the app design system
- The Monitoring view was rebuilt with the **same primitives as the main Dashboard**: summary-grid KPI tiles (CPU / Memory / Disk / Swap / Uptime / Load, colour-coded), a Resource Usage card with usage bars (used/total), a System detail grid, an Open Ports card, a per-mount Disks card, and a Dashboard-style Top Processes table, plus a live pulse badge
- Overview leads with KPI tiles; the cramped `max-width` was removed so the console uses the full page width like every other screen

---

## [2.0.96] - 2026-06-13

### Added - Server Console entry in the sidebar
- A **Server Console** item under the Manage nav group, revealed once at least one remote SSH server is registered. It opens the active remote server's console (or routes to Infrastructure > Servers to pick one)

---

## [2.0.95] - 2026-06-13

### Added - live host monitoring in the console
- A Monitoring view polls the host every 5s and shows CPU / Memory / Disk / Swap, load average, network ↓/↑ rate, uptime, open ports, per-mount disks and the top processes. Polling stops when you leave the view

---

## [2.0.94] - 2026-06-13

### Added - host stats backend (PHASE 3)
- `server/host-stats.js` parses `/proc` (CPU% via two samples, RAM/swap, load, uptime), `df`, `/proc/net/dev` (rx/tx rate), `ps` (top processes) and `ss`/`netstat` (open listening ports). An isolated worker collects the snapshot over SSH; `GET /api/servers/:id/host/stats` returns it (auth-gated, remote-only). +8 parser unit tests
- Note: live SSH collection needs ssh2 (not runtime-tested here); the parsing is unit-tested

---

## [2.0.93] - 2026-06-13

### Improved - modern dashboard look for the Setup tab
- Preset selection became cards with a clear selected highlight; items show installed / missing / n-a pills; the risky-steps confirm is a styled danger callout. The run view is now **step cards** (one per item - ✓ / ✗ / ⊘ / ⟳, colour-coded) with the raw output moved into a collapsible "Show full log"

---

## [2.0.92] - 2026-06-13

### Added - console Overview: card-based server readiness
- A new Overview builds a card dashboard from the live SSH scan: a Ready / Needs-setup banner (OS + counts + "Set up N missing -> "), then per-group (Base / Security / System) cards showing each item ✓ installed / ○ missing / ⊘ n-a. The console defaults to Overview

---

## [2.0.91] - 2026-06-13

### Improved - idempotent "Grant Docker"; removed the duplicate add-form checkbox
- Grant Docker now checks group membership first and skips the change if the user is already in the `docker` group ("already in the docker group - nothing to do" vs "added"). Removed the redundant "Grant Docker access after adding" checkbox from the Add SSH Server form (the standalone Grant button and provisioning's docker-group step are both idempotent)

---

## [2.0.90] - 2026-06-13

### Changed - full-page per-server console
- The console is now a **top-level page** (`#/server-console?id=...&tab=...`, deep-linkable sub-tabs) instead of being nested in the Infrastructure tab. Infrastructure > Servers -> **Manage** opens it; Back returns to Servers

---

## [2.0.89] - 2026-06-13

### Changed - per-server console replaces the cramped provisioning modal
- Per feedback the modal was confusing. A remote server's **Manage** button now opens a per-server **console** (tabs: Setup / Monitoring / Logs / Overview) with the provisioning panel rendered full-width instead of in a modal

---

## [2.0.88] - 2026-06-13

### Added - live read-only scan when Setup opens
- Setup now **live-scans** the server (detect-only, nothing is installed) and shows each item as ✓ installed / ○ missing / ⊘ n-a with the detected OS and a missing count, instead of only DB history. `GET /api/servers/:id/provision/scan`

---

## [2.0.87] - 2026-06-13

### Added - provisioning UI (Setup) - completes PHASE 2
- A Setup flow with a preset picker (just-docker / secure-baseline / full / custom), custom item checkboxes, a risk-confirm for lockout-class steps, a current-status matrix and a read-only "how it works" explainer. Run streams a **live log** that keeps running if you close the dialog
- Note: provisioning runs install commands as root over SSH and is not yet runtime-tested - exercise it on a throwaway VPS first

---

## [2.0.86] - 2026-06-13

### Added - provisioning API
- Six auth-gated endpoints under `/api/servers`: catalog, per-server matrix, run history, run detail, live job poll, and start (`POST /:id/provision {preset,only,confirm}` - decrypts secrets, resolves the key path, returns 409 + the risk list on unconfirmed high-risk steps)

---

## [2.0.85] - 2026-06-13

### Added - provisioning worker + job runner + lockout/risk guards
- An isolated forked worker detects the distro, builds the plan from the catalog and runs detect -> install -> verify over one SSH connection (NDJSON progress). An in-memory job runner keeps the live log going if the browser closes and persists each item + outcome to SQLite. Guards: SSH-hardening is dropped when the server has no key (lockout), UFW allows the live SSH port before enabling, only catalog ids run (no free shell), and high-risk items require confirm

---

## [2.0.84] - 2026-06-13

### Added - provisioning history tables
- `provision_runs` + `provision_items` tables (kept ~200 runs, separate from the activity audit) with indexes for per-server lookups and the latest-state-per-item matrix; idempotent migration + retention

---

## [2.0.83] - 2026-06-13

### Added - server-setup check-matrix catalog
- `server/provision/catalog.js`: 10 items (update, base-utils, time sync, firewall, SSH hardening, fail2ban, unattended-upgrades, swap, Docker, docker-group) with detect/install/verify commands per distro family (debian / rhel / alpine) and presets (just-docker / secure-baseline / full / custom). The UI can only toggle known ids - no free-form shell; unknown distros throw rather than fabricate commands. +6 unit tests

---

## [2.0.82] - 2026-06-13

### Changed - new Infrastructure section (Servers + Registries + Cleanup)
- A new **Infrastructure** nav section hosts Servers, Registries and Cleanup as deep-linkable sub-tabs. Servers moved out of Settings; the old `#/registries` and `#/cleanup` routes redirect into Infrastructure
- Note: not browser-tested yet (no runtime in this environment)

---

## [2.0.81] - 2026-06-13

### Security - encrypt SSH & registry secrets at rest (AES-256-GCM)
- SSH passwords/passphrases and registry passwords are now **encrypted at rest** with AES-256-GCM (master key from `DG_MASTER_KEY` or a generated `data/.master.key`, mode 0600) and decrypted at every consumer. encrypt/decrypt are idempotent so a half-migrated DB never breaks; a one-time boot migration encrypts any pre-existing plaintext. Completes the PHASE 0 hardening
- Note: the full round-trip is not runtime-tested here - verify on a real instance

---

## [2.0.80] - 2026-06-13

### Security - SSRF guard + shell-injection / path-traversal fixes
- The stackfile proxy now rejects internal/metadata hosts and manual redirects (a public host can't bounce into the private network). Container/volume file-browse pass the path as a positional argument instead of interpolating it into a shell script, and the path sanitiser was rewritten segment-based to close a `....//` bypass

---

## [2.0.79] - 2026-06-13

### Security - same-origin CORS, login rate-limit, CSRF origin-check, BIND_HOST
- socket.io CORS is no longer `*` (same-origin by default; `ALLOWED_ORIGIN` opts in a cross-origin panel). Login/setup are rate-limited (10 attempts / 15 min per IP). A cross-origin state-changing request is rejected (403) as CSRF defence atop SameSite=Lax. `BIND_HOST` lets the server bind 127.0.0.1 behind a reverse proxy

---

## [2.0.78] - 2026-06-13

### Security - require a session on the socket.io handshake
- An unauthenticated client can no longer open any live stream (build / logs / stats / events / terminal / host shell) - the handshake verifies the same session cookie as the REST gate

---

## [2.0.77] - 2026-06-13

### Added - login + first-run setup screens
- On boot the app checks auth status and shows a first-run **setup** screen (create the admin), a **login** screen, or the panel. A 401 from any data call bounces to login; the sidebar has a Log out button. The static shell stays public, all data is gated

---

## [2.0.76] - 2026-06-13

### Added - auth endpoints + gate every /api route behind a session
- `/api/auth` (open): status, first-run setup (min-8 password + auto-login), login, logout. Every other `/api` route and the dashboard now require a valid session

---

## [2.0.75] - 2026-06-13

### Added - auth foundation (password hashing + signed session tokens)
- scrypt password hashing (salted, constant-time verify) and HMAC-signed session tokens with HttpOnly / SameSite=Lax cookies (secret from `DG_SESSION_SECRET` or generated). +5 unit tests

---

## [2.0.74] - 2026-06-13

### Fixed - accessibility: associate modal form labels with their inputs
- Added `for=` attributes linking labels to inputs in the Run, Swarm service, SSH server, Build, Network and Volume-clone forms - screen readers announce each field and clicking a label focuses its input

---

## [2.0.73] - 2026-06-12

### Fixed - template logos load same-origin (kills the CORP console warning)
- Template logos are re-served from our own origin via `GET /api/templates/logo?url=` (http(s) only, SSRF host block, image/* only, 2 MB cap, 8s timeout, browser-cacheable). Card logos are lazy-loaded so only visible cards fetch. Fixes Firefox blocking logos that upstream hosts send with `Cross-Origin-Resource-Policy: same-origin`

---

## [2.0.72] - 2026-06-12

### Fixed - hash-based routing (browser Back/Forward + refresh restore)
- Each navigation now syncs to `location.hash` (`#/<path>?<params>`), so the browser **Back/Forward** buttons work and a hard refresh on a Settings sub-tab restores that exact tab (previously Back exited the app and refresh reset to General)

---

## [2.0.71] - 2026-06-12

### Added - App Templates: click an app for full details + Docker Hub popularity
- Clicking a template card now opens a **detail view**: logo, image, full description, categories, **environment variables** (name/label/default), exposed ports and volumes, and a **Deploy** button
- Shows **Docker Hub popularity** for the app's image - **pull count + star count** (a real "how popular is this" signal), fetched server-side and cached (`GET /api/templates/hubstats`). Non-Docker-Hub images (ghcr.io, quay.io...) simply omit the line
- Note: the Portainer template format has no screenshots or star-ratings; the logo + Docker Hub stats are the available signals

---

## [2.0.70] - 2026-06-12

### Added - Deploys console on the Compose page
- A **Deploys** panel under the project list shows running and recent background deploy jobs (● running / ✓ done / ✗ failed) with their current phase. **"view log"** re-opens the **live log** of any job - so if you closed the deploy dialog or navigated away, you can come back and watch it (the deploy keeps running on the server). `GET /api/compose/deploy-jobs`

---

## [2.0.69] - 2026-06-12

### Fixed - remote project: Update now applies, and Files shows the actual server files
- **Update / Rebuild now force-recreate the container** (`up -d --build --force-recreate`) - previously a re-upload could rebuild the image but leave the old container running, so changes didn't take effect
- **📁 Files on a remote-deployed project now browses the folder ON THE SERVER over SFTP** (view / edit / delete), instead of DockGate's local pointer dir (which only held the deploy metadata and showed empty). The dialog opens instantly with a loading state, then lists the remote files. Edits are written back over SFTP and audited

---

## [2.0.68] - 2026-06-12

### Fixed - Compose page broke (SyntaxError: 'started' already declared)
- A duplicate `const started` introduced with the background-deploy job (2.0.66) made `compose.js` fail to parse, breaking the Compose page. Renamed the second one; the page loads again

---

## [2.0.67] - 2026-06-12

### Fixed - remote builds failed with "buildx/.lock: permission denied"
- On a remote host where `~/.docker` is owned by root (e.g. a server previously used by Coolify/root), deploying a project that **builds an image** failed with `open ~/.docker/buildx/.lock: permission denied` and appeared to hang on "starting". DockGate now runs remote `docker compose` with a **writable, DockGate-owned `DOCKER_CONFIG`** (`~/.dockgate/.docker-config`), so builds work regardless of who owns `~/.docker`. Existing registry credentials (`~/.docker/config.json`) are copied in so private-image pulls still work
- Verified on a real host whose `~/.docker` was root-owned: a `build:`-based project built and came up cleanly

---

## [2.0.66] - 2026-06-12

### Improved - folder deploy runs as a background job (won't get lost if you close the modal)
- Once the upload finishes, the **SFTP transfer + `docker compose up`** run as a **tracked background job**. Closing the dialog (or even the browser) no longer aborts it - the deploy keeps running on the server and the project appears when it's done
- The dialog now shows the **live phase and output** (uploading -> compose up -> image pull / build logs), doesn't auto-close, and ends with a **Close** button. `GET /api/compose/deploy-job/:id` exposes the job's status + log

---

## [2.0.65] - 2026-06-12

### Added - Update a remote folder-deployed project (re-upload + rebuild)
- A remote project deployed from a folder now has an **↻ Update** button: re-pick the (updated) local folder, the files are uploaded to the project's **existing folder on the server**, and `docker compose up -d --build` applies the changes - no need to delete and redeploy
- Two modes: **overwrite** (default - changed/new files only, keeps the rest) or **clean replace** (wipe the folder's contents first). The project name and target path are locked to the existing deployment

---

## [2.0.64] - 2026-06-12

### Improved - pick the deploy folder by browsing the server
- The remote **Deploy from folder** dialog now has a **📁 Browse** button: navigate the server's directory tree (starting at your home) and pick the parent folder - the project folder is created under it. The path field is still editable, and the default stays `~/.dockgate/projects/<project>`
- Clearer note: the files **persist on the server** through Down/Up/restart and are removed **only** when you Delete the project with "remove files"
- `GET /api/files/context` now also returns the remote `home` directory

---

## [2.0.63] - 2026-06-12

### Added - Delete a whole Compose project (containers + files)
- A new **🗑 Delete** button on each project: stops & removes the containers (`docker compose down`), and - with a clear confirmation - also removes the **project files** (the folder on the remote server, or the DockGate-managed files) and, optionally, the **data volumes** (irreversible). Then DockGate stops tracking it
- For remote projects this runs `docker compose down` and `rm -rf` **in the project's own folder on the remote host** (the path DockGate stored). Safety guard: only deep, absolute paths are ever removed - never `/`, `/home`, a home root, or anything with `..`
- `DELETE /api/compose/:project?volumes=&files=` - audited

---

## [2.0.62] - 2026-06-12

### Added - Deploy a folder TO the remote server (files live & run there)
- When a remote SSH server is active, **Deploy from folder** can now put the project **on that server**: pick the target folder (default `~/.dockgate/projects/<project>`), the files are uploaded there over SFTP, and `docker compose up` runs **in that folder on the remote** - so **bind-mounts and build contexts resolve correctly and the files persist** where they run (you can SSH in and find them)
- Up / Down / Restart / **Rebuild** (`up -d --build`) for a remote project run `docker compose` in its remote folder over SSH. A remote project that's brought down stays listed (via a small local pointer) so you can bring it back up
- Local deploys are unchanged (files stay on DockGate). Requires `docker compose` (v2) on the remote; falls back with a clear message if missing

---

## [2.0.61] - 2026-06-12

### Added - Files: a server file manager (remote SSH/SFTP)
- New **Files** section (sidebar > Monitor) to manage files on the **active server** over SFTP: browse folders, **upload**, **download**, create folders, **rename**, and **delete** - DockGate uses the SSH key/password it already stores, no extra setup
- Path breadcrumb + up/refresh, per-row download/rename/delete, drag-to-folder navigation. Every operation is audited (`upload`/`download`/`mkdir`/`rename`/`delete`)
- When **Local** is the active server, the page shows a "switch to a remote server" notice (local host browsing is intentionally not enabled). Refuses to delete `/`

---

## [2.0.60] - 2026-06-12

### Added - Compose project file browser/editor (not just the YAML)
- A managed Compose project keeps more than `docker-compose.yml` - **Dockerfile, .dockerignore, .env, config files** (from Deploy-from-folder/Git). The new **📁 Files** button on each project lists them all and lets you **view and edit** any text file, add a new file, or delete one (the compose file itself is protected)
- Endpoints: `GET /api/compose/:project/tree`, `GET/PUT/DELETE /api/compose/:project/filecontent`. Path-traversal + symlink-escape guarded; the stored git token (`.dockgate-git.json`) and `.git` internals are hidden; binary/oversized files are flagged (not opened); edits are audited (`file-edit` / `file-delete`)

---

## [2.0.59] - 2026-06-12

### Added - System (host) terminal
- The Terminal page now has two tabs: **🐳 Container** (the existing exec-into-a-container shell) and **💻 System** - a shell on the **server itself**
- The System terminal targets the **active server from the header**: a **real SSH shell** on a remote host (DockGate already holds the key/password - manage it directly: apt, systemctl, docker...), or the DockGate container shell when Local is active. No separate connection setup - it follows whichever server you've switched to
- Audited as `hostterm_open` with the host name; sessions are cleaned up on disconnect

---

## [2.0.58] - 2026-06-12

### Fixed - Compose editor opened empty for `.yaml` projects
- The editor (and managed-project detection) only looked for `docker-compose.yml`, so a project deployed with **`docker-compose.yaml`** (e.g. via Deploy from folder) opened as an empty "paste YAML to adopt" editor even though its file was right there. Now **all standard names** are found: `docker-compose.yml/.yaml`, `compose.yml/.yaml`
- Editing writes back to the project's **existing** compose filename - previously an adopt would create a second `.yml` next to the `.yaml`, and since Docker Compose prefers `.yaml`, edits silently never applied
- Remote deploys and validation use the same lookup (a `.yaml` managed project now works on a remote host too)

---

## [2.0.57] - 2026-06-12

### Fixed - Events page no longer sits on "Waiting for events..."
- The Events page now **replays recent history** when it opens (Docker `since`), then keeps streaming live - previously it only showed events that happened *after* the page was opened, so on a quiet host it looked stuck on "Waiting for events..." until the next activity burst
- New **range selector**: Last 15 min / **Last 1 hour** (default) / Last 24 hours / Live only - switching ranges re-subscribes instantly

---

## [2.0.56] - 2026-06-12

### Improved - Deploy from folder shows live per-file upload progress
- Files now upload **one by one** into a staging session, so the dialog shows a live list - **"12 / 45 uploaded, 33 remaining"** counter, progress bar, and a scrolling file list with per-file status (- waiting -> ⏳ uploading -> ✓ done / ✗ failed)
- New endpoints: `deploy-folder-start` -> `deploy-folder-file` (per file) -> `deploy-folder-finish` (validate + `compose up`), plus `deploy-folder-abort`; stale sessions are cleaned up automatically (30min TTL)
- Side benefit: no single giant request anymore - large folders no longer brush against the request-size limit, and a failure shows exactly which file it stopped on
- The original single-shot `POST /api/compose/deploy-folder` endpoint still works (API compatibility)

---

## [2.0.55] - 2026-06-11

### Fixed - audit-log coverage gaps (full-app audit)
A 143-action audit of every section confirmed all mutations are logged except four gaps - now closed:
- **Build start is audited** (`build_start`) - previously only the outcome (`build_success`/`build_failed`) was logged, so a cancelled or never-finishing build left no trace
- **Build cancel is audited** (`build_cancel`) - destroying an active build is a state-changing operation and now appears in the Audit Log with the build's tag and id
- **Network attach/detach is dual-logged** - alongside the existing network-perspective entry, a container-perspective entry (`network-connect`/`network-disconnect`) is written so the action shows up in the container's history too
- **Registry operations log `server: local`** - registries live in DockGate's own DB (control-plane), so their audit entries no longer inherit the active Docker host's name

---

## [2.0.54] - 2026-06-11

### Fixed - "Payload Too Large" when deploying from a folder
- The global 5MB JSON body limit was rejecting folder uploads before the route's own limit applied (a folder of files is sent as base64 JSON, which inflates ~33%). The body parser is now **path-aware**: `/api/compose/deploy-folder` accepts up to **100MB** (≈50MB of files), every other endpoint keeps the 5MB limit
- Oversized requests now return a **clean JSON 413** ("Request body too large...") instead of an HTML error page
- Raised the WebSocket `maxHttpBufferSize` to 10MB so large build-log / exec streams don't trip the 1MB default

---

## [2.0.53] - 2026-06-11

### Added - Deploy from Git (clone, re-deploy, webhook)
- **Compose -> "Deploy from Git"** - clone a repo (branch + monorepo subdir supported), then `docker compose up` on the active host (local or remote). Private repos: supply an access token (embedded into the https URL, never logged). `POST /api/compose/deploy-git`
- **Re-deploy** - the project detail dialog shows the repo/branch and a **Redeploy (pull latest)** button: fetches the latest commit, hard-resets, and `up --build`. `POST /api/compose/:project/redeploy`
- **Webhook** - each Git project gets a secret **webhook URL**; POST to it (e.g. a GitHub push webhook) to auto re-deploy. Secured by the per-project key; wrong/missing key -> 403. `POST /api/compose/webhook/:project?key=...`
- Shallow clone with an automatic **full-clone fallback** for servers that don't support it (dumb-HTTP / older git). The Docker image now includes `git`

> Verified end-to-end: cloned a public repo, deployed over HTTP with the shallow -> full fallback, re-deployed, and triggered a webhook (right key -> redeploy, wrong key -> 403).

---

## [2.0.52] - 2026-06-11

### Added - Deploy from a folder
- **Compose -> "Deploy from folder"** - pick a local project folder (containing a `docker-compose.yml`); DockGate uploads it as a managed project and runs `docker compose up`. Works on the **active host**, so you can deploy a ready project straight to a **remote SSH server**. `.git` / `node_modules` are skipped, subfolders are preserved, paths are sanitized (no escaping the project dir). `POST /api/compose/deploy-folder`

---

## [2.0.51] - 2026-06-11

### Improved - "Join a node" dialog redesigned
- A small **cluster diagram** (this manager + the nodes that join it), a clear **① One-click** card (server + role + Join, or a "+ Add a server" shortcut), and a collapsed **② Manual command** section
- **Copy buttons** for the worker/manager join commands and the firewall ports; long tokens are shown **truncated** (the full command is copied)

---

## [2.0.50] - 2026-06-11

### Changed
- **Tighter sidebar spacing** so all navigation items fit without a scrollbar (slightly reduced item padding and group gaps)

---

## [2.0.49] - 2026-06-11

### Fixed - stable Swarm page (no flicker on SSH)
- The Swarm page no longer rebuilds the whole page on its 10s auto-refresh. Now it refreshes **only the active tab**, and **only touches the DOM when the data actually changed** - so the table no longer blinks, scroll position is kept, and row buttons stay responsive. This is most noticeable on a remote SSH host, where each refresh previously rebuilt everything over the slower SSH transport
- The Initialize-Swarm form is no longer re-rendered by the poll (your advertise-address input isn't cleared mid-typing)

---

## [2.0.48] - 2026-06-11

### Added - Compose & Swarm stacks now work on remote SSH hosts
- **Compose actions and `docker stack deploy` no longer require switching to Local.** When a remote SSH host is active, the host CLI is pointed at that daemon via `DOCKER_HOST=ssh://...` (using DockGate's stored key), so you can deploy/manage Compose projects and Swarm stacks on a remote host straight from the UI
- Compose: only **DockGate-managed** projects deploy remotely (the compose file lives on DockGate); private images still pull via stored registry credentials
- Requires a **key-based** SSH server **without a passphrase** (the SSH connection helper runs non-interactively); password/passphrase servers get a clear message to switch to Local. Bind-mount paths resolve on the remote host
- The Dockerfile now installs `openssh-client` for the remote CLI transport

> Verified end-to-end on a real remote host: created a Compose project + deployed a Swarm stack remotely, then tore them down - all from DockGate.

---

## [2.0.47] - 2026-06-11

### Improved
- **Network create form guides overlay use** - selecting the `overlay` driver now auto-enables **Attachable** and explains that it needs Swarm mode and spans the cluster. This is the network you create for swarm services (pairs with the service form, which now lists only overlay networks)

---

## [2.0.46] - 2026-06-11

### Fixed
- **Swarm service form only offers overlay networks now** - picking a local bridge network used to fail with `network ... cannot be used with services` (403). A service can only attach to a swarm-scoped **overlay** network, so the dropdown lists only those (with a hint to create one when there are none)
- **Removed the SSH "Connection troubleshooting" panel** from the Add-Server form (the Grant Docker button and the on-error hint already cover it)

---

## [2.0.45] - 2026-06-11

### Improved - in-app guidance for private images/repos
- Inline hints added where they're needed: **Pull Image** (use the full ref + add the registry first), **Compose editor** (private images pull automatically with a saved registry - no `docker login`), **New Build** (private `FROM` uses saved registry creds; private repos use the Git token field). Complements the existing GHCR hint on the Registries form

---

## [2.0.44] - 2026-06-11

### Added - one-click Docker access on remote servers
- **"Grant Docker access"** for SSH servers - a checkbox on the Add-Server form (runs it right after adding) and a per-server button. DockGate SSHes in and runs `sudo usermod -aG docker <user>` for you, so you don't have to do the stage-2 step manually. Requires the SSH user to have **passwordless sudo**; the action is audit-logged
- Runs in an isolated worker process so it never contends with the live event-monitor SSH connections

---

## [2.0.43] - 2026-06-11

### Added - Swarm node auto-join (zero manual commands)
- **Initialize Swarm on a remote SSH server now auto-advertises that server's host IP** - leave the advertise field blank and other VPSes can reach it (no more useless `127.0.0.1`)
- **Join-token address is corrected** - a loopback/empty advertise is replaced with the active server's host so the printed `docker swarm join` command is actually usable
- **One-click "Join a node"** - instead of copy-pasting a command, pick one of your DockGate SSH servers and a role (worker/manager); DockGate connects to that server and runs the join for you. Guarded when the manager only advertises a loopback address
- New endpoint `POST /api/swarm/nodes/join { serverId, role }`

> Firewall ports between nodes (`2377/tcp`, `7946/tcp+udp`, `4789/udp`) still have to be opened on your provider/host - DockGate can't do that for you.

---

## [2.0.42] - 2026-06-11

### Added - "P3" private registries & GitHub repos end-to-end
- **Builds can now pull private base images** - stored registry credentials are sent as the build's `X-Registry-Config`, so `FROM ghcr.io/you/private:tag` works in Git-context and inline-Dockerfile builds
- **Build from a private Git repo** - the New Build form has an optional **Git token** field (e.g. a GitHub PAT); it's embedded only into the clone URL handed to the daemon and is **never stored or logged** (the build history keeps the clean URL)
- **Compose can pull private images** - `docker compose up/pull/build` now runs with a generated `DOCKER_CONFIG` containing the stored registry credentials (previously compose ignored DockGate's registries and required a manual `docker login`)
- **Compose Build action** - a **Build** button per project runs `docker compose build` (for services with a `build:` section)

---

## [2.0.41] - 2026-06-11

### Added - "P2b" Swarm cross-module handoffs
When the active daemon is a swarm manager, Swarm entry points appear across the app:
- **Images** - a "Deploy as Swarm service" action on every image row (opens the service form prefilled)
- **Run Container modal** - a "**Deploy to Swarm -> **" button that converts the filled form (image, name, ports, volumes, env, command) into the Swarm service form
- **Compose editor** - "**Deploy as Stack (Swarm)**" deploys the same YAML with `docker stack deploy`
- **App Templates** - stack templates get a one-click "**Swarm**" deploy (stack name prompt -> `docker stack deploy`)

---

## [2.0.40] - 2026-06-11

### Added - "P2a" Swarm service form at full power
- **New Swarm Service form completely rebuilt** (now a shared module, `swarm-service-modal.js`) with every Run-Container convenience: **Docker Hub search**, local-image autocomplete, **image ENV-key suggestions**, row-based **ports** (with **udp**), row-based **mounts** with volume autocomplete + quick presets, **Paste .env** bulk import, command override
- **New swarm-only fields:** restart condition (any / on-failure / none), **overlay network** attach (service-to-service DNS), **CPU / memory limits** per replica, and **mount existing secrets & configs** into the service (dropdown + target path)
- Backend `createService` extended accordingly (RestartPolicy, Resources.Limits, TaskTemplate.Networks, SecretReference/ConfigReference)

---

## [2.0.39] - 2026-06-11

### Fixed - "P1" correctness & audit batch
- **Memory limit no longer disables swap** - Edit Resources used to set `MemorySwap = Memory` (which means *zero* swap). Now `MemorySwap = -1` (unlimited swap; only RAM is capped)
- **Audit log coverage** - 15+ previously-unlogged actions are now recorded: container **export** / **file download**, image **save**, volume **file download**, registry **credential test** (success *and* failed attempts), build history **hide/unhide/delete/clear**, notification-log clear, SMTP/Telegram tests, favorites/notes/tags changes. Settings changes now log **before -> after** values
- **Swarm gating hardened** - every swarm endpoint now checks the node is a **manager** (workers got raw Docker errors before); service/node/secret/config mutations gate up-front with a clear 400
- **Secret/config size pre-validation** (500KB / 1000KB) with friendly errors
- **Leader node remove** is blocked with a clear message (demote first)
- **Helper-image errors** (volume backup/browse on air-gapped remote hosts) now explain the cause instead of an opaque failure

---

## [2.0.38] - 2026-06-11

### Fixed / Improved - "P0" quality batch
- **Cache-busting** - every JS/CSS asset URL in `index.html` is stamped with `?v=<version>` (server-side substitution). Browsers now pick up new code right after an update - no more hard-refresh to see new features
- **SSH server form** - the Add form now has a **key passphrase** field (it existed only in Edit before, so adding a server with an encrypted key always failed). Auth-failure messages now explain the two stages: *SSH login* ("All configured authentication methods failed" -> user/key/passphrase) vs *Docker permission* (`usermod -aG docker`), with a matching troubleshooting panel
- **Swarm init form** - advertise-address hints: single host -> `127.0.0.1`; multi-VPS -> run init on that VPS (switch the active server) with *its own* public IP
- **Registries form** - GHCR how-to hint (PAT with `read:packages`, pull via full `ghcr.io/user/image:tag` ref)

---

## [2.0.37] - 2026-06-11

### Added - Swarm secrets & configs
- **Secrets & Configs tab** in Swarm - list, create (name + value, base64-encoded server-side) and remove swarm **secrets** (write-only) and **configs**. `GET/POST /api/swarm/secrets`, `DELETE /api/swarm/secrets/:id`, same for `/configs`

This completes the Swarm module: cluster bootstrap (init/join/leave/nodes), services (create/scale/update/logs/inspect/remove), stacks (deploy/remove), and secrets/configs.

---

## [2.0.36] - 2026-06-11

### Added - Swarm cluster bootstrap (multi-VPS)
- **Initialize Swarm** from the UI - turn a non-swarm host into a manager (with an optional advertise IP). No SSH needed. `POST /api/swarm/init`
- **Join a node** - shows the ready-to-run `docker swarm join` commands (worker & manager) plus the required firewall ports, so you can add other VPSes to the cluster. `GET /api/swarm/jointokens`
- **Leave Swarm** - `POST /api/swarm/leave`
- **Remove node** - drop a node from the cluster (Nodes tab). `DELETE /api/swarm/nodes/:id`

> Point DockGate at a manager node (Local or an SSH server) and it manages the whole multi-VPS cluster - every node, service and stack - from one place.

---

## [2.0.35] - 2026-06-11

### Added - Swarm stacks
- **Stacks tab** in Swarm - list stacks (grouped by the `com.docker.stack.namespace` label, works on any active daemon), drill into a stack's **services**, **Deploy** a stack by pasting a compose file (`docker stack deploy`, local host), and **Remove** a stack. `GET /api/swarm/stacks`, `POST /api/swarm/stacks/deploy`, `DELETE /api/swarm/stacks/:name`
- Deploy/remove are local-host operations (use the host CLI, like Compose); listing works against the active daemon

---

## [2.0.34] - 2026-06-11

### Added - Swarm service management (filling the gaps)
- **Create Service** - a New Service form (name, image, replicas, ports, mounts, env) deploys a replicated service. `POST /api/swarm/services`
- **Rolling update** - change a service's image (triggers a swarm rolling update). `POST /api/swarm/services/:id/update`
- **Service logs** - view a service's aggregated logs across replicas. `GET /api/swarm/services/:id/logs`
- **Service inspect** - raw service spec in a modal. `GET /api/swarm/services/:id`
- All mutations are written to the Audit Log (create / update / scale / remove)

> Publishing ports on a service requires the swarm's ingress network (present on a normal `docker swarm init`).

---

## [2.0.33] - 2026-06-11

### Added - Docker Swarm
- **Swarm page** (Orchestration group) - manage the active daemon when it's a swarm manager:
  - **Services** - list (name, image, mode, replicas, ports), **scale** replicated services, view **tasks** (per-replica state), remove
  - **Nodes** - list (hostname, role, state, availability, leader), set availability (**activate** / **drain**)
  - Gracefully shows "not in swarm mode" when the host isn't a manager. Uses the same dockerode client + SSH Proxy, so it works on remote hosts too
- New endpoints under `/api/swarm` (`/`, `/services`, `/services/:id`, `/services/:id/scale`, `/services/:id/tasks`, `/nodes`, `/nodes/:id/availability`)

---

## [2.0.32] - 2026-06-10

### Changed
- **System info moved into Settings** - the "System" page is no longer a sidebar item; it's now a **System** tab under Settings (engine version, OS, drivers, raw Docker API inspect). Keeps the sidebar focused on day-to-day actions

---

## [2.0.31] - 2026-06-10

### Added - "L3" inline build
- **Inline Dockerfile build** - the New Build dialog now has a **Git/URL** vs **Inline Dockerfile** toggle; paste/type a Dockerfile (no Git context needed) and DockGate builds it from a generated tar context
- **Build from this** on the Images page - opens the build dialog with `FROM <image>` pre-filled, so you can extend an image into a new one (the practical answer to "edit an image", since image layers are immutable)

---

## [2.0.30] - 2026-06-10

### Added - "L3" container file browser
- **Files tab** in Container Detail - browse the container's filesystem, **download** files, and **copy in** (upload a `.tar` that's extracted at the current path). Uses `docker cp`-style `exec` / `putArchive` (running containers). `GET /api/containers/:id/files`, `GET /api/containers/:id/file`, `POST /api/containers/:id/upload`

---

## [2.0.29] - 2026-06-10

### Added - "L3" volume file browser
- **Browse a volume's files** - navigate directories and download individual files, served by a read-only helper container. Path traversal is blocked (`../` is stripped). `GET /api/volumes/:name/files?path=`, `GET /api/volumes/:name/file?path=`

---

## [2.0.28] - 2026-06-10

### Added - "L3" volume restore
- **Restore a volume** from an uploaded `.tar.gz` (the inverse of Backup) - a helper container extracts the streamed upload into the volume, completing the backup ⇄ restore round-trip. `POST /api/volumes/:name/restore`

---

## [2.0.27] - 2026-06-10

### Fixed
- **App Templates now auto-load the big catalog** - previously an empty/unset `template_url` showed only the bundled ~15. Now empty = the **default community catalog (500+ apps)**, fetched automatically (falls back to bundled if offline). To force the offline set, pick **Bundled (offline only)** in the Source picker (sets the sentinel `bundled`). This fixes instances that had the source cleared during testing

---

## [2.0.26] - 2026-06-10

### Improved
- **Network create form auto-suggests networking** - opening **New Network** (or **Clone**) now pre-fills a **free** private subnet, gateway and IP range (scanning existing networks to avoid overlaps), with a **↻ Suggest** button to cycle to the next free range. No more typing CIDRs by hand
- The driver list stays bridge / macvlan / ipvlan / overlay - `host` and `none` are Docker's built-in singleton networks and **cannot be created** (so they're intentionally not offered)

---

## [2.0.25] - 2026-06-10

### Added - "L2" images
- **Save** an image to a `.tar` download (`docker save`). `GET /api/images/:id/save`
- **Load** images from an uploaded `.tar` (`docker load`) - air-gap transfer. `POST /api/images/load` (streamed, no buffering)

> "Build from this image" (I3) is deferred to a later release - the build pipeline currently only accepts a Git/URL context, so it needs inline-Dockerfile build support first.

---

## [2.0.24] - 2026-06-10

### Added - "L2" volumes
- **New Volume** - a create form (name, driver, driver options, labels). The Volumes page had no create UI before
- **Backup** - download a volume's contents as a `.tar.gz` (a throwaway helper container mounts it read-only and streams the tar). `GET /api/volumes/:name/backup`
- **Clone** - copy a volume's data into a new volume (helper container `cp -a`). `POST /api/volumes/:name/clone`

> Volumes can't be relocated in Docker, so **clone** (copy to a new volume) is the practical equivalent. Restore-from-upload is planned for a later (L3) release.

---

## [2.0.23] - 2026-06-10

### Added - "L2" networks
- **New Network** - a rich create form (driver: bridge / macvlan / ipvlan / overlay, subnet, gateway, IP range, internal, attachable, IPv6). The Networks page had no create UI before
- **Clone** an existing network - prefills the create form from its config (a network's driver/subnet are immutable, so cloning to a new network is the real "edit")

---

## [2.0.22] - 2026-06-10

### Added - "L2" container actions
- **Edit Resources** - change a container's CPU / memory limits and restart policy live (`docker update`). `POST /api/containers/:id/update`
- **Recreate** - rebuild a container with (optionally) a new image while preserving its config (env, ports, volumes, networks); volume data is kept, secondary networks are re-attached. The "update an app" flow. `POST /api/containers/:id/recreate`
- **Commit** - save a container's current state as a new image. `POST /api/containers/:id/commit`

---

## [2.0.21] - 2026-06-10

### Added - "L1" page features
- **Networks**
  - **Connect / disconnect a container** to/from a network, live, from the inspect modal (which now also shows subnet & gateway). Networks themselves are immutable in Docker, so this membership control is the real "edit". `POST /api/networks/:id/connect`, `POST /api/networks/:id/disconnect`
- **Images**
  - **Layers / history** viewer (each layer's command + size). `GET /api/images/:id/history`
  - **Tag management** - add a tag or untag a specific reference. `POST /api/images/untag`
- **Container detail**
  - New **Processes** tab - live process list (`top`) + a **one-off command** runner. `GET /api/containers/:id/top`, `POST /api/containers/:id/exec`
  - **Export** the container filesystem as a `.tar` download. `GET /api/containers/:id/export`
  - **Healthcheck** detail in Overview (status, failing streak, last check outputs)
  - **Connect / disconnect networks** directly from the Network tab

---

## [2.0.20] - 2026-06-10

### Changed
- **Compose guided "Add service" is now row-based** - the ports, volumes and environment inputs use the same repeatable-row UX as the Run Container modal: per-row fields, volume host autocomplete (existing volumes) + presets (docker.sock / ./data / ./config), **Paste .env** bulk import, and image-declared env-key suggestions. The service block is still generated into the editable YAML. The editor's action button also moved to the sticky modal footer

---

## [2.0.19] - 2026-06-10

### Added
- **Faster volume & environment entry** in the Run Container modal:
  - **Volumes** - the host field autocompletes from your existing Docker volumes (datalist), plus quick-preset buttons (**docker.sock**, **./data**, **./config**) that drop in a prefilled volume row
  - **Environment** - a **Paste .env** panel bulk-imports `KEY=VALUE` lines (handles `#` comments, `export `, and quotes) into individual env rows; the env KEY field also suggests the selected **local** image's declared variables (read from its `Config.Env`)
- The Compose guided "Add service" panel gets the same **volume presets** and **Paste .env** import (adapted to its comma-separated fields)
- Shared `parseDotEnv()` helper underpins both

---

## [2.0.18] - 2026-06-10

### Added
- **Search Docker Hub** - the Run Container modal and the Images "Pull Image" dialog now have a **Search Docker Hub** button. It opens a live search (repository name, description, star count, official badge); picking a result fills the image field (and ticks "pull" in the Run modal). Backed by a new `GET /api/images/search?q=` endpoint that proxies the Docker Hub search API server-side (the Hub API isn't reachable from the browser due to CORS)
  - Note: *pulling* from Docker Hub already worked by typing any image name - this adds **discovery/search** so you don't have to know the exact name

---

## [2.0.17] - 2026-06-10

### Changed
- **App Templates now shows a large catalog out of the box** - the default source is the community **500+** Portainer-format catalog (databases, web apps, tools - overlapping what Portainer and Coolify offer). It loads automatically; if offline it falls back to the bundled ~14. A **Source** picker (Bundled / Portainer Official / Community 500+ / custom URL) lets you switch or go fully offline

### Fixed
- **Modals now fit the screen** - modals use a flex layout so the header and action footer stay fixed while only the body scrolls. Tall modals (Run Container, Compose editor) no longer overflow the viewport, and the primary action button is always visible (the Run button moved into a sticky footer)
- **No more horizontal scrolling in the Run Container modal** - the port / volume / env rows now shrink correctly (`.input` gets `min-width: 0`), so adding rows no longer pushes the modal sideways. Same fix also tidies the multi-column server-edit form

---

## [2.0.16] - 2026-06-10

### Added
- **App Templates** - a new marketplace page (Build > App Templates) with a searchable, category-filterable catalog of ready-to-deploy apps in the Portainer "App Templates" v2 format. Click **Deploy**:
  - a **container** template prefills the Run Container modal (image, name, ports, volumes, env, pull)
  - a **stack** template prefills the Compose editor with its `docker-compose.yml`, ready to create & up
- **Bundled catalog** - ships with ~14 curated apps (nginx, postgres, redis, mysql, mongo, grafana, adminer, Uptime Kuma, WordPress+MySQL, Nextcloud+PostgreSQL, ...) that work fully offline
- **Configurable source** - Settings key `template_url`: point it at a Portainer-format catalog URL (e.g. a community list) to load 100+ apps; blank uses the bundled set. Remote catalogs are cached and fall back to the bundled set if unreachable
- New endpoints: `GET /api/templates`, `GET /api/templates/stackfile?url=` (server-side proxy, http(s) only)

### Changed
- The Compose editor (New Project / Edit YAML) is now a shared global (`public/js/compose-editor.js`) so the Templates page can reuse it; `openRunContainerModal()` now also accepts a full prefill object (image + ports + volumes + env). No change to existing behaviour

---

## [2.0.15] - 2026-06-10

### Added
- **Edit registered SSH servers from the UI** - each remote server in Settings > Servers now has an **Edit** button that opens a modal to change host, port, username, description, or auth (private key / password). Leaving the key/password blank keeps the current secret; a **Test Connection** verifies the saved server or the new credentials. (The `PUT /api/servers/:id` endpoint already existed - this wires up the front-end.)

### Changed
- **Display timezone now applies everywhere** - the timestamps on Volume detail, Builds (history/detail), Container detail (Created/Started/Finished), and the Notification Log now honour the timezone selected in Settings > General, instead of always using the browser's local time

### Fixed / Security
- **Secrets no longer leak into the audit log** - when a container is created with environment variables, the audit record now masks the values (`DB_PASSWORD=***`) instead of storing them in plain text (which also flowed into the CSV export). Keys are kept, values are redacted

---

## [2.0.14] - 2026-06-10

### Added
- **Private registry credentials** - a new **Registries** page (under Manage) to store and manage credentials for private image registries (ghcr.io, GitLab, Docker Hub private, self-hosted, ...). Add / edit / delete, plus a **Test login** that verifies the credentials against the registry before saving. Passwords are never sent back to the browser (masked)
- **Automatic authentication on pull** - stored credentials are matched to an image by its registry host, so pulling a private image now works everywhere it already worked for public images: the Images "Pull", the **Run Container** modal, and the `/run` pull-on-missing path - no code change needed at the call sites
- **Push images to a registry** - `POST /api/images/push` pushes a tagged local image to its registry, authenticating with the matching stored credential
- New endpoints: `GET/POST /api/registries`, `PUT/DELETE /api/registries/:id`, `POST /api/registries/test`

### Notes
- Credentials are stored in the local SQLite database (same trust model as the existing SSH server passwords - protected by the `data/` volume on the host; DockGate is self-hosted, single-user)

---

## [2.0.13] - 2026-06-02

### Changed
- **CI:** bumped `actions/checkout` and `actions/setup-node` from `@v4` to `@v6` - both now run on the Node 24 runtime, clearing GitHub's Node 20 deprecation warning (Node 20 actions are force-migrated on 2026-06-16). No change to application code or behaviour

---

## [2.0.12] - 2026-06-02

### Added
- **Run Container** - a guided form to launch a container from an image (Containers header "Run Container" button + a per-image "Run" action on the Images page): image with autocomplete + optional pull, name, repeatable port / volume / env rows, restart policy, network, command override, CPU / memory limits. `POST /api/containers/run` pulls-if-missing -> creates -> starts. Runs on the active host (local or remote SSH)
- **Create & edit Compose projects in the UI** - Compose page "New Project" + per-project "Edit YAML": a raw `docker-compose.yml` editor plus a guided "Add service" builder (name / image / ports / volumes / env -> generated YAML). `POST /api/compose/create`, `GET` / `PUT /api/compose/:project/file`; the file is written under `data/compose/<project>/`, validated with `docker compose config`, then brought up. Local host only

### Fixed
- A fully-down Compose project created by DockGate can now be brought back up - the up/down/restart/pull actions fall back to the managed `data/compose/<project>` directory when the working dir can no longer be read from container labels

---

## [2.0.11] - 2026-06-02

A front-end reliability & UX release driven by a per-page audit of refresh behaviour and buttons.

### Fixed
- **Bulk actions no longer hide failures** - Start/Stop/Restart/Remove (Containers, Dashboard quick actions, Images, Volumes, Networks, Builds) used to swallow every per-item error and always show "success". They now report an accurate result (e.g. "Removed: 3 OK, 1 failed - &lt;reason&gt;") via a shared `bulkRun` helper
- **Real-time streams recover after a reconnect** - Logs, Stats, Events and Terminal silently froze when the socket reconnected (the server had dropped the stream). They now re-subscribe on reconnect and surface stream `error`/`end` notices instead of hanging
- **Image build is attributed to the correct host** - a build run while a remote SSH host is active is now audited and its failure alert routed to that host (was hardcoded "local")
- **Terminal reports its size to the server** - `terminal:resize` is now emitted so the remote shell wraps correctly (previously only the local xterm was resized)
- **Inspect "Search JSON" works** - the container-detail Inspect search box had no handler (dead UI); it now filters the JSON
- **Dashboard Smart Insights are clickable** - insight cards with a cleanup action now navigate to Cleanup
- **System page** - removed a dead, unused `/system/df` fetch that also made the page fail if `df` errored
- **Settings** - saving SMTP / Telegram now refreshes the view so the configured/masked state shows immediately
- **Images** - registry tags with a port (e.g. `localhost:5000/app:1.0`) now parse correctly (split on the last colon)
- **Clipboard copy** - Inspect JSON and build-log copy show a clear message instead of failing silently outside HTTPS/localhost

### Added
- **Consistent auto-refresh** - Volumes, Networks, System and Compose now auto-refresh (with the same modal/input-focus guard as Dashboard/Containers/Images); Networks also gained its missing cleanup-on-navigation

### Changed
- **Compose** - Down/Restart now ask for confirmation (destructive), and the actions are disabled with a notice when a remote SSH host is active (Compose is local-only)
- Container events table now escapes the type/action fields

---

## [2.0.10] - 2026-06-02

### Security
- **Resolved the transitive `uuid` advisory (GHSA-w5hq-g745-h8pq)** - `npm audit` is now clean (0 vulnerabilities). `dockerode` was upgraded to 5.x, which drops the vulnerable `uuid` dependency (it uses `crypto.randomUUID`). The upgrade was verified non-breaking for DockGate: it still uses `docker-modem` 5.0.7, so SSH multi-host (key auth), build-cache prune and all container/image/volume/network operations work against a real remote host, and the full test suite passes. (The advisory was not exploitable here regardless - dockerode only called `uuid.v4()` with no buffer, and DockGate itself uses `crypto.randomUUID`.)

### Changed
- Dependency ranges in `package.json` now match the installed versions: `better-sqlite3` ^11.10.0, `dockerode` ^5.0.0, `express` ^4.22.2, `socket.io` ^4.8.3, `node-pty` ^1.1.0

---

## [2.0.9] - 2026-06-02

### Fixed
- **Build Cache prune now works on remote SSH hosts** - "Clear Cache" (Builds page and System Cleanup) used the host `docker builder prune` CLI, so it only worked on the local daemon and failed on a remote host. It now uses the Docker Engine API (`pruneBuilder` -> `POST /build/prune`) via dockerode, which tunnels over SSH. Verified against a real remote host holding 44.5 GB of build cache. The rest of the Builds / Cleanup data (build history, image-layer history, disk usage, container/image/volume/network prune) already used the Engine API and works on remote once the v2.0.8 SSH fix is deployed

### Notes
- **Builders list (buildx)** on a remote host shows only the default builder - `docker buildx ls` is a local CLI plugin with no Engine API equivalent, so a remote daemon's buildx builders cannot be enumerated (Docker limitation, not a DockGate bug)
- **Compose up/down/restart/pull** remain local-only - they require the compose files on the host filesystem

---

## [2.0.8] - 2026-06-02

### Fixed
- **SSH key authentication now works - it was completely broken** - connecting to a remote host with a **private key** always failed with `All configured authentication methods failed`, even with valid credentials. Root cause: `docker-modem` 5.x forwards only `host` / `port` / `username` / `password` to `ssh2` at the top level, while `privateKey` / `passphrase` must be passed inside `sshOptions`. DockGate set them at the top level, so they were silently dropped and `ssh2` fell back to the (absent) SSH agent. Both the active client (`createSshClient`) and the per-host event monitor (`buildClient`) now pass the key/passphrase via `sshOptions`. Verified end-to-end against a real remote host (add -> switch -> list remote containers). Password auth was unaffected (docker-modem forwards `password` at the top level)

---

## [2.0.7] - 2026-06-02

### Added
- **Automated test suite** - the project's first tests, run with `npm test` (Node's built-in test runner, no extra runtime deps; `supertest` as a dev dependency only):
  - **Unit** - `parseStats` / `demuxLogs` (Docker stats & log demux), source-IP extraction (`ipFromReq` / `ipFromSocket`)
  - **Integration** - the `/api/meta` routes against an isolated temp DB (no Docker daemon): settings allow-list (rejects `active_server`), timezone persistence, audit logging with server + source IP, audit search/filter, facets, and log clearing
- **CI test gate** - GitHub Actions now runs `npm ci && npm test` and the image build only proceeds when tests pass
- **`DATA_DIR` env override** - lets tests (and custom deploys) point the SQLite database at an isolated directory

---

## [2.0.6] - 2026-06-02

### Added
- **Display timezone** - a new **Timezone** setting (Settings > General) lets you pick any IANA zone (or **Auto** = browser/host); all displayed dates and notification timestamps render in the chosen zone. Previously everything showed **UTC** because the container runs in UTC. Stored times stay UTC - only the display is converted

### Changed
- Centralized front-end time formatting in a `formatTime()` helper and made `timeAgo`'s absolute fallback timezone-aware; container / build event email & Telegram notifications now format their timestamps in the selected timezone

---

## [2.0.5] - 2026-06-02

Adds a full audit log so you can see what was done on DockGate, on which host, and from where. Also makes the in-app audit search cover every column and standardizes all in-code comments and UI strings to English.

### Added
- **Audit Log** - every mutating operation is now recorded with its **host (server)** and **source IP** context: container/image/volume/network actions, Compose, cleanup/prune, image builds, interactive terminal sessions (session-level - keystrokes are not logged), SMTP/Telegram/notification-rule changes, settings changes, server add/edit/delete/switch, and self-update. Since there is no auth, this is a "what was done + from where" trail, not "who did it"
- **Audit Log page** (sidebar > Monitor > Audit Log) - filter by server / type / action, full-text search, adjustable row limit, and **CSV export**
- **`GET /api/meta/activity`** filtering (`type`, `action`, `server`, `q`, `limit`) and **`GET /api/meta/activity/facets`** for filter dropdown values
- `server/audit.js` - central `logAction()` helper that auto-captures the active server and source IP; the `activity` table gains `server` and `source_ip` columns
- **`trust proxy`** is enabled so the recorded source IP is correct behind a reverse proxy

### Fixed
- **Audit search now covers every column** - the search box matches resource, details, action, **server, source IP and type** (previously only resource/details/action, so searching by IP, server or type returned nothing)

### Changed
- **English everywhere** - all in-code comments and the Audit Log UI strings are now in English, matching the rest of the project

---

## [2.0.4] - 2026-06-02

A correctness-and-hardening release driven by a full-codebase audit. Fixes a class of multi-host bugs where local-only operations silently targeted (or failed against) the wrong daemon, repairs SSH key-passphrase support end to end, makes notifications honest, adds server editing, and bundles all front-end dependencies locally for air-gapped installs.

### Fixed
- **SSH key passphrase now persists** - the `servers` table gained a `passphrase` column; `POST /api/servers` and the new `PUT` accept and store it, and both the active-client (`createSshClient`) and the per-host `EventMonitor` (`monitor-manager.js`) apply it. Previously an encrypted key passed *Test Connection* but failed on activation (and produced no notifications) because the passphrase was never saved
- **Self-update & auto-start always act on the local host** - `POST /api/meta/update/apply` and the autostart toggle now use a dedicated local Docker client instead of the active (possibly remote) proxy. Before, triggering an update while a remote SSH host was active made DockGate look for its own container on the *remote* daemon and spawn the helper there
- **Build success/failure detection** - status is now derived from the Docker stream's structured `error`/`errorDetail` field instead of grepping the log text for `ERROR:` (which mis-flagged successful builds whose output happened to contain that string); the real error message is passed to the build-failed notification
- **Notification accuracy** - a clean container stop (exit 0) no longer says "stopped **unexpectedly**" (the alert now distinguishes *Stopped* from *Crashed*); an OOM kill (exit 137) sends a single OOM alert instead of OOM **and** a generic "stopped" alert; the disk-threshold alert reports honest absolute volumes (`X GB used / 50 GB threshold`) instead of a misleading GB-as-percent figure that always pinned at 100%
- **Stale disk/usage after deletes** - `removeImage/removeVolume/removeNetwork`, all `prune*` calls and the create operations now invalidate the cache, so the dashboard's disk usage and counters refresh immediately (previously only container actions did)
- **Front-end port links are host-aware** - published-port links now point at the active server's host (or the browser's host for local) instead of a hard-coded `localhost`, so they work when a remote SSH host is selected
- **Toast messages are escaped** - backend error text containing `< > &` no longer breaks toast rendering (`textContent` instead of `innerHTML`)
- **Settings no longer reset on hard refresh** - the Settings page short-circuited on the store's initial `{}` (which is truthy), so a full reload rendered every General-tab control (Log Timestamps, Default View, Default Shell) from empty state instead of fetching the saved values. It now fetches from the server when the store cache is empty

### Added
- **Edit existing servers** - `PUT /api/servers/:id` updates host/port/username/key/password/passphrase/description (only the fields sent change); it refreshes the active client and restarts the host's monitor. Previously editing required delete-and-recreate
- **Air-gapped support** - Socket.IO, Chart.js, xterm.js (+ fit addon) and the Inter / JetBrains Mono fonts are now bundled under `public/vendor/` and served locally; no CDN or internet access is required at runtime
- **`POST /api/meta/settings` key allow-list** - only known UI settings are writable; `active_server` is rejected so it can only change through `POST /api/servers/active` (prevents DB ↔ active-client state drift)

### Changed
- **Self-update preserves more config** - labels and custom networks are now carried over to the recreated container (in addition to ports, volumes, env, restart policy and resource limits)
- **Multi-host CLI guards** - operations that shell out to the host Docker CLI (Compose up/down/restart/pull, `buildx ls`, build-cache prune) now return a clear error when a remote SSH host is active, instead of silently acting on the local machine
- **`docker-history` parallelised** - per-image `history()` calls now run concurrently (`Promise.all`) instead of sequentially
- **Auto-refresh respects interaction** - Dashboard / Containers / Images skip their periodic re-render while a modal is open or an input is focused, preventing lost focus and scroll position
- **Docker image is multi-stage** - native modules are compiled in a builder stage with `npm ci` (reproducible, lock-file driven); the final runtime image drops the build toolchain (python3/make/g++) and keeps only the Docker CLI, shrinking the image
- **DB migrations are quieter but not silent** - additive `ALTER`/retention statements log genuine errors via `console.warn` while still ignoring expected "duplicate column" noise

### Removed
- **Dead code** - unused `streamEvents`, `streamContainerStats`, `streamContainerLogs` and `execInContainer` helpers were removed from `server/docker.js` (real-time streaming is built directly in `server/index.js`; the duplicates risked divergence)

---

## [2.0.3] - 2026-05-07

### Features - Multi-host Notifications
Notifications now fire from **every registered server simultaneously**, not just the active one. If you flip the header dropdown to `prod-1` and a container dies on `local`, the alert still arrives.

- **Per-server EventMonitor** - `EventMonitor` now takes a `(serverId, dockerClient)` pair; the docker client is dedicated (not the active-server proxy), so the stream stays bound to its own daemon
- **MonitorManager** (`server/notifications/monitor-manager.js`) - owns one `EventMonitor` per registered server (local + every SSH host); auto-starts on boot, auto-spawns when a server is added via `POST /api/servers`, auto-stops when one is deleted
- **Server-aware cooldown** - the throttle key now includes both server id and resource id (e.g. `prod-1:container_die:nginx`), so the same crash on different hosts each get an alert, and one host crashlooping doesn't suppress alerts from another
- **Server prefix in subject + Telegram + email** - alerts from non-local hosts include `[prod-1]` in the subject line, a `Server` row in the email body, and a `Server` field in the Telegram message; local-server alerts stay clean (no prefix)
- **Build-failed stays local** - image builds run against the host Docker, so the build-failure trigger is routed through the local monitor only

### Technical Changes
- `server/notifications/event-monitor.js` - class now constructor-injected with `serverId` and `docker`; reconnect logic respects `stopped` flag so a stop-followed-by-restart doesn't leak a pending reconnect; cooldown map keyed per `(serverId, eventType, resourceKey)`
- `server/notifications/monitor-manager.js` (new) - `startMonitor(idOrConfig)`, `stopMonitor(id)`, `startAll()`, `stopAll()`, `getLocal()`, `listMonitors()`; reads SSH key files into memory when constructing the dedicated client
- `server/notifications/templates.js` - every container/disk template now accepts an optional `server` field and emits a `Server` row when present (skipped for `local`)
- `server/index.js` - startup now calls `monitorManager.startAll()` instead of a single `eventMonitor.start()`; build-failure callback uses `monitorManager.getLocal()` because builds are local-only
- `server/routes/servers.js` - `POST /api/servers` calls `monitorManager.startMonitor(id)` after insert; `DELETE /api/servers/:id` calls `monitorManager.stopMonitor(id)` before responding

---

## [2.0.2] - 2026-05-07

### UX
- **SSH Agent tab marked as "Coming Soon"** - the agent path works in code (ssh2 falls back to `SSH_AUTH_SOCK`), but the DockGate container doesn't mount the host's agent socket out-of-the-box, so the connection fails for most users. Until the docker-compose mount is wired up, the tab now shows a clear "Coming Soon" badge plus an inline note pointing users to Private Key or Password instead

---

## [2.0.1] - 2026-05-07

### Major - Multi-host SSH Support
DockGate now manages **multiple Docker daemons** at once: the local socket plus any number of remote SSH servers. A compact **SRV** dropdown in the header switches between them; every page (Containers, Images, Volumes, Networks, Compose, Logs, Terminal) automatically reflects the active server.

### Features
- **SSH server registration** - Settings > Servers tab; add a host with ID, address, port, username, and one of three auth methods
- **Three SSH authentication methods:**
  - 🔑 **Private Key** - paste OpenSSH-format key; saved to `data/ssh-keys/<id>.pem` with mode 0600
  - 🔒 **Password** - stored as plain text in the DB (file-system protected via the data volume); UI uses a password input plus a "Private Key is more secure" hint
  - 📡 **SSH Agent** - no credentials supplied; `ssh2` falls back to `SSH_AUTH_SOCK`
- **Test Connection** - verifies a configuration before saving (or for an existing server) by running `dockerode` over SSH and reporting Docker version, container count, and image count
- **Header SRV dropdown** - shows `🖥 Local` plus every registered SSH host; changing the selection re-navigates the current page so the new daemon's data loads in place
- **Active-server persistence** - the choice is stored as the `active_server` setting and restored on container restart
- **Auth-mode badges** in the server table - each row shows 🔑 key / 🔒 password / 📡 agent at a glance

### Architecture - Dynamic Docker Client
- `server/docker.js` keeps a single runtime variable `_docker`; `setActiveServer(id)` reads the server config and rebuilds the client (`createLocalClient()` or `createSshClient()`)
- The exported `docker` is a `Proxy` whose getter forwards every property access to the current `_docker`. This means **none of the existing routes had to change** - every `dockerService.docker.X(...)` call automatically reaches the active daemon
- Dockerode's `protocol: 'ssh'` is used (handled by the `ssh2` library bundled with dockerode), so we get SSH tunneling without managing tunnels ourselves
- Auth precedence inside `createSshClient()`: privateKey -> password -> agent (ssh2 fallback)

### Technical Changes
- `server/db.js` - new `servers` table (id, type, host, port, username, key_path, password, description, created_at) plus five prepared statements; `active_server` added to the default settings; `ALTER TABLE` migration adds `password` column on existing installs
- `server/docker.js` - adds `setActiveServer()`, `getActiveServerId()`, `testServerConnection()`, plus `createLocalClient()` / `createSshClient()` helpers; the cache is cleared on every switch
- `server/routes/servers.js` - new router: `GET/POST/DELETE /api/servers`, `POST /test`, `POST /active`
- `server/index.js` - restores the saved `active_server` on startup; raises the Express JSON body limit to 5 MB so pasted private keys fit
- `public/index.html` - compact SRV switcher in the header
- `public/js/app.js` - `initServerSwitcher()` populates the dropdown via DOM APIs (XSS-safe escaping for user-supplied host strings) and re-navigates the current page on switch
- `public/js/pages/settings.js` - new "Servers" tab with the server table, a three-tab Add form (Private Key / Password / SSH Agent), inline test result, and a remote-host setup hint

### Migration
- Nothing required for v1.x users - `active_server` defaults to `local`, behaviour is unchanged
- To start using the new feature: Settings > Servers > Add SSH Server

### Security Notes
- Private-key files are written with mode `0600` (owner read-only)
- The `data/ssh-keys/` directory is created with mode `0700` inside the container
- DockGate itself has no built-in auth - anyone who can reach the UI can add or modify servers; **do not expose to untrusted networks**
- SSH key files are owned by the DockGate process user (`node` inside the container)
- Test-connection key files use temporary names (`_test_<timestamp>.pem`) and are deleted when the test completes, regardless of outcome

---

## [1.8.2] - 2026-04-19

### Bug Fixes
- **System Cleanup now matches UI counts** - clicking "Clean N Items" in the Cleanup page actually removes N items; previously only dangling (untagged) images were pruned while the UI counted all unused tagged images too, causing the cleanup action to appear to do nothing
- **Unused named volumes are now pruned** - on Docker 23+ `docker volume prune` defaulted to anonymous volumes only; DockGate now passes `all=true` filter so all unused volumes (named + anonymous) are cleared, matching what the UI displays
- **Full System Prune unified** - `systemPrune` uses the same filters so the Full Prune button's result matches the preview

### Technical Changes
- `server/docker.js` - `pruneImages` default `dangling=false` (all unused, not just dangling); `pruneVolumes` now passes `{ filters: { all: ['true'] } }`; `systemPrune` uses the same filters for both
- `server/routes/cleanup.js` - `/cleanup/images` query parameter flipped: default is now "prune all unused", opt-in `?dangling=true` for dangling-only

---

## [1.8.1] - 2026-04-16

### Features
- **Telegram Bot Notifications** - receive Docker alerts via Telegram alongside or instead of email, zero dependencies (native HTTPS)
- **Container Restart Notification** - alerts when a container restarts, shows restart count to detect restart loops
- **Container Unhealthy Notification** - alerts when a container's health check starts failing, with failing streak count and last health check output; detected both via Docker events and periodic 60s polling
- **Settings Tabbed Layout** - Settings page reorganized into 4 tabs: General, Notifications, Notification Log, Software Update

### Bug Fixes
- **Log Timestamps setting now works** - the toggle was saved but never passed to Docker; now `logs:subscribe` sends `timestamps: true` when enabled in settings

### Technical Changes
- `server/notifications/telegram.js` - new Telegram Bot API module using native `https`, `formatAlert()` for structured messages
- `server/notifications/event-monitor.js` - sends to both email and Telegram, 2 new event handlers (restart, unhealthy), periodic `_checkUnhealthy()` every 60s
- `server/notifications/templates.js` - 2 new HTML templates: `containerRestartTemplate`, `containerUnhealthyTemplate`
- `server/routes/settings.js` - 4 new Telegram endpoints: GET/POST/DELETE `/telegram`, POST `/telegram/test`
- `server/db.js` - 2 new default rules (`container_restart`, `container_unhealthy`), `channel` column on `notification_log`
- `public/js/pages/settings.js` - full rewrite with tab-bar (General, Notifications, Notification Log, Software Update), accordion channels
- `public/js/pages/container-detail.js` - passes `timestamps` setting to `logs:subscribe`
- `public/js/pages/logs.js` - passes `timestamps` setting to `logs:subscribe`

---

## [1.8.0] - 2026-04-16

### Features
- **SMTP Email Notifications** - configure SMTP server from Settings, receive automatic email alerts when containers stop, OOM kill occurs, disk threshold exceeded, or builds fail
- **EventMonitor Service** - persistent Docker events stream listener with auto-reconnect, runs independently of frontend connections
- **Notification Rules** - per-event toggle (container_die, container_oom, disk_threshold, build_failed) with configurable cooldown (1-1440 minutes) to prevent email spam
- **Notification Log** - history of sent/failed emails viewable in Settings, auto-trimmed to 500 records
- **Test Email** - one-click SMTP test from Settings to verify configuration before relying on alerts
- **Email Templates** - professional HTML email templates for each alert type with DockGate branding

### Technical Changes
- `server/db.js` - 3 new tables: `smtp_config`, `notification_rules`, `notification_log`; 13 new prepared statements; 4 default rules on startup
- `server/notifications/mailer.js` - SMTP transport via nodemailer, sendEmail with logging, sendTestEmail
- `server/notifications/templates.js` - 5 HTML email templates (containerDie, containerOom, diskAlert, buildFail, testEmail)
- `server/notifications/event-monitor.js` - EventMonitor class: Docker events stream, throttling, disk threshold check (5min interval), auto-reconnect on stream failure
- `server/routes/settings.js` - 7 new endpoints: SMTP CRUD, test email, notification rules CRUD, notification log
- `server/index.js` - EventMonitor starts on boot, build fail triggers notification, periodic notification log trim
- `public/js/pages/settings.js` - Notifications section: SMTP form, rule toggles with cooldown, recent notifications table
- `public/js/api.js` - added `API.put()` and `API.delete()` methods
- `package.json` - added `nodemailer ^8.0.5` dependency

---

## [1.7.9] - 2026-04-16

### Features
- **Light Theme** - full light mode support with CSS custom properties, instant theme switching via `applyTheme()`, localStorage persistence for flash-free page load + server settings sync
- **Build History bulk selection & deletion** - checkbox column for both Docker Image History and Panel Builds, select-all toggle, bulk hide/delete/clear actions with confirmation dialogs
- **Container Stats UI redesign** - cleaner summary cards with separate lines for Network I/O (↓/↑) and Block I/O (R:/W:), `formatBytes()` on memory chart Y-axis, increased chart height

### Improvements
- **Chart CSS variable colors** - chart grid lines and tick labels now read from `--border` and `--text-muted` CSS variables via `getComputedStyle()`, ensuring proper rendering in both dark and light themes
- **Builds page stale render guards** - added `Router.isActiveNav()` checks after async API calls in `renderCache()`, `renderBuilders()`, and `renderBuildDetail()` to prevent stale page rendering
- **CSS hardcoded colors replaced** - all `rgba(255,255,255,...)` values across components, layout, and design-system replaced with CSS custom property references for full theme compatibility

### Technical Changes
- `public/css/design-system.css` - full `[data-theme="light"]` block with all color overrides, `--hover-bg` variable family (6 levels)
- `public/css/components.css` - buttons, tables, filters, toolbars, toggles now use CSS variables; light theme overrides for toasts, log-viewer, json-viewer, build-log-viewer, terminal-container
- `public/css/layout.css` - sidebar scrollbar, nav hover, header search, brand gradient use CSS variables
- `public/js/app.js` - `applyTheme()` function sets `data-theme` on `<html>`, boot-time theme load from localStorage
- `public/js/pages/settings.js` - theme dropdown "Light (Soon)" -> "Light", calls `applyTheme()` on save
- `public/js/pages/container-detail.js` - stats summary grid layout, `formatBytes()` chart Y-axis callback, `getComputedStyle()` for chart colors
- `public/js/pages/builds.js` - `selectedPanelIds`/`selectedDockerIds` Sets, bulk action bars, navId guards on 3 async functions

---

## [1.7.8] - 2026-04-15

### Bug Fixes
- **Docker Events stream fixed** - events page was always showing "Waiting for events..." because empty `filters: {}` was passed to Docker API, blocking the stream on some Docker versions
- **Event stream cleanup** - previous event stream is now destroyed before creating a new one on re-subscribe
- **Event error handling** - added `events:error` listener on frontend to show connection errors instead of silent failure

### Technical Changes
- `server/index.js` - `events:subscribe` handler no longer passes empty filters object, destroys previous stream on re-subscribe, emits errors on stream failure
- `public/js/pages/events.js` - added `events:error` socket listener with error display in empty state

---

## [1.7.7] - 2026-04-15

### Features
- **Bulk selection & deletion - Images** - checkbox column, select-all, search, bulk remove, bulk force remove
- **Bulk selection & deletion - Volumes** - checkbox column (unused only), select-all, bulk remove with data loss warning
- **Bulk selection & deletion - Networks** - checkbox column (removable only, excludes bridge/host/none and in-use), select-all, bulk remove

### Bug Fixes
- **Navigation race condition fixed** - resolved issue where switching between pages (e.g., Images > Logs) could result in blank content or stale page rendering
- **Router navId guard** - added unique navigation ID counter to prevent in-flight async operations from overwriting the active page's content
- **All pages protected** - every page handler now checks `Router.isActiveNav()` after API calls to abort stale renders
- **Command injection fix** - compose routes now use `execFile` instead of `exec` with template literals, preventing shell injection via project names
- **WebSocket listener leak fix** - terminal `input`/`resize` listeners now cleaned up before re-registration on server side
- **Container Detail terminal resize leak** - `window.addEventListener('resize')` now properly removed in cleanup
- **Container Detail socket listener leak** - `terminal:ready` listener now tracked and removed with handler reference
- **Modal cleanup on navigation** - open modals are now closed when navigating between pages
- **Duplicate API call removed** - Containers page no longer makes a second API call just for counts
- **Toast notification limit** - max 5 toasts shown at once to prevent DOM bloat
- **Build cache prune** - uses `execFile` instead of `exec` for safer command execution
- **DB activity log retention** - activity limited to 1000 records, build history to 100, with periodic cleanup every 6h
- **DB indexes added** - indexes on `activity(resource_id, resource_type)`, `activity(created_at)`, `build_history(started_at)`
- **Compose project name validation** - only alphanumeric, dash, underscore allowed

### Technical Changes
- `public/js/router.js` - added `_navId` counter, `isActiveNav()` method, post-handler staleness check, modal cleanup on navigate
- All page handlers - added `pageNavId` capture and guard after async API calls
- `server/routes/compose.js` - replaced `exec` with `execFile`, added `validateProjectName()` and `runCompose()` helpers
- `server/db.js` - added indexes, retention cleanup on startup, `trimActivity`/`trimBuilds` prepared statements
- `server/index.js` - terminal listener cleanup before re-registration, periodic DB trim every 6h
- `server/docker.js` - `pruneBuildCache()` uses `execFile`, removed unused `exec` import
- `public/js/api.js` - toast container limited to 5 children
- `public/js/pages/containers.js` - single API call for containers + counts
- `public/js/pages/container-detail.js` - resize listener tracked in cleanup array, terminal:ready tracked with handler ref

---

## [1.7.3] - 2026-04-14

### Performance
- **Dashboard loads 3-5x faster** - removed `size:true` from `listContainers` (was forcing Docker to calculate disk usage per container)
- **Cache layer** - `getSystemInfo` (60s TTL) and `getDiskUsage` (30s TTL) results are now cached
- **Parallel stats + health** - container stats (CPU/RAM) and health inspect calls now run concurrently
- **Parallel compose projects** - `listComposeProjects` moved into Phase 1 parallel batch
- **Auto-refresh 15s -> 30s** - halved Docker daemon load
- **Cache invalidation** - cache is automatically cleared after container actions

### Technical Changes
- `server/docker.js` - added `cached()` function and `invalidateCache()` utility
- `server/index.js` - dashboard endpoint restructured into 2-phase parallel architecture
- `public/js/pages/dashboard.js` - refresh interval 15000 -> 30000ms

---

## [1.7.0] - 2026-04-02

### New Features
- **Enhanced Dashboard** - completely redesigned with 7 new sections
- **Container Resource Monitor** - real-time CPU and RAM usage bars for running containers
- **Network I/O** - per-container download/upload traffic overview
- **Health Status** - healthy/unhealthy/no-healthcheck counts with doughnut chart
- **Uptime & Restarts** - container uptime duration and restart count tracking
- **Port Map** - table of all exposed ports mapped to containers
- **Top Images by Size** - visual bar chart of largest Docker images
- **Quick Actions** - Start All / Stop All / Restart All buttons
- **Commit-based update detection** - every push triggers update notification, not just version changes

### Technical Changes
- `server/index.js` - dashboard API now returns containerStats, healthStats, containerDetails, portMap, topImages
- `public/js/pages/dashboard.js` - full rewrite with new sections and Chart.js doughnut
- `Dockerfile` - COMMIT_SHA build arg for update detection
- `.github/workflows/docker-publish.yml` - passes commit SHA to Docker build, lowercase image name fix

---

## [1.6.0] - 2026-04-02

### New Features
- Version is now read from `package.json` everywhere - single source of truth
- Sidebar version display loads dynamically from `/api/meta/version` endpoint
- No more hardcoded version strings in HTML

### Technical Changes
- `server/routes/settings.js` - added `GET /meta/version` endpoint
- `public/js/app.js` - fetches version from API on boot, updates sidebar
- `public/index.html` - version placeholder replaced with dynamic loading

---

## [1.5.0] - 2026-04-02

### New Features
- Auto-update system with pre-built Docker image from GHCR (GitHub Container Registry)
- One-click update: pulls new image and restarts container automatically via helper container
- Settings page "Software Update" section: version comparison, changelog, update button
- Sidebar "UPDATE" badge when new version is available
- GitHub Actions CI/CD: auto-builds and pushes Docker image on every version tag, cleans up old untagged images

### How Auto-Update Works
- **Check**: Compares local version with GitHub `package.json` via `raw.githubusercontent.com` (no rate limits)
- **Apply**: Pulls `ghcr.io/ali7zeynalli/dockgate:latest` -> inspects own container config -> spawns `docker:cli` helper container -> helper stops old container and starts new one with same config
- **Manual**: `docker compose pull && docker compose up -d`

### Technical Changes
- `server/routes/settings.js` - complete rewrite: dockerode-based image pull + helper container restart (replaces broken git-based approach)
- `docker-compose.yml` - uses pre-built GHCR image instead of local build
- `.github/workflows/docker-publish.yml` - CI/CD pipeline: build, push to GHCR, cleanup old images
- `public/js/pages/settings.js` - update UI shows changelog instead of commits
- `public/js/app.js` - `checkForUpdates()` on boot + 24h interval with localStorage cache
- `README.md` - updated installation and update instructions (EN + AZ)

---

## [1.4.0] - 2026-04-02

### New Features
- Docker Image Build History items can now be removed individually - hides from list without deleting the actual image
- Each history card has a delete button with confirmation dialog

### Technical Changes
- `server/db.js` - added `hidden_docker_builds` table and related statements
- `server/routes/builds.js` - added `/builds/docker-history/hide` POST and `/builds/docker-history/hidden` DELETE endpoints, docker-history filters hidden images
- `public/js/pages/builds.js` - added delete button to each Docker history card

---

## [1.3.0] - 2026-04-02

### New Features
- Build History now shows Docker's own image build history - every image listed with all its layers, expandable to see each Dockerfile step, command and size
- Build Cache now groups items by image name instead of flat list - description parsed to extract image names, matched against existing images
- Backend `/builds/docker-history` endpoint - fetches real layer history for each Docker image via Docker API
- Backend `/builds/cache` returns grouped cache data with matched image info

### Technical Changes
- `server/routes/builds.js` - added `/builds/docker-history` endpoint, rewrote `/builds/cache` to group by image name with matching
- `public/js/pages/builds.js` - Build History shows Docker image history cards with expandable layers, Build Cache uses new grouped API

---

## [1.2.0] - 2026-04-02

### New Features
- Builds page redesigned to match Docker Desktop Builds view
- Build Detail with 4 tabs: Info, Source/Error, Logs, History
- Info tab - build timing stats, cache usage bar, dependencies, full configuration, timeline
- Source tab - Dockerfile steps from logs; Error tab when build fails
- Logs tab - List view with collapsible steps + Plain-text view toggle, copy button
- History tab - past builds for same image tag with navigation
- Builders tab - active buildx builder instances
- Colorized build logs
- Build configuration stored in database (context_url, build_args, nocache, pull)

### Technical Changes
- `public/js/pages/builds.js` - fully rewritten with Docker Desktop style tabs
- `server/routes/builds.js` - added `/builds/builders`, `/builds/disk-usage`, detail routes at `/builds/detail/:id`
- `server/db.js` - added context_url, build_args, nocache, pull columns with migration
- `server/index.js` - updated insertBuild to store full build configuration
- `public/css/components.css` - added build-card, build-status-icon, build-log styles

---

## [1.1.0] - 2026-04-02

### New Features
- Docker Image Build system with real-time log streaming via WebSocket
- Build history stored in database
- Grouped build cache view with expandable packages
- New build modal with Git repo URL, Dockerfile path, nocache and pull options
- Build cancel support
- Build Cache API separated to dedicated endpoints

### Bug Fixes
- Fixed duplicate port display - Docker API returns same port for IPv4 and IPv6, now deduplicated

### Technical Changes
- `server/docker.js` - added `buildImage()` stream-based function
- `server/db.js` - added `build_history` table and prepared statements
- `server/routes/builds.js` - rewritten with history and cache endpoints
- `server/index.js` - added build streaming WebSocket events
- `public/js/pages/builds.js` - rewritten with 3 tabs: History, Cache, Live Build
- `public/js/pages/containers.js` - port deduplication in table and card view
- `public/js/pages/container-detail.js` - port deduplication in Ports tab
- `public/js/router.js` - added builds page title
- `public/css/components.css` - added tab-bar, pulse animation, input styles

---

## [1.0.0] - Initial Release

### Features
- Dashboard with system overview, smart insights and favorites
- Containers management with group by compose
- Container detail with logs, terminal, stats, ports, volumes, network, inspect
- Images, Volumes, Networks management
- Compose Projects
- Real-time log streaming and terminal via WebSocket
- Docker event monitoring
- System info and disk usage
- Cleanup tools
- Settings, Favorites, Notes, Tags, Activity log
