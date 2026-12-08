import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { setup as setupService } from '../services/setup.mjs';

const packages = {
  opencode: { name: '@opencode/cli', version: '2.4.5', bin: 'opencode' },
  openchamber: { name: '@openchamber/web', version: '2.9.0', bin: 'openchamber' },
};

export function setup(app, { platform = process.platform, env = process.env, execute = spawnSync, service = setupService } = {}) {
  requireTaskPlatform(`${app}:setup`, ['linux', 'windows'], platform, env);
  if (!['opencode', 'openchamber'].includes(app)) throw new Error('Usage: opencode/setup.mjs opencode|openchamber');
  const options = { env, shell: platform === 'win32', windowsHide: true };
  const prefixResult = execute('mise', ['exec', '--', 'npm', 'prefix', '-g'], { ...options, encoding: 'utf8' });
  if (prefixResult.error || prefixResult.status !== 0 || !prefixResult.stdout?.trim()) throw new Error('Unable to determine npm global prefix through Mise.');
  const prefix = prefixResult.stdout.trim();
  const modules = path.join(prefix, ...(platform === 'win32' ? [] : ['lib']), 'node_modules');
  const bin = path.join(prefix, ...(platform === 'win32' ? [] : ['bin']));
  const install = spec => {
    const directory = path.join(modules, ...spec.name.split('/'));
    const read = () => {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
        const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[spec.bin];
        return pkg.name === spec.name && pkg.version === spec.version && entry
          && fs.existsSync(path.join(directory, entry))
          && fs.existsSync(path.join(bin, platform === 'win32' ? `${spec.bin}.cmd` : spec.bin));
      } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    };
    if (!read()) {
      const result = execute('mise', ['exec', '--', 'npm', 'install', '-g', `${spec.name}@${spec.version}`], { ...options, stdio: 'inherit' });
      if (result.error || result.status !== 0 || !read()) throw new Error(`Failed to install or verify ${spec.name}@${spec.version}.`);
    } else console.log(`${spec.name}@${spec.version} is already installed.`);
  };
  install(packages.opencode);
  if (app === 'openchamber') {
    install(packages.openchamber);
    const serviceEnv = { ...env };
    const existingPath = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] || '';
    for (const key of Object.keys(serviceEnv)) if (key.toLowerCase() === 'path') delete serviceEnv[key];
    serviceEnv.PATH = `${bin}${platform === 'win32' ? ';' : ':'}${existingPath}`;
    const opencodeBinary = path.join(bin, platform === 'win32' ? 'opencode.cmd' : 'opencode');
    service('openchamber', { platform, env: serviceEnv, execute, opencodeBinary });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { if (process.argv.length !== 3) throw new Error('Usage: opencode/setup.mjs opencode|openchamber'); setup(process.argv[2]); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
