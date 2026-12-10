import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { setup as setupService } from '../services/setup.mjs';

const packages = {
  opencode: { name: '@opencode/cli', bin: 'opencode' },
  openchamber: { name: '@openchamber/web', bin: 'openchamber' },
};

export function setup(app, { platform = process.platform, env = process.env, execute = spawnSync, service = setupService, log = console.log, warn = console.warn } = {}) {
  requireTaskPlatform(`${app}:setup`, ['linux'], platform, env);
  if (!['opencode', 'openchamber'].includes(app)) throw new Error('Usage: opencode/setup.mjs opencode|openchamber');
  const ensure = spec => ensureNpmPackage({ name: spec.name, bin: spec.bin, env, execute, log, warn });
  const opencode = ensure(packages.opencode);
  if (app === 'openchamber') {
    ensure(packages.openchamber);
    const serviceEnv = { ...env };
    const existingPath = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] || '';
    for (const key of Object.keys(serviceEnv)) if (key.toLowerCase() === 'path') delete serviceEnv[key];
    serviceEnv.PATH = `${path.dirname(opencode.binary)}:${existingPath}`;
    service('openchamber', { platform, env: serviceEnv, execute, opencodeBinary: opencode.binary });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { if (process.argv.length !== 3) throw new Error('Usage: opencode/setup.mjs opencode|openchamber'); setup(process.argv[2]); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
