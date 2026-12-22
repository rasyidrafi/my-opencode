import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

try {
  requireTaskPlatform('pi:setup', ['linux']);
  ensureNpmPackage({ name: '@earendil-works/pi-coding-agent', bin: 'pi' });
  execFileSync('chezmoi', ['apply', join(homedir(), '.pi/agent/settings.json')], { stdio: 'inherit' });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
