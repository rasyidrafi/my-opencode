import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { setup as setupService } from '../services/setup.mjs';

export function setup({ platform = process.platform, env = process.env, execute = spawnSync, service = setupService } = {}) {
  requireTaskPlatform('codex:setup', ['linux'], platform, env);
  const options = { env, encoding: 'utf8' };
  const prefixResult = execute('mise', ['exec', '--', 'npm', 'prefix', '-g'], options);
  if (prefixResult.error || prefixResult.status !== 0 || !prefixResult.stdout?.trim()) throw new Error('Unable to determine npm global prefix through Mise.');
  const prefix = prefixResult.stdout.trim();
  const directory = path.join(prefix, 'lib', 'node_modules', '@openai', 'codex');
  const binary = path.join(prefix, 'bin', 'codex');
  const installed = () => {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
      const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.codex;
      return pkg.name === '@openai/codex' && !!pkg.version && !!entry && fs.existsSync(path.join(directory, entry)) && fs.existsSync(binary);
    } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  };
  if (!installed()) {
    const result = execute('mise', ['exec', '--', 'npm', 'install', '-g', '@openai/codex@latest'], { env, stdio: 'inherit' });
    if (result.error || result.status !== 0 || !installed()) throw new Error('Failed to install or verify @openai/codex@latest.');
  }
  service('codex', { platform, env, execute, codexBinary: binary });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { if (process.argv.length !== 2) throw new Error('Usage: codex:setup (no arguments)'); setup(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
