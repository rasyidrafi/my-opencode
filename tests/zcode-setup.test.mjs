import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup } from '../dot_config/zcode/setup.mjs';

test('rejects unsupported platforms and architectures before running commands', async () => {
  const spawn = () => { throw new Error('unexpected command'); };
  await assert.rejects(setup({ platform: 'linux', env: { TERMUX_VERSION: '1' }, spawn }), /Android\/Termux/);
  await assert.rejects(setup({ platform: 'linux', env: {}, arch: 'ia32', spawn }), /x64 and arm64/);
});

test('rejects corrupt downloads and cleans up without installing', async t => {
  const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-test-'));
  t.after(() => fs.rmSync(tmpdir, { recursive: true, force: true }));
  const calls = [];
  const spawn = (command, args) => { calls.push([command, ...args]); return { status: 0 }; };
  let url;
  await assert.rejects(setup({ platform: 'linux', env: {}, arch: 'arm64', tmpdir, getuid: () => 0, spawn, log: () => {}, fetchImpl: async input => { url = input; return new Response('corrupt'); } }), /checksum mismatch/);
  assert.match(url, /4\.1\.2\/linux-arm64\/ZCode-4\.1\.2-linux-arm64\.deb$/);
  assert.deepEqual(calls, [['apt-get', '--version']]);
  assert.deepEqual(fs.readdirSync(tmpdir), []);
});
