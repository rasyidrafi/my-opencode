import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

export function uninstall({ env = process.env, platform = process.platform, execute = spawnSync, log = console.log } = {}) {
  requireTaskPlatform('code-server:uninstall', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const prefix = path.join(home, '.local');
  const unit = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'systemd', 'user', 'code-server.service');
  const run = (args) => {
    const result = execute('systemctl', args, { stdio: 'inherit', env });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`systemctl ${args.join(' ')} failed with status ${result.status}.`);
  };

  if (fs.existsSync(unit)) {
    if (!fs.readFileSync(unit, 'utf8').startsWith('# Managed by mise run code-server:setup\n')) {
      throw new Error(`Refusing to remove unmanaged service: ${unit}`);
    }
    run(['--user', 'disable', '--now', 'code-server.service']);
    fs.unlinkSync(unit);
    run(['--user', 'daemon-reload']);
  }

  const bin = path.join(prefix, 'bin', 'code-server');
  const lib = path.join(prefix, 'lib');
  if (fs.existsSync(bin) || fs.lstatSync(bin, { throwIfNoEntry: false })) {
    const stat = fs.lstatSync(bin);
    const target = stat.isSymbolicLink() ? path.resolve(path.dirname(bin), fs.readlinkSync(bin)) : '';
    if (!/^code-server-\d[^/]*$/.test(path.basename(path.dirname(path.dirname(target)))) ||
        path.dirname(path.dirname(path.dirname(target))) !== lib || path.basename(path.dirname(target)) !== 'bin' || path.basename(target) !== 'code-server') {
      throw new Error(`Refusing to remove unmanaged binary: ${bin}`);
    }
    fs.unlinkSync(bin);
  }
  if (fs.existsSync(lib)) {
    for (const name of fs.readdirSync(lib)) {
      if (/^code-server-\d[\w.+-]*$/.test(name)) fs.rmSync(path.join(lib, name), { recursive: true, force: true });
    }
  }
  const dataRoots = [
    [env.XDG_CONFIG_HOME, path.join(home, '.config')],
    [env.XDG_DATA_HOME, path.join(home, '.local', 'share')],
    [env.XDG_CACHE_HOME, path.join(home, '.cache')],
  ];
  for (const roots of dataRoots) {
    for (const root of new Set(roots.filter(value => value && path.isAbsolute(value)))) {
      fs.rmSync(path.join(root, 'code-server'), { recursive: true, force: true });
    }
  }
  log('Managed code-server service and standalone releases, configuration, and user data removed.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: code-server:uninstall (no arguments)');
    uninstall();
  } catch (error) {
    console.error(`code-server:uninstall failed: ${error.message}`);
    process.exitCode = 1;
  }
}
