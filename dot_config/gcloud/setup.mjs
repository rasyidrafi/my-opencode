import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const packages = [
  { linux: 'google-cloud-cli', windows: 'Google.CloudSDK' },
  { linux: 'kubectl', windows: 'Kubernetes.kubectl' },
];

export function setup({ platform = process.platform, env = process.env, execute = spawnSync, readFile = fs.readFileSync, getuid = () => process.getuid?.() ?? 1 } = {}) {
  requireTaskPlatform('gcloud:setup', ['linux', 'windows'], platform, env);
  const windows = platform === 'win32';
  const run = (command, args, options = {}) => execute(command, args, { env, windowsHide: true, ...options });
  const checked = (command, args, options = {}) => {
    const result = run(command, args, { stdio: 'inherit', ...options });
    if (result.error || result.status !== 0) throw new Error(`${command} failed: ${result.error?.message || `exit ${result.status}`}`);
    return result;
  };
  if (!windows) {
    let release;
    try { release = readFile('/etc/os-release', 'utf8'); } catch { throw new Error('Cannot identify Linux distribution from /etc/os-release.'); }
    const values = [...release.matchAll(/^(?:ID|ID_LIKE)=["']?([^"'\n]+)["']?$/gm)].flatMap(match => match[1].split(/\s+/));
    if (!values.some(value => ['debian', 'ubuntu'].includes(value))) throw new Error('gcloud:setup supports Debian and Ubuntu based Linux distributions.');
  }
  const installed = spec => {
    if (windows) {
      const result = run('winget', ['list', '--id', spec.windows, '--exact', '--accept-source-agreements', '--disable-interactivity'], { encoding: 'utf8' });
      if (result.error || result.status !== 0) throw new Error('Unable to query Windows Package Manager; install or repair winget and retry.');
      return (result.stdout || '').toLowerCase().includes(spec.windows.toLowerCase());
    }
    const result = run('dpkg-query', ['-W', '-f=${Status}', spec.linux], { encoding: 'utf8' });
    if (result.error) throw new Error('dpkg-query is required to check installed packages.');
    return result.status === 0 && result.stdout?.trim() === 'install ok installed';
  };
  const missing = packages.filter(spec => !installed(spec));
  if (!missing.length) { console.log('Google Cloud CLI and kubectl native packages are already installed.'); return; }
  if (windows) {
    for (const spec of missing) checked('winget', ['install', '--id', spec.windows, '--exact', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity']);
  } else {
    const privileged = (command, args) => getuid() === 0 ? checked(command, args) : checked('sudo', [command, ...args]);
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gcloud-setup-'));
    try {
      const key = path.join(temp, 'google-cloud.asc');
      const keyring = path.join(temp, 'google-cloud.gpg');
      const source = path.join(temp, 'google-cloud.list');
      privileged('apt-get', ['update']);
      privileged('apt-get', ['install', '-y', 'ca-certificates', 'curl', 'gnupg']);
      checked('curl', ['--fail', '--location', '--silent', '--show-error', 'https://packages.cloud.google.com/apt/doc/apt-key.gpg', '--output', key]);
      checked('gpg', ['--batch', '--yes', '--dearmor', '--output', keyring, key]);
      fs.writeFileSync(source, 'deb [signed-by=/usr/share/keyrings/my-opencode-google-cloud.gpg] https://packages.cloud.google.com/apt cloud-sdk main\n');
      privileged('install', ['-m', '0644', keyring, '/usr/share/keyrings/my-opencode-google-cloud.gpg']);
      privileged('install', ['-m', '0644', source, '/etc/apt/sources.list.d/my-opencode-google-cloud.list']);
      privileged('apt-get', ['update']);
      privileged('apt-get', ['install', '-y', ...missing.map(spec => spec.linux)]);
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
  if (packages.some(spec => !installed(spec))) throw new Error('Could not verify the installed Google Cloud CLI and kubectl packages.');
  console.log('Google Cloud CLI and kubectl native packages are installed.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: gcloud:setup (no arguments)');
    setup();
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
