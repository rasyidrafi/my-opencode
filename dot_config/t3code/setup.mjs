import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const INSTALLER_URL = 'https://t3.codes/install.sh';
const INSTALLER_TIMEOUT = 900_000;

function run(command, args, { execute = spawnSync, env = process.env, ...options } = {}) {
  const result = execute(command, args, { stdio: 'inherit', env, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}.`);
  return result;
}

function installCli({ home, env, execute }) {
  const installDir = path.resolve(env.T3CODE_INSTALL_BIN_DIR || path.join(home, '.local', 'bin'));
  const launcher = path.join(installDir, 't3');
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
  fs.accessSync(wrapper, fs.constants.R_OK);
  const directory = path.join(configHome, 'systemd', 'user', 't3code.service.d');
  fs.mkdirSync(directory, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(directory, '.setup-'));
  try {
    const file = path.join(temporary, 'secrets-loader.conf');
    fs.writeFileSync(file, [
      '[Service]',
      'ExecStart=',
      `ExecStart=/bin/sh ${systemdArgument(wrapper)} ${systemdArgument(launcher)}`,
      '',
    ].join('\n'));
    fs.renameSync(file, path.join(directory, 'secrets-loader.conf'));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

export function setup({ platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('t3code:setup', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const launcherPath = path.join(path.resolve(env.T3CODE_INSTALL_BIN_DIR || path.join(home, '.local', 'bin')), 't3');
  const launcher = fs.existsSync(launcherPath) ? launcherPath : installCli({ home, env, execute });
  const result = run(launcher, ['status', '--json'], { execute, env, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
  let service;
  try { service = JSON.parse(result.stdout).service; } catch { throw new Error('Could not read T3 service status.'); }
  if (!service || typeof service.installed !== 'boolean' || service.supported !== true) {
    throw new Error('Could not determine whether the T3 service is installed.');
  }
  if (service.otherBaseDir) throw new Error(`T3 service uses a different data directory: ${service.otherBaseDir}`);
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config');
  if (!service.installed) run(launcher, ['service', 'install'], { execute, env });
  installServiceOverride(configHome, launcher);
  run('systemctl', ['--user', 'daemon-reload'], { execute, env });
  run(launcher, ['service', 'restart'], { execute, env });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { setup(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
