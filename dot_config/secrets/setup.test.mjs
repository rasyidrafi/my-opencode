import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gitHubCliEnvironment, retiredEnvironmentNames, renderEnvironment, renderEnvironmentFish } from './setup.mjs';

test('GitHub CLI avoids the Linux keyring without changing the parent environment', () => {
  const source = { GH_TOKEN: 'old', GITHUB_TOKEN: 'old', DBUS_SESSION_BUS_ADDRESS: 'original', OTHER: 'keep' };
  assert.deepEqual(gitHubCliEnvironment(source, 'linux'), {
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null', OTHER: 'keep',
  });
  assert.equal(gitHubCliEnvironment(source, 'win32').DBUS_SESSION_BUS_ADDRESS, 'original');
  assert.equal(source.GH_TOKEN, 'old');
});

test('registers Filen S3 values from matching Bitwarden items', () => {
  const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  for (const name of ['FILEN_S3_ACCESS_KEY_ID', 'FILEN_S3_ENDPOINT_URL', 'FILEN_S3_SECRET_ACCESS_KEY']) {
    assert.deepEqual(manifest.secrets.find(entry => entry.name === name), {
      name, item: name, field: 'login.password', output: 'env',
    });
  }
});

test('registers Simulator Hub values from matching Bitwarden items', () => {
  const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  for (const name of ['SIMULATOR_HUB_ADMIN_TOKEN', 'SIMULATOR_HUB_BASE_URL', 'SIMULATOR_HUB_CLIENT_TOKEN']) {
    assert.deepEqual(manifest.secrets.find(entry => entry.name === name), {
      name, item: name, field: 'login.password', output: 'env',
    });
  }
});

test('replaces the Kenari credential with the Gemini TTS Bitwarden item', () => {
  const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  const name = 'GEMINI_TTS_API_KEY';
  assert.ok(!manifest.secrets.some(entry => entry.name === 'KENARI_TTS_API_KEY' || entry.item === 'KENARI_TTS_API_KEY'));
  assert.deepEqual(manifest.secrets.find(entry => entry.name === name), {
    name, item: name, field: 'login.password', output: 'env',
  });
});

test('does not register the retired You.com key', () => {
  const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  assert.ok(!manifest.secrets.some(entry => entry.name === 'YDC_API_KEY' || entry.item === 'YDC_API_KEY'));
});

test('does not export the retired OpenCode encryption key', () => {
  const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.secrets.some(entry => entry.name === 'OPENCODE_CREDENTIALS_KEY'), false);
});

test('registers WhatsApp and GOWA values from matching Bitwarden items', () => {
  const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  for (const name of ['DEFAULT_RECEIVER_PHONE', 'DEFAULT_SENDER_DEVICE_ID']) {
    assert.equal(manifest.secrets.some(entry => entry.name === name || entry.item === name), false);
  }
  for (const name of [
    'GOWA_BASE_URL', 'GOWA_USERNAME', 'GOWA_PASSWORD', 'GOWA_WEBHOOK_SECRET',
    'WHATSAPP_DB_URL', 'WHATSAPP_DB_AUTH_TOKEN', 'WHATSAPP_OWNER_PHONE',
    'WHATSAPP_AGENT_DEVICE_ID', 'WHATSAPP_PERSONAL_DEVICE_ID', 'WHATSAPP_MUSE_REGISTRY',
  ]) {
    assert.deepEqual(manifest.secrets.find(entry => entry.name === name), {
      name, item: name, field: 'login.password', output: 'env',
    });
  }
});

test('does not register System One values', () => {
  const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.secrets.find(entry => entry.name.startsWith('SYSTEM_ONE')), undefined);
});

test('retires known and previous managed names and keeps reintroduced names', () => {
  assert.deepEqual(retiredEnvironmentNames(['KEEP', 'RETURNED'], ['KEEP', 'OLD'], ['RETURNED']), ['CCS_LOCAL_API_KEY', 'KENARI_TTS_API_KEY', 'YDC_API_KEY', 'OLD']);
  assert.throws(() => retiredEnvironmentNames([], ['HOME']), /Invalid/);
  assert.throws(() => retiredEnvironmentNames([], ['BAD;COMMAND']), /Invalid/);
});

test('Bash replaces stale values with latest secrets and skips an already-current value', () => {
  const script = renderEnvironment({ ACTIVE: 'latest', EMPTY: 'filled', SAME: 'current', NEW: 'new' }, ['OLD']);
  const result = spawnSync(process.env.BASH_TEST_BINARY || 'bash', ['-c', `set -e\nreadonly SAME\n${script}\nprintf '%s|%s|%s|%s|%s|%s|%s' "\${OLD-unset}" "\${CCS_LOCAL_API_KEY-unset}/\${KENARI_TTS_API_KEY-unset}/\${YDC_API_KEY-unset}" "$ACTIVE" "$EMPTY" "$SAME" "$NEW" "$UNRELATED"`], {
    encoding: 'utf8', env: { ...process.env, OLD: 'old', CCS_LOCAL_API_KEY: 'old', KENARI_TTS_API_KEY: 'old', YDC_API_KEY: 'old', ACTIVE: 'stale', EMPTY: '', SAME: 'current', UNRELATED: 'keep' },
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'unset|unset/unset/unset|latest|filled|current|new|keep');
});

test('Fish clears retired names without clearing active names', () => {
  const script = renderEnvironmentFish({ ACTIVE: 'managed' }, ['OLD', 'ACTIVE']);
  assert.ok(script.includes('set -e OLD\n'));
  assert.ok(script.includes('set -e CCS_LOCAL_API_KEY\n'));
  assert.ok(script.includes('set -e KENARI_TTS_API_KEY\n'));
  assert.ok(script.includes('set -e YDC_API_KEY\n'));
  assert.ok(!script.includes('set -e ACTIVE\n'));
});
