const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const dockerService = require('./docker');
const { stmts } = require('./db');
const { logAction } = require('./audit');

const app = express();
const server = http.createServer(app);
// Node ends any request that takes longer than 5 minutes in all (requestTimeout): a large upload in Files was cut
// halfway with 408. Uploads stop themselves after 2 minutes without data instead; headers must still arrive in time.
server.requestTimeout = 0;
// maxHttpBufferSize: 10MB so large streamed messages (build logs, exec output) don't trip the 1MB default.
// Same-origin only by default; set ALLOWED_ORIGIN to permit a specific cross-origin panel (cookie auth needs credentials).
const io = new Server(server, {
  cors: process.env.ALLOWED_ORIGIN ? { origin: process.env.ALLOWED_ORIGIN, credentials: true } : { origin: false },
  maxHttpBufferSize: 10 * 1024 * 1024, // large streamed messages (build logs, exec output)
});

const monitorManager = require('./notifications/monitor-manager');
const { attachHostTerminal } = require('./host-terminal');

const PORT = process.env.PORT || 7077;

// Which reverse proxies may set X-Forwarded-For (TRUST_PROXY env, default: none) - the login rate limit
// and the audit source IP rely on it, so trusting every hop would let any client spoof its IP.
const trustProxy = require('./trust-proxy');
app.set('trust proxy', trustProxy.setting);
if (trustProxy.setting === true) console.warn('[security] TRUST_PROXY=true - every X-Forwarded-For hop is trusted. Only safe when DockGate is reachable ONLY through your proxy.');

// Middleware
// Body parsing: 5MB protects every endpoint (SSH key uploads, normal API payloads). The folder-deploy
// upload sends files as base64 JSON, so THAT route family gets 600MB. The UI uploads file-by-file, so
// total project size can reach 1GB (UPLOAD_MAX_BYTES in compose.js); a single file is JSON/V8-capped
// near ~384MB (base64 ≈ ×1.34 -> ~512MB string max). A global 5MB parser would otherwise reject it first.
const jsonSmall = express.json({ limit: '5mb', verify: (req, _res, buf) => { if (req.url.startsWith('/api/hooks/') || req.url.startsWith('/api/compose/webhook/')) req.rawBody = buf; } }); // webhooks are signed over the raw body
const jsonLarge = express.json({ limit: '600mb' });
// covers /deploy-folder (single-shot) and /deploy-folder-file (per-file upload - one big binary file can still be ~67MB as base64)
const jsonImport = express.json({ limit: '100mb' }); // Databases > Import CSV sends the rows as JSON
app.use((req, res, next) => (req.path.startsWith('/api/compose/deploy-folder') ? jsonLarge : /^\/api\/databases\/[^/]+\/db\/[^/]+\/import$/.test(req.path) ? jsonImport : jsonSmall)(req, res, next));

// Cache-busting: index.html-dəki hər asset URL-i ?v=<versiya> ilə möhürlənir (__V__ placeholder),
// beləcə hər relizdən sonra brauzer köhnə JS/CSS-i yox, təzəsini çəkir (hard refresh lazım olmur).
const APP_VERSION = require('../package.json').version;
const INDEX_HTML = require('fs')
  .readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8')
  .replace(/__V__/g, APP_VERSION);
app.get(['/', '/index.html'], (req, res) => res.type('html').send(INDEX_HTML));

app.use(express.static(path.join(__dirname, '..', 'public')));

// ---- Authentication gate ----
// /api/auth/* (login/logout/status/setup) is open; EVERY other /api route + the dashboard require a
// valid session cookie. Static SPA assets stay public (they're the app shell, no data); the client
// renders the login/setup screen when /api/auth/status reports unauthenticated. Registered BEFORE the
// business routes so requireAuth runs first for them.
const { requireAuth, checkOrigin } = require('./auth/middleware');
app.use('/api', checkOrigin);                    // CSRF defense-in-depth: cross-origin state change -> 403
app.use('/api/auth', require('./routes/auth'));  // open: login / logout / status / setup
// Open webhooks, each checked against its own secret (they can not carry a session): deploy recipes, and the
// Compose Git webhook (?key=), which until now sat behind the session gate and so could not be called.
app.use('/api/hooks', require('./routes/hooks'));
app.post('/api/compose/webhook/:project', (req, res, next) => { req.url = `/webhook/${encodeURIComponent(req.params.project)}${req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''}`; require('./routes/compose')(req, res, next); });
app.use('/api', requireAuth);                    // everything else needs a session
app.use('/api', require('./auth/server-gate').requireServerGate); // a server's access password, per session

