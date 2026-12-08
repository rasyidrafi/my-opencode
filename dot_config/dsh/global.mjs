import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Use npm's configured prefix, which can differ from the Node installation.
export function globalDsh({ platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  const result = execute('mise', ['exec', '--', 'npm', 'prefix', '-g'], {
    env, encoding: 'utf8', shell: platform === 'win32', windowsHide: true,
  });
  if (result.error || result.status !== 0 || !result.stdout?.trim()) throw new Error('Unable to determine npm global prefix through Mise.');
  const prefix = result.stdout.trim();
  const directory = path.join(prefix, ...(platform === 'win32' ? [] : ['lib']), 'node_modules', '@deepseek-ai', 'dsh');
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const entry = path.resolve(directory, typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.dsh || 'lib/bin.js');
    if (pkg.name === '@deepseek-ai/dsh' && fs.existsSync(entry)) return { version: pkg.version, entry };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return null;
}
