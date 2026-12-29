import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

export function setup({ platform = process.platform, env = process.env, execute, log, warn } = {}) {
  requireTaskPlatform('opencode:setup', ['linux'], platform, env);
  // Older shells may still export the retired credentials key.
  const runtimeEnv = { ...env };
  delete runtimeEnv.OPENCODE_CREDENTIALS_KEY;
  return ensureNpmPackage({ name: '@opencode/cli', bin: 'opencode', env: runtimeEnv, execute, log, warn });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: opencode:setup (no arguments)');
    setup();
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
