import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupProxy } from './openchamber-proxy.mjs';

export function openchamberAddresses(interfaces = os.networkInterfaces()) {
  const addresses = new Set(['http://127.0.0.1:3000']);
  for (const [name, entries] of Object.entries(interfaces)) for (const entry of entries || []) {
    if (/^(docker\d*|br-|veth)/.test(name)) continue;
    if (entry.internal || entry.family !== 'IPv4') continue;
    const octets = entry.address.split('.').map(Number);
    const [a, b] = octets;
    if (octets.length === 4 && (a === 10 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127))) {
      addresses.add(`http://${entry.address}:3000`);
    }
  }
  return [...addresses];
}

function showOpenchamberAddresses() {
  console.log('OpenChamber addresses for local and Tailscale devices:');
  for (const address of openchamberAddresses()) console.log(`  ${address}`);
  console.log('Enter an address in OpenChamber; configure a UI password for network access.');
}

const OPENCHAMBER_PORT = 3563;
const waitSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The deferred (systemd-run) setup does the actual restart detached, so its
// output never reaches the terminal that ran `openchamber:setup`. The parent
// therefore waits here until that unit has run and finished, and only then
// generates the pairing link itself. The timer fires after ~5s, so first
// wait for the service to become active, then for it to go inactive again.
function waitForDeferredOpenchamberSetup(unit, serviceEnv, execute, wait) {
  const serviceUnit = `${unit}.service`;
  let sawActive = false;
  for (let attempt = 0; attempt < 240; attempt++) {
    const result = execute('systemctl', ['--user', 'is-active', serviceUnit], { encoding: 'utf8', env: serviceEnv });
    const active = !result.error && result.status === 0 && String(result.stdout || '').trim() === 'active';
    if (active) sawActive = true;
    else if (sawActive) {
      const failed = execute('systemctl', ['--user', 'is-failed', serviceUnit], { encoding: 'utf8', env: serviceEnv });
      const isFailed = !failed.error && failed.status === 0 && String(failed.stdout || '').trim() === 'failed';
      if (isFailed) throw new Error(`Deferred OpenChamber setup failed as ${serviceUnit}. Inspect: journalctl --user -u ${serviceUnit} -n 100 --no-pager`);
      return;
    }
    wait(500);
  }
  throw new Error(`Timed out waiting for deferred OpenChamber setup ${serviceUnit}. Inspect: journalctl --user -u ${serviceUnit} -n 100 --no-pager`);
}

// Pairing links are single-use and expire after about 10 minutes, so there is
// nothing to reuse or check: every setup mints a fresh online (relay) link
// right after the restart and prints it here, in this terminal. `startup
// enable` only restarts the systemd user service, so wait until the server
// answers on its port first; asking earlier would make `connect-url` try to
// start a second instance.
function showOpenchamberPairingLink(serviceEnv, execute, wait) {
  let running = false;
  for (let attempt = 0; attempt < 60 && !running; attempt++) {
    const status = execute('openchamber', ['status', '--json'], { encoding: 'utf8', env: serviceEnv });
    try {
      const parsed = JSON.parse(status.stdout);
      running = Array.isArray(parsed?.instances) && parsed.instances.some(instance => instance?.port === OPENCHAMBER_PORT);
    } catch {}
    if (!running) wait(500);
  }
  if (!running) throw new Error(`OpenChamber did not come up on port ${OPENCHAMBER_PORT} after restart. Check: journalctl --user -u openchamber.service -n 100 --no-pager`);
  // `--kind hub` is required: another OpenChamber enrolling this computer as
  // a machine redeems the link with clientKind 'hub', and a plain
  // mobile/desktop link is refused ("was not made for another OpenChamber").
  const result = execute('openchamber', ['connect-url', '--port', String(OPENCHAMBER_PORT), '--relay', '--kind', 'hub', '--json'], { encoding: 'utf8', env: serviceEnv });
  let link;
  try { link = JSON.parse(result.stdout); } catch {}
  if (result.error || result.status !== 0 || !link?.connectUrl?.startsWith('openchamber://')) {
    const detail = String(result.stderr || result.stdout || result.error?.message || '').trim();
    throw new Error(`OpenChamber restarted but generating its online pairing link failed${detail ? `: ${detail}` : '.'} Rerun openchamber:setup to try again.`);
  }
  console.log('OpenChamber online pairing link for another OpenChamber (single-use, expires soon):');
  console.log(`  ${link.connectUrl}`);
  if (typeof link.expiresAt === 'string' && link.expiresAt) console.log(`  Expires: ${link.expiresAt}`);
}

// A running OpenChamber instance injects the OpenCode binary it manages into
// this shell. Snapshotting that value would pin every future restart to the
// version that happened to be running. Resolve the global Mise OpenCode
// instead, matching what a first-time setup sees when no instance has
// injected anything. Returns null when Mise does not manage exactly one
// installed global OpenCode, leaving the caller's environment untouched.
function globalOpencodeBinary(env, execute) {
  const listing = execute('mise', ['ls', '--global', '--json'], { encoding: 'utf8', env });
  if (listing.error || listing.status !== 0) return null;
  let rows;
  try { rows = JSON.parse(listing.stdout)?.opencode; } catch { return null; }
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0].installed || !rows[0].install_path) return null;
  // Mise's npm backend has used two install layouts: current installs link
  // <install>/bin/opencode, older ones only expose node_modules/.bin/opencode.
  const candidates = [
    path.join(rows[0].install_path, 'bin', 'opencode'),
    path.join(rows[0].install_path, 'node_modules', '.bin', 'opencode'),
  ];
  for (const candidate of candidates) {
    try { return realpathSync(candidate); } catch {}
  }
  return null;
}

