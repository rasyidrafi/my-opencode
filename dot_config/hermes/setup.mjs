import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { assertSafe, read } from '../shell/integration.mjs';

const unit = 'hermes-gateway.service';

function systemdArgument(value) {
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    .replaceAll('%', '%%').replaceAll('$', '$$') + '"';
}

export function setup({ platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('hermes:setup', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const serviceEnv = { ...env, HOME: home, PATH: [path.join(home, '.local/bin'), env.PATH].filter(Boolean).join(':') };
  const run = (command, args, options = {}) => {
    const result = execute(command, args, { stdio: 'inherit', env: serviceEnv, ...options });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}.`);
    return result.stdout?.trim();
  };

  const hermes = execute('/bin/sh', ['-c', 'command -v hermes'], { env: serviceEnv, encoding: 'utf8' }).stdout?.trim();
  if (!hermes || !path.isAbsolute(hermes)) throw new Error('Install Hermes Agent before running hermes:setup.');
  const wrapper = path.join(configHome, 'hermes', 'service.sh');
  fs.accessSync(wrapper, fs.constants.R_OK);

  const systemctl = (args, options) => run('systemctl', ['--user', ...args], options);
  const loadState = () => systemctl(['show', unit, '--property=LoadState', '--value'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  });
  let state = loadState();
  if (state === 'not-found') {
    run(hermes, ['gateway', 'install']);
    state = loadState();
  }
  if (state !== 'loaded') throw new Error(`Could not load the official Hermes user unit ${unit}.`);

  const directory = path.join(configHome, 'systemd/user', `${unit}.d`);
  const override = path.join(directory, 'secrets-loader.conf');
  const content = [
    '[Service]',
    'ExecStart=',
    `ExecStart=/bin/sh ${systemdArgument(wrapper)} ${systemdArgument(hermes)}`,
    '',
  ].join('\n');
  assertSafe(configHome, override);
  if (read(override) !== content) {
    fs.mkdirSync(directory, { recursive: true });
    const staging = fs.mkdtempSync(path.join(directory, '.setup-'));
    try {
      const file = path.join(staging, 'secrets-loader.conf');
      fs.writeFileSync(file, content, { mode: 0o600 });
      fs.renameSync(file, override);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  systemctl(['daemon-reload']);
  systemctl(['restart', unit]);
  systemctl(['is-active', '--quiet', unit]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    setup();
    console.log('Hermes gateway is active.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
