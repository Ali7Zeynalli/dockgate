# Deploy > Projects

> **Where:** sidebar **Deploy > Projects**
>
> **Works on:** the server picked in the top bar (**SERVERS ▾**).

A Compose **stack** (project) is a group of containers started from one `docker-compose.yml`. This page lists every stack on the server, including stacks started outside DockGate with `docker compose up`, and lets you deploy new ones.

![Projects](images/compose.png)

| Column | What it shows |
|---|---|
| **Stack** | The project name and its folder on the server |
| **Where** | The project's server and where its files are: *on the server*, *on the host* (`/opt/stacks`), *in DockGate*, or *in DockGate, copied there* |
| **Source** | *git, branch* (from a repository), *adopted* (a folder taken over on the server), *folder* (deployed by DockGate from the editor, an upload or a template) or *external* (started outside DockGate) |
| **State** | `2/2 running`, `not deployed`, or **Runs on Swarm** for a project moved to Swarm |
| **Services** | The services in the compose file |

The buttons above the list: **This server / All servers** - *All servers* also lists the projects DockGate keeps on your other servers (from its records, with **Switch to <server>** to work with one), **↻** reloads it, **Git ▾** has **Update all from Git...** (every Git stack of the server is previewed; the ones that can move forward are ticked and pulled when you press **Pull selected**, the others say why - open them to decide) **Git health check...** (every Git project of the server: where its Git is, how DockGate gets in, a key that is on another GitHub repository, and whether the repository answers now - read only, with *Access...* or *Remove from DockGate* next to each problem), **Check for old records...** (below) and **Pull and deploy a server path...** (a Git checkout in any folder of the server: `git pull`, or `git fetch` + `git reset --hard` with *Force reset* and no backup, then `docker compose up -d --build` if ticked), and **New project** adds a new one.

### A repository with several stacks

The stacks of one repository are **one project**, on one row: *shop, 3 stacks, 2 of 3 running*. **▸** opens it to its stacks; the list remembers what is open.

![A project with three stacks](images/compose-group.png)

- **On the project's row:** Update, Up, Restart, Down and Delete, for all of its stacks. Up and Restart go in the order of the deploy, Down backwards. A stack that fails does not stop the others; the log says which one it was.
- **On a stack's row:** the same for that stack alone, and its logs.
- **The project's page** (click its name) has what the stacks share: **Git**, **Deploys**, **Automation**. A stack's own page keeps **Services**, **Files**, its compose file and its scaling.
- **Delete** one stack, and the others and the files stay; the next update does not start it again. **Delete the project...** lists the stacks and the folder that go.

Nothing is renamed: each stack stays a Compose project of its own name, with its containers and volumes. A repository with one stack looks like any other project.

Stacks started by hand from one Git checkout are shown as one project too, when the folder is not a home folder or one like `/opt`. DockGate did not deploy them, so Update from Git and the automatic deploy stay on each stack's page, and its folder is never deleted with the project.

Click a stack's **name** (or **⋯ > Open the stack**) to open its page. The row's **⋯** keeps only the everyday actions: Up, Restart, Rebuild, Update from Git, Down, Delete.

## A stack's page