// REST Routes
app.use('/api/containers', require('./routes/containers'));
app.use('/api/images', require('./routes/images'));
app.use('/api/builds', require('./routes/builds'));
app.use('/api/volumes', require('./routes/volumes'));
app.use('/api/networks', require('./routes/networks'));
app.use('/api/compose', require('./routes/compose'));
app.use('/api/git-connect', require('./routes/git-connect'));
app.use('/api/proxies', require('./routes/proxies'));
app.use('/api/help', require('./routes/help')); // System > Help: the guide inside DockGate
app.use('/api/swarm', require('./routes/swarm')); // Docker Swarm on the server in use
app.use('/api/files', require('./routes/files'));
app.use('/api/system', require('./routes/system'));
app.use('/api/cleanup', require('./routes/cleanup'));
app.use('/api/servers', require('./routes/servers'));
app.use('/api/firewall-lists', require('./routes/ip-lists')); // IP lists used as firewall port sources
app.use('/api/fleet-bans', require('./routes/fleet-bans')); // honeypot bans shared with every server
app.use('/api/os-updates', require('./routes/os-updates')); // Servers > Updates: what every server can update
app.use('/api/fleet-users', require('./routes/fleet-users')); // Servers > Users: users and SSH keys on every server
app.use('/api/servers', require('./routes/firewall')); // Firewall: inbound/outbound rules, defaults, Docker isolation
app.use('/api/servers', require('./routes/security')); // Access & SSH, Users, Firewall, deploy user, reboot
app.use('/api/servers', require('./routes/cron')); // Server Console > Cron
app.use('/api/servers', require('./routes/sysconf')); // Server Console > System
app.use('/api/servers', require('./routes/scripts')); // Server Console > Scripts
app.use('/api/registries', require('./routes/registries'));
app.use('/api/ssh-keys', require('./routes/ssh-keys'));
app.use('/api/agent', require('./routes/agent'));
app.use('/api/monitoring', require('./routes/monitoring'));
app.use('/api/templates', require('./routes/templates'));
app.use('/api/meta', require('./routes/settings'));
app.use('/api/dg-backup', require('./routes/dg-backup')); // Settings > Backup: DockGate's own data
app.use('/api/schedules', require('./routes/schedules')); // Tools > Schedules
app.use('/api/uptime', require('./routes/uptime')); // Observe > Uptime
app.use('/api/databases', require('./routes/databases')); // Tools > Databases (PostgreSQL)
app.use('/api/tasks', require('./routes/tasks')); // Deploy > Tasks (Makefile, scripts, recipes)

// Startup-da saxlanmış aktiv server-i bərpa et (yalnız "local" olmadıqda)
try {
  const savedServerId = stmts.getSetting.get('active_server')?.value;
  if (savedServerId && savedServerId !== 'local') {
    dockerService.setActiveServer(savedServerId);
    console.log(`[startup] Active server restored: ${savedServerId}`);
  }
} catch (err) {
  console.error('[startup] Could not restore active server:', err.message);
  console.error('[startup] Falling back to local Docker socket');
}

