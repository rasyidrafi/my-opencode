import { spawnSync } from 'node:child_process';
import { activate, checkServiceHome } from './service.mjs';
import { release, install, checkVersion, officialRelease } from './release.mjs';
import { activateUpstream } from './upstream.mjs';
import { prepareDatabase } from './database.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { npmGlobalPrefix, readInstalled } from '../my-opencode/npm-package.mjs';
import { writeAtomic } from './managed-providers.mjs';

const OFFICIAL_RELAY = 'https://relay.t3.codes';
const OPENCODE_MODEL = 'opencode/muse-ember-1.1-free';
const OVERRIDES = ['T3CODE_HOSTED_APP_URL', 'T3CODE_RELAY_URL', 'T3CODE_RELEASE_BASE_URL',
  'T3CODE_CLERK_PUBLISHABLE_KEY', 'T3CODE_CLERK_JWT_TEMPLATE', 'T3CODE_CLERK_CLI_OAUTH_CLIENT_ID'];
const INSTALLER_TIMEOUT = 900_000;
const LEGACY_CONNECT_UNIT = 't3-self-host-connect.service';
const CAPTURE = { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' };
// Leave 443 free for a reverse proxy on new pairings, but preserve existing T3 routes there.
const NEW_SERVE_PORTS = [8443, 10443, 11443, 12443, 13443, 14443, 15443];
const MANAGED_SERVE_PORTS = [443, ...NEW_SERVE_PORTS];
const CURL = ['--disable', '--fail', '--silent', '--show-error', '--proto', '=https', '--connect-timeout', '10'];

function run(command, args, { execute, env, timeout = 35_000, ...options }) {
  const result = execute(command, args, { stdio: 'inherit', env, timeout, ...options });
  if (result.error?.code === 'ETIMEDOUT') throw new Error(`${command} ${args.join(' ')} timed out.`);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = new Error(`${command} ${args.join(' ')} failed with status ${result.status}.`);
    error.stderr = result.stderr;
    throw error;
  }
  if (options.stdio?.[2] === 'pipe' && result.stderr) process.stderr.write(result.stderr);
  return result.stdout;
}

function readOptional(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}

function json(text, source) {
  try { return JSON.parse(text); }
  catch { throw new Error(`Could not read JSON from ${source}.`); }
}

// Only inspect node-level routes. Named Tailscale Services have their own IPs.
// A public Funnel must never be used for a private pairing link.
function inspectServe({ execute, env }, localPort, optional = false) {
  const probe = (command, args) => execute(command, args, { env, encoding: 'utf8', timeout: 5000, stdio: 'pipe' });
  const result = probe('tailscale', ['serve', 'status', '--json']);
  if (result.status !== 0) {
    if (optional) return { ports: [], stale: new Map(), matching: [], dedicated: new Map(), free: [] };
    throw new Error(result.stderr?.trim() || 'Cannot read Tailscale Serve status. Check that tailscaled is running.');
  }
  const state = json(result.stdout, 'tailscale serve status') ?? {};
  const used = new Set();
  const matching = [];
  const stale = new Map();
  const dedicated = new Map();
  const previous = localPort === 3774 ? 3773 : 3774;
  const foreground = new Set();
  const publicPorts = new Set();
  for (const scope of [state, ...Object.values(state.Foreground ?? {})]) {
    for (const port of Object.keys(scope.TCP ?? {})) {
      used.add(Number(port));
      if (scope !== state) foreground.add(Number(port));
    }
    for (const [host, on] of Object.entries(scope.AllowFunnel ?? {})) {
      if (on) publicPorts.add(Number(host.split(':').at(-1)));
    }
    for (const [host, route] of Object.entries(scope.Web ?? {})) {
      const port = Number(host.split(':').at(-1));
      used.add(port);
      if (scope !== state) foreground.add(port);
      if (scope !== state || !state.TCP?.[port]?.HTTPS) continue;
      const root = route.Handlers?.['/'];
      if (Number.isInteger(localPort) && root?.Proxy === `http://127.0.0.1:${localPort}`) matching.push(port);
      // Only migrate dedicated, unmodified T3 root proxies on managed ports.
      if (MANAGED_SERVE_PORTS.includes(port) && /^http:\/\/127\.0\.0\.1:377[34]$/.test(root?.Proxy) &&
          Object.keys(route.Handlers).length === 1 && Object.keys(root).length === 1) {
        dedicated.set(port, host);
        if (root.Proxy === `http://127.0.0.1:${previous}`) stale.set(port, host);
      }
    }
  }
  // A local server may own a port even when Serve has no entry.
  const sockets = probe('ss', ['-Hlnt']);
  for (const line of (sockets.stdout ?? '').trim().split('\n')) {
    const address = line.trim().split(/\s+/)[3];
    if (address) used.add(Number(address.split(':').at(-1)));
  }
  // Never take over a running backend or a public/foreground route.
  if (sockets.status !== 0 || used.has(previous)) stale.clear();
  const available = port => !publicPorts.has(port) && !foreground.has(port);
  for (const port of dedicated.keys()) if (!available(port)) {
    dedicated.delete(port);
    stale.delete(port);
  }
  const reusable = matching.filter(available).sort((a, b) => a - b);
  const unused = port => !used.has(port) && available(port);
  const ports = [...reusable, ...NEW_SERVE_PORTS.filter(unused)];
  const free = sockets.status === 0 ? MANAGED_SERVE_PORTS.filter(unused) : [];
  return { ports, stale, dedicated, free, matching: reusable };
}

