import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { globalDsh } from './global.mjs';

const PLUGIN = '@openma/deepseek-harness-acp@latest';
const DSH_VERSION = '0.2.2-rc.5';
const T3_PROVIDER_ID = 'acpRegistry_dsh';

async function confirmIntegration() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log('To add DeepSeek to T3 Code, run mise run dsh:setup -- --yes.');
    return false;
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await prompt.question('Add DeepSeek (DSH) to T3 Code for all projects? [y/N] ')).trim());
  } finally {
    prompt.close();
  }
}

function readSettings(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  const settings = JSON.parse(raw);
  const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!isObject(settings) || ('providerInstances' in settings && !isObject(settings.providerInstances))) {
    throw new Error(`Invalid T3 Code settings: ${file}`);
  }
  return settings;
}

function hasDshProvider(settings, launcher) {
  const providers = settings.providerInstances ?? {};
  return Object.hasOwn(providers, T3_PROVIDER_ID) || Object.values(providers).some(provider =>
    provider?.driver === 'acpRegistry' && provider.config?.source === 'local'
    && Array.isArray(provider.config.commandArgs)
    && provider.config.commandArgs.includes(launcher));
}

export async function integrateT3Code({
  platform = process.platform, home = os.homedir(), env = process.env,
  execute = spawnSync, yes = false, confirm = confirmIntegration,
} = {}) {
  if (platform !== 'linux') return;

  let base = path.resolve(env.T3CODE_HOME?.trim() || path.join(home, '.t3'));
  const installedCli = path.join(env.T3CODE_INSTALL_BIN_DIR || path.join(home, '.local', 'bin'), 't3');
  const status = execute(fs.existsSync(installedCli) ? installedCli : 't3', ['status', '--json'], {
    env: { ...env, T3CODE_HOME: base }, cwd: home, encoding: 'utf8', timeout: 5000,
  });
  let service;
  if (status.status === 0) {
    try { service = JSON.parse(status.stdout).service; } catch { /* Fall back to existing settings. */ }
  }
  if (service?.otherBaseDir) base = service.otherBaseDir;
  const settingsPath = path.join(base, 'userdata', 'settings.json');
  if (!service && !fs.existsSync(settingsPath)) return;

  const launcher = path.resolve(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'dsh', 'acp.mjs');
  if (hasDshProvider(readSettings(settingsPath), launcher)) return;
  if (!yes && !await confirm()) return;
  fs.accessSync(launcher, fs.constants.R_OK);

  // Resolve an existing settings symlink so an atomic replacement preserves it.
  const target = fs.existsSync(settingsPath) ? fs.realpathSync(settingsPath) : settingsPath;
  const directory = path.dirname(target);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = fs.mkdtempSync(path.join(directory, '.dsh-setup-'));
  try {
    const settings = readSettings(target);
    if (hasDshProvider(settings, launcher)) return;
    settings.providerInstances ??= {};
    settings.providerInstances[T3_PROVIDER_ID] = {
      driver: 'acpRegistry', enabled: true, displayName: 'DeepSeek',
      config: { source: 'local', commandPath: 'node', commandArgs: [launcher] },
    };
    const file = path.join(temporary, 'settings.json');
    fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(file, target);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  console.log('DeepSeek (DSH) added to T3 Code for all projects.');
}

export function setup({ platform = process.platform, home = os.homedir(), env = process.env, execute = spawnSync } = {}) {
  requireTaskPlatform('dsh:setup', ['linux', 'windows'], platform, env);
  let installed = globalDsh({ platform, env, execute });
  if (installed?.version !== DSH_VERSION) {
    const result = execute('mise', ['exec', '--', 'npm', 'install', '-g', `@deepseek-ai/dsh@${DSH_VERSION}`], {
      env, stdio: 'inherit', shell: platform === 'win32', windowsHide: true,
    });
    if (result.error || result.status !== 0) throw new Error('Failed to install DeepSeek harness globally with npm.');
    installed = globalDsh({ platform, env, execute });
    if (installed?.version !== DSH_VERSION) throw new Error('DeepSeek harness installation could not be verified.');
  }
  const profile = path.join(home, '.dsh', 'profiles', 'acp');
  let configured = false;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(profile, 'package.json'), 'utf8'));
    configured = !!pkg.dependencies?.['@openma/deepseek-harness-acp']
      && pkg.dsh?.profile?.bundles?.includes('@openma/deepseek-harness-acp')
      && fs.existsSync(path.join(profile, 'node_modules', '@openma', 'deepseek-harness-acp', 'package.json'));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (configured) return console.log('DeepSeek harness and ACP bridge are already installed.');
  const result = execute(process.execPath, [installed.entry, 'plugin', '--profile', 'acp', 'add', PLUGIN], { env, stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0) {
    throw new Error('dsh:setup failed. Check the command output above.');
  }
  console.log('DeepSeek harness ACP bridge plugin installed into the acp profile.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== '--yes')) {
      throw new Error('Usage: mise run dsh:setup -- [--yes]');
    }
    setup();
    await integrateT3Code({ yes: args[0] === '--yes' });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
