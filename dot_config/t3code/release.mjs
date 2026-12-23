import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const repo = 'rasyidrafi/t3code-deployment';
const latest = 'https://api.github.com/repos/' + repo + '/releases/latest';
const community = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-c\.([1-9]\d*)$/;
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const officialLatest = 'https://github.com/pingdotgg/t3code/releases/latest';

export function checkVersion(current, target, source) {
  const normalized = String(current).replace(/-(?:deployment\.\d+|source\.g[0-9a-f]{7,40})$/, '');
  const parts = community.exec(normalized) ?? stable.exec(normalized);
  if (!parts) throw new Error('Invalid T3 Code version in ' + source);
  const wanted = community.exec(target) ?? stable.exec(target);
  // Compare community revisions only when both versions are community builds.
  for (let i = 1; i < Math.min(parts.length, wanted.length); i++) {
    if (BigInt(parts[i]) < BigInt(wanted[i])) return;
    if (BigInt(parts[i]) > BigInt(wanted[i])) {
      throw new Error(`Refusing to downgrade T3 Code from ${current} (${source}) to ${target}.`);
    }
  }
}

export function officialRelease(fetch) {
  const tag = JSON.parse(fetch(officialLatest))?.tag_name;
  if (typeof tag !== 'string' || !tag.startsWith('v') || !stable.test(tag.slice(1))) {
    throw new Error('Expected a stable T3 Code release from ' + officialLatest);
  }
  return tag.slice(1);
}

export function release(fetch) {
  const metadata = JSON.parse(fetch(latest));
  const version = metadata.tag_name?.replace(/^v/, '');
  if (metadata.tag_name !== 'v' + version || !community.test(version) || metadata.draft || metadata.prerelease)
    throw new Error('Invalid community release from ' + latest);
  const name = 't3-linux-' + process.arch + '.tar.gz';
  const asset = metadata.assets?.find(a => a.name === name);
  if (!/^sha256:[a-f0-9]{64}$/.test(asset?.digest))
    throw new Error('Missing release asset or SHA-256 digest: ' + name);
  const url = `https://github.com/${repo}/releases/download/${metadata.tag_name}/${name}`;
  return { version, url, digest: asset.digest };
}

export function install(base, { version, url, digest }, download, extract, verify) {
  const root = path.join(base, 'runtime/community');
  const dest = path.join(root, version);
  const entry = path.join(dest, 'bin.mjs');
  if (fs.existsSync(dest)) {
    if (fs.readFileSync(path.join(dest, '.digest'), 'utf8') !== digest)
      throw new Error('Published release changed: ' + version);
    verify(entry);
    return entry;
  }
  fs.mkdirSync(root, { recursive: true });
  const temp = fs.mkdtempSync(path.join(root, '.download-'));
  try {
    const archive = path.join(temp, 'archive');
    download(url, archive);
    const hash = createHash('sha256');
    const fd = fs.openSync(archive, 'r');
    try {
      const buffer = Buffer.alloc(1024 * 1024);
      let size;
      while ((size = fs.readSync(fd, buffer))) hash.update(buffer.subarray(0, size));
    } finally { fs.closeSync(fd); }
    if ('sha256:' + hash.digest('hex') !== digest) throw new Error('T3 Code checksum mismatch');
    const stage = path.join(temp, 'release');
    fs.mkdirSync(stage);
    extract(archive, stage);
    fs.accessSync(path.join(stage, 'client/index.html'));
    verify(path.join(stage, 'bin.mjs'));
    fs.writeFileSync(path.join(stage, '.digest'), digest);
    fs.renameSync(stage, dest);
    return entry;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}
