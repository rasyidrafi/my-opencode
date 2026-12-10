import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentPlatform, requireTaskPlatform } from '../dot_config/my-opencode/platform.mjs';
import { setup } from '../dot_config/services/setup.mjs';

test('normalizes platform and detects Termux reported as Linux', () => {
  assert.equal(currentPlatform('win32', {}), 'windows');
  assert.equal(currentPlatform('android', {}), 'android');
  assert.equal(currentPlatform('linux', { TERMUX_VERSION: '0.118.3' }), 'android');
  assert.equal(currentPlatform('linux', { PREFIX: '/data/data/com.termux/files/usr' }), 'android');
  assert.equal(currentPlatform('linux', {}), 'linux');
  assert.throws(() => requireTaskPlatform('docker:setup', ['linux'], 'linux', { TERMUX_VERSION: 'test' }), /Android\/Termux/);
});
for (const app of ['codex']) {
  test(app + ' setup rejects Android before invoking the CLI', () => {
    let calls = 0;
    assert.throws(() => setup(app, { platform: 'android', execute: () => { calls++; } }), /Android\/Termux/);
    assert.equal(calls, 0);
  });
}
