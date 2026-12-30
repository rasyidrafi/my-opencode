import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { setup as setupService } from '../services/setup.mjs';
import { assertSafe } from '../shell/integration.mjs';
import { applySetupConfig } from '../my-opencode/setup-config.mjs';

function refreshCatalog(binary, env, execute) {
  // --bundled skips normal configuration and discovery, even on first install.
  const result = execute(binary, ['debug', 'models', '--bundled'], {
    env, encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error('Could not read the official Codex bundled model catalog.');
  const { models } = JSON.parse(result.stdout);
  const luna = models.find(model => model.slug === 'gpt-6-luna');
  if (!luna?.supported_reasoning_levels?.some(level => level.effort === 'max')) {
    throw new Error('The installed Codex CLI does not include gpt-6-luna with max reasoning.');
  }

  const astra = models.find(model => model.slug === 'gpt-6.3-astra');
  if (!astra?.supported_reasoning_levels?.some(level => level.effort === 'persistent')) {
    throw new Error('The installed Codex CLI does not include gpt-6.3-astra with persistent reasoning.');
  }

  const home = env.HOME || os.homedir();
  const directory = path.join(home, '.codex');
  const file = path.join(directory, 'rawroute-models.json');
  assertSafe(home, file);
  const contents = JSON.stringify({ models: [astra, luna] }, null, 2) + '\n';
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === contents) return;
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temp = fs.mkdtempSync(path.join(directory, '.catalog-'));
  try {
    const next = path.join(temp, 'models.json');
    fs.writeFileSync(next, contents, { mode: 0o600 });
    fs.renameSync(next, file);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export function setup({ platform = process.platform, env = process.env, execute = spawnSync, service = setupService, log = console.log, warn = console.warn } = {}) {
  requireTaskPlatform('codex:setup', ['linux'], platform, env);
  const { binary } = ensureNpmPackage({ name: '@openai/codex', bin: 'codex', env, execute, log, warn });
  refreshCatalog(binary, env, execute);
  applySetupConfig('codex', ['.codex'], { env, execute });
  service('codex', { platform, env, execute, codexBinary: binary });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { if (process.argv.length !== 2) throw new Error('Usage: codex:setup (no arguments)'); setup(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