function servePorts(options, localPort) {
  return inspectServe(options, localPort).ports;
}

// Run after activation, outside service rollback: a failed Serve write is retryable
// and must not strand already migrated endpoints on a stopped backend.
function repairServe(options, localPort, planned) {
  for (const [port, host] of planned) {
    const canWrite = routes => routes.stale.get(port) === host || routes.free.includes(port);
    const current = inspectServe(options, localPort);
    if (!canWrite(current)) {
      if (current.matching.includes(port)) continue;
      throw new Error(`Tailscale route ${host} changed during setup; refusing to overwrite it.`);
    }
    const args = ['serve', '--bg', '--yes', `--https=${port}`, `http://127.0.0.1:${localPort}`];
    try {
      run('tailscale', args, { ...options, encoding: 'utf8', stdio: ['ignore', 'inherit', 'pipe'] });
    } catch (error) {
      if (!/serve config denied|access denied|permission denied|must be root|operation not permitted/i.test(error.stderr ?? '')) {
        throw new Error(error.stderr?.trim() || error.message);
      }
      if (!canWrite(inspectServe(options, localPort))) throw error;
      run('sudo', ['-n', '--', 'tailscale', ...args], options);
    }
    const updated = inspectServe(options, localPort);
    if (!updated.matching.includes(port)) throw new Error(`Failed to verify Tailscale route ${host}. Retry setup.`);
    console.log(`T3 Code: repaired private route ${host} -> ${localPort}.`);
  }
}

// Pairing updates only the managed Serve settings; setup also retires stale client overrides.
function cleanServiceEnv(base, version, port) {
  const file = path.join(base, 'service.env');
  const previous = readOptional(file);
  const managed = {
    T3CODE_TAILSCALE_SERVE: String(Boolean(port)),
    ...(port ? { T3CODE_TAILSCALE_SERVE_PORT: String(port) } : {}),
  };
  if (!previous) {
    writeAtomic(file, Object.entries(managed).map(([key, value]) => `${key}=${value}`).join('\n') + '\n');
    return () => { fs.rmSync(file, { force: true }); };
  }
  const entries = parseEnv(previous);
  const stale = version === undefined ? [] : OVERRIDES.filter(key => Object.hasOwn(entries, key));
  if (version !== undefined && entries.T3CODE_CHANNEL !== undefined && entries.T3CODE_CHANNEL !== 'stable') stale.push('T3CODE_CHANNEL');
  if (version !== undefined && entries.T3CODE_VERSION !== undefined && entries.T3CODE_VERSION !== version) stale.push('T3CODE_VERSION');
  const keyOf = line => /^\s*(?:export\s+)?(\w+)\s*=/.exec(line)?.[1];
  // Drop any existing Tailscale Serve lines, then append the managed pair so
  // duplicates from hand edits cannot leave the port ambiguous.
  let lines = previous.split('\n').filter(line => !['T3CODE_TAILSCALE_SERVE', 'T3CODE_TAILSCALE_SERVE_PORT'].includes(keyOf(line)));
  lines = lines.filter(line => !stale.includes(keyOf(line)));
  // Removing every original line can leave only the trailing split artifact;
  // normalize that case to just the managed pair without a leading blank.
  while (lines.length && lines[0] === '' && lines.slice(1).every(line => line === '')) lines = [];
  let next = lines.join('\n');
  const managedText = Object.entries(managed).map(([key, value]) => `${key}=${value}`).join('\n') + '\n';
  if (!next.trim()) {
    next = managedText;
  } else {
    if (!next.endsWith('\n')) next += '\n';
    next += managedText;
  }
  const parsed = parseEnv(next);
  delete entries.T3CODE_TAILSCALE_SERVE_PORT;
  for (const key of stale) delete entries[key];
  for (const [key, value] of Object.entries(managed)) entries[key] = value;
  if (!isDeepStrictEqual(entries, parsed)) {
    throw new Error(`Could not safely update Tailscale Serve settings in ${file}.`);
  }
  if (next === previous) return;
  const removed = previous.split('\n').filter(line => stale.includes(keyOf(line)));
  writeAtomic(file, next);
  return () => {
    const current = readOptional(file) ?? '';
    if (current === next) return writeAtomic(file, previous);
    // T3 can add LAN settings before an install fails. Keep those writes.
    const present = parseEnv(current);
    const restore = removed.filter(line => !Object.hasOwn(present, keyOf(line)));
    if (restore.length) writeAtomic(file, [...restore, current].join('\n'));
  };
}

