import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { assertSafe, privateWrite } from '../shell/integration.mjs';
import { readSettings, settingsPath, transport } from '../muse/settings.mjs';
import { setupConfigEnv } from '../my-opencode/setup-config.mjs';

export const modes = {
  local: { urlEnv: 'RAWROUTE_LOCAL_BASE_URL', envKey: 'RAWROUTE_LOCAL_API_KEY' },
  default: { urlEnv: 'RAWROUTE_BASE_URL', envKey: 'RAWROUTE_API_KEY' },
};
const targets = ['.codex/config.toml', '.config/opencode/opencode.json', '.dsh/profiles/acp/cordis.patch.yml'];
const sources = ['dot_codex/modify_config.toml', 'dot_config/opencode/modify_opencode.json', 'dot_dsh/profiles/acp/modify_cordis.patch.yml'];

export function options(argv) {
  const mode = argv[0];
  if (!Object.hasOwn(modes, mode)) throw new Error('Expected local or default mode.');
  const result = { mode };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--dry-run') result.dryRun = true;
    else if (argv[i] === '--source' && argv[i + 1] && !argv[i + 1].startsWith('--')) result.source = argv[++i];
    else throw new Error(`Unknown or incomplete option: ${argv[i]}`);
  }
  return result;
}

function invoke(command, args, options) {
  return spawnSync(command, args, { encoding: 'utf8', timeout: 60_000, ...options });
}

