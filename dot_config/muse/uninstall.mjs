import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { unlinkManagedProvider } from '../t3code/managed-providers.mjs';

export function uninstall({ env = process.env, platform = process.platform, log = console.log } = {}) {
  requireTaskPlatform('muse:uninstall', ['linux'], platform, env);
  const home = path.resolve(env.HOME || os.homedir());
  const bin = path.join(home, '.local', 'bin');
  const names = fs.existsSync(bin) ? fs.readdirSync(bin) : [];
  for (const name of names) {
    if (name === 'muse' || name === 'muse-bin' || name.startsWith('muse-bin-') ||
        name === '.muse-version' || name === '.muse-release-info.json' ||
        name.startsWith('.muse-update') || name.startsWith('.muse-launcher.')) {
      fs.rmSync(path.join(bin, name), { recursive: true, force: true });
    }
  }
  for (const dir of [
    path.join(home, '.muse'),
    path.join(home, '.config', 'muse'),
    path.join(home, '.local', 'share', 'muse'),
    path.join(home, '.local', 'state', 'muse'),
    path.join(home, '.cache', 'muse'),
    ...['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']
      .filter(key => env[key] && path.isAbsolute(env[key]))
      .map(key => path.join(env[key], 'muse')),
  ]) {
    // Keep the deployed Mise tasks and the helper imported by provider switches.
    if (dir === path.join(home, '.config/muse') && fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      for (const name of fs.readdirSync(dir)) {
        if (!['setup.mjs', 'uninstall.mjs', 'settings.mjs'].includes(name)) {
          fs.rmSync(path.join(dir, name), { recursive: true, force: true });
        }
      }
    } else fs.rmSync(dir, { recursive: true, force: true });
  }
  if (unlinkManagedProvider('muse', { home, env, matchesBinary: binary => binary === path.join(bin, 'muse') })) {
    log('Removed the linked Muse provider from T3 Code.');
  }
  log('Muse Code and its local data have been removed.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) { console.error('Usage: muse:uninstall (no arguments)'); process.exitCode = 1; }
  else try { uninstall(); } catch (error) { console.error(`muse:uninstall failed: ${error.message}`); process.exitCode = 1; }
}
