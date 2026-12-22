import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { npmGlobalPrefix, readInstalled } from '../my-opencode/npm-package.mjs';

const OFFICIAL_RELAY = 'https://relay.t3.codes';
const OVERRIDES = ['T3CODE_HOSTED_APP_URL', 'T3CODE_RELAY_URL', 'T3CODE_RELEASE_BASE_URL',
  'T3CODE_CLERK_PUBLISHABLE_KEY', 'T3CODE_CLERK_JWT_TEMPLATE', 'T3CODE_CLERK_CLI_OAUTH_CLIENT_ID'];
const INSTALLER_URL = 'https://t3.codes/install.sh';
const INSTALLER_TIMEOUT = 900_000;
const LEGACY_CONNECT_UNIT = 't3-self-host-connect.service';
const CAPTURE = { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' };
const CURL = ['--disable', '--fail', '--silent', '--show-error', '--proto', '=https', '--connect-timeout', '10'];

function run(command, args, { execute, env, timeout = 35_000, ...options }) {
  const result = execute(command, args, { stdio: 'inherit', env, timeout, ...options });
  if (result.error?.code === 'ETIMEDOUT') throw new Error(`${command} ${args.join(' ')} timed out.`);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}.`);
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

function stable(version, source) {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)) {
    throw new Error(`Expected a stable T3 Code version (X.Y.Z) from ${source}.`);
  }
  return version;
}

// Recognize legacy builds only when checking an existing install for downgrades.
function releaseTrain(version, source) {
  if (typeof version !== 'string') return stable(version, source);
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:source\.g[0-9a-f]{7,40}|deployment\.\d+))?$/.exec(version);
  return match ? match.slice(1).join('.') : stable(version, source);
}

const LATEST_RELEASE_URL = 'https://github.com/pingdotgg/t3code/releases/latest';

function latestTag(options) {
  const stdout = run('curl', [...CURL, '--location', '--max-time', '20', '--max-filesize', '65536',
    '--header', 'Accept: application/json', LATEST_RELEASE_URL],
    { ...options, ...CAPTURE, maxBuffer: 65536 });
  const tag = json(stdout, LATEST_RELEASE_URL)?.tag_name;
  if (typeof tag !== 'string') {
    throw new Error(`Could not determine the latest T3 Code release from ${LATEST_RELEASE_URL}.`);
  }
  return stable(tag.replace(/^v/, ''), LATEST_RELEASE_URL);
}

function compareVersions(a, b) {
  const left = a.split('.').map(BigInt);
  const right = b.split('.').map(BigInt);
  const difference = left.findIndex((part, i) => part !== right[i]);
  return difference === -1 ? 0 : (left[difference] > right[difference] ? 1 : -1);
}

function checkVersion(version, target, source) {
  // Patched servers report `X.Y.Z-deployment.<n>` / `-source.g<sha>`; compare
  // by release train so the official CLI can replace them (never a downgrade
  // below the resolved official target).
  const current = releaseTrain(version, source);
  if (compareVersions(current, target) > 0) {
    throw new Error(`Refusing to downgrade T3 Code from ${version} (${source}) to official ${target}. Wait for a newer official release or update $HOME/.t3 manually.`);
  }
}

function installCli({ env, execute }) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3code-install-'));
  const installer = path.join(tempDir, 'install.sh');
  try {
    run('curl', [...CURL, '--location', '--max-time', '120', '--max-filesize', '1048576',
      INSTALLER_URL, '--output', installer], { execute, env, timeout: 125_000 });
    run('sh', [installer], { execute, env, timeout: INSTALLER_TIMEOUT });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function systemdArgument(value) {
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    .replaceAll('%', '%%').replaceAll('$', '$$') + '"';
}

function writeAtomic(file, contents) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const directory = path.dirname(target);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(directory, '.setup-'));
  try {
    const next = path.join(temporary, path.basename(target));
    fs.writeFileSync(next, contents, { mode: 0o600 });
    fs.renameSync(next, target);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

// The T3 launcher applies service.env *after* the wrapper. Remove stale client
// overrides without reserializing unrelated settings, comments or secrets.
function cleanServiceEnv(base, version) {
  const file = path.join(base, 'service.env');
  const previous = readOptional(file);
  if (!previous) return;
  const entries = parseEnv(previous);
  const stale = OVERRIDES.filter(key => Object.hasOwn(entries, key));
  if (entries.T3CODE_CHANNEL !== undefined && entries.T3CODE_CHANNEL !== 'stable') stale.push('T3CODE_CHANNEL');
  if (entries.T3CODE_VERSION !== undefined && entries.T3CODE_VERSION !== version) stale.push('T3CODE_VERSION');
  if (!stale.length) return;
  const keyOf = line => /^\s*(?:export\s+)?(\w+)\s*=/.exec(line)?.[1];
  const lines = previous.split('\n');
  const removed = lines.filter(line => stale.includes(keyOf(line)));
  const next = lines.filter(line => !stale.includes(keyOf(line))).join('\n');
  for (const key of stale) delete entries[key];
  if (!isDeepStrictEqual(entries, parseEnv(next))) {
    throw new Error(`Could not safely remove conflicting T3 Connect settings from ${file}.`);
  }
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
  const muse = path.join(home, '.local/bin/muse');
  const museSettings = path.join(home, '.config/muse/settings.json');
  if (fs.statSync(muse, { throwIfNoEntry: false })?.isFile() && fs.existsSync(museSettings)) {
    const settings = json(fs.readFileSync(museSettings, 'utf8'), museSettings);
    if (settings?.model === 'muse-ember-1-1' && settings.endpoint_transport?.auth === 'command') {
      try {
        fs.accessSync(muse, fs.constants.X_OK);
        // The native driver reads Muse's catalog; extra T3 models would extend it.
        providers.muse = { binaryPath: muse, customModels: [] };
      } catch { /* Not an executable installation. */ }
    }
  }
  if (!hasCodex && !hasPi) return providers;

  // Resolve the same npm prefix as the setup tasks, not a T3-managed CLI or a stale shim.
  const prefix = npmGlobalPrefix(options);
  const installed = (name, bin) => {
    const pkg = readInstalled({ prefix, name, bin });
    if (!pkg) return;
    try { fs.accessSync(pkg.binary, fs.constants.X_OK); } catch { return; }
    return pkg.binary;
  };
  const codex = hasCodex && installed('@openai/codex', 'codex');
  if (codex) {
    const models = json(fs.readFileSync(catalog, 'utf8'), catalog)?.models;
    if (models?.length === 1 && models[0]?.slug === 'gpt-6-luna') {
      // T3 appends customModels to app-server's model/list. Keep only the CLI catalog.
      providers.codex = { setupMode: 'existing', binaryPath: codex, homePath: codexHome, shadowHomePath: '', customModels: [] };
    }
  }
  const pi = hasPi && installed('@earendil-works/pi-coding-agent', 'pi');
  if (pi && json(fs.readFileSync(piSettings, 'utf8'), piSettings)?.defaultProvider === 'rawroute') {
    providers.pi = { binaryPath: pi };
  }
  return providers;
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
  const before = structuredClone(instances);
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
  if (isDeepStrictEqual(before, instances)) return;
  const next = JSON.stringify(settings, null, 2) + '\n';
  writeAtomic(file, next);
  return () => {
    if (readOptional(file) !== next) return; // Preserve concurrent T3 writes.
    if (previous === undefined) fs.rmSync(file, { force: true });
    else writeAtomic(file, previous);
  };
}

function prepare(task, { platform = process.platform, env = process.env, execute = spawnSync } = {},
  { tailscale = false } = {}) {
  requireTaskPlatform(task, ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const wrapper = path.join(config, 't3code', 'service.sh');
  const fingerprint = createHash('sha256').update(fs.readFileSync(wrapper)).digest('hex');
  const base = path.resolve(env.T3CODE_HOME || path.join(home, '.t3'));
  const defaultBin = path.resolve(home, '.local', 'bin');
  const bin = path.resolve(env.T3CODE_INSTALL_BIN_DIR || defaultBin);
  const launcher = path.join(bin, 't3');
  const version = latestTag({ execute, env });
  const options = { execute, env: { ...env, HOME: home, T3CODE_HOME: base, T3CODE_INSTALL_BIN_DIR: bin,
    T3CODE_VERSION: version, T3CODE_CHANNEL: 'stable', NO_COLOR: '1' } };
  // T3 compares the rendered systemd unit byte for byte. Injecting the implicit
  // default adds an Environment line and queues a service update on every run.
  if (bin === defaultBin) delete options.env.T3CODE_INSTALL_BIN_DIR;
  for (const key of OVERRIDES) delete options.env[key];
  const cli = (args, extra) => run('/bin/sh', [wrapper, launcher, ...args], { ...options, ...extra });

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
  const rawCurrent = fs.existsSync(launcher) ? readCliVersion() : undefined;
  if (rawCurrent !== undefined) checkVersion(rawCurrent, version, launcher);
  // Compare the raw string, not the train: a patched `X.Y.Z-deployment.<n>`
  // CLI shares the official train but must still be replaced by the
  // official build.
  if (rawCurrent !== version) {
    installCli(options);
    if (!fs.existsSync(launcher)) throw new Error(`Official installer did not create ${launcher}.`);
    if (readCliVersion() !== version) {
      throw new Error(`Official installer did not select T3 Code ${version}.`);
    }
  }

  const override = path.join(config, 'systemd', 'user', 't3code.service.d', 'secrets-loader.conf');
  const previous = readOptional(override);
  const desired = [
    `# Managed T3 Code service wrapper ${fingerprint}`,
    '[Service]',
    'ExecStart=',
    `ExecStart=/bin/sh ${systemdArgument(wrapper)} ${systemdArgument(launcher)} __service-launcher`,
    '',
  ].join('\n');
  const changed = previous !== desired;
  const existingData = fs.existsSync(path.join(base, 'userdata'));
  const restart = () => cli(['service', 'restart'], { timeout: 180_000 });
  const restoreEnv = cleanServiceEnv(base, version);
  const clientChanged = changed || Boolean(restoreEnv);
  let restoreProviders;
  try {
    restoreProviders = configureProviders(base, home, options);
    if (changed) writeAtomic(override, desired);
    // This command reconciles the selected runtime, refuses another T3 home
    // and starts the unit only when needed. It does not open SQLite. Status
    // queries with a new CLI must wait until the old server has let go.
    cli(['service', 'install'], { timeout: INSTALLER_TIMEOUT });
    // Like the other *:setup tasks, an already-installed service is restarted:
    // `service install` is a no-op on a current, healthy service, so it cannot
    // apply settings reloaded since it started. A fresh install or upgrade is
    // already (re)started by `service install` and needs no second restart.
    if (existingData && state.activeVersion === version) restart();
    const service = json(cli(['status', '--json'], CAPTURE), 'T3 service status')?.service;
    if (service?.otherBaseDir) throw new Error(`T3 service uses a different data directory: ${service.otherBaseDir}`);
    if (service?.supported !== true || service.installed !== true || service.installedVersion !== version) {
      throw new Error(`Could not confirm the T3 Code ${version} service. Check t3 service status and retry.`);
    }
  } catch (error) {
    restoreProviders?.();
    restoreEnv?.();
    if (changed && readOptional(override) === desired) {
      if (previous === undefined) fs.rmSync(override, { force: true });
      else writeAtomic(override, previous);
    }
    throw error;
  }
  retireTestService(options);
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
  let link;
  if (!tailscale && (task === 't3code:connect' || (existingData && clientChanged))) {
    link = status(true);
    const foreign = link.relayUrl && new URL(link.relayUrl).origin !== OFFICIAL_RELAY;
    if (foreign || (!link.linked && link.authenticated === true && clientChanged)) {
      console.log('Clearing the previous sign-in for official T3 Connect.');
      cli(['connect', 'logout']);
      link = status();
    }
  }
  console.log(`T3 Code ${version} (official stable) is configured.`);
  return { base, cli, link, status, restart, waitForPairing: () => waitForPairTarget(runtimeFile, options) };
}

