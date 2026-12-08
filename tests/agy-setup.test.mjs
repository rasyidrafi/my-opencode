import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { setup } from '../dot_config/agy/setup.mjs';

for (const [platform, envExtra, expected, archive] of [
  ['linux', {}, 'linux_amd64', true],
  ['win32', {}, 'windows_amd64', false],
  ['linux', { TERMUX_VERSION: 'test' }, 'android_amd64', true],
]) {
  test(`${expected}: installs and updates the verified native release`, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-test-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const payload = 'downloaded payload';
    const requests = [];
    const fetchImpl = async url => {
      requests.push(url);
      if (url.endsWith('.json')) return Response.json({ version: '1.2.3', url: `https://example.test/agy${archive ? '.tar.gz' : '.exe'}`, sha512: createHash('sha512').update(payload).digest('hex') });
      return new Response(payload);
    };
    const execute = (command, args) => {
      if (command === 'ldd') return { status: 0, stdout: 'glibc' };
      if (command === 'tar') { fs.writeFileSync(path.join(args[3], 'antigravity'), 'extracted'); return { status: 0 }; }
      assert.deepEqual(args, ['--version']);
      return { status: 0 };
    };
    const options = { platform, arch: 'x64', env: { HOME: home, ...envExtra }, execute, fetchImpl, log: () => {} };
    await setup(options);
    await setup(options);
    assert.equal(fs.readFileSync(path.join(home, '.local/bin', platform === 'win32' ? 'agy.exe' : 'agy'), 'utf8'), archive ? 'extracted' : payload);
    assert.equal(requests.filter(url => url.includes(`${expected}.json`)).length, 2);
  });
}

test('checksum failure preserves the existing executable', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, '.local/bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'agy'), 'previous');
  await assert.rejects(setup({ platform: 'linux', arch: 'x64', env: { HOME: home }, execute: () => ({ status: 0 }), fetchImpl: async url => url.endsWith('.json') ? Response.json({ version: '1', url: 'https://example.test/agy', sha512: '0'.repeat(128) }) : new Response('bad') }), /checksum mismatch/);
  assert.equal(fs.readFileSync(path.join(bin, 'agy'), 'utf8'), 'previous');
  assert.deepEqual(fs.readdirSync(bin), ['agy']);
});

test('rejects unsupported architecture before downloading', async () => {
  await assert.rejects(setup({ platform: 'linux', arch: 'ia32', env: {}, fetchImpl: () => { throw new Error('unexpected download'); } }), /architecture/);
});