// Dashboard summary endpoint / Dashboard məlumat endpoint-i
app.get('/api/dashboard', async (req, res) => {
  try {
    // Faza 1: Əsas məlumatlar paralel (size:false - sürətli) / Phase 1: Core data in parallel (no size - fast)
    const [containers, images, volumes, networks, systemInfo, diskUsage, composeProjects] = await Promise.all([
      dockerService.listContainers(true),
      dockerService.listImages(),
      dockerService.listVolumes(),
      dockerService.listNetworks(),
      dockerService.getSystemInfo(),
      dockerService.getDiskUsage(),
      dockerService.listComposeProjects(),
    ]);

    const running = containers.filter(c => c.state === 'running');
    const stopped = containers.filter(c => c.state === 'exited');
    const restarting = containers.filter(c => c.state === 'restarting');
    const paused = containers.filter(c => c.state === 'paused');

    // Get favorites / Favoritləri al
    const favorites = stmts.getFavorites.all();
    const recentActivity = stmts.getActivity.all(10);

    // Smart insights / Ağıllı təhlillər
    const insights = [];
    const oldStopped = stopped.filter(c => {
      const created = new Date(c.created * 1000);
      const daysOld = (Date.now() - created.getTime()) / (1000 * 60 * 60 * 24);
      return daysOld > 7;
    });
    if (oldStopped.length > 0) {
      insights.push({ type: 'warning', message: `${oldStopped.length} stopped container(s) have been inactive for 7+ days`, action: 'cleanup' });
    }

    const unusedImages = images.filter(i => !i.inUse);
    if (unusedImages.length > 0) {
      const size = unusedImages.reduce((a, i) => a + i.size, 0);
      insights.push({ type: 'info', message: `${unusedImages.length} unused image(s) taking ${formatBytes(size)}`, action: 'cleanup' });
    }

    const danglingImages = images.filter(i => i.isDangling);
    if (danglingImages.length > 0) {
      insights.push({ type: 'warning', message: `${danglingImages.length} dangling image(s) found`, action: 'cleanup' });
    }

    const unusedVolumes = volumes.filter(v => !v.inUse);
    if (unusedVolumes.length > 0) {
      insights.push({ type: 'info', message: `${unusedVolumes.length} volume(s) not attached to any container`, action: 'cleanup' });
    }

    // Faza 2: Stats + health paralel (yalnız running üçün) / Phase 2: Stats + health in parallel (running only)
    let containerStats = [];
    let healthStats = { healthy: 0, unhealthy: 0, noHealthcheck: 0, starting: 0 };
    let containerDetails = [];

    if (running.length > 0) {
      const [statsResults, inspectResults] = await Promise.all([
        // CPU/RAM stats - top 10 / CPU/RAM statistikası - ilk 10
        Promise.all(running.slice(0, 10).map(async (c) => {
          try {
            const stats = await dockerService.getContainerStats(c.id);
            return { name: c.name, id: c.shortId, ...stats };
          } catch(e) { return null; }
        })),
        // Health inspect - top 20 / Sağlamlıq yoxlaması - ilk 20
        Promise.all(running.slice(0, 20).map(async (c) => {
          try {
            const info = await dockerService.inspectContainer(c.id);
            const health = info.State?.Health?.Status;
            return {
              name: c.name,
              id: c.shortId,
              health: health || 'none',
              startedAt: info.State?.StartedAt,
              restartCount: info.RestartCount || 0,
              status: c.status,
            };
          } catch(e) { return null; }
        })),
      ]);

      containerStats = statsResults.filter(Boolean).sort((a, b) => b.cpuPercent - a.cpuPercent);
      containerDetails = inspectResults.filter(Boolean);
      for (const cd of containerDetails) {
        if (cd.health === 'healthy') healthStats.healthy++;
        else if (cd.health === 'unhealthy') healthStats.unhealthy++;
        else if (cd.health === 'starting') healthStats.starting++;
        else healthStats.noHealthcheck++;
      }
    }

    // Port map - all exposed ports / Port xəritəsi - bütün açıq portlar
    const portMap = [];
    for (const c of containers) {
      for (const p of (c.ports || [])) {
        if (p.PublicPort) {
          portMap.push({
            container: c.name,
            containerId: c.shortId,
            state: c.state,
            hostPort: p.PublicPort,
            containerPort: p.PrivatePort,
            protocol: p.Type || 'tcp',
            hostIp: p.IP || '0.0.0.0',
          });
        }
      }
    }
    portMap.sort((a, b) => a.hostPort - b.hostPort);

    // Top images by size / Ən böyük image-lər
    const topImages = [...images]
      .sort((a, b) => b.size - a.size)
      .slice(0, 8)
      .map(i => ({
        id: i.shortId,
        tag: (i.repoTags && i.repoTags[0] !== '<none>:<none>') ? i.repoTags[0] : i.shortId,
        size: i.size,
        inUse: i.inUse,
        created: i.created,
      }));

    res.json({
      summary: {
        totalContainers: containers.length,
        running: running.length,
        stopped: stopped.length,
        restarting: restarting.length,
        paused: paused.length,
        totalImages: images.length,
        totalVolumes: volumes.length,
        totalNetworks: networks.length,
        composeProjects: composeProjects.length,
      },
      system: {
        dockerVersion: systemInfo.ServerVersion,
        os: `${systemInfo.OperatingSystem}`,
        kernel: systemInfo.KernelVersion,
        architecture: systemInfo.Architecture,
        cpus: systemInfo.NCPU,
        memory: systemInfo.MemTotal,
        storageDriver: systemInfo.Driver,
      },
      diskUsage: {
        images: diskUsage.Images?.reduce((a, i) => a + (i.Size || 0), 0) || 0,
        containers: diskUsage.Containers?.reduce((a, c) => a + (c.SizeRw || 0), 0) || 0,
        volumes: diskUsage.Volumes?.reduce((a, v) => a + (v.UsageData?.Size || 0), 0) || 0,
        buildCache: diskUsage.BuildCache?.reduce((a, b) => a + (b.Size || 0), 0) || 0,
      },
      containerStats,
      healthStats,
      containerDetails,
      portMap,
      topImages,
      insights,
      favorites,
      recentActivity,
      composeProjects,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// SPA fallback
app.get('*', (req, res) => {
  if (!req.path.startsWith('/api')) {
    res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  } else res.status(404).json({ error: `No API at ${req.path}` }); // was left unanswered: the request hung until it timed out
});
app.all('/api/*', (req, res) => res.status(404).json({ error: `No API at ${req.method} ${req.path}` }));

// Error handler - turn an oversized body (and other thrown errors) into a clean JSON response
// instead of Express's default HTML stack. Must come after the routes.
app.use((err, req, res, next) => {
  if (err && (err.status === 413 || err.type === 'entity.too.large')) {
    return res.status(413).json({ error: 'Request body too large. Folder deploy accepts a project up to ~1GB (single file up to ~384MB); other endpoints up to 5MB. For bigger projects use pre-built images or Deploy from Git.' });
  }
  if (err) return res.status(err.status || 500).json({ error: err.message || 'Server error' });
  next();
});

// ============ WEBSOCKET ============
// Handshake auth - same session cookie as the REST gate. An unauthenticated client cannot open ANY
// live stream (build / logs / stats / events / terminal / host shell).
io.use((socket, next) => {
  const { verifyToken, readSessionToken } = require('./auth/session');
  const token = readSessionToken({ headers: socket.handshake.headers });
  if (verifyToken(token)) return next();
  next(new Error('unauthorized'));
});

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);
  socket.use(require('./auth/server-gate').socketGate(socket)); // a locked server opens no stream

  // System (host) terminal - shell on the active server (remote SSH host or local container). See host-terminal.js.
  attachHostTerminal(socket, { dockerService, stmts, logAction });

  // ---- Docker Image Push streaming (live console; credential auto-matched by registry host) ----
  socket.on('image:push', async ({ repoTag } = {}) => {
    try {
      if (!repoTag || typeof repoTag !== 'string') return socket.emit('image:push:error', { error: 'repoTag required' });
      const server = dockerService.getActiveServerId();
      socket.emit('image:push:started', { repoTag });
      const output = await dockerService.pushImageStream(repoTag, (event) => socket.emit('image:push:progress', event));
      // The daemon's final 'aux' event carries the pushed manifest's Tag/Digest/Size - surface it.
      const aux = (output || []).map(o => o && o.aux).filter(Boolean).pop() || null;
      logAction({ socket, server, resourceType: 'image', resourceName: repoTag, action: 'push' });
      // Auto-track the pushed repo under its DockGate-managed registry (populates the Browse view -
      // the cheap path that works for every provider, including those that block /v2/_catalog).
      try {
        const host = dockerService.registryHostOf(repoTag);
        const HUB = ['docker.io', 'index.docker.io', 'registry-1.docker.io', 'https://index.docker.io/v1/'];
        const cands = host === 'docker.io' ? HUB : [host];
        let reg = null;
        for (const c of cands) { reg = stmts.getRegistryByHost.get(c); if (reg) break; }
        if (reg) {
          let s = repoTag; const ls = s.lastIndexOf('/'), lc = s.lastIndexOf(':'); if (lc > ls) s = s.slice(0, lc);
          const fi = s.indexOf('/'); const first = fi >= 0 ? s.slice(0, fi) : '';
          const repo = (first && (first.includes('.') || first.includes(':') || first === 'localhost')) ? s.slice(fi + 1) : s;
          if (repo) { const now = new Date().toISOString(); stmts.insertTrackedRepo.run(reg.id, repo, now); stmts.touchTrackedRepo.run(now, reg.id, repo); }
        }
      } catch (e) { /* tracking is best-effort */ }
      socket.emit('image:push:done', { repoTag, tag: aux && aux.Tag, digest: aux && aux.Digest, size: aux && aux.Size });
    } catch (e) {
      socket.emit('image:push:error', { error: e.message });
    }
  });

  // ---- Docker Image Build streaming ----
  let buildStream = null;
  let activeBuildInfo = null; // {id, tag, server} - so build:cancel can write a meaningful audit entry
  socket.on('build:start', async ({ buildId, contextType, contextValue, gitToken, tag, dockerfile, nocache, pull, buildargs }) => {
    try {
      const crypto = require('crypto');
      const id = buildId || crypto.randomUUID();
      const startTime = Date.now();
      // The build runs on the ACTIVE daemon (local or the selected remote SSH host) via the
      // docker Proxy. Capture it so the audit entry and failure alert name the correct host
      // instead of hardcoding 'local'.
      const buildServer = dockerService.getActiveServerId();

      // Insert build record into DB / DB-yə build qeydini əlavə et
      stmts.insertBuild.run(id, tag || 'untagged', dockerfile || 'Dockerfile', contextValue || '', JSON.stringify(buildargs || {}), nocache ? 1 : 0, pull ? 1 : 0, 'building');
      socket.emit('build:started', { buildId: id });
      // Audit the INITIATION too (not just the outcome) - a cancelled/never-finishing build must leave a trace
      logAction({ socket, server: buildServer, resourceType: 'build', resourceName: tag || 'untagged', action: 'build_start', details: { buildId: id, contextType: contextType || 'url' } });
      activeBuildInfo = { id, tag: tag || 'untagged', server: buildServer };

      // 'inline' -> build from a Dockerfile typed in the UI (a generated single-file tar context);
      // 'url' (default) -> a Git repo / remote tarball that dockerode fetches.
      // gitToken (private repo): DockGate clones the repository itself (build-context.js - the token only in the
      // environment of its git) and sends the files as a tar context. It used to go into the URL the daemon cloned,
      // which put it in the daemon host's `ps`. Only the clean URL is saved (above); the token is never stored/logged.
      let context, gitCtx = null;
      if (contextType === 'inline') {
        context = dockerService.makeDockerfileTar(contextValue);
      } else if (gitToken && /^https:\/\//i.test(contextValue || '')) {
        socket.emit('build:log', { buildId: id, data: 'Cloning the repository in DockGate (private repository)...\n' });
        try {
          gitCtx = await require('./build-context').gitBuildContext(contextValue, gitToken);
        } catch (e) {
          // the daemon reported a failed clone in the build stream; DockGate's own clone records it the same way
          stmts.updateBuildStatus.run('failed', Date.now() - startTime, null, e.message, id);
          stmts.appendBuildLog.run(`ERROR: ${e.message}`, id);
          activeBuildInfo = null;
          throw e;
        }
        context = gitCtx.stream;
      } else {
        context = contextValue;
      }

      let stream;
      try {
        stream = await dockerService.buildImage(context, { tag, dockerfile, nocache, pull, buildargs });
      } catch (e) {
        if (gitCtx) gitCtx.cleanup(); // the tar was never read - its clone would stay in the temp folder
        throw e;
      }
      buildStream = stream;

      let fullLog = '';
      let imageId = null;
      let buildError = null; // structured error - scanning the log text for 'ERROR:' was fragile

      stream.on('data', (chunk) => {
        try {
          const lines = chunk.toString().split('\n').filter(l => l.trim());
          for (const line of lines) {
            const json = JSON.parse(line);
            let logLine = '';

            if (json.stream) {
              logLine = json.stream;
            } else if (json.status) {
              logLine = json.status + (json.progress ? ' ' + json.progress : '') + '\n';
            } else if (json.error || json.errorDetail) {
              // Docker build error field - we determine the status from this (not from the log text)
              buildError = json.error || json.errorDetail?.message || 'Build failed';
              logLine = 'ERROR: ' + buildError + '\n';
            } else if (json.aux && json.aux.ID) {
              imageId = json.aux.ID;
              logLine = 'Built image: ' + json.aux.ID + '\n';
            }

            if (logLine) {
              fullLog += logLine;
              socket.emit('build:log', { buildId: id, data: logLine, json });
            }
          }
        } catch (e) {
          const text = chunk.toString();
          fullLog += text;
          socket.emit('build:log', { buildId: id, data: text });
        }
      });

      stream.on('end', () => {
        const duration = Date.now() - startTime;
        const status = buildError ? 'failed' : 'success';

        stmts.updateBuildStatus.run(status, duration, imageId, buildError, id);
        stmts.appendBuildLog.run(fullLog, id);

        socket.emit('build:complete', { buildId: id, status, duration, imageId });
        // Audit on the actual build host (active server)
        logAction({ socket, server: buildServer, resourceType: 'build', resourceName: tag || 'untagged', action: status === 'failed' ? 'build_failed' : 'build_success', details: { buildId: id, duration } });
        if (status === 'failed') {
          // Route the failure through the monitor of the host the build ran on
          const mon = monitorManager.get(buildServer) || monitorManager.getLocal();
          if (mon) mon.triggerBuildFailed({ imageTag: tag, buildId: id, error: buildError, duration });
        }
        buildStream = null;
        activeBuildInfo = null;
      });

      stream.on('error', (err) => {
        const duration = Date.now() - startTime;
        stmts.updateBuildStatus.run('failed', duration, null, err.message, id);
        stmts.appendBuildLog.run(fullLog + '\nERROR: ' + err.message, id);

        socket.emit('build:error', { buildId: id, error: err.message });
        buildStream = null;
        activeBuildInfo = null;
      });

    } catch (err) {
      socket.emit('build:error', { buildId: buildId || 'unknown', error: err.message });
    }
  });

  socket.on('build:cancel', () => {
    if (buildStream) {
      try { buildStream.destroy(); } catch(e) {}
      buildStream = null;
      socket.emit('build:cancelled');
      // Audit the cancellation - destroying an active build is a state-changing operation
      if (activeBuildInfo) {
        logAction({ socket, server: activeBuildInfo.server, resourceType: 'build', resourceName: activeBuildInfo.tag, action: 'build_cancel', details: { buildId: activeBuildInfo.id } });
        activeBuildInfo = null;
      }
    }
  });

  // Container log streaming
  let logStream = null;
  // since / until: unix seconds (Observe > Logs time range). With a range the whole range is sent
  // (Docker applies tail to it too, capped at 20 000 lines); with an end time there is nothing to follow.
  socket.on('logs:subscribe', async ({ containerId, tail = 100, timestamps = false, since, until }) => {
    if (logStream) { try { logStream.destroy(); } catch(e){} logStream = null; }
    try {
      const container = dockerService.docker.getContainer(containerId);
      // The log viewer loads at most 10,000 of the newest lines (also inside a time range).
      const n = Math.min(10000, Math.max(1, parseInt(tail, 10) || 100));
      const opts = { stdout: true, stderr: true, tail: n, follow: true, timestamps: !!timestamps };
      const sec = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : null);
      if (sec(since)) { opts.since = sec(since); opts.tail = Math.max(n, 10000); }
      if (sec(until)) { opts.until = sec(until); opts.follow = false; }
      logStream = await container.logs(opts);
      logStream.on('data', (chunk) => {
        const text = dockerService.demuxLogs(chunk);
        socket.emit('logs:data', { containerId, data: text });
      });
      logStream.on('end', () => socket.emit('logs:end', { containerId }));
      logStream.on('error', (err) => socket.emit('logs:error', { containerId, error: err.message }));
    } catch (err) {
      socket.emit('logs:error', { containerId, error: err.message });
    }
  });

  socket.on('logs:unsubscribe', () => {
    if (logStream) { try { logStream.destroy(); } catch(e){} logStream = null; }
  });

  // Container stats streaming
  let statsStream = null;
  socket.on('stats:subscribe', async ({ containerId }) => {
    if (statsStream) { try { statsStream.destroy(); } catch(e){} statsStream = null; }
    try {
      const container = dockerService.docker.getContainer(containerId);
      statsStream = await container.stats({ stream: true });
      statsStream.on('data', (chunk) => {
        try {
          const raw = JSON.parse(chunk.toString());
          const parsed = dockerService.parseStats(raw);
          socket.emit('stats:data', { containerId, ...parsed });
        } catch (e) { /* ignore */ }
      });
      statsStream.on('end', () => socket.emit('stats:end', { containerId }));
    } catch (err) {
      socket.emit('stats:error', { containerId, error: err.message });
    }
  });

  socket.on('stats:unsubscribe', () => {
    if (statsStream) { try { statsStream.destroy(); } catch(e){} statsStream = null; }
  });

  // Docker events streaming
  let eventStream = null;
  socket.on('events:subscribe', async (payload) => {
    try {
      // Destroy previous stream if exists / Əvvəlki stream varsa sil
      if (eventStream) { try { eventStream.destroy(); } catch(e){} eventStream = null; }

      // payload: { filters?, since? } - since (unix saniyə) Docker-a keçmiş hadisələri replay etdirir,
      // sonra axın canlı davam edir. since yoxdursa yalnız yeni hadisələr gəlir (köhnə davranış).
      const { filters, since } = payload || {};
      const opts = (filters && Object.keys(filters).length > 0) ? { filters } : {};
      if (Number.isFinite(since) && since > 0) opts.since = Math.floor(since);
      eventStream = await new Promise((resolve, reject) => {
        dockerService.docker.getEvents(opts, (err, stream) => {
          if (err) reject(err);
          else resolve(stream);
        });
      });
      // Docker sends one JSON object per line, but one chunk can carry several (a replayed range) or half of one.
      let pending = '';
      eventStream.on('data', (chunk) => {
        pending += chunk.toString();
        const lines = pending.split('\n'); pending = lines.pop();
        // DockGate's own short-lived helpers (config writes, site checks, commands on the host) are not your events
        const own = (ev) => ev && ev.Type === 'container' && ev.Actor && ev.Actor.Attributes && ev.Actor.Attributes['dockgate.helper'];
        for (const line of lines) {
          if (!line.trim()) continue;
          try { const ev = JSON.parse(line); if (!own(ev)) socket.emit('events:data', ev); } catch (e) { /* ignore parse errors */ }
        }
        if (pending.trim().startsWith('{') && pending.trim().endsWith('}')) { try { const ev = JSON.parse(pending); pending = ''; if (!own(ev)) socket.emit('events:data', ev); } catch (e) { /* not complete yet */ } }
      });
      eventStream.on('error', (err) => {
        socket.emit('events:error', { error: err.message });
      });
    } catch (err) {
      socket.emit('events:error', { error: err.message });
    }
  });

  socket.on('events:unsubscribe', () => {
    if (eventStream) { try { eventStream.destroy(); } catch(e){} eventStream = null; }
  });

  // Container terminal (exec) - slot-aware to support split screen / dual terminals
  const termStreams = new Map(); // slot -> { stream, exec }

  socket.on('terminal:start', async ({ containerId, shell = '/bin/sh', slot = 0, serverId = null }) => {
    try {
      if (termStreams.has(slot)) {
        try { termStreams.get(slot).stream.end(); } catch(e) {}
        termStreams.delete(slot);
      }

      // serverId (optional): a container on another DockGate server, e.g. a Swarm task on another node
      let client = dockerService.docker;
      if (serverId && serverId !== (dockerService.getActiveServerId() || 'local')) {
        if (serverId === 'local') client = dockerService.createLocalClient();
        else {
          const row = stmts.getServer.get(String(serverId));
          if (!row) throw new Error('Unknown server');
          client = dockerService.createSshClient(row);
        }
      }
      const container = client.getContainer(containerId);
      const exec = await container.exec({
        Cmd: [shell],
        AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: true,
      });
      const stream = await exec.start({ hijack: true, stdin: true, Tty: true });

      stream.on('data', (chunk) => {
        socket.emit('terminal:data', { containerId, data: chunk.toString('utf8'), slot });
      });
      stream.on('end', () => socket.emit('terminal:end', { containerId, slot }));

      termStreams.set(slot, { stream, exec });

      // Audit - interactive shell access into the container (session level; keystrokes are not logged)
      logAction({ socket, resourceId: containerId, resourceType: 'container', resourceName: containerId.substring(0, 12), action: 'terminal_open', details: { shell, slot, ...(serverId ? { serverId } : {}) } });
      socket.emit('terminal:ready', { containerId, slot });
    } catch (err) {
      socket.emit('terminal:error', { containerId, error: err.message, slot });
    }
  });

  socket.on('terminal:input', (payload) => {
    const slot = (typeof payload === 'object' && payload !== null && payload.slot !== undefined) ? payload.slot : 0;
    const data = typeof payload === 'string' ? payload : payload?.data;
    const s = termStreams.get(slot);
    if (s?.stream && data !== undefined) {
      try { s.stream.write(data); } catch(e) {}
    }
  });

  socket.on('terminal:resize', (payload) => {
    const slot = (typeof payload === 'object' && payload !== null && payload.slot !== undefined) ? payload.slot : 0;
    const cols = payload?.cols;
    const rows = payload?.rows;
    const s = termStreams.get(slot);
    if (s?.exec && cols && rows) {
      // dockerode returns a promise: a resize before the exec has started (or after it ended) rejects with
      // "exec process is not started" - catch it, or the unhandled rejection stops DockGate.
      try { Promise.resolve(s.exec.resize({ h: rows, w: cols })).catch(() => {}); } catch(e) {}
    }
  });

  socket.on('terminal:stop', (payload) => {
    const slot = (typeof payload === 'object' && payload !== null && payload.slot !== undefined) ? payload.slot : (typeof payload === 'number' ? payload : undefined);
    if (slot !== undefined) {
      if (termStreams.has(slot)) {
        try { termStreams.get(slot).stream.end(); } catch(e) {}
        termStreams.delete(slot);
      }
    } else {
      for (const { stream } of termStreams.values()) {
        try { stream.end(); } catch(e) {}
      }
      termStreams.clear();
    }
  });

  // Cleanup on disconnect
  socket.on('disconnect', () => {
    if (buildStream) try { buildStream.destroy(); } catch(e){}
    if (logStream) try { logStream.destroy(); } catch(e){}
    if (statsStream) try { statsStream.destroy(); } catch(e){}
    if (eventStream) try { eventStream.destroy(); } catch(e){}
    if (socket._termStream) try { socket._termStream.end(); } catch(e){}
    console.log('Client disconnected:', socket.id);
  });
});

// Utils
function formatBytes(bytes, decimals = 2) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + ' ' + sizes[i];
}

