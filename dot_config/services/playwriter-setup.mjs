import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';

export function setup({ platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('playwriter:setup', ['linux'], platform, env);
  const { binary } = ensureNpmPackage({ name: 'playwriter', bin: 'playwriter', env, execute });
  const result = execute(binary, ['serve', 'restart'], { env, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error('playwriter:setup failed. Check the command output above.');
  }
  console.log('Playwriter relay is running in the background.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: playwriter:setup (no arguments)');
    setup();
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
