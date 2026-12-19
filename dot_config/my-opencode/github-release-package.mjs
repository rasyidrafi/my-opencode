import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { npmGlobalPrefix, readInstalled } from './npm-package.mjs';

function compareIdentifiers(left, right) {
  if (left === right) return 0;
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    const difference = BigInt(left) - BigInt(right);
    return difference === 0n ? 0 : difference > 0n ? 1 : -1;
  }
  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  return left < right ? -1 : 1;
}

function compareIdentifierLists(left, right) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (index >= left.length) return -1;
    if (index >= right.length) return 1;
    const difference = compareIdentifiers(left[index], right[index]);
    if (difference !== 0) return difference;
  }
  return 0;
}

function parseReleaseVersion(version) {
  const buildIndex = version.indexOf('+');
  const build = buildIndex === -1 ? null : version.slice(buildIndex + 1).split('.');
  const withoutBuild = buildIndex === -1 ? version : version.slice(0, buildIndex);
  const prereleaseIndex = withoutBuild.indexOf('-');
  const prerelease = prereleaseIndex === -1 ? null : withoutBuild.slice(prereleaseIndex + 1).split('.');
  const core = (prereleaseIndex === -1 ? withoutBuild : withoutBuild.slice(0, prereleaseIndex)).split('.');
  return { core, prerelease, build };
}

// Compares versions by core, then prerelease, then build metadata (SemVer
// ignores build metadata, but community trains such as `+c.10` encode their
// ordering there, so it must rank `c.10` above `c.9`). Numeric identifiers
// compare numerically, so `c.10` also wins over `c.9` lexically later.
export function compareReleaseVersions(left, right) {
  if (left === right) return 0;
  const a = parseReleaseVersion(left);
  const b = parseReleaseVersion(right);
  const coreLength = Math.max(a.core.length, b.core.length);
  for (let index = 0; index < coreLength; index += 1) {
    const difference = compareIdentifiers(a.core[index] ?? '0', b.core[index] ?? '0');
    if (difference !== 0) return difference;
  }
  if (a.prerelease === null && b.prerelease === null) {
    // Both are releases of this core; fall through to the build comparison.
  } else if (a.prerelease === null) return 1;
  else if (b.prerelease === null) return -1;
  else {
    const difference = compareIdentifierLists(a.prerelease, b.prerelease);
    if (difference !== 0) return difference;
  }
  if (a.build === null && b.build === null) return 0;
  if (a.build === null) return -1;
  if (b.build === null) return 1;
  return compareIdentifierLists(a.build, b.build);
}

async function latestReleaseTag({ repo, fetchImpl, releaseTagPattern, versionFromTag }) {
  try {
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'my-opencode-setup' };
    if (releaseTagPattern) {
      // Repositories can carry several release trains (e.g. upstream tags
      // alongside community tags). The list endpoint is not ordered by
      // version (v2.11.0-c.10 was published after c.9 but listed behind
      // c.3–c.9), so the highest versionFromTag version among matching
      // non-draft tags wins instead of the first match in list order.
      const response = await fetchImpl(`https://api.github.com/repos/${repo}/releases?per_page=100`, {
        headers,
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) return null;
      const releases = await response.json();
      if (!Array.isArray(releases)) return null;
      let firstMatchingTag = null;
      let best = null;
      for (const release of releases) {
        const tag = typeof release?.tag_name === 'string' ? release.tag_name.trim() : '';
        if (!tag || release?.draft) continue;
        releaseTagPattern.lastIndex = 0;
        if (!releaseTagPattern.test(tag)) continue;
        firstMatchingTag ??= tag;
        const version = typeof versionFromTag === 'function' ? versionFromTag(tag) : tag.replace(/^v/, '');
        if (typeof version !== 'string' || !version) continue;
        if (!best || compareReleaseVersions(version, best.version) > 0) best = { tag, version };
      }
      return best?.tag ?? firstMatchingTag;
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
// latest release. Pass releaseTagPattern (with versionFromTag mapping tags to
// comparable versions) when a repository carries more than one release train,
// to select the highest matching version instead of /latest.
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
  const tag = await latestReleaseTag({ repo, fetchImpl, releaseTagPattern, versionFromTag });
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