// Start server
server.listen(PORT, process.env.BIND_HOST || '0.0.0.0', () => {
  console.log(`\n  🐳 DockGate Control Panel`);
  console.log(`  ────────────────────────`);
  console.log(`  -> http://localhost:${PORT}`);
  console.log(`  > Listening on port ${PORT}\n`);

  // Start one event monitor per registered server (local + every SSH host).
  // Notifications fire from any server regardless of which one is active in the UI.
  monitorManager.startAll();
  // Server health: reachability, disk, memory and CPU alerts for every server, checked once a minute.
  if (process.env.NODE_ENV !== 'test') require('./notifications/health-monitor').start();
  if (process.env.NODE_ENV !== 'test') require('./uptime').start(); // Observe > Uptime checks
  if (process.env.NODE_ENV !== 'test') require('./task-recipes').start(); // Deploy > Tasks: scheduled recipes
  if (process.env.NODE_ENV !== 'test') require('./proxy-edit').start(); // Proxies & SSL: renew DockGate's Let's Encrypt certificates
  if (process.env.NODE_ENV !== 'test') require('./cron-monitor').start(); // cron jobs failed / did not run
  if (process.env.NODE_ENV !== 'test') { require('./os-updates').start(); require('./os-update-run').start(); } // Servers > Updates: the daily check; runs in work and planned reboots
  if (process.env.NODE_ENV !== 'test') require('./schedules').start(); // scheduled prune / volume backup / Git sync
  if (process.env.NODE_ENV !== 'test') require('./honeypot-fleet').start(); // honeypot bans shared with every server, every 5 min
  if (process.env.NODE_ENV !== 'test') require('./firewall-monitor').start(); // web traffic blocked / isolation rules left behind, every 5 min
  if (process.env.NODE_ENV !== 'test') { require('./swarm-monitor').start(); require('./swarm-stacks').startBridgeKeeper(); require('./agent/control').start(); require('./compose-heal').start(); require('./compose-autoscale').start(); require('./swarm-firewall').start(); require('./compose-keep').start(); }
  if (process.env.NODE_ENV !== 'test') require('./swarm-services').startSampler(); // Swarm > Services > Graphs (every 2 min, 48 h)
  if (process.env.NODE_ENV !== 'test') require('./swarm-autoscale').start(); // autoscale rules, every minute
  if (process.env.NODE_ENV !== 'test') require('./swarm-backup').start(); // nightly Swarm backup (data/swarm-backups, last 7) // Swarm alerts: services short, nodes down, rolled back updates, quorum
  // Newer-image check for every server: 10 minutes after start, then once a day. New updates are announced
  // once per new digest when the "Newer image available" rule is on (off by default).
  if (process.env.NODE_ENV !== 'test') {
    const runImageChecks = async () => {
      const IU = require('./image-updates'), HM = require('./notifications/health-monitor');
      const servers = [{ id: 'local', type: 'local' }, ...stmts.getServers.all().filter(x => x.id !== 'local' && x.type !== 'local')];
      for (const srv of servers) {
        try {
          const client = srv.id === 'local' ? dockerService.createLocalClient() : dockerService.createSshClient(srv);
          await IU.checkServer(srv.id, client);
          const fresh = IU.unannounced(srv.id);
          if (fresh.length) {
            const name = HM.serverLabel(srv);
            const list = fresh.map(r => r.image).join(', ');
            const sent = await HM.deliver('image_update', srv, `${name}: newer image${fresh.length > 1 ? 's' : ''} available`,
              `🔵 ${name}: newer image${fresh.length > 1 ? 's' : ''} available\n${list}\nUpdate them from Resources > Containers.`,
              `<p>A newer version of the same tag is in the registry for: <b>${list.replace(/</g, '&lt;')}</b> on ${name.replace(/</g, '&lt;')}.</p><p>Update them from DockGate > Resources > Containers.</p>`);
            if (sent || !stmts.getRule.get('image_update')?.enabled) IU.announce(srv.id, fresh);
          }
        } catch (e) { console.warn(`[image-updates] ${srv.id}:`, e.message); }
      }
      try { await require('./swarm-images').checkAll(); } catch (e) { console.warn('[swarm-images]', e.message); }
    };
    setTimeout(runImageChecks, 10 * 60 * 1000);
    setInterval(runImageChecks, 24 * 60 * 60 * 1000);
    // Account alerts (root login, users / SSH keys changed outside DockGate): 2 min after start, then every 10 min.
    const runUsersWatch = () => require('./security/users-watch').checkAll().catch(e => console.warn('[users-watch]', e.message));
    setTimeout(runUsersWatch, 2 * 60 * 1000);
    setInterval(runUsersWatch, 10 * 60 * 1000);
  }
});

