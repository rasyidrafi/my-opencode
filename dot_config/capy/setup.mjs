import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn as spawnProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const installerUrl = 'https://downloads.capy.ai/stable/dock/install.sh';
const latestUrl = 'https://downloads.capy.ai/stable/dock/latest';
const serviceUnit = 'capy-dock.service';
const pairingTimeoutMs = 15 * 60 * 1000;
const stopTimeoutMs = 10_000;
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

function run(command, args, { execute = spawnSync, ...options } = {}) {
  const result = execute(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}.`);
  return result;
}

function readFileOrUndefined(filename) {
  try { return fs.readFileSync(filename, 'utf8'); } catch { return undefined; }
}

export function readLatestVersion(execute = spawnSync) {
  const result = execute('curl', ['--fail', '--location', '--silent', '--show-error', '--max-time', '20', latestUrl], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Could not read the Dock CLI release version from ${latestUrl}: ${(result.stderr || '').trim() || `exit ${result.status}`}.`);
  }
  const version = (result.stdout || '').trim();
  if (!versionPattern.test(version)) throw new Error(`Unexpected Dock CLI version from ${latestUrl}: ${version || '(empty)'}.`);
  return version;
}

export function readInstalledVersion(binary, execute = spawnSync) {
  if (!fs.existsSync(binary)) return undefined;
  const result = execute(binary, ['dock', 'version'], { encoding: 'utf8' });
  if (result.error || result.status !== 0) return undefined;
  const version = (result.stdout || '').trim();
  return versionPattern.test(version) ? version : undefined;
}

export function isPaired(credentialPath) {
  try {
    const credential = JSON.parse(fs.readFileSync(credentialPath, 'utf8'));
    return Boolean(credential) && credential.kind !== 'tombstone' && typeof credential.token === 'string' && credential.token.length > 0;
  } catch { return false; }
}

export function serviceActive(execute = spawnSync) {
  const result = execute('systemctl', ['--user', 'is-active', '--quiet', serviceUnit], { encoding: 'utf8' });
  return !result.error && result.status === 0;
}

function installCli(execute) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'capy-dock-install-'));
  const installer = path.join(directory, 'install.sh');
  try {
    run('curl', ['--fail', '--location', '--silent', '--show-error', '--max-time', '120', installerUrl, '--output', installer], { execute });
    run('sh', [installer, '--no-modify-path'], { execute });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

// `capy dock` pairs on its first run and then keeps running in the foreground,
// so the pairing step watches for the credential it writes and stops the
// foreground daemon to hand the device over to the service.
export async function pair({ binary, credentialPath, spawn = spawnProcess, env = process.env, log = console.log, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), timeoutMs = pairingTimeoutMs, stopTimeout = stopTimeoutMs } = {}) {
  log('Pair this machine: capy dock opens now. Approve the code it shows under Pair a device in Capy.');
  const child = spawn(binary, ['dock'], { stdio: 'inherit', env });
  let finished = false;
  const exited = new Promise((resolve) => child.once('exit', () => { finished = true; resolve(); }));

  const started = Date.now();
  while (!finished && !isPaired(credentialPath)) {
    if (Date.now() - started > timeoutMs) {
      child.kill('SIGINT');
      throw new Error('Timed out waiting for this machine to pair. Run capy dock in a terminal, approve the code, then rerun capy:setup.');
    }
    await sleep(500);
  }
  if (finished) {
    if (!isPaired(credentialPath)) throw new Error('capy dock exited before this machine was paired; approve the code it shows, then rerun capy:setup.');
    log('Paired this machine.');
    return;
  }

  child.kill('SIGINT');
  const stopped = await Promise.race([exited.then(() => true), sleep(stopTimeout).then(() => false)]);
  if (!stopped) {
    child.kill('SIGKILL');
    await exited;
  }
  if (!isPaired(credentialPath)) throw new Error('capy dock did not save this machine\'s pairing; rerun capy:setup.');
  log('Paired this machine; the service takes over the device now.');
}

export async function setup({ platform = process.platform, env = process.env, execute = spawnSync, spawn = spawnProcess, log = console.log, sleep, pairingTimeoutMs: pairingTimeout = pairingTimeoutMs } = {}) {
  requireTaskPlatform('capy:setup', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const binary = path.join(home, '.capy', 'bin', 'capy');
  const credentialPath = path.join(home, '.capy', 'dock', 'credential.json');
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const unitPath = path.join(configHome, 'systemd', 'user', serviceUnit);
  const wrapperPath = path.join(configHome, 'capy', 'service.sh');
  const dropInPath = path.join(configHome, 'systemd', 'user', `${serviceUnit}.d`, '10-my-opencode-env.conf');
  for (const deployed of [wrapperPath, dropInPath]) {
    if (!fs.existsSync(deployed)) throw new Error(`${deployed} is missing; run chezmoi apply so the service inherits this machine's managed environment, then rerun capy:setup.`);
  }

  const latest = readLatestVersion(execute);
  const installed = readInstalledVersion(binary, execute);
  if (installed === latest) {
    log(`capy dock ${installed} is current.`);
  } else {
    log(installed ? `Updating capy dock ${installed} to ${latest}.` : `Installing capy dock ${latest}.`);
    installCli(execute);
    const updated = readInstalledVersion(binary, execute);
    if (!updated) throw new Error(`The Dock CLI installer did not create ${binary}.`);
    if (updated !== latest) throw new Error(`Installed capy dock ${updated}, but the latest release is ${latest}.`);
  }

  if (isPaired(credentialPath)) log('This machine is already paired.');
  else await pair({ binary, credentialPath, spawn, env, log, sleep, timeoutMs: pairingTimeout });

  const wasActive = serviceActive(execute);
  const previousUnit = readFileOrUndefined(unitPath);
  run(binary, ['dock', 'service', 'install'], { execute });
  if (wasActive && readFileOrUndefined(unitPath) === previousUnit) {
    run('systemctl', ['--user', 'restart', serviceUnit], { execute });
  }
  if (!serviceActive(execute)) {
    throw new Error(`The ${serviceUnit} user service is not active. Inspect it with: journalctl --user -u ${serviceUnit} -n 100 --no-pager`);
  }
  log(`capy dock ${latest} runs as the ${serviceUnit} user service. Check it with: capy dock status`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) {
    console.error('Usage: capy:setup (no arguments)');
    process.exitCode = 1;
  } else {
    setup().catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}