![A stack's page](images/compose-project.png)

![Automation](images/compose-project-automation.png)

![Deploys](images/compose-project-deploys.png)

The top bar of the page: **Up**, **Restart**, **Rebuild...**, **Update from Git...** (Git stacks), **Down** and **↻**. **← Projects** goes back to the list.

| Tab | What is there |
|---|---|
| **Overview** | Where the stack comes from (Git cloned by DockGate, a Git checkout on the server, an uploaded folder, adopted, written in the editor, or started outside DockGate), its state, folder, compose files and server; the **Git** card (repository, branch, commit, **Update from Git...**, **History**, **Access...**) or **Connect to Git...**; the last deploy; the services |
| **Services** | Each service: container, image, state, published ports, and **Logs**, **Terminal**, **Open** for its container |
| **Files** | The project's files (Dockerfile, .env, configs) to open, edit, add and delete, plus **Edit YAML**, **Open folder in Files** and **Terminal in this folder** |
| **Git** | Git stacks: repository, branch, the deployed commit, **Update from Git...**, **Change branch...**, **Access...**, and the **history** of every update - by hand, by Update all, a schedule or a webhook - with its result, **Undo...** for a Force pull and **Go back...** to the commit before an update. See [Update from Git](#update-from-git) |
| **Deploys** | Every deploy of the stack in one list: when, how, **who or what started it** (a push, a schedule, by hand, the older webhook address), the result, its **Log**, what changed and **Redeploy this...**. A deploy of the whole project is on the page of each of its stacks. Below it, only when there are any: the other recipe and task runs of the folder |
| **Automation** | **Automatic deploy:** one card for the project - when it deploys, what is checked after it, what happens when it fails. See [Automatic deploy](#automatic-deploy). **Scaling & health**. Works on the local server and on SSH servers |
| **Settings** | Edit YAML, Files live (Copy to the server now, Move files...), Update from folder (uploaded stacks), Git (Connect to Git... or Update from Git...), Environment, Scaling & health, Move to Swarm, Terminal, Delete the stack |

## New project

![New project](images/compose-new-project.png)

**New project** asks where the project comes from; each choice says when to pick it:

| Choice | Pick it when | What happens |
|---|---|---|
| **From a Git repository** | The code is on GitHub, GitLab, Bitbucket or your own Git server | DockGate clones the repo (HTTPS with an optional access token, or SSH with a key from **Servers > SSH keys**), then lets you pick which compose files and services to deploy. **Clone only (Stage)** places the files without starting them. A choice that is refused (a stack name that exists, a compose file that does not parse) opens the picker again with the same clone; pressing Deploy again after a lost connection goes on with the clone that is there |
| **Upload a folder** | The project is on your computer | Upload a folder with a compose file and its build context (up to 1 GB). For a remote server the files are copied there over SSH. You can connect it to Git later |
| **Already on the server** | The compose folder is on an SSH server already, or in `/opt/stacks` on DockGate's own host (copied, cloned by hand, running) | *Adopt*: pick a folder, DockGate scans it for compose files, then deploys them in place. DockGate never moves or deletes an adopted folder. On DockGate's own host only folders inside `/opt/stacks` can be adopted (the host folder DockGate's container sees); stacks started elsewhere with `docker compose` show in the list by themselves |
| **Write a compose file** | A small stack: an image or two, ports, volumes | Paste or write `docker-compose.yml` in the editor, give it a name, deploy |
| **App template** | A ready-made app (databases, CMS, monitoring, tools) | Opens **Deploy > App templates** |
| **Connect a stack to Git** | A stack you uploaded as files should now come from a repository | Pick the stack, then [Connect to Git](git-connect.md) |

### Files live

Every new project asks where its files live:

| Choice | Where | When |
|---|---|---|
| **On the server** (default) | An SSH server: `~/.dockgate/projects/<name>` or a folder you pick. DockGate's own host: **`/opt/stacks/<name>`** (or another folder inside `/opt/stacks`) | Almost always. The files sit next to where the project runs; Git, Compose and the **Files** tab work there, and they stay when DockGate is stopped. **Deploy from Git** needs `git` on an SSH server: when it is not installed there, the choice says so (install it, e.g. `apt install git`) - it stays selected, DockGate never switches to In DockGate for you |
| **In DockGate** (this host) | DockGate's data folder (`./data/compose/<name>`) | Only for projects without relative bind mounts: a `./data:/data` there points at a folder the host does not see, so the service gets an **empty** folder |
| **In DockGate, copied to the server** (SSH server) | DockGate keeps the files and Git; before every deploy the changed files are copied to the server folder, where Compose runs | You want DockGate to hold the project (and its Git checkout) while it runs on the server. Only the files and a `.dockgate-commit` marker go to the server - **there is no Git on the server**: Pull, Update and branches work in DockGate |

`/opt/stacks` has to be mounted into DockGate's container **at the same path** (`- /opt/stacks:/opt/stacks` in DockGate's `docker-compose.yml`, there by default since 2.93.82). Docker resolves `./data` with DockGate's path and the host mounts that path, so the path must be the same inside and outside. Without the mount the choice says so and new projects stay in DockGate. A folder is never overwritten: a non-empty folder is refused.

Written in the editor or from a template on an SSH server, the compose file is written into the server's folder and started there - any SSH login works (before 2.93.84 such projects needed a key without a passphrase). **Delete... with files** removes the project folder DockGate made; an adopted folder or `/opt/stacks` itself is never removed.

**Kept in DockGate, copied to the server.** Up, Restart, Rebuild, Pull and an image update first copy what changed (Down, logs and status copy nothing); Git updates pull in DockGate; the files are copied to the server when the update starts the stack again (a files-only update leaves the server copy as it was until the next Up or *Copy to the server now*). Files the server made itself - data, a `.env` created there - are never touched. When a copied file was **changed by hand on the server** (a drift), the action stops and asks: **Overwrite** puts DockGate's version there, **Keep the server's version** copies those files into DockGate first, Cancel changes nothing. A webhook or a schedule never chooses: the run is skipped with the reason until you decide. Edit such a project in its **Files** tab; *Settings > Files live > Copy to the server now* copies without starting anything.

### Move files

*Settings > Files live > Move files...* moves a project's files to where they belong:

| From | To | What happens |
|---|---|---|
| In DockGate (this host) | `/opt/stacks/<name>` | Stops the project, copies its files (with `.git`), copies the data its relative bind mounts left on the host (a throwaway `alpine` container, nothing overwritten), removes the old containers and starts it in the new folder if it was running. This repairs a `./data` mount that pointed at an empty folder |
| On the server (SSH) | In DockGate, copied to the server | Copies the server folder's files (with `.git`) into DockGate, except the folders its bind mounts use - that data stays on the server. At most 5000 files / 200 MB. Nothing restarts |
| In DockGate, copied to the server | On the server | Copies DockGate's files and `.git` to the server folder (asking first about a drift); Git runs on the server from then on. Nothing restarts |

The old copy is kept aside in DockGate's folder (`.dockgate-moved-<time>`) until the project is deleted. If a move fails before DockGate switches folders, the new folder is removed and the project runs from the old one again. Adopted projects, multi-stack deploys, a folder connected with Connect to Git and a folder mounted whole into a container stay where they are.

When a deploy finishes, **Open the project** in its log window opens the project's page.

Every deploy runs as a **job** with a live log. You can close the window: the job keeps running and shows on the list.

### Build options

When a deploy or **Rebuild...** builds images, you can tick:

| Option | Meaning |
|---|---|
| **build** | Rebuild the image from the Dockerfile before starting. Tick it when the code changed |
| **no-cache** | Build without Docker's cache: a full clean rebuild (slower, rarely needed) |
| **pull** | Pull the newest base images (`FROM ...`) before building |
| **no-deps** | Touch only the chosen services, not their dependencies (a database, for example) |

## Actions

On the stack's page (and Up / Restart / Rebuild / Update from Git / Down / Delete also in the row's ⋯):

| Action | What it does |
|---|---|
| **Up** / **Restart** / **Down** | `docker compose up -d`, restart all services, or stop and remove the containers (volumes stay) |
| **Overview / Services tabs** | The services, their state, the folder and the compose files used |
| **Scaling & health...** | Replicas with one click, auto-heal, Auto Scaling and updates without downtime (Roll out), without Swarm - see [Scaling & health](compose-scaling.md) |
| **Deploy history...** | Every deploy of this stack with the compose files it used and what changed. **Redeploy this** puts those files back and runs `docker compose up -d`. Volumes and data stay |
| **Edit YAML** | Edit the compose file and redeploy |
| **Files (Dockerfile, .env...)** | Browse, edit, upload and delete the files of the project folder |
| **Terminal in this folder** | A shell in the project folder on the server |
| **Rebuild...** | Pick services and build options, then rebuild them |
| **Update from folder...** | Upload a new version of a folder-deployed stack |
| **Connect to Git...** | A stack uploaded as files becomes a Git checkout in the same folder, with a compare first and a backup - see [Connect to Git](git-connect.md) |
| **Update from Git...** | Preview what is new in Git, then Pull or Force pull, change the branch, and start the stack again if you choose - see [Update from Git](#update-from-git) |
| **Access...** (Git card, Git tab) | How DockGate reaches the repository of a stack it did not clone (adopted, or found by its containers): **the server's own git setup** (the SSH user's key or credential helper - the default), an **access token** (HTTPS; stored encrypted, never written into the repository) or an **SSH key** from Servers > SSH keys (add its public key to the repository's Deploy keys). **Test** asks the repository for its branches. Update from Git, Update all from Git, the update badge, the stack's webhook and Git sync schedules use it; an SSH remote is reached over HTTPS for a token, an HTTPS one over SSH for a key |
| **Move to Swarm...** / **Move back to Compose...** | See [Swarm > Stacks and Migrate](swarm-stacks-and-migrate.md) |
| **Delete stack...** | Stops and removes the containers and untracks the project. Optionally also removes the project files. For an adopted project the folder is never deleted. **Several stacks from one repository share one clone:** deleting one of them stops its containers and takes it off the list, and the files stay for the others (the window says which stacks use them) - the clone goes, whole, with the last of them or with **Delete the project...** |

A Git stack with new commits on the remote shows a blue **UPDATE** badge: click it to see them in **Update from Git**. After an update without a start the badge reads **NOT STARTED**: the newest commit is in the folder, the stack still runs the old one - **Up** or **Rebuild** starts it.

### Automatic deploy

The stack's page (the project's, when it has several stacks) > **Automation**. One project has one automatic deploy, also when its repository has several stacks: the newest commit is taken the way **Update from Git** does it, then every stack of the project is started.

**Turn on automatic deploy...** (later **Change...**) asks three things:

| | |
|---|---|
| **When** | **On every push:** after you save, DockGate shows a URL and a secret; add them to the repository once (GitHub, GitLab, Bitbucket, Gitea, or CI with `Authorization: Bearer <secret>`). The Git host must reach DockGate at a public address. **On a schedule:** with **Only when there is a new commit** DockGate asks the repository and starts nothing when it has nothing new - this needs no public address. Both can be on. By hand always works: **Deploy now** |
| **After it** | **Check that the site answers:** an address, asked from the server for about a minute. No good answer means the deploy failed |
| **If it fails** | **Go back to the version before and start it.** The code and the containers go back. **The data in databases and volumes does not:** a migration that ran stays |

- The same commit is deployed **once**, also when a webhook and a schedule both see it. A push to another branch is answered and ignored.
- A commit that failed and went back is not tried again by the schedule. Push a newer one, or press **Deploy now**. **Last look** on the card says what the last check found.
- When the copy has changes of its own, or was put back by hand (**held**), the schedule leaves it and says why.
- It is a [deploy recipe](tasks.md#deploy-recipes). **More steps in Tasks** adds your own (a migration, a backup); the card then changes only when it runs. A recipe of an earlier version that pulls one folder is offered **Update the whole project instead...**; it does not change by itself.
- A stack DockGate did not clone gets `git pull` and `docker compose up --build` in its folder. Its schedule deploys every time.

**Older ways that still work.** The card lists them when the project has them, and they need no change:

- **The webhook address of earlier versions** (`/api/compose/webhook/<project>`, **Show address...**). It starts the automatic deploy; when there is none, it updates the project and starts it, without a check. The secret goes into the provider's secret field - GitHub / Gitea sign the push with it, GitLab sends it as its token, Bitbucket signs - so it never travels in the URL. **New secret...** makes another one: the old one stops working at once. An older form with `?key=<secret>` in the URL works but is deprecated (the URL with the secret lands in logs).
- **Git sync schedules** (Tools > Schedules). They run the automatic deploy too when there is a new commit. A new one can not be added: use the schedule above.

**Access tokens** of private repositories are kept encrypted in DockGate's database (Git > Access) and given to git by DockGate's credential helper for each fetch - never written into a project's record, a checkout's `.git/config` (where a login on the server or the project's containers could read them) or a command line (which every user of a server sees in `ps`; on an SSH server the token reaches git on the command's input). A token is used for the host of its repository only: a project deleted and deployed again under its name from another Git host never gets it, and deleting a project removes its token. A token typed into the repository URL (`https://user:token@host/...`) is taken out of it the same way; a token is sent over `https://` only. Update from Git, the update badge, the stacks of a plan, **Pull at a path** and every git of a **Tasks** run or recipe (a Git pull step, `make deploy`, a `deploy.sh`) all get it - a run reads it from a file of its own, not from its environment; a folder connected to Git from Tasks keeps its token under that folder. A user name in the repository URL (`https://bob@bitbucket.org/...`) is kept and sent with the token. A script of **Server Console > Scripts** runs on the server by itself and uses the server's own access: give the server an SSH deploy key, or deploy with a recipe. Tokens of projects deployed by older versions are moved there on the first start; a checkout on an SSH server is cleaned on its next update (credentials in a checkout that are not the saved token are left where they are). The saved files of the deploy history (the `.env` included) are encrypted too; the copy of the database made before that, `data/backups/docker-panel-before-history-encryption.db`, still holds them in plain text - delete it once the new version runs well.

## Update from Git

Every Git update of a stack goes through one window. It first asks the repository what is new and shows, without changing anything:

| Part | What it shows |
|---|---|
| **Incoming commits** | The new commits of the branch: hash, message, author |
| **Files that change** | Added, changed and deleted files |
| **This copy on the server** | Tracked files changed on the server and not committed, commits that exist only in this copy, files the update would write over, and how many files are outside Git (`.env`, data) - those are never touched |

Then you choose:

| Button | What it does |
|---|---|
| **Pull** | Moves the copy forward to the new commit. Nothing is lost. Greyed out, with the reason, when it is not possible: the copy has commits of its own, or a file changed here is also changed by the update |
| **Force pull...** | Makes the copy exactly the repository's commit. Before that DockGate keeps a backup: a branch `dockgate-backup-<date>-<time>` at the old commit, and the uncommitted changes as a patch inside `.git`. The confirmation lists what is replaced. **Undo...** in the **Git** tab brings it all back |
| **Branch** + **Preview this branch** | Shows what changing to another branch would do; **Change branch** (or **Force change branch...**) then switches the copy and DockGate remembers the branch |
| **Start the stack again after the update** | Runs `docker compose up -d --build --force-recreate` after the files changed. The commit counts as *deployed* only when that start worked; without it the files are updated and the containers keep running the old code |

**A folder that is gone.** When a project's folder was deleted or moved outside DockGate, its row shows **folder gone** (projects of this host), and Update from Git and its Git card say so - DockGate never clones it again on its own (a folder can hold an `.env` or data). **Git ▾ > Check for old records...** asks the server once which recorded folders are still there and lists the projects that need a look: *folder gone* (can be removed), *folder gone, containers there* (they run from somewhere else - look first) and *no containers* (the folder is there - start it or Delete it). **Remove from DockGate** - here, or on the Git card of such a project - takes only DockGate's record, its saved access token and hold away; a copy is kept in `data/backups/records-removed-<time>/`, and nothing on the server is touched. A record whose folder in DockGate still holds other files is not removed (use Delete).

**Windows that work keep working.** Closing Update from Git, Update all from Git, a deploy's log or Connect to Git while it asks the repository, pulls, deploys or connects does not stop it: the window is tucked into the bottom right corner and the work goes on. Click the chip to bring the window back as it was; it turns ✓ or ✗ when the work ends (and says so). A window with fields to fill in closes by × or Cancel only - a click beside it does not close it.

**One SSH key, one GitHub repository.** GitHub takes an SSH key as a *deploy key* into one repository only ("Key already in use" for a second one), so a key of **Servers > SSH keys** that a project already uses for one GitHub repository does not open another - git answers *Permission denied (publickey)*. Where you choose a key (Deploy from Git, Connect to Git, Git > Access...) DockGate says which projects and repositories it is connected to already, and so does that refusal. Choose another key for the new repository - **New key for this repository** (next to the key choice) makes one, shows its public key with Copy and opens the host's page where it is added as a deploy key (leave *Allow write access* unticked), then **Test** - or use an access token. A key added to your GitHub *account* (not as a deploy key) works for all your repositories - then the note does not apply. GitLab, Bitbucket and Gitea take one key into many repositories.

When the repository refuses DockGate or can not be read (a private repository, an expired token, a key not in its Deploy keys), the window and each row of **Update all from Git** show **Access...** next to the reason: choose an access token or an SSH key there, and DockGate asks the repository again after you save.

**Go back...** in the history previews going back to the commit before an update and does it as a force (with a backup). After a Go back or an **Undo...** the stack is **held** there: schedules, webhooks, Update all and a deploy recipe run by its webhook, CI or schedule leave it (the Git tab says so) until you update it in **Update from Git**. A recipe you run by hand (**Deploy**) still runs.

A `git pull` or commit made by hand over SSH shows in the history as **Changed outside DockGate** (from -> to), noted before the next update. **Git on the server...** (Git card and Git tab of a stack on an SSH server, and a column of **Git > Git health check**) says whether `git pull` works there by hand and, if not, why. **Fix** shows first what it would change - only the clone's own settings (`core.sshCommand`, `remote.origin.fetch`, origin's SSH address for a key) and DockGate's key file in `~/.dockgate/keys` - then checks the way you would (`git ls-remote` with the clone's own settings); if that still fails, every setting is put back. It never touches the files, the branch, the server's `~/.ssh`, another user, or writes a token. When the clone belongs to another user than the one DockGate logs in with, or the project uses an access token, it explains what to do instead. **Git by hand on the server** works in a project kept *On the server*: with an SSH key chosen in DockGate the clone is told to use it (`core.sshCommand`, set at the deploy, by Git > Access and by an update), and it knows every branch of the repository, so `git pull`, `git fetch` and `git checkout <branch>` work as the SSH user DockGate logs in with. Not with an access token (it is kept in DockGate only, never on the server - use an SSH key for git by hand), not as another user of the server (the clone and the key are the SSH user's), and not for a project kept *In DockGate* (the server has no `.git`). A pull by hand changes the files only: the list then says **pulled, not started** - press **Up** or **Rebuild** to run the new code. A file you kept from the server when the folder was connected (*Connect to Git*) reads **kept from the server when it was connected** in the window, so a refused Pull is never a surprise.