// Close pooled SSH connections on shutdown so DockGate leaves no zombie sessions on remote hosts.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { try { require('./ssh-pool').drainAll(); } catch (e) {} process.exit(0); });
}

// Periodic DB retention - trim old records every 6 hours
// Dövri DB saxlama - hər 6 saatda köhnə qeydləri sil
setInterval(() => {
  try { stmts.trimActivity.run(); } catch(e) {}
  try { stmts.trimBuilds.run(); } catch(e) {}
  try { stmts.trimNotificationLogs.run(); } catch(e) {}
}, 6 * 60 * 60 * 1000);

// Background local host metrics sampler - one sample a minute, kept 48 hours (Monitoring > Last 48 hours).
// The Live view reads the machine directly, so it does not depend on this.
const hostStats = require('./host-stats');
setInterval(async () => {
  try {
    const s = await hostStats.collectLocalStats();
    if (!s) return;
    const memPct = s.mem && s.mem.total ? Math.round(s.mem.used / s.mem.total * 100) : null;
    const swapPct = s.mem && s.mem.swapTotal ? Math.round(s.mem.swapUsed / s.mem.swapTotal * 100) : 0;
    const rootDisk = (s.disks || []).find(d => d.mount === '/') || (s.disks || [])[0];
    stmts.insertHostMetric.run('local', s.cpu ?? null, memPct, rootDisk ? rootDisk.usePct : null, swapPct,
      s.load ? s.load.load1 : null, s.net ? Math.round(s.net.rxBytesSec) : null, s.net ? Math.round(s.net.txBytesSec) : null, s.load ? s.load.procsRunning : null);
    stmts.trimHostMetricsAge.run('local', 'local');
  } catch (e) { /* best-effort - never crash the main process */ }
}, 60000);
