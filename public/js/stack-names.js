// Deploy > Choose what to deploy: the name each stack gets by default, and the names given twice. Every stack becomes a
// Compose project of its own name: two compose files in one folder, folders with the same name in two places or two
// files at the top of the repository got the same name before, and the deploy was refused ("Two stacks have the same
// name"). Pure functions - tested in test/unit/stack-names.test.js.
(function () {
  const clean = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');

  /** What tells a compose file apart in its folder: docker-compose.prod.yml -> "prod", compose.yaml -> "". */
  function fileTag(p) {
    const base = String(p || '').split('/').pop().replace(/\.(ya?ml)$/i, '');
    return clean(base.replace(/^(docker-)?compose\.?/i, '').replace(/^\.+/, ''));
  }

  /**
   * The default names, in the order of files ({ path, dir, suggestedName? }): the folder's name after the project's
   * (the project's name at the top), or the name the server suggested. Where two would be the same, the file's own tag
   * is added (app-infra-prod), and what is still the same is numbered (app-infra-2).
   */
  function defaultStackNames(files, project) {
    const base = files.map((f) => {
      // the folder INSIDE the project. A clone on an SSH server is scanned there and comes with an absolute dir
      // (/root/.dockgate/projects/shop): its last part is the project's own folder, and the stack at the top was
      // named shop-shop - no stack had the project's name then. The path relative to the clone says where the file is.
      const rel = String(f.path || '');
      const dir = rel && !rel.startsWith('/') ? (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '.') : f.dir;
      const seg = dir === '.' || !dir ? '' : (String(dir).split('/').pop() || '');
      return clean(f.suggestedName || (seg ? `${project}-${seg}` : project) || 'project') || 'project';
    });
    const count = base.reduce((m, b) => m.set(b, (m.get(b) || 0) + 1), new Map());
    const tagged = base.map((b, i) => { const t = count.get(b) > 1 ? fileTag(files[i].path) : ''; return t ? `${b}-${t}` : b; });
    const used = new Set();
    return tagged.map((n) => {
      let name = n, k = 2;
      while (used.has(name)) name = `${n}-${k++}`;
      used.add(name);
      return name;
    });
  }

  /** The names given more than once (empty ones aside), cleaned as the deploy cleans them. */
  function duplicateStackNames(names) {
    const seen = new Set(), twice = new Set();
    for (const n of names.map(clean).filter(Boolean)) (seen.has(n) ? twice : seen).add(n);
    return [...twice];
  }

  window.StackNames = { defaultStackNames, duplicateStackNames, clean };
})();
