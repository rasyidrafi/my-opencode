import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const RELEASES = { x64: 'x64', arm64: 'arm64' };

export async function setup({ platform = process.platform, env = process.env, arch = process.arch, spawn = spawnSync, fetchImpl = fetch, tmpdir = os.tmpdir(), getuid = () => process.getuid?.() ?? 1, log = console.log } = {}) {
  requireTaskPlatform('zcode:setup', ['linux'], platform, env);
  const release = RELEASES[arch];
  if (!release) throw new Error(`zcode:setup supports Linux x64 and arm64, not ${arch}.`);
  const page = await fetchImpl('https://zcode.z.ai/', { signal: AbortSignal.timeout(30000) });
  if (!page.ok) throw new Error(`ZCode release discovery failed: HTTP ${page.status}`);
  const html = await page.text();
  const match = html.match(new RegExp(`https://cdn-zcode\\.z\\.ai/zcode/electron/releases/([0-9]+\\.[0-9]+\\.[0-9]+)/linux-${release}/ZCode-\\1-linux-${release}\\.deb`));
  if (!match) throw new Error('Could not find the latest ZCode Desktop release.');
  const version = match[1];
  const metadata = await fetchImpl(`https://cdn-zcode.z.ai/zcode/electron/releases/${version}/linux-${release}/latest.yml`, { signal: AbortSignal.timeout(30000) });
  if (!metadata.ok) throw new Error(`ZCode release metadata failed: HTTP ${metadata.status}`);
  const manifest = await metadata.text();
  const filename = `ZCode-${version}-linux-${release}.deb`;
  const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const checksum = manifest.match(new RegExp(`(?:^|\\n)\\s*- url: ${escaped}\\s*\\n\\s*sha512: ([A-Za-z0-9+/=]+)`))?.[1];
  if (!checksum || !new RegExp(`^version: ${version.replaceAll('.', '\\.')}\\s*$`, 'm').test(manifest)) throw new Error('Invalid ZCode release metadata.');
  const run = (command, args, options = {}) => {
    const result = spawn(command, args, { stdio: 'inherit', ...options });
    if (result.error || result.status !== 0) throw new Error(`${command} failed: ${result.error?.message || `exit ${result.status}`}`);
  };
  run('apt-get', ['--version'], { stdio: 'ignore' });
  const current = spawn('dpkg-query', ['-W', '-f=${Status}\n${Version}', 'zcode'], { encoding: 'utf8', env });
  const desktopInstalled = current.status === 0 && (current.stdout || '').split(/\r?\n/)[0] === 'install ok installed' && (current.stdout || '').split(/\r?\n/)[1]?.trim().split(/[-+~]/)[0] === version;
  if (!desktopInstalled) {
  const root = getuid() === 0;
  if (!root) run('sudo', ['-v']);
  const directory = fs.mkdtempSync(path.join(tmpdir, 'zcode-setup-'));
  try {
    const deb = path.join(directory, filename);
    const url = `https://cdn-zcode.z.ai/zcode/electron/releases/${version}/linux-${release}/${filename}`;
    log(`Downloading ZCode Desktop ${version} for ${release}…`);
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) throw new Error(`ZCode download failed: HTTP ${response.status}`);
    const hash = createHash('sha512');
    const verify = new Transform({ transform(chunk, encoding, callback) { hash.update(chunk); callback(null, chunk); } });
    await pipeline(Readable.fromWeb(response.body), verify, fs.createWriteStream(deb, { mode: 0o600 }));
    if (hash.digest('base64') !== checksum) throw new Error('ZCode download checksum mismatch.');
    fs.chmodSync(directory, 0o755);
    fs.chmodSync(deb, 0o644);
    const apt = args => root ? run('apt-get', args) : run('sudo', ['apt-get', ...args]);
    apt(['update']);
    apt(['install', '-y', deb]);
    log('ZCode Desktop installed. Open it and sign in to configure your account.');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  } else log(`ZCode Desktop ${version} is already installed.`);

  const prefix = spawn('mise', ['exec', '--', 'npm', 'prefix', '-g'], { encoding: 'utf8', env });
  if (prefix.error || prefix.status !== 0 || !prefix.stdout?.trim()) throw new Error('Unable to determine npm global prefix through Mise.');
  const base = prefix.stdout.trim();
  const directory = path.join(base, 'lib', 'node_modules', 'zcode-acp-server');
  const installed = () => {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
      const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.['zcode-acp-server'];
      return pkg.name === 'zcode-acp-server' && !!pkg.version && !!entry
        && fs.existsSync(path.join(directory, entry)) && fs.existsSync(path.join(base, 'bin', 'zcode-acp-server'));
    } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  };
  run('mise', ['exec', '--', 'npm', 'install', '-g', 'zcode-acp-server@latest'], { env });
  if (!installed()) throw new Error('ZCode ACP server installation could not be verified.');
  log('ZCode ACP server installed.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  setup().catch(error => { console.error(`zcode:setup failed: ${error.message}`); process.exitCode = 1; });
}
