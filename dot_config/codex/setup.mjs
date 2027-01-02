import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { setup as setupService } from '../services/setup.mjs';
import { applySetupConfig } from '../my-opencode/setup-config.mjs';

export function setup({ platform = process.platform, env = process.env, execute = spawnSync, service = setupService, log = console.log, warn = console.warn } = {}) {
  requireTaskPlatform('codex:setup', ['linux'], platform, env);
  const { binary } = ensureNpmPackage({ name: '@openai/codex', bin: 'codex', env, execute, log, warn });
  applySetupConfig('codex', ['.codex'], { env, execute });
  service('codex', { platform, env, execute, codexBinary: binary });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { if (process.argv.length !== 2) throw new Error('Usage: codex:setup (no arguments)'); setup(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