function retireTestService(options) {
  const state = run('systemctl', ['--user', 'show', LEGACY_CONNECT_UNIT, '--property=LoadState', '--value'],
    { ...options, ...CAPTURE });
  if (state.trim() === 'loaded') {
    run('systemctl', ['--user', 'disable', '--now', LEGACY_CONNECT_UNIT], options);
  }
}

function managedProviders(home, options) {
  const codexHome = path.join(home, '.codex');
  const catalog = path.join(codexHome, 'rawroute-models.json');
  const config = readOptional(path.join(codexHome, 'config.toml')) ?? '';
  const piDir = path.join(home, '.pi/agent');
  const piSettings = path.join(piDir, 'settings.json');
  const hasCodex = /^model_provider = ['"]rawroute['"]$/m.test(config) &&
    config.match(/^model_catalog_json = ['"](.+)['"]$/m)?.[1] === catalog && fs.existsSync(catalog);
  const hasPi = fs.existsSync(path.join(piDir, 'extensions/rawroute.ts')) && fs.existsSync(piSettings);
  const providers = {};
  const muse = [path.join(home, '.local/bin/muse'),
    ...(options.env.PATH ?? '').split(path.delimiter).filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, 'muse')),
  ].find(binary => {
    try {
      if (!fs.statSync(binary, { throwIfNoEntry: false })?.isFile()) return false;
      fs.accessSync(binary, fs.constants.X_OK);
      return true;
    } catch { return false; }
  });
  // The native driver uses Muse's own authentication and model catalog.
  if (muse) providers.muse = { binaryPath: muse, customModels: [] };
  // OpenCode needs no setup marker. Check the active npm prefix even when it
  // is the only CLI, rather than mistaking a stale shim for an installation.
  let prefix;
  try { prefix = npmGlobalPrefix(options); }
  catch (error) {
    if (hasCodex || hasPi) throw error;
    return providers;
  }
  const installed = (name, bin) => {
    const pkg = readInstalled({ prefix, name, bin });
    if (!pkg) return;
    try { fs.accessSync(pkg.binary, fs.constants.X_OK); } catch { return; }
    return pkg.binary;
  };
  const codex = hasCodex && installed('@openai/codex', 'codex');
  if (codex) {
    const models = json(fs.readFileSync(catalog, 'utf8'), catalog)?.models;
    // Also recognize Luna-only catalogs from older codex:setup runs.
    if (Array.isArray(models) && models.some(model => model?.slug === 'gpt-6-luna') &&
        (models.length === 1 || (models.length === 2 && models.some(model => model?.slug === 'gpt-6.3-astra')))) {
      // T3 appends customModels to app-server's model/list. Keep only the CLI catalog.
      providers.codex = { setupMode: 'existing', binaryPath: codex, homePath: codexHome, shadowHomePath: '', customModels: [] };
    }
  }
  const pi = hasPi && installed('@earendil-works/pi-coding-agent', 'pi');
  if (pi && json(fs.readFileSync(piSettings, 'utf8'), piSettings)?.defaultProvider === 'rawroute') {
    providers.pi = { binaryPath: pi };
  }
  const opencode = installed('@opencode/cli', 'opencode');
  // T3 always shows custom models, even if their slugs are hidden.
  if (opencode) providers.opencode = { binaryPath: opencode, customModels: [] };
  return providers;
}

// T3 hides exact slugs, not patterns. Include its last inventory as well as
// newly available models, without starting a persistent OpenCode service.
function openCodeModels(binary, base, home, { execute, env }) {
  const result = execute(binary, ['models', '--standalone'], {
    cwd: home, env, encoding: 'utf8', timeout: 15_000, stdio: 'pipe',
  });
  const models = new Set();
  if (!result.error && result.status === 0) {
    for (const line of (result.stdout ?? '').split('\n')) {
      const slug = line.trim();
      if (/^[^\s/]+\/\S+$/.test(slug)) models.add(slug);
    }
  }
  if (!models.size) console.warn('T3 Code: OpenCode model discovery failed; using previously known models.');
  try {
    const cache = JSON.parse(fs.readFileSync(path.join(base, 'caches/opencode.json'), 'utf8'));
    if (Array.isArray(cache?.models)) {
      for (const model of cache.models) if (typeof model?.slug === 'string' && model.slug) models.add(model.slug);
    }
  } catch { /* First install or a stale provider cache. */ }
  if (!models.has(OPENCODE_MODEL)) console.warn(`T3 Code: ${OPENCODE_MODEL} was not listed by OpenCode.`);
  return models;
}

export function configureProviders(base, home, options) {
  const file = path.join(base, 'userdata/settings.json');
  const previous = readOptional(file);
  const settings = json(previous ?? '{}', file);
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!record(settings) || (settings.providerInstances !== undefined && !record(settings.providerInstances))) {
    throw new Error(`Invalid T3 Code provider settings: ${file}`);
  }
  const providers = managedProviders(home, options);
  const instances = settings.providerInstances ??= {};
  const before = structuredClone(settings);
  settings.promptSuggestionsEnabled = false;
  for (const driver of ['pi', 'opencode']) {
    if (!providers[driver]) continue;
    const preferences = settings.providerModelPreferences ??= {};
    if (!record(preferences) || (preferences[driver] != null && !record(preferences[driver]))) {
      throw new Error(`Invalid T3 Code model preferences: ${file}`);
    }
    const prefs = preferences[driver] ??= {};
    const hidden = prefs.hiddenModels ??= [];
    if (!Array.isArray(hidden)) throw new Error(`Invalid T3 Code hidden ${driver} models: ${file}`);
    if (driver === 'pi') {
      if (!hidden.includes('default')) hidden.push('default');
    } else {
      const models = openCodeModels(providers.opencode.binaryPath, base, home, options);
      const blocked = new Set([...hidden, ...models]);
      blocked.delete(OPENCODE_MODEL);
      prefs.hiddenModels = [...blocked];
    }
  }
  for (const [driver, fields] of Object.entries({ claudeAgent: {}, ...providers })) {
    const instance = instances[driver] ??= { driver };
    if (instance.driver !== driver || (instance.config !== undefined && !record(instance.config))) {
      throw new Error(`Conflicting T3 Code provider instance: ${driver}`);
    }
    instance.enabled = driver !== 'claudeAgent';
    if (instance.enabled) instance.config = { ...instance.config, ...fields };
    // T3 treats a nested enabled:false as a veto even when the instance is enabled.
    if (instance.config) delete instance.config.enabled;
  }
  console.log(`T3 Code: default Claude disabled. Linked CLIs: ${Object.keys(providers).join(', ') || 'none detected'}.`);
  if (isDeepStrictEqual(before, settings)) return;
  return writeConfig(file, previous, settings);
}

