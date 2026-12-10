import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const MANIFESTS = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';

export async function setup({ platform = process.platform, arch = process.arch, env = process.env, execute = spawnSync, fetchImpl = fetch, log = console.log } = {}) {
  requireTaskPlatform('agy:setup', ['linux'], platform, env);
  const system = 'linux';
  const cpu = { x64: 'amd64', arm64: 'arm64' }[arch];
  if (!cpu) throw new Error(`agy:setup does not support architecture ${arch}.`);
  let target = `${system}_${cpu}`;
  if (system === 'linux') {
    const ldd = execute('ldd', ['/bin/ls'], { encoding: 'utf8' });
    if (/musl/i.test(`${ldd.stdout || ''} ${ldd.stderr || ''}`)) target += '_musl';
  }
  const response = await fetchImpl(`${MANIFESTS}/${target}.json`, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Antigravity manifest download failed: HTTP ${response.status}`);
  const manifest = await response.json();
  let url;
  try { url = new URL(manifest.url); } catch { throw new Error('Invalid Antigravity release URL.'); }
  if (url.protocol !== 'https:' || !/^[a-f0-9]{128}$/i.test(manifest.sha512 || '') || !manifest.version) throw new Error('Invalid Antigravity release manifest.');
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const installedBinary = path.join(bin, 'agy');
  if (fs.existsSync(installedBinary)) {
    const probe = execute(installedBinary, ['--version'], { env, encoding: 'utf8', timeout: 30000 });
    const versions = `${probe.stdout || ''} ${probe.stderr || ''}`.match(/[0-9]+(?:\.[0-9]+)*/g) || [];
    if (!probe.error && probe.status === 0 && versions.includes(String(manifest.version))) {
      log(`Antigravity CLI ${manifest.version} is already installed in ${bin}; skipping download.`);
      return;
    }
  }
  const temp = fs.mkdtempSync(path.join(bin, '.agy-setup-'));
  try {
    const download = await fetchImpl(url.href, { signal: AbortSignal.timeout(300000) });
    if (!download.ok || !download.body) throw new Error(`Antigravity download failed: HTTP ${download.status}`);
    const payload = path.join(temp, 'download');
    const hash = createHash('sha512');
    await pipeline(Readable.fromWeb(download.body), new Transform({ transform(chunk, encoding, callback) { hash.update(chunk); callback(null, chunk); } }), fs.createWriteStream(payload));
    if (hash.digest('hex') !== manifest.sha512.toLowerCase()) throw new Error('Antigravity download checksum mismatch.');
    const staged = path.join(temp, 'agy');
    if (url.pathname.endsWith('.tar.gz')) {
      const result = execute('tar', ['-xzf', payload, '-C', temp, 'antigravity'], { stdio: 'inherit', env });
      if (result.error || result.status !== 0) throw new Error('Failed to extract Antigravity release.');
      fs.renameSync(path.join(temp, 'antigravity'), staged);
    } else fs.renameSync(payload, staged);
    fs.chmodSync(staged, 0o755);
    const verified = execute(staged, ['--version'], { env, encoding: 'utf8', timeout: 30000 });
    if (verified.error || verified.status !== 0) throw new Error('Antigravity executable failed its version check.');
    fs.renameSync(staged, path.join(bin, 'agy'));
    log(`Antigravity CLI ${manifest.version} installed in ${bin}.`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) { console.error('Usage: agy:setup (no arguments)'); process.exitCode = 1; }
  else setup().catch(error => { console.error(`agy:setup failed: ${error.message}`); process.exitCode = 1; });
}
