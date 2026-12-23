import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { findNpmInstalls, uninstallNpmInstalls } from '../my-opencode/npm-uninstall.mjs';
import { unlinkManagedProvider } from '../t3code/managed-providers.mjs';

function run(command, args, env, execute, options = {}) {
  const result = execute(command, args, { env, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}.`);
  return result;
}

export function uninstall({ platform = process.platform, env = process.env, execute = spawnSync, log = console.log } = {}) {
  requireTaskPlatform('codex:uninstall', ['linux'], platform, env);
  const home = path.resolve(env.HOME || os.homedir());
  const defaultHome = path.join(home, '.codex');
  const codexHome = path.resolve(env.CODEX_HOME || defaultHome);
  // A typo in CODEX_HOME must never delete an entire home directory or its parent.
  if (codexHome === path.parse(codexHome).root || codexHome === home || home.startsWith(codexHome + path.sep)) {
    throw new Error(`Refusing to remove unsafe CODEX_HOME: ${codexHome}`);
  }

  const dataHome = path.resolve(env.XDG_DATA_HOME || path.join(home, '.local/share'));
  const name = '@openai/codex';
  const { prefixes, matchesBinary } = findNpmInstalls({ home, env, execute, name, bin: 'codex' });
  const binaries = prefixes.map(prefix => path.join(prefix, 'bin/codex')).filter(file => fs.existsSync(file));
  // The daemon also retains its own CLI even if the npm package was removed.
  for (const base of new Set([codexHome, defaultHome])) {
    const releases = path.join(base, 'packages/app-server-daemon/releases');
    if (fs.existsSync(releases)) {
      for (const name of fs.readdirSync(releases)) {
        const binary = path.join(releases, name, 'bin/codex');
        if (fs.existsSync(binary)) binaries.push(binary);
      }
    }
    if (fs.existsSync(path.join(base, 'app-server-daemon/daemon.pid'))) {
      if (!binaries.length) throw new Error(`Cannot stop Codex daemon for ${base}: no Codex executable found.`);
      run(binaries[0], ['app-server', 'daemon', 'stop'], { ...env, CODEX_HOME: base }, execute);
    }
  }

  uninstallNpmInstalls({ prefixes, name, env, execute });
  for (const directory of new Set([
    codexHome, defaultHome,
    path.join(path.resolve(env.XDG_CONFIG_HOME || path.join(home, '.config')), 'codex'),
    path.join(dataHome, 'codex'),
    path.join(path.resolve(env.XDG_CACHE_HOME || path.join(home, '.cache')), 'codex'),
    path.join(path.resolve(env.XDG_STATE_HOME || path.join(home, '.local/state')), 'codex'),
  ])) fs.rmSync(directory, { recursive: true, force: true });
  if (unlinkManagedProvider('codex', { home, env, matchesBinary })) log('Disabled the linked Codex provider in T3 Code.');
  log('Codex uninstalled; local configuration, credentials, sessions, threads and app data removed.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: mise run codex:uninstall (no arguments)');
    uninstall();
  } catch (error) { console.error(`codex:uninstall failed: ${error.message}`); process.exitCode = 1; }
}
