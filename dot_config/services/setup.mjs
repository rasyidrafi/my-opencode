import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

export function setup(app, { platform = process.platform, env = process.env, execute = spawnSync, codexBinary = 'codex' } = {}) {
  if (app !== 'codex') throw new Error('Usage: services/setup.mjs codex');
  requireTaskPlatform('codex:setup', ['linux'], platform, env);
  // Cross-version daemon restarts can fail during the control socket handshake.
  // Stop by PID first, then install and start the daemon matching this CLI.
  for (const args of [['stop'], ['update', '--from-cli', '-y'], ['start']]) {
    const result = execute(codexBinary, ['app-server', 'daemon', ...args], { stdio: 'inherit', env });
    if (result.error?.code === 'ENOENT') throw new Error('codex is not installed or not on PATH. Run its setup task, then retry.');
    if (result.error || result.status !== 0) throw new Error('codex:setup failed. Check the command output above.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: services/setup.mjs codex');
    setup(process.argv[2]);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
