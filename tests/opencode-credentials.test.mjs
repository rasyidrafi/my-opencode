import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  CREDENTIALS_KEY_ENV,
  decryptCredentials,
  encryptCredentials,
  hasStoredCredentials,
  opencodeDatabasePath,
  readEncryptedCredentials,
  restoreOpenCodeCredentials,
  writeEncryptedCredentials,
} from '../dot_config/opencode/credentials.mjs';

const sampleCredentials = [
  { id: 'cred_test_halotec', integrationID: 'halotec', label: 'Halotec', active: true, value: { type: 'key', key: 'dummy-halotec-secret' } },
  { id: 'cred_test_nara', integrationID: 'nara', label: 'Other Account', active: false, value: { type: 'key', key: 'dummy-nara-secret' } },
];

function tempDir(t, prefix = 'opencode-credentials-') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function credentialDatabase(t, { populated = false } = {}) {
  const dataHome = tempDir(t, 'opencode-data-');
  const file = path.join(dataHome, 'opencode', 'opencode.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  database.exec('CREATE TABLE credential (id text primary key, integration_id text, label text, value text, active integer)');
  if (populated) {
    database.prepare('INSERT INTO credential VALUES (?, ?, ?, ?, ?)').run('cred_test', 'halotec', 'Halotec', '{"type":"key","key":"dummy"}', 1);
  }
  database.close();
  return { dataHome, file };
}

test('encrypts and decrypts OpenCode credentials with a versioned AES-256-GCM envelope', t => {
  const secret = 'test-credentials-key';
  const envelope = encryptCredentials(sampleCredentials, secret);
  assert.equal(envelope.version, 1);
  assert.equal(envelope.kdf, 'scrypt');
  assert.equal(envelope.cipher, 'aes-256-gcm');
  assert.equal(Buffer.from(envelope.salt, 'base64').length, 16);
  assert.equal(Buffer.from(envelope.iv, 'base64').length, 12);
  assert.equal(Buffer.from(envelope.authTag, 'base64').length, 16);
  assert.ok(!JSON.stringify(envelope).includes('dummy-halotec-secret'));
  assert.deepEqual(decryptCredentials(envelope, secret), sampleCredentials);
  assert.notDeepEqual(encryptCredentials(sampleCredentials, secret), envelope);

  const file = path.join(tempDir(t), 'credentials.enc.json');
  writeEncryptedCredentials(file, sampleCredentials, secret);
  assert.deepEqual(readEncryptedCredentials(file, secret), sampleCredentials);
});

test('rejects wrong keys, tampering, unsupported versions and empty secrets', () => {
  const envelope = encryptCredentials(sampleCredentials, 'right-key');
  assert.throws(() => decryptCredentials(envelope, 'wrong-key'), /Could not decrypt OpenCode credentials/);
  assert.throws(() => decryptCredentials(envelope, ''), new RegExp(CREDENTIALS_KEY_ENV));

  const tamperedCiphertext = { ...envelope, ciphertext: Buffer.from(Buffer.from(envelope.ciphertext, 'base64').map((byte, index) => index === 0 ? byte ^ 1 : byte)).toString('base64') };
  assert.throws(() => decryptCredentials(tamperedCiphertext, 'right-key'), /Could not decrypt OpenCode credentials/);

  const tamperedTag = { ...envelope, authTag: Buffer.from(Buffer.from(envelope.authTag, 'base64').map((byte, index) => index === 0 ? byte ^ 1 : byte)).toString('base64') };
  assert.throws(() => decryptCredentials(tamperedTag, 'right-key'), /Could not decrypt OpenCode credentials/);

  assert.throws(() => decryptCredentials({ ...envelope, version: 2 }, 'right-key'), /Unsupported encrypted credentials version/);
  assert.throws(() => decryptCredentials({ ...envelope, cipher: 'aes-128-gcm' }, 'right-key'), /Unsupported encrypted credentials format/);
  assert.throws(() => decryptCredentials({ ...envelope, salt: 'not base64!' }, 'right-key'), /Invalid encrypted credentials salt/);
});

test('finds stored OpenCode credentials in the SQLite credential table', t => {
  const directory = tempDir(t);
  assert.equal(opencodeDatabasePath({ HOME: '/tmp/home' }), '/tmp/home/.local/share/opencode/opencode.db');
  assert.equal(opencodeDatabasePath({ HOME: '/tmp/home', XDG_DATA_HOME: '/tmp/data' }), '/tmp/data/opencode/opencode.db');
  assert.equal(hasStoredCredentials(path.join(directory, 'missing.db')), false);

  const empty = credentialDatabase(t);
  assert.equal(hasStoredCredentials(empty.file), false);
  const populated = credentialDatabase(t, { populated: true });
  assert.equal(hasStoredCredentials(populated.file), true);

  const unrelated = path.join(directory, 'unrelated.db');
  const database = new DatabaseSync(unrelated);
  database.exec('CREATE TABLE other (id text)');
  database.close();
  assert.equal(hasStoredCredentials(unrelated), false);
});

test('skips decryption when OpenCode already has credentials', t => {
  const { dataHome } = credentialDatabase(t, { populated: true });
  const env = { XDG_DATA_HOME: dataHome, [CREDENTIALS_KEY_ENV]: 'test-key' };
  const logs = [];
  let executed = false;
  const imported = restoreOpenCodeCredentials({
    binary: '/fake/opencode',
    env,
    key: 'test-key',
    credentialsFile: path.join(tempDir(t), 'missing.enc.json'),
    execute: () => { executed = true; return { status: 0 }; },
    log: message => logs.push(message),
  });
  assert.equal(imported, false);
  assert.equal(executed, false);
  assert.ok(logs.some(message => message.includes('already exist')));
});

test('decrypts and imports credentials through stdin without exposing the key to the child', t => {
  const dataHome = credentialDatabase(t).dataHome;
  const credentialsFile = path.join(tempDir(t), 'credentials.enc.json');
  const secret = 'test-import-key';
  writeEncryptedCredentials(credentialsFile, sampleCredentials, secret);
  const env = { XDG_DATA_HOME: dataHome, [CREDENTIALS_KEY_ENV]: secret };
  const calls = [];
  const logs = [];
  const imported = restoreOpenCodeCredentials({
    binary: '/fake/opencode',
    env,
    key: secret,
    credentialsFile,
    execute: (binary, args, options) => {
      calls.push({ binary, args, options });
      return { status: 0, stdout: 'Imported 2 credentials' };
    },
    log: message => logs.push(message),
  });
  assert.equal(imported, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].binary, '/fake/opencode');
  assert.deepEqual(calls[0].args, ['--standalone', 'auth', 'import']);
  assert.deepEqual(JSON.parse(calls[0].options.input), sampleCredentials);
  assert.equal(calls[0].options.env[CREDENTIALS_KEY_ENV], undefined);
  assert.ok(logs.some(message => message.includes('Imported 2')));
  assert.ok(!logs.join('\n').includes(secret));
  assert.ok(!logs.join('\n').includes('dummy-halotec-secret'));

  assert.throws(() => restoreOpenCodeCredentials({
    binary: '/fake/opencode',
    env: { ...env, XDG_DATA_HOME: credentialDatabase(t).dataHome },
    key: secret,
    credentialsFile,
    execute: () => ({ status: 1 }),
    log: () => {},
  }), /Failed to import OpenCode credentials/);
});

test('repository bundle uses the versioned encrypted envelope', () => {
  const file = fileURLToPath(new URL('../dot_config/opencode/credentials.enc.json', import.meta.url));
  const envelope = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(envelope.version, 1);
  assert.equal(envelope.kdf, 'scrypt');
  assert.equal(envelope.cipher, 'aes-256-gcm');
  for (const field of ['salt', 'iv', 'authTag', 'ciphertext']) {
    assert.ok(typeof envelope[field] === 'string' && envelope[field].length > 0, field);
  }
  assert.ok(Buffer.from(envelope.ciphertext, 'base64').length > 0);
});
