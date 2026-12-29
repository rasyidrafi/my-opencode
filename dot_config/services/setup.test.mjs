import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './setup.mjs';

for (const codexBinary of [undefined, '/npm/bin/codex']) {
  const command = codexBinary ?? 'codex';
  test(`Codex updates and starts the daemon through ${command}`, () => {
    const calls = [];
    setup('codex', { platform: 'linux', env: {}, codexBinary, execute: (cmd, args) => {
      calls.push([cmd, ...args]);
      return { status: 0 };
    } });
    assert.deepEqual(calls, [
      [command, 'app-server', 'daemon', 'stop'],
      [command, 'app-server', 'daemon', 'update', '--from-cli', '-y'],
      [command, 'app-server', 'daemon', 'start'],
    ]);
  });
}

test('Codex does not restart after a failed daemon update', () => {
  const calls = [];
  assert.throws(() => setup('codex', { platform: 'linux', env: {}, execute: (_, args) => {
    calls.push(args[2]);
    return { status: args[2] === 'update' ? 1 : 0 };
  } }), /codex:setup failed/);
  assert.deepEqual(calls, ['stop', 'update']);
});
