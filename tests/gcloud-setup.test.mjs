import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from '../dot_config/gcloud/setup.mjs';

for (const platform of ['linux', 'win32']) {
  test(`${platform} installs missing tools and skips both on repeat`, () => {
    const installed = new Set();
    const calls = [];
    const execute = (command, args) => {
      calls.push([command, ...args]);
      if (command === 'dpkg-query') return { status: installed.has(args.at(-1)) ? 0 : 1, stdout: installed.has(args.at(-1)) ? 'install ok installed' : '' };
      if (command === 'winget' && args[0] === 'list') return { status: 0, stdout: installed.has(args[2]) ? args[2] : '' };
      if (command === 'winget' && args[0] === 'install') installed.add(args[2]);
      if (command === 'apt-get' && args[0] === 'install') for (const name of args.slice(2)) installed.add(name);
      return { status: 0 };
    };
    const opts = { platform, env: {}, execute, getuid: () => 0, readFile: () => 'ID=debian\n' };
    setup(opts);
    const first = calls.length;
    setup(opts);
    assert.equal(calls.slice(first).filter(call => call[0] === 'apt-get' || (call[0] === 'winget' && call[1] === 'install')).length, 0);
    if (platform === 'linux') assert.ok(calls.some(call => call.includes('google-cloud-cli') && call.includes('kubectl')));
    else assert.equal(calls.filter(call => call[0] === 'winget' && call[1] === 'install').length, 2);
  });
}

test('refuses unsupported platforms and Linux distributions', () => {
  const execute = () => { throw new Error('unexpected command'); };
  assert.throws(() => setup({ platform: 'linux', env: { TERMUX_VERSION: '1' }, execute }), /Android/);
  assert.throws(() => setup({ platform: 'linux', env: {}, execute, readFile: () => 'ID=alpine\n' }), /Debian and Ubuntu/);
});

test('stops if Windows package installation fails', () => {
  const execute = (command, args) => ({ status: args[0] === 'list' ? 0 : 1, stdout: '' });
  assert.throws(() => setup({ platform: 'win32', env: {}, execute }), /winget failed/);
});
