import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const INSTALLER_URL = 'https://t3.codes/install.sh';
const INSTALLER_TIMEOUT = 900_000;
const CONNECT_MIGRATION = '# Managed self-hosted T3 Connect';
const LEGACY_CONNECT_UNIT = 't3-self-host-connect.service';

function launcherPath(home, env) {
  return path.resolve(env.T3CODE_INSTALL_BIN_DIR || path.join(home, '.local', 'bin'), 't3');
}

function run(command, args, { execute = spawnSync, env = process.env, ...options } = {}) {
  const result = execute(command, args, { stdio: 'inherit', env, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}.`);
  return result;
}

function installCli({ home, env, execute }) {
  const launcher = launcherPath(home, env);
  const installDir = path.dirname(launcher);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3code-install-'));
  const installer = path.join(tempDir, 'install.sh');
  const installEnv = {
    ...env,
    T3CODE_HOME: env.T3CODE_HOME || path.join(home, '.t3'),
    T3CODE_INSTALL_BIN_DIR: installDir,
  };
  try {
    run('curl', [
      '--fail', '--location', '--silent', '--show-error', '--max-time', '120',
      INSTALLER_URL, '--output', installer,
    ], { execute, env });
    run('sh', [installer], { execute, env: installEnv, timeout: INSTALLER_TIMEOUT });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  if (!fs.existsSync(launcher) || !fs.statSync(launcher).isFile()) {
    throw new Error(`Official installer did not create ${launcher}.`);
  }
  return launcher;
}

function systemdArgument(value) {
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    .replaceAll('%', '%%').replaceAll('$', '$$') + '"';
}

function installServiceOverride(configHome, launcher) {
  const wrapper = path.join(configHome, 't3code', 'service.sh');
  const directory = path.join(configHome, 'systemd', 'user', 't3code.service.d');
  fs.mkdirSync(directory, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(directory, '.setup-'));
  try {
    const file = path.join(temporary, 'secrets-loader.conf');
    fs.writeFileSync(file, [
      CONNECT_MIGRATION,
      '[Service]',
      'ExecStart=',
      `ExecStart=/bin/sh ${systemdArgument(wrapper)} ${systemdArgument(launcher)} __service-launcher`,
      '',
    ].join('\n'));
    fs.renameSync(file, path.join(directory, 'secrets-loader.conf'));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function hasMigrated(configHome) {
  const file = path.join(configHome, 'systemd', 'user', 't3code.service.d', 'secrets-loader.conf');
  try { return fs.readFileSync(file, 'utf8').startsWith(CONNECT_MIGRATION + '\n'); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function retireTestService(options) {
  const result = run('systemctl', ['--user', 'show', LEGACY_CONNECT_UNIT, '--property=LoadState', '--value'], {
    ...options, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8',
  });
  if (result.stdout.trim() === 'loaded') {
    run('systemctl', ['--user', 'disable', '--now', LEGACY_CONNECT_UNIT], options);
  }
}

export function setup({ platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('t3code:setup', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config');
  for (const file of ['service.sh', 'connect-env.sh']) {
    fs.accessSync(path.join(configHome, 't3code', file), fs.constants.R_OK);
  }
  const existingLauncher = launcherPath(home, env);
  const existingData = fs.existsSync(path.join(env.T3CODE_HOME || path.join(home, '.t3'), 'userdata'));
  const launcher = fs.existsSync(existingLauncher) ? existingLauncher : installCli({ home, env, execute });
  const result = run(launcher, ['status', '--json'], { execute, env, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
  let service;
  try { service = JSON.parse(result.stdout).service; } catch { throw new Error('Could not read T3 service status.'); }
  if (!service || typeof service.installed !== 'boolean' || service.supported !== true) {
    throw new Error('Could not determine whether the T3 service is installed.');
  }
  if (service.otherBaseDir) throw new Error(`T3 service uses a different data directory: ${service.otherBaseDir}`);
  if (!hasMigrated(configHome) && (service.installed || existingData)) {
    // Use the old configuration so T3 can revoke the existing link and clear its local authorization.
    run(launcher, ['connect', 'logout'], { execute, env });
  }
  if (!service.installed) run(launcher, ['service', 'install'], { execute, env });
  installServiceOverride(configHome, launcher);
  run('systemctl', ['--user', 'daemon-reload'], { execute, env });
  run(launcher, ['service', 'restart'], { execute, env });
  retireTestService({ execute, env });
  console.log('T3 Code is configured for https://t3.r45.qzz.io. To link this machine, run mise run t3code:connect.');
}

export async function connect({ platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('t3code:connect', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config');
  if (!hasMigrated(configHome)) throw new Error('Run mise run t3code:setup first.');
  const wrapper = path.join(configHome, 't3code', 'service.sh');
  const launcher = launcherPath(home, env);
  const cli = (args, options = {}) =>
    run('/bin/sh', [wrapper, launcher, 'connect', ...args], { execute, env, ...options });
  const status = () => {
    const { stdout } = cli(['status', '--json'], {
      stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', timeout: 35_000,
    });
    let state;
    try { state = JSON.parse(stdout); } catch { throw new Error('Could not read T3 Connect status.'); }
    if (typeof state?.linked !== 'boolean' || typeof state.revoked !== 'boolean' ||
        typeof state.desired !== 'boolean') {
      throw new Error('Could not determine whether T3 Connect is linked.');
    }
    return state;
  };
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

  let state = status();
  if (!reachable(state)) {
    if (!state.revoked) {
      if (!state.desired || !state.linked) cli(['link', '--headless']);
      run(launcher, ['service', 'restart'], { execute, env });
      state = await waitForLink();
    }
    if (state.revoked) {
      console.log('This machine was removed from T3 Connect. Sign in again to register it.');
      cli(['logout']);
      cli(['link', '--headless']);
      run(launcher, ['service', 'restart'], { execute, env });
      state = await waitForLink();
    }
  }
  if (!reachable(state)) {
    const reason = state.revoked ? 'The relay revoked the link.' : state.reachability?.reason;
    throw new Error(`T3 Connect could not verify that this machine is reachable. ${reason || 'Check the T3 Code service and retry.'}`);
  }
  console.log('This machine is reachable through https://t3.r45.qzz.io.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await (process.argv[2] === '--connect' ? connect : setup)(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
