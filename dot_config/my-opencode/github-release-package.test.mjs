import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { compareReleaseVersions, ensureGithubReleasePackage } from './github-release-package.mjs';

const REPO = 'owner/repo';
const ASSET = 'openchamber-web.tgz';
const TAG = 'v2.10.2-c.1';
const VERSION = '2.10.2+c.1';
const TAG_PATTERN = /^v([0-9]+\.[0-9]+\.[0-9]+)-c\.([0-9]+)$/;

function fixture(t, { installedVersion = null, installVersion = VERSION, tarball = 'tarball contents', checksum, tag = TAG, releaseStatus = 200, sumsStatus = 200, releases, tagPattern } = {}) {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'github-release-package-test-'));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const directory = path.join(prefix, 'lib/node_modules/@scope/demo');
  const write = version => {
    fs.mkdirSync(path.join(directory, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: '@scope/demo', version, bin: { demo: 'bin/cli.js' } }));
    fs.writeFileSync(path.join(directory, 'bin/cli.js'), '');
    fs.writeFileSync(path.join(prefix, 'bin/demo'), '');
  };
  if (installedVersion) write(installedVersion);
  const requests = [], installs = [], warnings = [];
  const expectedChecksum = checksum ?? createHash('sha256').update(tarball).digest('hex');
  const execute = (command, args) => {
    assert.equal(command, 'mise');
    if (args.includes('prefix')) return { status: 0, stdout: prefix };
    if (args.includes('install')) {
      installs.push(args.at(-1));
      write(installVersion);
      return { status: 0 };
    }
    throw new Error(`unexpected command ${command} ${args.join(' ')}`);
  };
  const fetchImpl = async url => {
    requests.push(url);
    if (releases && url === `https://api.github.com/repos/${REPO}/releases?per_page=100`) {
      return releaseStatus === 200 ? Response.json(releases) : new Response(null, { status: releaseStatus });
    }
    if (url === `https://api.github.com/repos/${REPO}/releases/latest`) {
      return releaseStatus === 200 ? Response.json({ tag_name: tag }) : new Response(null, { status: releaseStatus });
    }
    if (url.endsWith('/SHA256SUMS')) {
      return sumsStatus === 200 ? new Response(`${expectedChecksum}  ${ASSET}\n`) : new Response(null, { status: sumsStatus });
    }
    if (url.endsWith(`/${ASSET}`)) return new Response(tarball);
    throw new Error(`unexpected request ${url}`);
  };
  return {
    prefix, requests, installs, warnings,
    run: ({ versionFromTag = value => value === TAG ? VERSION : null, releaseTagPattern = tagPattern } = {}) => ensureGithubReleasePackage({
      name: '@scope/demo', bin: 'demo', repo: REPO, asset: ASSET, versionFromTag, releaseTagPattern,
      env: {}, execute, fetchImpl, log: () => {}, warn: message => warnings.push(message),
    }),
  };
}

test('installs the verified release tarball when missing, then skips while current', async t => {
  const f = fixture(t);
  const first = await f.run();
  assert.equal(first.version, VERSION);
  assert.equal(f.installs.length, 1);
  assert.ok(f.installs[0].endsWith(ASSET));
  assert.ok(f.requests.some(url => url === `https://github.com/${REPO}/releases/download/${TAG}/${ASSET}`));
  const second = await f.run();
  assert.equal(second.version, VERSION);
  assert.equal(f.installs.length, 1);
  assert.equal(f.requests.filter(url => url.endsWith(`/${ASSET}`)).length, 1);
});

test('updates an installed version that differs from the latest release', async t => {
  const f = fixture(t, { installedVersion: '2.0.0' });
  assert.equal((await f.run()).version, VERSION);
  assert.equal(f.installs.length, 1);
});

test('checksum mismatch rejects without installing', async t => {
  const f = fixture(t, { installedVersion: '2.0.0', checksum: '0'.repeat(64) });
  await assert.rejects(f.run(), /Checksum mismatch/);
  assert.equal(f.installs.length, 0);
});

test('keeps a valid installation when the release lookup fails', async t => {
  const f = fixture(t, { installedVersion: '2.0.0', releaseStatus: 503 });
  assert.equal((await f.run()).version, '2.0.0');
  assert.equal(f.installs.length, 0);
  assert.equal(f.warnings.length, 1);
});

test('rejects when the release lookup fails and nothing is installed', async t => {
  const f = fixture(t, { releaseStatus: 503 });
  await assert.rejects(f.run(), /Could not determine the latest @scope\/demo release from owner\/repo/);
  assert.equal(f.installs.length, 0);
});

test('with a tag pattern, selects the newest matching non-draft release and skips other trains', async t => {
  const f = fixture(t, {
    tagPattern: TAG_PATTERN,
    releases: [
      { tag_name: 'v9.9.9-c.2', draft: true },
      { tag_name: 'v9.9.9' },
      { tag_name: TAG },
      { tag_name: 'v2.9.0-c.3' },
    ],
  });
  assert.equal((await f.run()).version, VERSION);
  assert.equal(f.installs.length, 1);
  assert.ok(f.requests.some(url => url === `https://github.com/${REPO}/releases/download/${TAG}/${ASSET}`));
  assert.ok(!f.requests.some(url => url.includes('/releases/latest')));
});