export function setup(app, { platform = process.platform, env = process.env, execute = spawnSync, deferred = false, configureProxy = setupProxy, wait = waitSync, opencodeBinary, codexBinary } = {}) {
  requireTaskPlatform(app + ':setup', ['linux'], platform, env);
  // Codex `daemon restart` upgrades the running daemon in place over its
  // control socket. When the CLI is newer than the installed daemon package
  // (e.g. CLI 0.177.3 vs daemon 0.176.0) that handshake fails with
  // "Connection reset by peer (os error 104)" and leaves no daemon running.
  // Stop is pid-based and works across versions and when not running, so
  // stop first, pin the daemon package to this CLI, then start matching
  // versions instead of upgrading over the socket.
  const commands = app === 'codex' ? [['app-server', 'daemon', 'stop'], ['app-server', 'daemon', 'update', '--from-cli', '-y'], ['app-server', 'daemon', 'start']]
    : app === 'openchamber' ? [['startup', 'disable'], ['stop', '--port', '3000'], ['startup', 'enable', '--port', '3563']]
      : null;
  if (!commands) throw new Error('Usage: services/setup.mjs codex|openchamber');
  const serviceEnv = { ...env };
  if (app === 'openchamber') {
    delete serviceEnv.OPENCODE_CREDENTIALS_KEY;
    serviceEnv.OPENCHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS = 'true';
  }
  if (app === 'openchamber' && opencodeBinary) serviceEnv.OPENCODE_BINARY = opencodeBinary;
  if (app === 'openchamber' && platform === 'linux') {
    const binary = opencodeBinary || (deferred ? serviceEnv.OPENCODE_BINARY : globalOpencodeBinary(serviceEnv, execute));
    if (binary) serviceEnv.OPENCODE_BINARY = binary;
  }
  if (app === 'openchamber' && platform === 'linux' && !deferred) {
    const status = execute('openchamber', ['startup', 'status', '--json'], { encoding: 'utf8', env: serviceEnv });
    if (status.error?.code === 'ENOENT') throw new Error('openchamber is not installed or not on PATH. Run mise install and mise reshim, then retry.');
    if (status.error || status.status !== 0) throw new Error('openchamber startup status failed. Check the command output above.');
    let integration;
    try { integration = JSON.parse(status.stdout); } catch { throw new Error('Could not read OpenChamber startup status.'); }
    if (integration.enabled) {
      const runtime = env.XDG_RUNTIME_DIR && path.isAbsolute(env.XDG_RUNTIME_DIR) ? env.XDG_RUNTIME_DIR : os.tmpdir();
      const directory = mkdtempSync(path.join(runtime, 'openchamber-setup-'));
      const environmentFile = path.join(directory, 'environment.json');
      writeFileSync(environmentFile, JSON.stringify(serviceEnv), { mode: 0o600 });
      const unit = `my-opencode-openchamber-setup-${process.pid}-${Date.now()}`;
      const script = fileURLToPath(import.meta.url);
      const result = execute('systemd-run', [
        '--user', '--on-active=5s', '--timer-property=AccuracySec=1us', '--collect', `--unit=${unit}`,
        process.execPath, script, 'openchamber', '--deferred', environmentFile,
      ], { stdio: 'inherit', env: serviceEnv });
      if (result.error || result.status !== 0) {
        rmSync(directory, { recursive: true, force: true });
        throw new Error('Could not schedule OpenChamber setup/update. Check systemd user service availability and the output above.');
      }
      console.log(`OpenChamber setup/update scheduled as ${unit}.service; waiting here for the restart so the pairing link prints in this terminal. This terminal keeps waiting while the server restarts.`);
      waitForDeferredOpenchamberSetup(unit, serviceEnv, execute, wait);
      showOpenchamberAddresses();
      showOpenchamberPairingLink(serviceEnv, execute, wait);
      console.log(`If it fails, inspect: journalctl --user -u ${unit}.service -n 100 --no-pager`);
      return;
    }
  }
  for (const args of commands) {
    const result = execute(app === 'codex' && codexBinary ? codexBinary : app, args, { stdio: 'inherit', env: serviceEnv });
    if (result.error?.code === 'ENOENT') throw new Error(`${app} is not installed or not on PATH. Run its setup task, then retry.`);
    if (result.error || result.status !== 0) throw new Error(`${app}:setup failed. Check the command output above.`);
  }
  if (app === 'openchamber') {
    configureProxy(serviceEnv, execute);
    showOpenchamberAddresses();
    if (!deferred) showOpenchamberPairingLink(serviceEnv, execute, wait);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const main = () => {
    if (process.argv[2] === 'openchamber' && process.argv[3] === '--deferred' && process.argv.length === 5) {
      const file = process.argv[4];
      let env;
      try { env = JSON.parse(readFileSync(file, 'utf8')); }
      finally { rmSync(path.dirname(file), { recursive: true, force: true }); }
      if (!env || Array.isArray(env) || typeof env !== 'object') throw new Error('Invalid deferred OpenChamber environment.');
      return setup('openchamber', { platform: 'linux', env, deferred: true, execute: (command, args, options = {}) => spawnSync(command, args, { ...options, env: options.env || env }) });
    }
    if (process.argv.length !== 3) throw new Error('Usage: services/setup.mjs codex|openchamber');
    setup(process.argv[2]);
  };
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