Files outside Git are never deleted or overwritten - not by Pull, not by Force pull. When the update brings files that are here already outside Git (copied by hand or by another deploy), the window lists them - those that are **the same as in the update** and those that **differ** - and Pull and Force pull wait for you: tick **I know these files - move them to a backup and continue**. They are moved into a backup folder inside the checkout's `.git`, never deleted, and **Undo** in the Git tab puts them back (also after a Pull). If the update fails, they go back at once. Other files outside Git (`.env`, data) are not touched; a schedule, a webhook or Update all never does this on its own.

**Schedules, webhooks and Update all never force.** When a copy has its own changes a schedule or a webhook skips it, writes it to the history as *skipped* with the reason, and a scheduled Git sync reports it as needing attention; Update all shows it (and a held stack) as *blocked* with the reason. Open the stack and decide in **Update from Git**.

## Good to know

- Deploy and update jobs keep running when you close the window or the browser.
- **Down** keeps the volumes, so the data stays. Only **Delete stack...** with *Remove the project files* deletes files.
- A stack started outside DockGate (*external*) shows here too: you can stop, start, restart and move it, but DockGate has no copy of its compose file.
- To update the images of a running stack, use **Resources > Containers > Update** on its containers, or **Rebuild...** with *pull*.
- Deploy history keeps the files of each deploy, so a bad change can be undone with **Redeploy this**.