test('with a tag pattern, selects the highest version even when the list is out of order', async t => {
  // Regression: GitHub listed v2.11.0-c.10 behind v2.11.0-c.9..c.3, so
  // first-match selection installed c.9 while c.10 was already published.
  const communityVersion = tag => {
    const match = /^v([0-9]+\.[0-9]+\.[0-9]+)-c\.([0-9]+)$/.exec(tag);
    return match ? `${match[1]}+c.${match[2]}` : null;
  };
  const toReleases = tags => tags.map(tag_name => ({ tag_name }));
  const cases = [
    toReleases(['v2.11.0-c.9', 'v2.11.0-c.8', 'v2.11.0-c.7', 'v2.11.0-c.6', 'v2.11.0-c.5', 'v2.11.0-c.4', 'v2.11.0-c.3', 'v2.11.0-c.10', 'v2.11.0-c.2', 'v2.11.0-c.1']),
    toReleases(['v2.11.0-c.10', 'v2.11.0-c.9']),
    toReleases(['v2.11.0-c.9', 'v2.11.0-c.10']),
    toReleases(['v2.11.0-c.2', 'v2.11.0-c.10', 'v2.11.0-c.9']),
    // A newer core with a lower community number still beats an older core.
    toReleases(['v2.11.0-c.10', 'v2.12.0-c.1']),
  ];
  const expectedByCase = ['2.11.0+c.10', '2.11.0+c.10', '2.11.0+c.10', '2.11.0+c.10', '2.12.0+c.1'];
  const expectedTagByCase = ['v2.11.0-c.10', 'v2.11.0-c.10', 'v2.11.0-c.10', 'v2.11.0-c.10', 'v2.12.0-c.1'];
  for (let index = 0; index < cases.length; index += 1) {
    const f = fixture(t, {
      tagPattern: TAG_PATTERN,
      releases: cases[index],
      installedVersion: '2.11.0+c.9',
      installVersion: expectedByCase[index],
    });
    const result = await f.run({ versionFromTag: communityVersion });
    assert.equal(result.version, expectedByCase[index], `case ${index}: expected ${expectedByCase[index]}`);
    assert.ok(
      f.requests.some(url => url === `https://github.com/${REPO}/releases/download/${expectedTagByCase[index]}/${ASSET}`),
      `case ${index}: expected a download from ${expectedTagByCase[index]}, saw ${f.requests.join(', ')}`,
    );
    assert.equal(f.installs.length, 1, `case ${index}: expected one install`);
  }
});

test('compares release versions numerically, including build metadata', async t => {
  assert.ok(compareReleaseVersions('2.11.0+c.10', '2.11.0+c.9') > 0);
  assert.ok(compareReleaseVersions('2.11.0+c.9', '2.11.0+c.10') < 0);
  assert.equal(compareReleaseVersions('2.11.0+c.10', '2.11.0+c.10'), 0);
  assert.ok(compareReleaseVersions('2.11.0+c.10', '2.11.0-c.10') > 0);
  assert.ok(compareReleaseVersions('2.11.0', '2.11.0-c.10') > 0);
  assert.ok(compareReleaseVersions('2.11.0-c.10', '2.11.0-c.9') > 0);
  assert.ok(compareReleaseVersions('2.10.2+c.1', '2.11.0+c.1') < 0);
  assert.ok(compareReleaseVersions('10.0.0', '9.9.9') > 0);
  assert.ok(compareReleaseVersions('9.9.9', '10.0.0') < 0);
  void t;
});

test('rejects an unsupported release tag before downloading', async t => {
  const f = fixture(t, { tag: 'v2.10.2' });
  await assert.rejects(f.run(), /Unsupported release tag v2\.10\.2 from owner\/repo/);
  assert.equal(f.installs.length, 0);
  assert.equal(f.requests.length, 1);
});

test('missing checksum entry rejects without downloading the tarball', async t => {
  const f = fixture(t);
  f.run = (options = {}) => ensureGithubReleasePackage({
    name: '@scope/demo', bin: 'demo', repo: REPO, asset: ASSET,
    versionFromTag: options.versionFromTag ?? (() => VERSION),
    env: {}, log: () => {}, warn: () => {},
    execute: (command, args) => {
      if (args.includes('prefix')) return { status: 0, stdout: f.prefix };
      throw new Error('unexpected install');
    },
    fetchImpl: async url => {
      f.requests.push(url);
      if (url.endsWith('/releases/latest')) return Response.json({ tag_name: TAG });
      if (url.endsWith('/SHA256SUMS')) return new Response('not a checksum file\n');
      throw new Error(`unexpected request ${url}`);
    },
  });
  await assert.rejects(f.run(), /Checksum file has no entry for openchamber-web\.tgz/);
  assert.equal(f.requests.filter(url => url.endsWith(`/${ASSET}`)).length, 0);
});
