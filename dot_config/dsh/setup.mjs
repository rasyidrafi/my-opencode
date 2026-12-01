import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const PLUGIN = '@openma/deepseek-harness-acp@latest';

export function setup({ platform = process.platform, home = os.homedir(), env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('dsh:setup', ['linux', 'windows'], platform, env);
  const data = env.MISE_DATA_DIR || (platform === 'win32'
    ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'mise')
    : path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'mise'));
  const shimNames = platform === 'win32' ? ['dsh.exe', 'dsh.cmd', 'dsh'] : ['dsh'];
  const shim = shimNames.map(name => path.join(data, 'shims', name))
    .find(target => fs.existsSync(target) && fs.statSync(target).isFile());
  if (!shim) throw new Error('DSH Mise shim missing. Run mise install and mise reshim first.');

  const result = execute(shim, ['plugin', '--profile', 'acp', 'add', PLUGIN], { stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0) {
    throw new Error('dsh:setup failed. Check the command output above.');
  }
  console.log('DeepSeek harness ACP bridge plugin installed into the acp profile.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: dsh:setup (no arguments)');
    setup();
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
