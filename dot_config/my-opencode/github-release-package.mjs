import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { npmGlobalPrefix, readInstalled } from './npm-package.mjs';

async function latestReleaseTag({ repo, fetchImpl, releaseTagPattern }) {
  try {
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'my-opencode-setup' };
    if (releaseTagPattern) {
      // Repositories can carry several release trains (e.g. upstream tags
      // alongside community tags). The list endpoint is newest-first, so the
      // first tag matching the caller's pattern wins.
      const response = await fetchImpl(`https://api.github.com/repos/${repo}/releases?per_page=100`, {
        headers,
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) return null;
      const releases = await response.json();
      if (!Array.isArray(releases)) return null;
      for (const release of releases) {
        const tag = typeof release?.tag_name === 'string' ? release.tag_name.trim() : '';
        if (tag && !release?.draft && releaseTagPattern.test(tag)) return tag;
      }
      return null;
    }
    const response = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers,
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return null;
    const release = await response.json();
    return typeof release?.tag_name === 'string' ? release.tag_name.trim() : null;
  } catch {
    return null;
  }
}

async function fetchChecksum({ url, asset, fetchImpl }) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Failed to download ${asset} checksum: HTTP ${response.status}`);
  for (const line of (await response.text()).split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (match && match[2] === asset) return match[1].toLowerCase();
  }
  throw new Error(`Checksum file has no entry for ${asset}.`);
}

async function downloadFile({ url, destination, fetchImpl, timeoutMs }) {
  const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok || !response.body) throw new Error(`Download failed for ${url}: HTTP ${response.status}`);
  const hash = createHash('sha256');
  await pipeline(
    Readable.fromWeb(response.body),
    new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); callback(null, chunk); } }),
    fs.createWriteStream(destination),
  );
  return hash.digest('hex');
}

// Installs an npm package from a checksum-verified GitHub Release tarball only
// when it is missing, invalid, or its installed version differs from the
// latest release. Pass releaseTagPattern when a repository carries more than
// one release train, to select the newest matching tag instead of /latest.
export async function ensureGithubReleasePackage({
  name,
  bin,
  repo,
  asset = 'openchamber-web.tgz',
  versionFromTag,
  releaseTagPattern,
  env = process.env,
  execute = spawnSync,
  fetchImpl = fetch,
  log = console.log,
  warn = console.warn,
}) {
  const prefix = npmGlobalPrefix({ env, execute });
  const current = readInstalled({ prefix, name, bin });
  const tag = await latestReleaseTag({ repo, fetchImpl, releaseTagPattern });
  const latest = tag ? versionFromTag(tag) : null;
  if (tag && !latest) throw new Error(`Unsupported release tag ${tag} from ${repo}.`);
  if (current && latest && current.version === latest) {
    log(`${name} ${latest} is already installed; skipping reinstall.`);
    return current;
  }
  if (!latest) {
    if (current) {
      warn(`Could not determine the latest ${name} release; keeping installed ${current.version}.`);
      return current;
    }
    throw new Error(`Could not determine the latest ${name} release from ${repo}.`);
  }
  const baseUrl = `https://github.com/${repo}/releases/download/${tag}`;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'github-release-npm-'));
  try {
    const expected = await fetchChecksum({ url: `${baseUrl}/SHA256SUMS`, asset, fetchImpl });
    const tarball = path.join(temp, asset);
    const actual = await downloadFile({ url: `${baseUrl}/${asset}`, destination: tarball, fetchImpl, timeoutMs: 300000 });
    if (actual !== expected) throw new Error(`Checksum mismatch for ${asset} from ${repo} ${tag}.`);
    const result = execute('mise', ['exec', '--', 'npm', 'install', '-g', tarball], { env, stdio: 'inherit' });
    const installed = readInstalled({ prefix, name, bin });
    if (result.error || result.status !== 0 || !installed || installed.version !== latest) {
      throw new Error(`Failed to install or verify ${name}@${latest} from ${repo} ${tag}.`);
    }
    log(`${name} ${installed.version} installed from ${repo} ${tag}.`);
    return installed;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