export function configure({ mode, home = os.homedir(), env = process.env, source, cwd = env.MISE_ORIGINAL_CWD || process.cwd(), dryRun = false, chezmoi = 'chezmoi', execute = invoke, platform = process.platform }) {
  requireTaskPlatform('provider:' + mode, ['linux'], platform, env);
  if (!Object.hasOwn(modes, mode)) throw new Error('Expected local or default mode.');
  const { urlEnv, envKey } = modes[mode];
  const reference = `{env:${urlEnv}}`;
  const urlValue = env[urlEnv]?.trim();
  const baseURL = urlValue || reference;
  home = path.resolve(home);
  const flags = ['--destination', home, '--no-tty', '--no-pager'];
  const cm = (args, input) => {
    const sourceFlags = source ? ['--source', source] : [];
    const r = execute(chezmoi, [...flags, ...sourceFlags, ...args], { env: { ...env, HOME: home, [setupConfigEnv]: 'rawroute' }, cwd: home, input });
    // Chezmoi errors/diffs can contain existing credentials; never forward them.
    if (r.error || r.status !== 0) throw new Error('Chezmoi command failed; output withheld because configuration may contain credentials.');
    return (r.stdout || '').trim();
  };
  if (!source) {
    source = cm(['source-path']);
    if (!fs.existsSync(source)) {
      let candidate = path.resolve(cwd);
      while (!sources.every(name => fs.existsSync(path.join(candidate, name)))) {
        const parent = path.dirname(candidate);
        if (parent === candidate) {
          throw new Error('Chezmoi source directory does not exist. Run this task from the repository or update Chezmoi’s sourceDir.');
        }
        candidate = parent;
      }
      source = candidate;
    }
  }
  if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('The chezmoi source must be an absolute path.');
  source = path.resolve(source);
  const dshAvailable = fs.existsSync(path.join(home, '.dsh/profiles/acp/package.json')) &&
    !!fs.lstatSync(path.join(home, targets[2]), { throwIfNoEntry: false }) &&
    (env.PATH || '').split(path.delimiter).some(dir => {
      try { fs.accessSync(path.resolve(home, dir || '.', 'dsh'), fs.constants.X_OK); return true; } catch { return false; }
    });
  const selected = targets.map((target, index) => ({ target: path.join(home, target), source: sources[index] }))
    .filter(({ target }, index) => index === 2 ? dshAvailable : fs.lstatSync(target, { throwIfNoEntry: false }));
  const paths = selected.map(({ target }) => target);
  const warning = urlValue ? null : `${urlEnv} is empty or unset; export it before using RawRoute and rerun this task to refresh clients that store a base URL.`;
  const marker = path.join(home, '.config/rawroute/local-enabled');
  const legacyMarker = path.join(home, '.config/rawroute/rawroute-local-enabled');
  const managedPaths = [...paths, marker, legacyMarker];
  const muse = readSettings(home);
  const auth = muse.endpoint_transport;
  const command = auth?.bearer_command;
  const museAvailable = auth?.auth === 'command' && Array.isArray(command) && command.length === 2 &&
    command[0] === 'printenv' && Object.values(modes).some(({ envKey }) => command[1] === envKey);
  const endpoint = museAvailable && transport(modes[mode], env);
  if (museAvailable) managedPaths.push(settingsPath(home));
  for (const target of managedPaths) assertSafe(home, target);
  for (const { target, source: file } of selected) {
    const expected = path.join(source, file);
    if (!fs.existsSync(expected) || path.resolve(cm(['source-path', target])) !== expected) throw new Error('Source ownership does not match the expected Codex/OpenCode targets.');
  }
  if (dryRun) return { mode, urlEnv, envKey, warning, dryRun: true, backup: null };

  const lock = path.join(home, '.config/rawroute/.switch.lock');
  assertSafe(home, lock);
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Another Rawroute switch is active, or a stale .switch.lock needs review.');
    throw error;
  }
  try {
    const snapshots = managedPaths.map(target => ({ target, exists: fs.existsSync(target), content: fs.existsSync(target) ? fs.readFileSync(target) : null, mode: fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : null }));
    const backup = path.join(home, '.local/state/rawroute-backups', `${new Date().toISOString().replaceAll(':', '-')}-${process.pid}`);
    for (const snapshot of snapshots) {
      if (snapshot.exists) privateWrite(home, path.join(backup, path.relative(home, snapshot.target)), snapshot.content);
    }
    privateWrite(home, path.join(backup, 'manifest.json'), JSON.stringify(snapshots.map(({ target, exists, mode }) => ({ path: path.relative(home, target), exists, mode })), null, 2) + '\n');
    try {
      if (mode === 'local') privateWrite(home, marker, '1\n');
      else if (fs.existsSync(marker)) fs.unlinkSync(marker);
      if (fs.existsSync(legacyMarker)) fs.unlinkSync(legacyMarker);
      for (const target of paths) fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      if (paths.length) cm(['apply', '--force', ...paths]);
      if (museAvailable) {
        const settings = { ...readSettings(home), endpoint_transport: endpoint };
        privateWrite(home, settingsPath(home), JSON.stringify(settings, null, 2) + '\n');
      }
      const codexPath = path.join(home, targets[0]);
      const dshPath = path.join(home, targets[2]);
      const query = '{{ $p := index (fromToml .chezmoi.stdin) "model_providers" "rawroute" }}{{ dict "baseURL" $p.base_url "envKey" $p.env_key | toJson }}';
      const codex = paths.includes(codexPath) && JSON.parse(cm(['execute-template', '--with-stdin', query], fs.readFileSync(codexPath, 'utf8')));
      const dshQuery = '{{ range (fromYaml .chezmoi.stdin) }}{{ if eq .id "llm-pi-ai" }}{{ index .config.providers "rawroute" | toJson }}{{ end }}{{ end }}';
      const dsh = dshAvailable && JSON.parse(cm(['execute-template', '--with-stdin', dshQuery], fs.readFileSync(dshPath, 'utf8')));
      if ((codex && (codex.baseURL !== baseURL || codex.envKey !== envKey)) ||
          (dsh && (dsh.baseURL !== baseURL || dsh.apiKeyEnv !== envKey))) {
        throw new Error('Rendered provider settings do not match the requested mode.');
      }
    } catch {
      let rollbackFailed = false;
      for (const snapshot of snapshots) {
        try {
          assertSafe(home, snapshot.target);
          if (snapshot.exists) {
            privateWrite(home, snapshot.target, snapshot.content);
            fs.chmodSync(snapshot.target, snapshot.mode);
          } else if (fs.existsSync(snapshot.target)) fs.unlinkSync(snapshot.target);
        } catch { rollbackFailed = true; }
      }
      throw new Error(`Rawroute switch failed; ${rollbackFailed ? 'rollback incomplete—restore from private backup' : 'previous configs and marker restored'}. Backup: ${backup}. Sensitive output withheld.`);
    }
    const updated = ['Codex', 'OpenCode', 'DSH'].filter((_, i) => paths.includes(path.join(home, targets[i])));
    if (museAvailable) updated.push('Muse Code');
    return { mode, urlEnv, envKey, warning, dryRun: false, backup, dshAvailable, museAvailable, updated };
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = configure(options(process.argv.slice(2)));
    console.log(`${result.dryRun ? 'Dry run; no changes' : `Set RawRoute mode${result.updated.length ? `; updated ${result.updated.join(', ')}` : ''}`}: ${result.mode}, ${result.urlEnv}, ${result.envKey}.`);
    if (result.warning) console.warn(`Warning: ${result.warning}`);
    if (result.backup) console.log(`Private backup: ${result.backup}. Restart existing applications/services separately if needed.`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
