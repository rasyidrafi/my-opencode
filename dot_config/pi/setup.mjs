import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applySetupConfig } from '../my-opencode/setup-config.mjs';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

export function setup({ platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('pi:setup', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const { binary } = ensureNpmPackage({ name: '@earendil-works/pi-coding-agent', bin: 'pi', env, execute });
  // Chezmoi manages the default profile, not the caller's alternate profile.
  const profile = { ...env, PI_CODING_AGENT_DIR: path.join(home, '.pi/agent') };
  for (const source of ['npm:@xl0/pi-lovely-codex@0.2.5', 'npm:pi-cached-compaction@0.2.0']) {
    const result = execute('mise', ['exec', '--', binary, 'install', source], {
      cwd: home, env: profile, stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Failed to install Pi package ${source}.`);
  }
  applySetupConfig('pi', ['.pi'], { home, env, execute });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { setup(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
