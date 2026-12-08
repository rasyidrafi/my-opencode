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
  assert.deepEqual(calls, [['apt-get', '--version'], ['dpkg-query', '-W', '-f=${Status}\n${Version}', 'zcode']]);
  assert.deepEqual(fs.readdirSync(tmpdir), []);
});

test('installs ACP into npm global prefix once and skips installed desktop', async t => {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-npm-test-'));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const calls = [];
  const spawn = (command, args) => {
    calls.push([command, ...args]);
    if (command === 'dpkg-query') return { status: 0, stdout: 'install ok installed\n4.1.2-11125' };
    if (command === 'mise' && args.includes('prefix')) return { status: 0, stdout: `${prefix}\n` };
    if (command === 'mise' && args.includes('install')) {
      const dir = path.join(prefix, 'lib/node_modules/zcode-acp-server');
      fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
      fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'zcode-acp-server', version: '0.105.0', bin: { 'zcode-acp-server': 'dist/cli.js' } }));
      fs.writeFileSync(path.join(dir, 'dist/cli.js'), '');
      fs.writeFileSync(path.join(prefix, 'bin/zcode-acp-server'), '');
    }
    return { status: 0 };
  };
  const options = { platform: 'linux', env: {}, arch: 'x64', spawn, log: () => {}, fetchImpl: () => { throw new Error('unexpected download'); } };
  await setup(options);
  await setup(options);
  assert.equal(calls.filter(call => call.includes('install')).length, 1);
  assert.ok(!calls.some(call => call[0] === 'sudo'));
});
