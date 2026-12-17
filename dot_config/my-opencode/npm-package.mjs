import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function npmGlobalPrefix({ env, execute }) {
  const result = execute('mise', ['exec', '--', 'npm', 'prefix', '-g'], { env, encoding: 'utf8' });
  if (result.error || result.status !== 0 || !result.stdout?.trim()) throw new Error('Unable to determine npm global prefix through Mise.');
  return result.stdout.trim();
}

// A package counts as installed only when its manifest, bin entry, and the
// global shim all exist; a version match alone is not enough to skip repair.
export function readInstalled({ prefix, name, bin }) {
  const directory = path.join(prefix, 'lib', 'node_modules', ...name.split('/'));
  const binary = path.join(prefix, 'bin', bin);
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[bin];
    if (pkg.name !== name || typeof pkg.version !== 'string' || !pkg.version || !entry) return null;
    if (!fs.existsSync(path.join(directory, entry)) || !fs.existsSync(binary)) return null;
    return { prefix, directory, binary, entry: path.join(directory, entry), version: pkg.version };
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function latestVersion({ name, env, execute }) {
  const result = execute('mise', ['exec', '--', 'npm', 'view', name, 'version'], { env, encoding: 'utf8' });
  if (result.error || result.status !== 0) return null;
  const version = result.stdout?.trim().split(/\s+/)[0];
  return version && /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version) ? version : null;
}

// Installs the latest npm package only when it is missing, invalid, or its
// installed version differs from the registry version; otherwise the
// existing installation is reused without reinstalling.
export function ensureNpmPackage({ name, bin, env = process.env, execute = spawnSync, log = console.log, warn = console.warn }) {
  const prefix = npmGlobalPrefix({ env, execute });
  const current = readInstalled({ prefix, name, bin });
  const latest = latestVersion({ name, env, execute });
  if (current && latest && current.version === latest) {
    log(`${name} ${latest} is already installed; skipping reinstall.`);
    return current;
  }
  if (!latest) {
    if (current) {
      warn(`Could not determine the latest ${name} version; keeping installed ${current.version}.`);
      return current;
    }
    warn(`Could not determine the latest ${name} version; installing ${name}@latest.`);
  }
  const spec = latest ? `${name}@${latest}` : `${name}@latest`;
  const result = execute('mise', ['exec', '--', 'npm', 'install', '-g', spec], { env, stdio: 'inherit' });
  const installed = readInstalled({ prefix, name, bin });
  if (result.error || result.status !== 0 || !installed) throw new Error(`Failed to install or verify ${spec}.`);
  log(`${name} ${installed.version} installed.`);
  return installed;
}
