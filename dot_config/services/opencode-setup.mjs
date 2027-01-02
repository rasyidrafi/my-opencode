import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { applySetupConfig } from '../my-opencode/setup-config.mjs';

export function setup({ platform = process.platform, env = process.env, execute, log, warn } = {}) {
  requireTaskPlatform('opencode:setup', ['linux'], platform, env);
  // Older shells may still export the retired credentials key.
  const runtimeEnv = { ...env };
  delete runtimeEnv.OPENCODE_CREDENTIALS_KEY;
  const installed = ensureNpmPackage({ name: '@opencode/cli', bin: 'opencode', env: runtimeEnv, execute, log, warn });
  const home = runtimeEnv.HOME || homedir();
  const target = '.config/opencode/opencode.json';
  mkdirSync(path.dirname(path.join(home, target)), { recursive: true });
  applySetupConfig('opencode', [target, '.config/opencode/zen-models/index.js'], { home, env: runtimeEnv, execute });
  return installed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: opencode:setup (no arguments)');
    setup();
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