## Errors and fixes

| You see | Why | What to do |
|---|---|---|
| `Invalid project name (only a-z, 0-9, _, -)` | Uppercase letters, spaces or dots in the name | e.g. `my-app` |
| Update from Git: `could not read Username for 'https://github.com'` | A private repository over HTTPS, and git has no access token | **Git > Access...** on the stack's page: paste an access token (or choose an SSH key) and **Test** |
| Update from Git: `Permission denied (publickey)` | The server's SSH key is not accepted for the repository | **Git > Access...**: choose an SSH key and add its public key to the repository's Deploy keys - or use an access token |
| Update from Git: `The repository refused the access token` | The token is wrong, expired, or can not read this repository | Paste a new token in **Git > Access...** |
| `A different project named "<name>" already exists - rename this one.` | The name is taken on this server | Choose another name |
| `Invalid compose file: ...` | The YAML does not parse, or Compose refuses it | Fix the line shown in the message |
| `No docker-compose.yml (or compose.yaml) found in the folder` | Upload a folder without a compose file | Add one at the top of the folder |
| `Folder exceeds the 1GB upload limit - use pre-built images or git-based deploy for large projects` | Too large to upload | Push images to a registry, or deploy from Git |
| `Upload session expired - start over` | The upload was left too long | Upload again |
| `A git URL is required (https://... or git@host:owner/repo.git for an SSH key)` | Empty or wrong repository URL | Paste the clone URL |
| `With an SSH key, use the SSH clone URL (git@host:owner/repo.git)` | An HTTPS URL with an SSH key | Use the `git@...` URL |
| `This copy has 1 commit the repository does not have - Pull can only move forward` | A commit was made on the server | Push that commit to the repository, or **Force pull...** (it stays in the backup branch) |
| `Changed here and in the update: <files>` | Those files were edited on the server and the new commits change them too | Commit / move the change, or **Force pull...** (the change is kept as a patch, **Undo...** restores it) |
| `The update adds files that exist here outside Git: <files> - move them away first` | The new commits add a file that already exists on the server outside Git | Move or rename that file, then update again |
| `The checkout changed since the preview - preview again` | Something changed the copy after the window showed it | Close and open **Update from Git** again |
| `The repository has no branch "<name>"` | A typo, or the branch was deleted | Check the branch name |
| `This folder is not the top of its Git checkout ...` | The stack's folder is inside another repository | Connect the stack's own folder to Git, or adopt the right folder |
| `Git refuses the folder …: it belongs to another user` | The checkout belongs to another user than the one DockGate runs git as | On this host DockGate (root) runs git as the folder's owner by itself. On an SSH server give the SSH user passwordless sudo (DockGate then runs git as the owner), or `chown -R` the folder to that user. DockGate never turns git's ownership check off |
| `Adopt on this host looks inside /opt/stacks only` | The folder is outside `/opt/stacks` (the host folder DockGate's container sees) | Move it into `/opt/stacks`, or add the machine as an SSH server |
| `Remote deploy needs a remote SSH server active in the header.` | The server was switched meanwhile | Pick the server again |
| `Switch to the server this project was deployed to, then update.` | Update from folder on another server | Pick that server |
| `This project was adopted in place - DockGate never re-uploads or cleans an adopted folder. ...` | Update from folder on an adopted project | Edit the files on the server, then **Up** |
| `Deploy job not found (it may have finished and expired)` | An old job log | Look at **Deploy history...** |
