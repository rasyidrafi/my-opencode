import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

export function uninstall({ env = process.env, platform = process.platform, log = console.log } = {}) {
  requireTaskPlatform('agy:uninstall', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  fs.rmSync(path.join(home, '.local', 'bin', 'agy'), { force: true });
  for (const name of ['antigravity-cli', 'antigravity', 'jetski', 'config']) {
    fs.rmSync(path.join(home, '.gemini', name), { recursive: true, force: true });
  }
  log('Antigravity CLI and its local configuration and data directories have been removed.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) { console.error('Usage: agy:uninstall (no arguments)'); process.exitCode = 1; }
  else try { uninstall(); } catch (error) { console.error(`agy:uninstall failed: ${error.message}`); process.exitCode = 1; }
}