export function setup(options) {
  prepare('t3code:setup', options);
  console.log('To link this machine, run mise run t3code:connect.');
}

async function waitForPairTarget(runtimeFile, { execute, env }) {
  // systemd reports a restart complete before the server is accepting HTTP.
  const deadline = Date.now() + 30_000;
  do {
    const runtime = json(readOptional(runtimeFile) ?? '{}', runtimeFile);
    const origin = typeof runtime?.origin === 'string' ? URL.parse(runtime.origin) : null;
    if (origin && ['http:', 'https:'].includes(origin.protocol) && !origin.username && !origin.password) {
      const probe = new URL('/.well-known/t3/environment', origin).href;
      const args = ['--disable', '--silent', '--fail', '--noproxy', '*', '--proto', '=http,https',
        '--max-time', '2', '--output', '/dev/null', '--', probe];
      const result = execute('curl', args, { env, timeout: 2_500, stdio: 'ignore' });
      if (result.status === 0) return;
    }
    if (Date.now() < deadline) await delay(500);
  } while (Date.now() < deadline);
  throw new Error('T3 Code did not start accepting local HTTP connections. Check t3 service status and retry.');
}

export async function connect(options, { tailscale = false } = {}) {
  const { base, cli, link, status, restart, waitForPairing } = prepare('t3code:connect', options, { tailscale });
  if (tailscale) {
    await waitForPairing();
    // Use the upstream collision checks, tailnet-only proxy, and short-lived pairing link.
    // Explicitly target the installed service even when invoked from a linked worktree.
    cli(['pair', '--tailscale', '--base-dir', base], { timeout: 180_000 });
    return;
  }
  const reachable = state => state.linked && !state.revoked && state.reachability?.status === 'reachable';
  const waitForLink = async () => {
    const deadline = Date.now() + 60_000;
    let state;
    do {
      state = status();
      if (state.revoked || reachable(state)) return state;
      if (Date.now() < deadline) await delay(3000);
    } while (Date.now() < deadline);
    return state;
  };

  let state = link;
  if (!reachable(state)) {
    if (!state.revoked) {
      const needsLink = !state.desired || !state.linked;
      if (needsLink) cli(['connect', 'link', '--headless'], { timeout: INSTALLER_TIMEOUT });
      // prepare() already restarted an existing service on the target version;
      // only a fresh link still needs a restart to pick it up.
      if (needsLink) restart();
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
    throw new Error(`T3 Connect could not verify that this machine is reachable. ${reason || 'Check the T3 Code service and retry.'}`);
  }
  console.log('This machine is reachable through official T3 Connect.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, flag, ...extra] = process.argv.slice(2);
    if (command === undefined) setup();
    else if (command === '--connect' && extra.length === 0 && (flag === undefined || flag === '--tailscale')) {
      await connect(undefined, { tailscale: flag === '--tailscale' });
    } else {
      throw new Error('Usage: mise run t3code:setup or mise run t3code:connect [--tailscale]');
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
