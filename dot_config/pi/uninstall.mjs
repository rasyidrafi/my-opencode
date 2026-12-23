import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findNpmInstalls, uninstallNpmInstalls } from '../my-opencode/npm-uninstall.mjs';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { unlinkManagedProvider } from '../t3code/managed-providers.mjs';

export function uninstall({ platform = process.platform, env = process.env, execute = spawnSync, log = console.log } = {}) {
  requireTaskPlatform('pi:uninstall', ['linux'], platform, env);
  const home = path.resolve(env.HOME || os.homedir());
  const piHome = path.join(home, '.pi');
  if (fs.lstatSync(piHome, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Refusing to traverse a symlink: ${piHome}`);
  }
  const name = '@earendil-works/pi-coding-agent';
  const { prefixes, matchesBinary } = findNpmInstalls({ home, env, execute, name, bin: 'pi' });
  uninstallNpmInstalls({ prefixes, name, env, execute });
  // Do not follow an agent-directory symlink or delete an arbitrary PI_CODING_AGENT_DIR.
  fs.rmSync(path.join(piHome, 'agent'), { recursive: true, force: true });
  if (unlinkManagedProvider('pi', { home, env, matchesBinary })) log('Removed the linked Pi provider from T3 Code.');
  log('Pi uninstalled; default agent settings, credentials, and sessions removed.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: mise run pi:uninstall (no arguments)');
    uninstall();
  } catch (error) { console.error(`pi:uninstall failed: ${error.message}`); process.exitCode = 1; }
}
