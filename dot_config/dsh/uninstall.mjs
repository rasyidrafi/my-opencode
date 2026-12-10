import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { globalDsh } from './global.mjs';
import { removeT3CodeIntegration } from './setup.mjs';

export function uninstall({ platform = process.platform, home = os.homedir(), env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('dsh:uninstall', ['linux', 'windows'], platform, env);
  if (globalDsh({ platform, env, execute })) {
    const result = execute('mise', ['exec', '--', 'npm', 'uninstall', '-g', '@deepseek-ai/dsh'], {
      env, stdio: 'inherit', shell: platform === 'win32', windowsHide: true,
    });
    if (result.error || result.status !== 0) throw new Error('Failed to remove DeepSeek harness globally with npm.');
    if (globalDsh({ platform, env, execute })) throw new Error('DeepSeek harness npm package is still installed after removal.');
    const reshim = execute('mise', ['reshim'], {
      env, stdio: 'inherit', shell: platform === 'win32', windowsHide: true,
    });
    if (reshim.error || reshim.status !== 0) {
      console.error('Warning: mise reshim failed; a stale dsh shim may remain. Run mise reshim manually.');
    }
    console.log('DeepSeek harness npm package removed.');
  } else {
    console.log('DeepSeek harness npm package is not installed; skipping package removal.');
  }
  // Completely remove DSH state: every profile (including acp and its bridge
  // plugin), sessions, storages, and credentials under ~/.dsh. The launcher
  // and this task under ~/.config/dsh are Chezmoi-managed and stay installed
  // so dsh:setup can reinstall the harness later.
  const dshHome = path.join(home, '.dsh');
  const stateExisted = fs.existsSync(dshHome);
  fs.rmSync(dshHome, { recursive: true, force: true });
  if (stateExisted) console.log('DeepSeek harness state (~/.dsh) removed.');
  if (removeT3CodeIntegration({ platform, home, env, execute })) {
    console.log('DeepSeek (DSH) removed from T3 Code.');
  }
  console.log('DeepSeek harness uninstall complete.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: mise run dsh:uninstall (no arguments)');
    uninstall();
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
