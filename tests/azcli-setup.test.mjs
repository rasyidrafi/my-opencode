import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from '../dot_config/azcli/setup.mjs';

for (const platform of ['linux']) {
  test(`${platform}: installs once and verifies the native package`, () => {
    let present = false;
    const calls = [];
    const execute = (command, args) => {
      calls.push([command, ...args]);
      if (command === 'dpkg-query') return { status: present ? 0 : 1, stdout: present ? 'install ok installed' : '' };
      if (command === 'winget' && args[0] === 'list') return { status: 0, stdout: present ? 'Azure CLI  Microsoft.AzureCLI  2.94.0' : '' };
      if (command === 'sudo' || (command === 'winget' && args[0] === 'install')) present = true;
      return { status: 0 };
    };
    const opts = { platform, env: {}, execute, readFile: () => 'ID=ubuntu\n' };
    setup(opts);
    setup(opts);
    assert.equal(calls.filter(call => call[0] === (platform === 'linux' ? 'sudo' : 'winget') && (platform === 'linux' || call[1] === 'install')).length, 1);
  });
}

test('rejects unsupported Linux distributions before installing', () => {
  assert.throws(() => setup({ platform: 'linux', env: {}, readFile: () => 'ID=alpine\n', execute: () => { throw new Error('unexpected command'); } }), /Debian and Ubuntu/);
});

test('reports installation failure', () => {
  const execute = (command, args) => command === 'winget' && args[0] === 'list' ? { status: 0, stdout: '' } : { status: 1 };
  assert.throws(() => setup({ platform: 'linux', readFile: () => 'ID=debian', env: {}, execute }), /Failed to download/);
});
