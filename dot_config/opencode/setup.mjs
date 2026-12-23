import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { applySetupConfig } from '../my-opencode/setup-config.mjs';
import { ensureGithubReleasePackage } from '../my-opencode/github-release-package.mjs';
import { setup as setupService } from '../services/setup.mjs';
import { syncProviders } from './providers.mjs';
import {
  CREDENTIALS_KEY_ENV,
  ENCRYPTED_CREDENTIALS_FILE,
  restoreOpenCodeCredentials,
  stripCredentialsKey,
} from './credentials.mjs';
import {
  ENCRYPTED_VOICE_KEYS_FILE,
  restoreVoiceKeys,
} from '../openchamber/voice-keys.mjs';

// Community OpenChamber releases live in this repository alongside upstream
// v* tags; only v*-c.* tags are selected (see releaseTagPattern below).
const OPENCHAMBER_RELEASE_REPO = 'rasyidrafi/openchamber';
const OPENCHAMBER_COMMUNITY_TAG = /^v([0-9]+\.[0-9]+\.[0-9]+)-c\.([0-9]+)$/;
const packages = {
  opencode: { name: '@opencode/cli', bin: 'opencode' },
  openchamber: { name: '@openchamber/web', bin: 'openchamber' },
};

export function openchamberReleaseVersion(tag) {
  const match = OPENCHAMBER_COMMUNITY_TAG.exec(tag);
  return match ? `${match[1]}+c.${match[2]}` : null;
}

function requireCredentialsKey(env) {
  const key = env?.[CREDENTIALS_KEY_ENV];
  if (typeof key !== 'string' || key.trim().length === 0) {
    throw new Error(`${CREDENTIALS_KEY_ENV} is not set. Run "mise run secrets:setup", then start a new shell or source ~/.config/secrets/generated/env.sh before openchamber:setup.`);
  }
  return key;
}

export async function setup(app, {
  platform = process.platform,
  env = process.env,
  execute = spawnSync,
  fetchImpl = fetch,
  service = setupService,
  log = console.log,
  warn = console.warn,
  credentialsFile = ENCRYPTED_CREDENTIALS_FILE,
  voiceKeysFile = ENCRYPTED_VOICE_KEYS_FILE,
  databaseFile,
  providers = syncProviders,
} = {}) {
  requireTaskPlatform(`${app}:setup`, ['linux'], platform, env);
  if (!['opencode', 'openchamber'].includes(app)) throw new Error('Usage: opencode/setup.mjs opencode|openchamber');
  let runtimeEnv = env;
  let credentialsKey;
  if (app === 'openchamber') {
    credentialsKey = requireCredentialsKey(env);
    runtimeEnv = stripCredentialsKey(env);
  }
  const opencode = ensureNpmPackage({ ...packages.opencode, env: runtimeEnv, execute, log, warn });
  if (app === 'openchamber') {
    await ensureGithubReleasePackage({
      ...packages.openchamber,
      repo: OPENCHAMBER_RELEASE_REPO,
      asset: 'openchamber-web.tgz',
      versionFromTag: openchamberReleaseVersion,
      releaseTagPattern: OPENCHAMBER_COMMUNITY_TAG,
      env: runtimeEnv, execute, fetchImpl, log, warn,
    });
  }
  const targets = ['.config/opencode'];
  if (app === 'openchamber') targets.push('.config/openchamber', '.config/my-opencode/opencode-providers.json');
  applySetupConfig(app, targets, { env: runtimeEnv, execute });
  if (app === 'openchamber') {
    restoreOpenCodeCredentials({
      binary: opencode.binary,
      env: runtimeEnv,
      key: credentialsKey,
      execute,
      log,
      credentialsFile,
      databaseFile,
    });
    restoreVoiceKeys({
      env: runtimeEnv,
      key: credentialsKey,
      log,
      voiceKeysFile,
    });
    providers({ env: runtimeEnv, log });
    const serviceEnv = { ...runtimeEnv };
    const existingPath = Object.entries(runtimeEnv).find(([key]) => key.toLowerCase() === 'path')?.[1] || '';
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
