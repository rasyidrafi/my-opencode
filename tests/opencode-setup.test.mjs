import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { setup, openchamberReleaseVersion } from '../dot_config/opencode/setup.mjs';

for (const platform of ['linux']) {
  test(`${platform}: OpenCode is independent; OpenChamber installs both; repeating skips current versions`, async t => {
    const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-npm-'));
    t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
    const modules = path.join(prefix, 'lib', 'node_modules');
    const bin = path.join(prefix, 'bin');
    const tarball = 'openchamber release tarball';
    const checksum = createHash('sha256').update(tarball).digest('hex');
    const releaseTag = 'v1.0.0-oc.1';
    const releaseVersion = '1.0.0+oc.1';
    const requests = [], calls = [], services = [];
    const execute = (command, args) => {
      calls.push([command, ...args]);
      assert.equal(command, 'mise');
      if (args.includes('prefix')) return { status: 0, stdout: prefix };
      if (args.includes('view')) return { status: 0, stdout: '1.0.0\n' };
      const spec = args.at(-1);
      let name, version;
      if (spec.endsWith('openchamber-web.tgz')) {
        name = '@openchamber/web';
        version = releaseVersion;
      } else {
        const match = /^(.*)@(latest|[0-9].*)$/.exec(spec);
        assert.ok(match, spec);
        name = match[1];
        version = match[2] === 'latest' ? '1.0.0' : match[2];
      }
      const executable = name === '@opencode/cli' ? 'opencode' : 'openchamber';
      const dir = path.join(modules, ...name.split('/'));
      fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(dir, 'cli.js'), '');
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, bin: { [executable]: 'cli.js' } }));
      fs.writeFileSync(path.join(bin, executable), '');
      return { status: 0 };
    };
    const fetchImpl = async url => {
      requests.push(url);
      if (url === 'https://api.github.com/repos/rasyidrafi/openchamber-deployment/releases/latest') {
        return Response.json({ tag_name: releaseTag });
      }
      if (url === `https://github.com/rasyidrafi/openchamber-deployment/releases/download/${releaseTag}/SHA256SUMS`) {
        return new Response(`${checksum}  openchamber-web.tgz\n`);
      }
      if (url === `https://github.com/rasyidrafi/openchamber-deployment/releases/download/${releaseTag}/openchamber-web.tgz`) {
        return new Response(tarball);
      }
      throw new Error(`unexpected request ${url}`);
    };
    const service = (app, options) => services.push({ app, options });
    const options = { platform, env: { PATH: '/original' }, execute, fetchImpl, service, log: () => {}, warn: () => {} };
    await setup('opencode', options);
    assert.equal(calls.filter(c => c.includes('install')).length, 1);
    assert.ok(calls.some(c => c.includes('@opencode/cli@1.0.0')));
    assert.equal(services.length, 0);
    assert.equal(requests.length, 0);
    await setup('openchamber', options);
    await setup('openchamber', options);
    assert.equal(calls.filter(c => c.includes('install')).length, 2);
    assert.ok(calls.some(c => c.at(-1).endsWith('openchamber-web.tgz')));
    assert.equal(requests.filter(url => url.endsWith('/openchamber-web.tgz')).length, 1);
    assert.equal(requests.filter(url => url.endsWith('/releases/latest')).length, 2);
    assert.equal(services.length, 2);
    assert.equal(services[0].options.opencodeBinary, path.join(bin, 'opencode'));
    assert.ok(services[0].options.env.PATH.startsWith(bin + ':'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(modules, '@openchamber/web/package.json'), 'utf8')).version, releaseVersion);
  });
}

test('maps deployment release tags to package versions', () => {
  assert.equal(openchamberReleaseVersion('v2.10.2-oc.1'), '2.10.2+oc.1');
  assert.equal(openchamberReleaseVersion('v2.10.2'), null);
  assert.equal(openchamberReleaseVersion('2.10.2-oc.1'), null);
});

test('failed installation does not start the service', async () => {
  let serviceCalled = false;
  await assert.rejects(setup('openchamber', { platform: 'linux', env: {}, log: () => {}, warn: () => {},
    execute: (_, args) => args.includes('prefix') ? { status: 0, stdout: '/nonexistent/test-prefix' } : { status: 1 },
    service: () => { serviceCalled = true; },
  }), /Failed to install/);
  assert.equal(serviceCalled, false);
});

test('unavailable OpenChamber release does not start the service', async () => {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-release-'));
  const bin = path.join(prefix, 'bin');
  const modules = path.join(prefix, 'lib', 'node_modules', '@opencode', 'cli');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(modules, { recursive: true });
  fs.writeFileSync(path.join(bin, 'opencode'), '');
  fs.writeFileSync(path.join(modules, 'cli.js'), '');
  fs.writeFileSync(path.join(modules, 'package.json'), JSON.stringify({ name: '@opencode/cli', version: '1.0.0', bin: { opencode: 'cli.js' } }));
  let serviceCalled = false;
  await assert.rejects(setup('openchamber', {
    platform: 'linux', env: {}, log: () => {}, warn: () => {},
    execute: (_, args) => args.includes('prefix') ? { status: 0, stdout: prefix } : args.includes('view') ? { status: 0, stdout: '1.0.0\n' } : { status: 0 },
    fetchImpl: async () => new Response(null, { status: 503 }),
    service: () => { serviceCalled = true; },
  }), /Could not determine the latest @openchamber\/web release/);
  assert.equal(serviceCalled, false);
  try { fs.rmSync(prefix, { recursive: true, force: true }); } catch {}
});
