import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  VOICE_KEYS_KEY_ENV,
  decryptVoiceKeys,
  encryptVoiceKeys,
  openchamberConfigDir,
  readEncryptedVoiceKeys,
  restoreVoiceKeys,
  voiceKeysFilePath,
  writeEncryptedVoiceKeys,
} from '../dot_config/openchamber/voice-keys.mjs';

const sampleVoiceKeys = { stt: 'dummy-transcribe-secret' };

function tempDir(t, prefix = 'openchamber-voice-keys-') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('encrypts and decrypts OpenChamber voice keys with the provider envelope format', t => {
  const secret = 'test-credentials-key';
  const envelope = encryptVoiceKeys(sampleVoiceKeys, secret);
  assert.equal(envelope.version, 1);
  assert.equal(envelope.kdf, 'scrypt');
  assert.equal(envelope.cipher, 'aes-256-gcm');
  assert.equal(Buffer.from(envelope.salt, 'base64').length, 16);
  assert.equal(Buffer.from(envelope.iv, 'base64').length, 12);
  assert.equal(Buffer.from(envelope.authTag, 'base64').length, 16);
  assert.ok(!JSON.stringify(envelope).includes('dummy-transcribe-secret'));
  assert.deepEqual(decryptVoiceKeys(envelope, secret), sampleVoiceKeys);
  assert.notDeepEqual(encryptVoiceKeys(sampleVoiceKeys, secret), envelope);

  const file = path.join(tempDir(t), 'voice-keys.enc.json');
  writeEncryptedVoiceKeys(file, sampleVoiceKeys, secret);
  assert.deepEqual(readEncryptedVoiceKeys(file, secret), sampleVoiceKeys);
});

test('rejects wrong keys, tampering, unsupported versions and empty secrets', () => {
  const envelope = encryptVoiceKeys(sampleVoiceKeys, 'right-key');
  assert.throws(() => decryptVoiceKeys(envelope, 'wrong-key'), /Could not decrypt OpenChamber voice keys/);
  assert.throws(() => decryptVoiceKeys(envelope, ''), new RegExp(VOICE_KEYS_KEY_ENV));

  const tamperedCiphertext = { ...envelope, ciphertext: Buffer.from(Buffer.from(envelope.ciphertext, 'base64').map((byte, index) => index === 0 ? byte ^ 1 : byte)).toString('base64') };
  assert.throws(() => decryptVoiceKeys(tamperedCiphertext, 'right-key'), /Could not decrypt OpenChamber voice keys/);

  const tamperedTag = { ...envelope, authTag: Buffer.from(Buffer.from(envelope.authTag, 'base64').map((byte, index) => index === 0 ? byte ^ 1 : byte)).toString('base64') };
  assert.throws(() => decryptVoiceKeys(tamperedTag, 'right-key'), /Could not decrypt OpenChamber voice keys/);

  assert.throws(() => decryptVoiceKeys({ ...envelope, version: 2 }, 'right-key'), /Unsupported encrypted voice keys version/);
  assert.throws(() => decryptVoiceKeys({ ...envelope, cipher: 'aes-128-gcm' }, 'right-key'), /Unsupported encrypted voice keys format/);
  assert.throws(() => decryptVoiceKeys({ ...envelope, salt: 'not base64!' }, 'right-key'), /Invalid encrypted voice keys salt/);
});

test('resolves the OpenChamber config dir from XDG, HOME and OPENCHAMBER_DATA_DIR', () => {
  assert.equal(openchamberConfigDir({ HOME: '/tmp/home' }), '/tmp/home/.config/openchamber');
  assert.equal(openchamberConfigDir({ HOME: '/tmp/home', XDG_CONFIG_HOME: '/tmp/config' }), '/tmp/config/openchamber');
  assert.equal(openchamberConfigDir({ OPENCHAMBER_DATA_DIR: '/tmp/data' }), '/tmp/data');
  assert.equal(voiceKeysFilePath({ HOME: '/tmp/home' }), '/tmp/home/.config/openchamber/voice-keys.json');
});

test('restores voice keys into voice-keys.json with mode 0600 and skips an existing file', t => {
  const directory = tempDir(t);
  const env = { HOME: directory };
  const voiceKeysFile = path.join(directory, 'voice-keys.enc.json');
  const secret = 'test-voice-key';
  writeEncryptedVoiceKeys(voiceKeysFile, sampleVoiceKeys, secret);
  const targetFile = voiceKeysFilePath(env);
  const logs = [];

  const imported = restoreVoiceKeys({ env, key: secret, log: message => logs.push(message), voiceKeysFile });
  assert.equal(imported, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(targetFile, 'utf8')), { openaiCompatibleOrigins: [], stt: 'dummy-transcribe-secret' });
  if (process.platform !== 'win32') assert.equal(fs.statSync(targetFile).mode & 0o777, 0o600);
  assert.ok(logs.some(message => message.includes('Imported 1')));
  assert.ok(!logs.join('\n').includes('dummy-transcribe-secret'));
  assert.ok(!logs.join('\n').includes(secret));

  fs.writeFileSync(targetFile, JSON.stringify({ stt: 'local-edit' }));
  const again = restoreVoiceKeys({ env, key: 'wrong-key', log: message => logs.push(message), voiceKeysFile: path.join(directory, 'missing.enc.json') });
  assert.equal(again, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(targetFile, 'utf8')), { stt: 'local-edit' });
});

test('repository bundle uses the versioned encrypted envelope', () => {
  const file = fileURLToPath(new URL('../dot_config/openchamber/voice-keys.enc.json', import.meta.url));
  const envelope = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(envelope.version, 1);
  assert.equal(envelope.kdf, 'scrypt');
  assert.equal(envelope.cipher, 'aes-256-gcm');
  for (const field of ['salt', 'iv', 'authTag', 'ciphertext']) {
    assert.ok(typeof envelope[field] === 'string' && envelope[field].length > 0, field);
  }
  assert.ok(Buffer.from(envelope.ciphertext, 'base64').length > 0);
});
