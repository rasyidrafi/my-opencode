import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

export function setup({ platform = process.platform, env = process.env, execute = spawnSync, readFile = fs.readFileSync } = {}) {
  requireTaskPlatform('azcli:setup', ['linux', 'windows'], platform, env);
  const windows = platform === 'win32';
  const run = (command, args, options = {}) => execute(command, args, { env, windowsHide: true, ...options });
  const installed = () => {
    if (windows) {
      const result = run('winget', ['list', '--id', 'Microsoft.AzureCLI', '--exact', '--accept-source-agreements', '--disable-interactivity'], { encoding: 'utf8' });
      if (result.error || result.status !== 0) throw new Error('Unable to query Windows Package Manager; install or repair winget and retry.');
      return /\bMicrosoft\.AzureCLI\b/i.test(result.stdout || '');
    }
    const result = run('dpkg-query', ['-W', '-f=${Status}', 'azure-cli'], { encoding: 'utf8' });
    if (result.error) throw new Error('dpkg-query is required to check the Azure CLI package.');
    return result.status === 0 && result.stdout?.trim() === 'install ok installed';
  };
  if (!windows) {
    let release;
    try { release = readFile('/etc/os-release', 'utf8'); } catch { throw new Error('Cannot identify Linux distribution from /etc/os-release.'); }
    const values = [...release.matchAll(/^(?:ID|ID_LIKE)=["']?([^"'\n]+)["']?$/gm)].flatMap(match => match[1].split(/\s+/));
    if (!values.some(value => ['debian', 'ubuntu'].includes(value))) throw new Error('azcli:setup currently supports Debian and Ubuntu based Linux distributions.');
  }
  if (installed()) { console.log('Azure CLI native package is already installed.'); return; }
  if (windows) {
    const result = run('winget', ['install', '--id', 'Microsoft.AzureCLI', '--exact', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'], { stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new Error('Windows Package Manager failed to install Azure CLI.');
  } else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azcli-setup-'));
    try {
      const installer = path.join(dir, 'install.sh');
      const download = run('curl', ['--fail', '--location', '--silent', '--show-error', 'https://aka.ms/InstallAzureCLIDeb', '--output', installer], { stdio: 'inherit' });
      if (download.error || download.status !== 0) throw new Error('Failed to download the Microsoft Azure CLI installer.');
      const result = run('sudo', ['bash', installer], { stdio: 'inherit' });
      if (result.error || result.status !== 0) throw new Error('Azure CLI installer failed.');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  if (!installed()) throw new Error('Azure CLI native package could not be verified after installation.');
  console.log('Azure CLI native package installed.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: azcli:setup (no arguments)');
    setup();
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
