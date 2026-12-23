import { applySetupConfig } from '../my-opencode/setup-config.mjs';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

try {
  requireTaskPlatform('pi:setup', ['linux']);
  ensureNpmPackage({ name: '@earendil-works/pi-coding-agent', bin: 'pi' });
  applySetupConfig('pi', ['.pi']);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
