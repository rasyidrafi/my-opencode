import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const UNITS = ['t3code-patched.service', 't3code.service', 't3-self-host-connect.service'];
const T3_PROXIES = ['http://127.0.0.1:3773', 'http://127.0.0.1:3774'];
const CAPTURE = { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' };

function run(command, args, { execute, env, timeout = 35_000, ...options }) {
  const result = execute(command, args, { stdio: 'inherit', env, timeout, ...options });
  if (result.error?.code === 'ETIMEDOUT') throw new Error(`${command} ${args.join(' ')} timed out.`);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}.`);
  return result.stdout;
}

function exists(file) {
  try { fs.lstatSync(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function readOptional(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}

function remove(file) {
  if (!exists(file)) return false;
  fs.rmSync(file, { recursive: true, force: true });
  return true;
}

function systemctl(args, options, capture = false) {
  return run('systemctl', ['--user', ...args], { ...options, ...(capture ? CAPTURE : {}) });
}

function serviceState(unit, options) {
  const load = systemctl(['show', '--property=LoadState', '--value', unit], options, true).trim();
  const active = systemctl(['show', '--property=ActiveState', '--value', unit], options, true).trim();
  return { load, active };
}

function removeServiceUnit(unit, unitDirs, options) {
  const { load, active } = serviceState(unit, options);
  let changed = false;
  if (load !== 'not-found' || active !== 'inactive') {
    if (active !== 'failed') systemctl(['stop', unit], options);
    // Clear any failed state while the unit is still known to systemd; after
    // daemon-reload reset-failed rejects a removed and unloaded unit.
    systemctl(['reset-failed', unit], options);
    changed = true;
  }
  const unitPresent = unitDirs.some(directory =>
    exists(path.join(directory, unit)) || exists(path.join(directory, `${unit}.d`)));
  if (unitPresent) {
    systemctl(['disable', unit], options);
    changed = true;
  }
  for (const directory of unitDirs) {
    if (remove(path.join(directory, unit))) changed = true;
    if (remove(path.join(directory, `${unit}.d`))) changed = true;
    if (!exists(directory)) continue;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith('.wants')) {
        if (remove(path.join(directory, entry.name, unit))) changed = true;
      }
    }
  }
  return changed;
}

function launcherReferencesBase(file, base) {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) {
      const target = path.resolve(path.dirname(file), fs.readlinkSync(file));
      return target === base || target.startsWith(base + path.sep);
    }
    if (!stat.isFile() || stat.size > 4096) return false;
    return fs.readFileSync(file, 'utf8').includes(base);
  } catch {
    return false;
  }
}

function findTailscaleRoute(config, port) {
  if (!config || typeof config !== 'object') return undefined;
  const scopes = [];
  if (config.Web && typeof config.Web === 'object') scopes.push({ state: config, service: undefined });
  if (config.Services && typeof config.Services === 'object') {
    for (const [service, state] of Object.entries(config.Services)) {
      if (state && typeof state === 'object' && state.Web && typeof state.Web === 'object') {
        scopes.push({ state, service });
      }
    }
  }
  const matches = [];
  for (const { state, service } of scopes) {
    if (state.TCP?.[port]?.HTTPS !== true) continue;
    for (const [host, route] of Object.entries(state.Web)) {
      if (typeof host === 'string' && host.endsWith(`:${port}`) &&
          T3_PROXIES.includes(route?.Handlers?.['/']?.Proxy)) {
        matches.push({ host, state, service });
      }
    }
  }
  if (matches.length !== 1) return undefined;
  const [{ host, state, service }] = matches;
  return { mode: state.AllowFunnel?.[host] ? 'funnel' : 'serve', service };
}

function removeTailscaleRoute(options) {
  const result = options.execute('tailscale', ['serve', 'status', '--json'], {
    env: options.env, timeout: 35_000, ...CAPTURE,
  });
  if (result.error?.code === 'ENOENT') return false;
  if (result.error?.code === 'ETIMEDOUT') throw new Error('tailscale serve status --json timed out.');
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`tailscale serve status --json failed with status ${result.status}.`);
  }
  let config;
  try { config = JSON.parse(result.stdout); }
  catch { throw new Error('Could not read JSON from tailscale serve status.'); }
  const route = findTailscaleRoute(config, options.servePort);
  if (!route) return false;
  const args = [route.mode, ...(route.service ? [`--service=${route.service}`] : []),
    '--bg', `--https=${options.servePort}`, '--set-path=/', 'off'];
  try {
    run('tailscale', args, options);
  } catch (error) {
    // A non-operator user is denied by tailscaled ("serve config denied");
    // retry elevated, prompting on the terminal like tailscale:setup.
    if (options.uid === 0) throw error;
    run('sudo', ['--', 'tailscale', ...args], options);
  }
  return true;
}

export function uninstall({ platform = process.platform, env = process.env, execute = spawnSync, log = console.log, uid = process.getuid?.() } = {}) {
  requireTaskPlatform('t3code:uninstall', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const config = path.resolve(env.XDG_CONFIG_HOME || path.join(home, '.config'));
  const dataHome = path.resolve(env.XDG_DATA_HOME || path.join(home, '.local', 'share'));
  const cacheHome = path.resolve(env.XDG_CACHE_HOME || path.join(home, '.cache'));
  const stateHome = path.resolve(env.XDG_STATE_HOME || path.join(home, '.local', 'state'));
  const base = path.resolve(env.T3CODE_HOME || path.join(home, '.t3'));
  const bin = path.resolve(env.T3CODE_INSTALL_BIN_DIR || path.join(home, '.local', 'bin'));
  const root = path.parse(base).root;
  if (base === root || base === path.resolve(home)) {
    throw new Error(`Refusing to remove unsafe T3 home: ${base}`);
  }
  const options = { execute, env, uid };
  const unitDirs = [...new Set([
    path.join(config, 'systemd', 'user'),
    path.join(path.resolve(home, '.config'), 'systemd', 'user'),
  ])];

  // Legacy installs used 443. Never remove a different proxy just because the port matches.
  const serviceEnv = readOptional(path.join(base, 'service.env')) ?? '';
  options.servePort = /^T3CODE_TAILSCALE_SERVE_PORT=(\d{1,5})$/m.exec(serviceEnv)?.[1] ?? '443';
  const launchers = new Set([path.join(bin, 't3')]);
  const recorded = readOptional(path.join(base, 'runtime', 'launchers')) ?? '';
  for (const line of recorded.split(/\r?\n/)) {
    const file = line.trim();
    if (file && path.isAbsolute(file)) launchers.add(file);
  }

  let serviceRemoved = false;
  for (const unit of UNITS) {
    if (removeServiceUnit(unit, unitDirs, options)) serviceRemoved = true;
  }
  if (serviceRemoved) {
    systemctl(['daemon-reload'], options);
    log('T3 Code user service removed.');
  }

  for (const file of launchers) {
    if (file === path.join(bin, 't3') || launcherReferencesBase(file, base)) remove(file);
  }

  for (const directory of [
    base,
    path.join(cacheHome, 't3code'),
    path.join(stateHome, 't3code'),
    path.join(dataHome, 't3code'),
    path.join(dataHome, 't3-deployment'),
    path.join(dataHome, 'mise', 'installs', 'npm-t3'),
    path.join(dataHome, 'mise', 'downloads', 'npm-t3'),
    path.join(stateHome, 'mise', 'incomplete-installs', 'npm-t3'),
  ]) remove(directory);
  if (removeTailscaleRoute(options)) log('T3 Code Tailscale route removed.');
  log('T3 Code uninstalled.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: mise run t3code:uninstall (no arguments)');
    uninstall();
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
