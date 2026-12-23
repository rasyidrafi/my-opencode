import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import { ensureNpmPackage } from '../my-opencode/npm-package.mjs';
import { applySetupConfig } from '../my-opencode/setup-config.mjs';

const PLUGIN = '@openma/deepseek-harness-acp@latest';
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

function t3SettingsLocation({ home = os.homedir(), env = process.env, execute = spawnSync } = {}) {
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
  return { service, settingsPath: path.join(base, 'userdata', 'settings.json') };
}

function writeSettingsAtomic(settingsPath, settings) {
  // Resolve an existing settings symlink so an atomic replacement preserves it.
  const target = fs.existsSync(settingsPath) ? fs.realpathSync(settingsPath) : settingsPath;
  const directory = path.dirname(target);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = fs.mkdtempSync(path.join(directory, '.dsh-setup-'));
  try {
    const file = path.join(temporary, 'settings.json');
    fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(file, target);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

export async function integrateT3Code({
  platform = process.platform, home = os.homedir(), env = process.env,
  execute = spawnSync, yes = false, confirm = confirmIntegration,
} = {}) {
  if (platform !== 'linux') return;

  const { service, settingsPath } = t3SettingsLocation({ home, env, execute });
  if (!service && !fs.existsSync(settingsPath)) return;

  const launcher = path.resolve(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'dsh', 'acp.mjs');
  if (hasDshProvider(readSettings(settingsPath), launcher)) return;
  if (!yes && !await confirm()) return;
  fs.accessSync(launcher, fs.constants.R_OK);

  const settings = readSettings(settingsPath);
  if (hasDshProvider(settings, launcher)) return;
  settings.providerInstances ??= {};
  settings.providerInstances[T3_PROVIDER_ID] = {
    driver: 'acpRegistry', enabled: true, displayName: 'DeepSeek',
    config: { source: 'local', commandPath: 'node', commandArgs: [launcher] },
  };
  writeSettingsAtomic(settingsPath, settings);
  console.log('DeepSeek (DSH) added to T3 Code for all projects.');
}

export function removeT3CodeIntegration({
  platform = process.platform, home = os.homedir(), env = process.env, execute = spawnSync,
} = {}) {
  if (platform !== 'linux') return false;

  const { settingsPath } = t3SettingsLocation({ home, env, execute });
  if (!fs.existsSync(settingsPath)) return false;
  const launcher = path.resolve(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'dsh', 'acp.mjs');
  const settings = readSettings(settingsPath);
  const providers = settings.providerInstances ?? {};
  let removed = false;
  for (const [id, provider] of Object.entries(providers)) {
    if (id === T3_PROVIDER_ID || (provider?.driver === 'acpRegistry' && provider.config?.source === 'local'
      && Array.isArray(provider.config.commandArgs) && provider.config.commandArgs.includes(launcher))) {
      delete providers[id];
      removed = true;
    }
  }
  if (!removed) return false;
  writeSettingsAtomic(settingsPath, settings);
  return true;
}

export function setup({ platform = process.platform, home = os.homedir(), env = process.env, execute = spawnSync, log = console.log, warn = console.warn } = {}) {
  requireTaskPlatform('dsh:setup', ['linux'], platform, env);
  const installed = ensureNpmPackage({ name: '@deepseek-ai/dsh', bin: 'dsh', env, execute, log, warn });
  if (!installed?.version) throw new Error('DeepSeek harness installation could not be verified.');
  const profile = path.join(home, '.dsh', 'profiles', 'acp');
  const applyConfig = () => applySetupConfig('dsh', ['.dsh/profiles/acp/cordis.patch.yml'], { home, env, execute });
  let configured = false;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(profile, 'package.json'), 'utf8'));
    configured = !!pkg.dependencies?.['@openma/deepseek-harness-acp']
      && pkg.dsh?.profile?.bundles?.includes('@openma/deepseek-harness-acp')
      && fs.existsSync(path.join(profile, 'node_modules', '@openma', 'deepseek-harness-acp', 'package.json'));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (configured) {
    const current = JSON.parse(fs.readFileSync(path.join(profile, 'node_modules', '@openma', 'deepseek-harness-acp', 'package.json'), 'utf8')).version;
    const latest = execute('mise', ['exec', '--', 'npm', 'view', '@openma/deepseek-harness-acp', 'version'], { env, encoding: 'utf8' });
    if (latest.error || latest.status !== 0 || !latest.stdout?.trim()) {
      warn('Could not determine the latest ACP bridge version; keeping the installed version.');
      return applyConfig();
    }
    if (current === latest.stdout.trim()) {
      log('DeepSeek harness and ACP bridge are already up to date.');
      return applyConfig();
    }
    const update = execute('mise', ['exec', '--', 'npm', 'install', '--prefix', profile, PLUGIN], { env, stdio: 'inherit' });
    if (update.error || update.status !== 0) throw new Error('Failed to update the DeepSeek ACP bridge.');
    const updated = JSON.parse(fs.readFileSync(path.join(profile, 'node_modules', '@openma', 'deepseek-harness-acp', 'package.json'), 'utf8')).version;
    if (updated !== latest.stdout.trim()) throw new Error('Could not verify the updated DeepSeek ACP bridge.');
    log('DeepSeek harness ACP bridge updated.');
    return applyConfig();
  }
  const result = execute(process.execPath, [installed.entry, 'plugin', '--profile', 'acp', 'add', PLUGIN], { env, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error('dsh:setup failed. Check the command output above.');
  }
  applyConfig();
  log('DeepSeek harness ACP bridge plugin installed into the acp profile.');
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
