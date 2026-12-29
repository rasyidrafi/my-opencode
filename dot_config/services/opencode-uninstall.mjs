import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findNpmInstalls } from '../my-opencode/npm-uninstall.mjs';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { unlinkManagedProvider } from '../t3code/managed-providers.mjs';

export function uninstall({ platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('opencode:uninstall', ['linux'], platform, env);
  const script = fileURLToPath(new URL('./app-uninstall.sh', import.meta.url));
  const result = execute('bash', [script, 'opencode'], { env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('OpenCode uninstall failed.');

  // Only unlink the default instance when it points to the CLI we removed.
  const home = env.HOME;
  const { matchesBinary } = findNpmInstalls({ home, env, execute, name: '@opencode/cli', bin: 'opencode' });
  unlinkManagedProvider('opencode', { home, env, matchesBinary });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: opencode:uninstall (no arguments)');
    uninstall();
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
