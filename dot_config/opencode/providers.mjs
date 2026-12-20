import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function mergeManaged(local, managed) {
  if (!object(managed)) return managed;
  const result = object(local) ? { ...local } : {};
  for (const [key, value] of Object.entries(managed)) result[key] = mergeManaged(result[key], value);
  return result;
}

export function syncProviders({ env = process.env, log = console.log } = {}) {
  const home = env.HOME;
  if (!home && !env.XDG_CONFIG_HOME) throw new Error('HOME or XDG_CONFIG_HOME is required to sync OpenCode providers');
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const source = path.join(configHome, 'my-opencode', 'opencode-providers.json');
  const target = path.join(configHome, 'opencode', 'opencode.json');
  let managed;
  try { managed = JSON.parse(fs.readFileSync(source, 'utf8')); }
  catch (error) { throw new Error(`Cannot read managed OpenCode providers from ${source}: ${error.message}. Run chezmoi apply first.`); }
  if (!object(managed)) throw new Error(`Invalid managed OpenCode providers in ${source}`);
  let config = {};
  try { config = JSON.parse(fs.readFileSync(target, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error(`Cannot read OpenCode config ${target}: ${error.message}`); }
  if (!object(config) || (config.providers !== undefined && !object(config.providers))) throw new Error(`Invalid OpenCode providers in ${target}`);
  /* A removed managed provider must not be resurrected from local config. */
  const retired = ['opendesign'];
  const providers = mergeManaged(config.providers, managed);
  for (const id of retired) delete providers[id];
  if (isDeepStrictEqual(config.providers, providers)) {
    log('OpenCode providers are up to date.');
    return false;
  }
  config.providers = providers;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600;
    fs.writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode, flag: 'wx' });
    fs.renameSync(temp, target);
  } finally { fs.rmSync(temp, { force: true }); }
  log('Updated managed OpenCode providers.');
  return true;
}
