import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const DEPLOYMENT = 'https://t3.r45.qzz.io';
const INSTALLER_URL = 'https://t3.codes/install.sh';
const INSTALLER_TIMEOUT = 900_000;
const CONNECT_MIGRATION = '# Managed self-hosted T3 Connect';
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

// The patched deployment version is e.g. `0.1.16-source.g<sha>` or
// `0.1.16-deployment.<n>`; neither has an official release archive. Strip that
// known suffix to its X.Y.Z release train, then resolve it upstream.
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

function deployedVersion(options) {
  const url = `${DEPLOYMENT}/version.json`;
  const stdout = run('curl', [...CURL, '--max-time', '20', '--max-filesize', '16384',
    '--header', 'Cache-Control: no-cache', url], { ...options, ...CAPTURE, maxBuffer: 16384 });
  const train = releaseTrain(json(stdout, url)?.version, url);
  const latest = latestTag(options);
  // Exact train when upstream has published it; otherwise fall back to the
  // latest official stable so a deployment pin ahead of the last release
  // (e.g. `-source.g<sha>` on main) still installs a real official CLI.
  return compareVersions(latest, train) >= 0 ? train : latest;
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
function cleanServiceEnv(base, client) {
  const file = path.join(base, 'service.env');
  const previous = readOptional(file);
  if (!previous) return;
  const entries = parseEnv(previous);
  const stale = Object.keys(client).filter(key => Object.hasOwn(entries, key) && entries[key] !== client[key]);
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

function prepare(task, { platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform(task, ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const wrapper = path.join(config, 't3code', 'service.sh');
  const publicConfig = fs.readFileSync(path.join(config, 't3code', 'connect-env.sh'), 'utf8');
  const client = parseEnv(publicConfig);
  if (client.T3CODE_HOSTED_APP_URL !== DEPLOYMENT || !client.T3CODE_RELAY_URL ||
      !client.T3CODE_CLERK_PUBLISHABLE_KEY?.startsWith('pk_live_') ||
      !client.T3CODE_CLERK_CLI_OAUTH_CLIENT_ID || !client.T3CODE_CLERK_JWT_TEMPLATE) {
    throw new Error('Missing production T3 Connect settings. Run chezmoi apply and retry.');
  }
  const fingerprint = createHash('sha256').update(publicConfig).update(fs.readFileSync(wrapper)).digest('hex');
  const base = path.resolve(env.T3CODE_HOME || path.join(home, '.t3'));
  const defaultBin = path.resolve(home, '.local', 'bin');
  const bin = path.resolve(env.T3CODE_INSTALL_BIN_DIR || defaultBin);
  const launcher = path.join(bin, 't3');
  const version = deployedVersion({ execute, env });
  const options = { execute, env: { ...env, HOME: home, T3CODE_HOME: base, T3CODE_INSTALL_BIN_DIR: bin,
    T3CODE_VERSION: version, T3CODE_CHANNEL: 'stable', NO_COLOR: '1' } };
  // T3 compares the rendered systemd unit byte for byte. Injecting the implicit
  // default adds an Environment line and queues a service update on every run.
  if (bin === defaultBin) delete options.env.T3CODE_INSTALL_BIN_DIR;
  delete options.env.T3CODE_RELEASE_BASE_URL;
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
  const current = rawCurrent === undefined ? undefined : releaseTrain(rawCurrent, launcher);
  if (current) checkVersion(current, version, launcher);
  // Compare the raw string, not the train: a patched `X.Y.Z-deployment.<n>`
  // CLI shares the official train but must still be replaced by the
  // official build.
  if (rawCurrent !== version) {
    installCli(options);
    if (!fs.existsSync(launcher)) throw new Error(`Official installer did not create ${launcher}.`);
    if (releaseTrain(readCliVersion(), launcher) !== version) {
      throw new Error(`Official installer did not select T3 Code ${version}.`);
    }
  }

  const override = path.join(config, 'systemd', 'user', 't3code.service.d', 'secrets-loader.conf');
  const previous = readOptional(override);
  const desired = [
    CONNECT_MIGRATION,
    `# Client configuration ${fingerprint}`,
    '[Service]',
    'ExecStart=',
    `ExecStart=/bin/sh ${systemdArgument(wrapper)} ${systemdArgument(launcher)} __service-launcher`,
    '',
  ].join('\n');
  const changed = previous !== desired;
  const existingData = fs.existsSync(path.join(base, 'userdata'));
  const restart = () => cli(['service', 'restart'], { timeout: 180_000 });
  const restoreEnv = cleanServiceEnv(base, { ...client, T3CODE_CHANNEL: 'stable', T3CODE_VERSION: version });
  const clientChanged = changed || Boolean(restoreEnv);
  try {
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
    restoreEnv?.();
    if (changed && readOptional(override) === desired) {
      if (previous === undefined) fs.rmSync(override, { force: true });
      else writeAtomic(override, previous);
    }
    throw error;
  }
  retireTestService(options);
  const status = () => {
    const result = json(cli(['connect', 'status', '--json'], CAPTURE), 'T3 Connect status');
    if (typeof result?.linked !== 'boolean' || typeof result.revoked !== 'boolean' ||
        typeof result.desired !== 'boolean' || (result.relayUrl != null && typeof result.relayUrl !== 'string')) {
      throw new Error('Could not determine whether T3 Connect is linked.');
    }
    return result;
  };
  let link;
  if (task === 't3code:connect' || (existingData && clientChanged)) {
    link = status();
    const foreign = link.relayUrl && new URL(link.relayUrl).origin !== new URL(client.T3CODE_RELAY_URL).origin;
    if (foreign || (!link.linked && link.authenticated === true && clientChanged)) {
      console.log('Migrating the previous T3 Connect sign-in to the self-hosted deployment.');
      cli(['connect', 'logout']);
      link = status();
    }
  }
  console.log(`T3 Code ${version} (official) is configured for ${DEPLOYMENT}.`);
  return { cli, link, status, restart };
}

export function setup(options) {
  prepare('t3code:setup', options);
  console.log('To link this machine, run mise run t3code:connect.');
}

export async function connect(options) {
  const { cli, link, status, restart } = prepare('t3code:connect', options);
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
  console.log(`This machine is reachable through ${DEPLOYMENT}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await (process.argv[2] === '--connect' ? connect : setup)(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
