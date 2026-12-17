import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { ensureGithubReleasePackage } from '../my-opencode/github-release-package.mjs';
import { setup as setupService } from '../services/setup.mjs';

const OPENCHAMBER_RELEASE_REPO = 'rasyidrafi/openchamber-deployment';
const packages = {
  opencode: { name: '@opencode/cli', bin: 'opencode' },
  openchamber: { name: '@openchamber/web', bin: 'openchamber' },
};

export function openchamberReleaseVersion(tag) {
  const match = /^v([0-9]+\.[0-9]+\.[0-9]+)-oc\.([0-9]+)$/.exec(tag);
  return match ? `${match[1]}+oc.${match[2]}` : null;
}

export async function setup(app, { platform = process.platform, env = process.env, execute = spawnSync, fetchImpl = fetch, service = setupService, log = console.log, warn = console.warn } = {}) {
  requireTaskPlatform(`${app}:setup`, ['linux'], platform, env);
  if (!['opencode', 'openchamber'].includes(app)) throw new Error('Usage: opencode/setup.mjs opencode|openchamber');
  const opencode = ensureNpmPackage({ ...packages.opencode, env, execute, log, warn });
  if (app === 'openchamber') {
    await ensureGithubReleasePackage({
      ...packages.openchamber,
      repo: OPENCHAMBER_RELEASE_REPO,
      asset: 'openchamber-web.tgz',
      versionFromTag: openchamberReleaseVersion,
      env, execute, fetchImpl, log, warn,
    });
    const serviceEnv = { ...env };
    const existingPath = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] || '';
    for (const key of Object.keys(serviceEnv)) if (key.toLowerCase() === 'path') delete serviceEnv[key];
    serviceEnv.PATH = `${path.dirname(opencode.binary)}:${existingPath}`;
    service('openchamber', { platform, env: serviceEnv, execute, opencodeBinary: opencode.binary });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) {
    console.error('Usage: opencode/setup.mjs opencode|openchamber');
    process.exitCode = 1;
  } else {
    setup(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
