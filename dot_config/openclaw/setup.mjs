import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const unit = 'openclaw-gateway.service';
const overrideName = 'my-opencode-environment.conf';

function run(args, env, execute, capture = false) {
  const result = execute('systemctl', args, { env, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
  if (result.error || result.status !== 0) throw new Error(`systemctl ${args.join(' ')} failed.`);
  return result.stdout?.trim() || '';
}

function starts(content) {
  let service = false;
  const commands = [];
  for (const line of content.split(/\r?\n/)) {
    const section = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (section) { service = section[1] === 'Service'; continue; }
    const match = service && line.match(/^\s*ExecStart\s*=\s*(.*?)\s*$/);
    if (match) commands.push(match[1]);
  }
  return commands;
}

function quote(value) {
  if (/[\r\n]/.test(value)) throw new Error('Newlines in the wrapper path are unsupported.');
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', '$$') + '"';
}

export function setup({ platform = process.platform, env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('openclaw:setup', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const wrapper = path.join(configHome, 'openclaw', 'service.sh');
  fs.accessSync(wrapper, fs.constants.R_OK);
  const fragment = run(['--user', 'show', unit, '--property=FragmentPath', '--value'], env, execute, true);
  if (!fragment || !path.isAbsolute(fragment)) throw new Error('Existing OpenClaw gateway user service not found.');
  const commands = starts(fs.readFileSync(fragment, 'utf8'));
  if (commands.length !== 1 || !commands[0] || /\\$/.test(commands[0]) || /^[-+!:@|]/.test(commands[0])) {
    throw new Error('Unsupported OpenClaw service ExecStart; configure the environment manually.');
  }
  const dropins = run(['--user', 'show', unit, '--property=DropInPaths', '--value'], env, execute, true);
  // systemd prints paths as a space-separated list; refuse ambiguous paths.
  for (const file of dropins ? dropins.split(/\s+/) : []) {
    if (path.basename(file) === overrideName) continue;
    if (starts(fs.readFileSync(file, 'utf8')).length) throw new Error(`Another drop-in changes ExecStart: ${file}`);
  }
  const directory = path.join(configHome, 'systemd', 'user', `${unit}.d`);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(directory, '.setup-'));
  try {
    const file = path.join(temporary, overrideName);
    fs.writeFileSync(file, `[Service]\nExecStart=\nExecStart=/bin/sh ${quote(wrapper)} ${commands[0]}\n`);
    fs.renameSync(file, path.join(directory, overrideName));
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
  run(['--user', 'daemon-reload'], env, execute);
  run(['--user', 'restart', unit], env, execute);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { setup(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