function writeConfig(file, previous, value) {
  const next = JSON.stringify(value, null, 2) + '\n';
  writeAtomic(file, next);
  return () => {
    if (readOptional(file) !== next) return; // Preserve concurrent T3 writes.
    if (previous === undefined) fs.rmSync(file, { force: true });
    else writeAtomic(file, previous);
  };
}

const communityShortcuts = [
  { key: 'mod+k backspace', command: 'thread.settle', when: '!terminalFocus' },
  { key: 'mod+,', command: 'settings.open', when: '!terminalFocus' },
];

function configureKeybindings(base, version) {
  // Two-step shortcuts and settings.open shipped in community 0.1.18-c.5.
  const parts = /^(\d+)\.(\d+)\.(\d+)-c\.(\d+)$/.exec(version);
  const supported = parts && ([0, 1, 18, 5]
    .map((part, index) => Number(parts[index + 1]) - part)
    .find(difference => difference !== 0) ?? 0) >= 0;
  const file = path.join(base, 'userdata/keybindings.json');
  const previous = readOptional(file);
  if (previous === undefined && !supported) return;
  const bindings = json(previous ?? '[]', file);
  if (!Array.isArray(bindings)) throw new Error(`Invalid T3 Code keybindings: ${file}`);
  // Leave unrelated rules intact, but keep managed rules last so they take precedence.
  const next = bindings.filter(binding => !communityShortcuts.some(rule => isDeepStrictEqual(binding, rule)));
  if (supported) next.push(...communityShortcuts);
  if (isDeepStrictEqual(bindings, next)) return;
  return writeConfig(file, previous, next);
}

