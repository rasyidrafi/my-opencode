import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, scheduleArgs } from './openbot-setup.mjs';

test('schedules an independent delayed restart of the installed service', () => {
  const calls = [];
  setup({ execute: (command, args) => {
    calls.push([command, args]);
    return command === '/usr/bin/systemctl' ? { status: 0, stdout: 'loaded\n' } : { status: 0 };
  }});
  assert.deepEqual(calls[1], ['sudo', scheduleArgs]);
  assert.ok(scheduleArgs.includes('--on-active=5s'));
  assert.equal(scheduleArgs.at(-1), '/usr/local/libexec/my-opencode-openbot-setup');
});

test('requires OpenBot and reports scheduling failures', () => {
  assert.throws(() => setup({ execute: () => ({ status: 0, stdout: 'not-found\n' }) }), /Install OpenBot/);
  assert.throws(() => setup({ execute: command => command === '/usr/bin/systemctl' ? { status: 0, stdout: 'loaded\n' } : { status: 1 } }), /Could not schedule/);
});
