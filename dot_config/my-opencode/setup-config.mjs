import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Opt-in app configs still use Chezmoi's merge templates, but only on request.
export const setupConfigEnv = 'MY_OPENCODE_SETUP_CONFIG';

export function applySetupConfig(app, targets, { env = process.env, home = env.HOME || os.homedir(), execute = spawnSync } = {}) {
  const result = execute('chezmoi', ['--destination', home, '--no-tty', 'apply', '--force', ...targets.map(target => path.join(home, target))], {
    cwd: home, env: { ...env, HOME: home, [setupConfigEnv]: app }, encoding: 'utf8', timeout: 60000,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`Could not apply managed ${app} configuration. Check the Chezmoi source and local configuration; output withheld because it may contain credentials.`);
  }
}