function context(task, { platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform(task, ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const wrapper = path.join(config, 't3code', 'service.sh');
  const base = path.resolve(env.T3CODE_HOME || path.join(home, '.t3'));
  const defaultBin = path.resolve(home, '.local', 'bin');
  const bin = path.resolve(env.T3CODE_INSTALL_BIN_DIR || defaultBin);
  const launcher = path.join(bin, 't3');
  const options = { execute, env: { ...env, HOME: home, T3CODE_HOME: base, T3CODE_CHANNEL: 'stable', NO_COLOR: '1' } };
  if (bin !== defaultBin) options.env.T3CODE_INSTALL_BIN_DIR = bin;
  else delete options.env.T3CODE_INSTALL_BIN_DIR;
  for (const key of [...OVERRIDES, 'T3CODE_VERSION']) delete options.env[key];
  const cli = (args, extra) => run('/bin/sh', [wrapper, launcher, ...args], { ...options, ...extra });
  const ctl = (...args) => run('systemctl', ['--user', ...args], { ...options, ...CAPTURE, timeout: 180_000 });
  return { home, config, wrapper, base, bin, launcher, options, cli, ctl, execute, env };
}

export function setup(input, { upstream = true } = {}) {
  const { home, config, wrapper, base, bin, launcher, options, cli, ctl, execute, env } = context('t3code:setup', input);
  fs.accessSync(wrapper, fs.constants.R_OK);
  const fetch = (url, args, extra) => run('curl', [...CURL, '--location', ...args, url],
    { execute, env, ...CAPTURE, ...extra });
  const target = upstream ? undefined : release(url => fetch(url, ['--max-time', '25']));
  const version = target?.version ?? officialRelease(url => fetch(url,
    ['--max-time', '20', '--max-filesize', '65536', '--header', 'Accept: application/json'], { maxBuffer: 65536 }));
  options.env.T3CODE_VERSION = version;
  // The official installer compares the unit definition, including whether the
  // bin directory is explicitly set. Keep the implicit default out of it.
  if (!upstream) options.env.T3CODE_INSTALL_BIN_DIR = bin;

  // A launcher can be missing or behind a service updated from another device.
  const stateFile = path.join(base, 'runtime', 'service-state.json');
  const runtimeFile = path.join(base, 'userdata', 'server-runtime.json');
  const selection = readOptional(stateFile);
  const state = selection === undefined ? {} : json(selection, stateFile);
  const runtime = json(readOptional(runtimeFile) ?? '{}', runtimeFile);
  if (state?.update?.status === 'pending') throw new Error('A T3 service update is pending. Retry when it finishes.');
  if (selection !== undefined) checkVersion(state?.activeVersion, version, stateFile);
  if (runtime.serverVersion !== undefined) checkVersion(runtime.serverVersion, version, runtimeFile);

  const readCliVersion = () => cli(['--version'], CAPTURE).trim().replace(/^t3 v/, '');
  const current = fs.existsSync(launcher) ? readCliVersion() : undefined;
  if (current !== undefined) checkVersion(current, version, launcher);
  const checkDatabase = invoke => prepareDatabase({ base, version, recover: true, invoke });
  let clientChanged = !fs.existsSync(path.join(config, 'systemd/user/t3code-patched.service'));
  const localPort = upstream ? 3773 : 3774;
  // T3 can remove its own Serve endpoint during shutdown, before configure runs.
  const before = inspectServe(options, localPort, true).dedicated;
  const planned = new Map();
  const configure = () => {
    const routes = inspectServe(options, localPort, true);
    for (const [port, host] of before) {
      if (routes.free.includes(port) || routes.matching.includes(port)) planned.set(port, host);
    }
    for (const [port, host] of routes.stale) planned.set(port, host);
    // Restore existing tailnet access, never create it for an unpaired install.
    // If shutdown freed a route but another listener took the port, use a spare.
    if (before.size && !planned.size && !routes.matching.length && !routes.dedicated.size) {
      const spare = routes.free.find(port => NEW_SERVE_PORTS.includes(port));
      if (!spare) throw new Error('Cannot restore the private T3 endpoint: no verified free Tailscale Serve port.');
      const host = before.values().next().value.replace(/:\d+$/, `:${spare}`);
      planned.set(spare, host);
      console.log(`T3 Code: previous port unavailable. New private endpoint: https://${host}/`);
    }
    const port = MANAGED_SERVE_PORTS.find(p => planned.has(p) || routes.matching.includes(p)) ?? routes.ports[0];
    const restoreEnv = cleanServiceEnv(base, version, port);
    clientChanged ||= Boolean(restoreEnv);
    let restoreProviders;
    try {
      restoreProviders = configureProviders(base, home, options);
      const restoreKeybindings = configureKeybindings(base, version);
      return () => { restoreKeybindings?.(); restoreProviders?.(); restoreEnv?.(); };
    } catch (error) { restoreProviders?.(); restoreEnv?.(); throw error; }
  };
  if (upstream) {
    activateUpstream({ config, base, wrapper, launcher, version, current, stateFile, state,
      ctl, cli, readCliVersion, configure, checkDatabase, timeout: INSTALLER_TIMEOUT, capture: CAPTURE,
      downloadInstaller: output => run('curl', [...CURL, '--location', '--max-time', '120',
        '--max-filesize', '1048576', 'https://t3.codes/install.sh', '--output', output], { ...options, timeout: 125_000 }),
      runInstaller: file => run('sh', [file], { ...options, timeout: INSTALLER_TIMEOUT }),
    });
    repairServe(options, localPort, planned);
    retireTestService(options);
    console.log(`T3 Code ${version} (official stable) is configured.`);
    return;
  }
  const entry = install(base, target,
    (url, output) => run('curl', [...CURL, '--location', '--output', output, url], { ...options, timeout: INSTALLER_TIMEOUT }),
    (archive, stage) => run('tar', ['-xzf', archive, '-C', stage], { ...options, timeout: INSTALLER_TIMEOUT }),
    file => {
      if (run(process.execPath, [file, '--version'], { ...options, ...CAPTURE }).trim() !== 't3 v' + version)
        throw new Error('Community CLI version mismatch');
    });
  const recoverDatabase = checkDatabase(args => run(process.execPath, [entry, ...args],
    { ...options, ...CAPTURE, timeout: 180_000 }));
  const existingData = fs.existsSync(path.join(base, 'userdata'));
  const ready = () => {
    const deadline = Date.now() + 60000;
    do {
      const live = json(readOptional(runtimeFile) ?? '{}', runtimeFile);
      const pid = ctl('show', 't3code-patched.service', '--property=MainPID', '--value').trim();
      if (live.serverVersion === version && live.port === 3774 && live.pid > 0 && String(live.pid) === pid &&
          execute('curl', ['--disable', '--silent', '--fail', '--noproxy', '*', '--max-time', '2',
            '--output', '/dev/null', 'http://127.0.0.1:3774/.well-known/t3/environment'],
            { env, timeout: 2500, stdio: 'ignore' }).status === 0) return;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    } while (Date.now() < deadline);
    throw new Error('Check systemctl --user status t3code-patched.service: startup failed.');
  };
  activate({ config, base, wrapper, launcher, entry, ctl, ready, configure, recoverDatabase });
  repairServe(options, localPort, planned);
  retireTestService(options);
  if (existingData && clientChanged) connectStatus(cli, true);
  console.log(`T3 Code ${version} (community) is configured.`);
  console.log('To link this machine, run mise run t3code:connect.');
}

function connectStatus(cli, clientChanged = false) {
  const status = (allowMigration = false) => {
    const result = json(cli(['connect', 'status', '--json'], CAPTURE), 'T3 Connect status');
    if (typeof result?.linked !== 'boolean' || typeof result.revoked !== 'boolean' ||
        typeof result.desired !== 'boolean' || (result.relayUrl != null && typeof result.relayUrl !== 'string')) {
      throw new Error('Could not determine whether T3 Connect is linked.');
    }
    if (!allowMigration && result.relayUrl && new URL(result.relayUrl).origin !== OFFICIAL_RELAY) {
      throw new Error('T3 Connect still reports a non-official relay. Check t3 connect status before retrying.');
    }
    return result;
  };
  let link = status(true);
  const foreign = link.relayUrl && new URL(link.relayUrl).origin !== OFFICIAL_RELAY;
  if (foreign || (!link.linked && link.authenticated === true && clientChanged)) {
    console.log('Clearing the previous sign-in for official T3 Connect.');
    cli(['connect', 'logout']);
    link = status();
  }
  return { link, status };
}

function pairTailscale(installed, uid) {
  const { base, options } = installed;
  const file = path.join(base, 'userdata/server-runtime.json');
  const runtime = json(readOptional(file) ?? '{}', file);
  for (const port of servePorts(options, runtime.port)) {
    if (!pairOnPort(installed, uid, runtime, port)) continue;
    cleanServiceEnv(base, undefined, port);
    return;
  }
  throw new Error('No available private Tailscale Serve port for T3 Code. Existing routes were left intact.');
}

function pairOnPort({ base, cli, options }, uid, runtime, port) {
  const args = ['pair', '--tailscale', '--tailscale-serve-port', String(port), '--base-dir', base];
  const captureError = { timeout: 180_000, stdio: ['inherit', 'inherit', 'pipe'], encoding: 'utf8' };
  let needsSudo = false;
  try {
    // The CLI checks the tailnet, target identity and port ownership before attempting Serve.
    cli(args, captureError);
    return true;
  } catch (error) {
    const message = error.stderr ?? '';
    if (/ServePortOccupiedError|ServesOtherEnvironmentError|already fronts a different T3 Code server|already serves something that is not a T3 Code server/i.test(message)) return false;
    needsSudo = /TailscaleOperatorRequiredError|Tailscale refused the Serve config because this user is not its operator|serve config denied/i.test(message);
    if (uid === 0 || (!needsSudo && !message.includes(`tailscale serve failed for HTTPS port ${port}.`))) {
      if (message) process.stderr.write(message);
      throw error;
    }
  }

  // Some CLI versions hide tailscaled's "serve config denied" behind a generic
  // Serve failure. Get the real diagnostic before asking for privileges.
  if (![3773, 3774].includes(runtime.port) || runtime.devUrl ||
      (runtime.host && !['127.0.0.1', 'localhost', '0.0.0.0', '::'].includes(runtime.host))) {
    throw new Error('Cannot confirm the local T3 Code Serve target. Check the installed service before pairing.');
  }
  // Do not override a route claimed since the failed CLI attempt.
  if (!servePorts(options, runtime.port).includes(port)) return false;
  const serve = ['serve', '--bg', `--https=${port}`, `http://127.0.0.1:${runtime.port}`];
  if (!needsSudo) {
    try {
      run('tailscale', serve, { ...options, ...captureError });
    } catch (error) {
      needsSudo = /serve config denied|access denied|permission denied|must be root|operation not permitted/i.test(error.stderr ?? '');
      if (!needsSudo) {
        if (error.stderr) process.stderr.write(error.stderr);
        throw error;
      }
    }
  }
  if (needsSudo) {
    console.log('Tailscale Serve requires administrator permission. Retrying only the Serve command with sudo.');
    run('sudo', ['--', 'tailscale', ...serve], { ...options, timeout: 180_000 });
  }
  cli(args, { timeout: 180_000 });
  return true;
}

export async function connect(options, { tailscale = false } = {}) {
  const installed = context('t3code:connect', options);
  const { config, base, wrapper, launcher, cli, ctl } = installed;
  // Successful setup leaves exactly one unit and a shared t3 launcher.
  const dir = path.join(config, 'systemd/user');
  const units = ['t3code.service', 't3code-patched.service'].filter(unit => fs.existsSync(path.join(dir, unit)));
  if (units.length !== 1 || !fs.existsSync(launcher) || !fs.existsSync(wrapper)) {
    throw new Error('Cannot identify a single T3 installation. Run mise run t3code:setup first.');
  }
  const [unit] = units;
  checkServiceHome(path.join(dir, unit), base);
  if (tailscale) {
    return pairTailscale(installed, options?.uid ?? process.getuid?.());
  }
  const { link, status } = connectStatus(cli);
  const restart = () => ctl('restart', unit);
  const reachable = state => state.linked && !state.revoked && state.reachability?.status === 'reachable';
  const waitForLink = async () => {
    const deadline = Date.now() + 60_000;
    let interval = 500;
    let state;
    do {
      state = status();
      if (state.revoked || reachable(state)) return state;
      if (Date.now() < deadline) await delay(interval);
      interval = Math.min(interval * 2, 3000);
    } while (Date.now() < deadline);
    return state;
  };

  let state = link;
  if (!reachable(state)) {
    if (!state.revoked) {
      const needsLink = !state.desired || !state.linked;
      if (needsLink) {
        cli(['connect', 'link', '--headless'], { timeout: INSTALLER_TIMEOUT });
        restart();
      }
      state = await waitForLink();
    }
    if (state.revoked) {
      console.log('This machine was removed from T3 Connect. Sign in again to register it.');
      cli(['connect', 'logout']);
      cli(['connect', 'link', '--headless'], { timeout: INSTALLER_TIMEOUT });
      restart();
      state = await waitForLink();
    }
  }
  if (!reachable(state)) {
    const reason = state.revoked ? 'The relay revoked the link.' : state.reachability?.reason;
    throw new Error(`T3 Connect could not verify that this machine is reachable. ${reason || `Check systemctl --user status ${unit} and retry.`}`);
  }
  console.log('This machine is reachable through official T3 Connect.');
}

// Restarting T3 can kill its terminal and every process attached to the PTY.
// Hand the entire transaction (including rollback) to the user manager first.
export function scheduleFromT3(command, { env = process.env, execute = spawnSync,
  cgroup = readOptional('/proc/self/cgroup') ?? '' } = {}) {
  if (env.T3_SETUP_WORKER === '1') return false;
  if (!env.T3_BOOT_SERVICE_UNIT && !env.T3CODE_THREAD_ID &&
      !/\/(?:app-t3code\.slice|t3code-terminal-[^/]+\.scope|t3code(?:-patched)?\.service)(?:\/|$)/m.test(cgroup)) return false;
  requireTaskPlatform('t3code:setup', ['linux'], process.platform, env);
  // A fixed unit name rejects overlapping timers. Never copy agent credentials.
  const inherit = ['PATH', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'T3CODE_HOME', 'T3CODE_INSTALL_BIN_DIR'];
  run('systemd-run', ['--user', '--unit=t3code-setup', '--collect', '--on-active=5s',
    '--timer-property=AccuracySec=1s', '--setenv=T3_SETUP_WORKER=1',
    ...inherit.filter(key => env[key]).map(key => `--setenv=${key}`),
    process.execPath, fileURLToPath(import.meta.url), ...(command ? [command] : [])], { env, execute });
  console.log('T3 setup scheduled in 5 seconds. Expect a disconnect. Logs: journalctl --user -u t3code-setup.service -f');
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, flag, ...extra] = process.argv.slice(2);
    if (command === undefined || (command === '--upstream' && flag === undefined)) {
      if (!scheduleFromT3(command)) setup();
    }
    else if (command === '--connect' && extra.length === 0 && (flag === undefined || flag === '--tailscale')) {
      await connect(undefined, { tailscale: flag === '--tailscale' });
    } else {
      throw new Error('Usage: mise run t3code:setup [--upstream] or mise run t3code:connect [--tailscale]');
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
