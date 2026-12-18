import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export const CREDENTIALS_KEY_ENV = 'OPENCODE_CREDENTIALS_KEY';
export const ENCRYPTED_CREDENTIALS_FILE = fileURLToPath(new URL('./credentials.enc.json', import.meta.url));

const FORMAT_VERSION = 1;
const KDF = 'scrypt';
const CIPHER = 'aes-256-gcm';
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const AAD = Buffer.from(`opencode-credentials:v${FORMAT_VERSION}`, 'utf8');

function validateCredentials(credentials) {
  if (!Array.isArray(credentials) || credentials.length === 0) {
    throw new Error('Expected a non-empty list of OpenCode credentials.');
  }
  for (const [index, credential] of credentials.entries()) {
    if (!credential || typeof credential !== 'object' || Array.isArray(credential)) {
      throw new Error(`Invalid OpenCode credential at index ${index}.`);
    }
    for (const field of ['id', 'integrationID', 'label']) {
      if (typeof credential[field] !== 'string' || credential[field].length === 0) {
        throw new Error(`Invalid OpenCode credential ${field} at index ${index}.`);
      }
    }
    if (typeof credential.active !== 'boolean') {
      throw new Error(`Invalid OpenCode credential active flag at index ${index}.`);
    }
    if (!credential.value || typeof credential.value !== 'object' || Array.isArray(credential.value) || typeof credential.value.type !== 'string') {
      throw new Error(`Invalid OpenCode credential value at index ${index}.`);
    }
  }
  return credentials;
}

function deriveKey(secret, salt) {
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    throw new Error(`${CREDENTIALS_KEY_ENV} is not set.`);
  }
  return scryptSync(secret, salt, KEY_LENGTH, SCRYPT_OPTIONS);
}

function decodeField(value, name, { exactLength, minLength = 1 } = {}) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(`Invalid encrypted credentials ${name}.`);
  }
  const decoded = Buffer.from(value, 'base64');
  if (exactLength !== undefined && decoded.length !== exactLength) {
    throw new Error(`Invalid encrypted credentials ${name} length.`);
  }
  if (decoded.length < minLength) throw new Error(`Invalid encrypted credentials ${name} length.`);
  return decoded;
}

export function encryptCredentials(credentials, secret) {
  validateCredentials(credentials);
  const salt = randomBytes(SALT_LENGTH);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(CIPHER, deriveKey(secret, salt), iv, { authTagLength: AUTH_TAG_LENGTH });
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(credentials), 'utf8')), cipher.final()]);
  return {
    version: FORMAT_VERSION,
    kdf: KDF,
    cipher: CIPHER,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

export function decryptCredentials(envelope, secret) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new Error('Invalid encrypted credentials envelope.');
  }
  if (envelope.version !== FORMAT_VERSION) {
    throw new Error(`Unsupported encrypted credentials version: ${envelope.version}.`);
  }
  if (envelope.kdf !== KDF || envelope.cipher !== CIPHER) {
    throw new Error('Unsupported encrypted credentials format.');
  }
  const salt = decodeField(envelope.salt, 'salt', { minLength: SALT_LENGTH });
  const iv = decodeField(envelope.iv, 'iv', { exactLength: IV_LENGTH });
  const authTag = decodeField(envelope.authTag, 'auth tag', { exactLength: AUTH_TAG_LENGTH });
  const ciphertext = decodeField(envelope.ciphertext, 'ciphertext');
  const key = deriveKey(secret, salt);
  let plaintext;
  try {
    const decipher = createDecipheriv(CIPHER, key, iv, { authTagLength: AUTH_TAG_LENGTH });
    decipher.setAAD(AAD);
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error(`Could not decrypt OpenCode credentials; check ${CREDENTIALS_KEY_ENV} and the encrypted bundle.`);
  }
  let credentials;
  try {
    credentials = JSON.parse(plaintext.toString('utf8'));
  } catch {
    throw new Error('Decrypted OpenCode credentials are not valid JSON.');
  }
  return validateCredentials(credentials);
}

export function readEncryptedCredentials(file, secret) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Encrypted OpenCode credentials not found: ${file}`);
    throw error;
  }
  let envelope;
  try {
    envelope = JSON.parse(raw);
  } catch {
    throw new Error(`Encrypted OpenCode credentials are not valid JSON: ${file}`);
  }
  return decryptCredentials(envelope, secret);
}

export function writeEncryptedCredentials(file, credentials, secret) {
  const envelope = encryptCredentials(credentials, secret);
  fs.writeFileSync(file, `${JSON.stringify(envelope, null, 2)}\n`, { mode: 0o600 });
}

export function opencodeDatabasePath(env = process.env) {
  const dataHome = env.XDG_DATA_HOME || path.join(env.HOME || os.homedir(), '.local', 'share');
  return path.join(dataHome, 'opencode', 'opencode.db');
}

export function hasStoredCredentials(databaseFile) {
  if (!fs.existsSync(databaseFile)) return false;
  let database;
  try {
    database = new DatabaseSync(databaseFile, { readOnly: true });
    const table = database.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'credential'").get();
    if (!table) return false;
    return Boolean(database.prepare('SELECT 1 AS present FROM credential LIMIT 1').get());
  } finally {
    database?.close();
  }
}

export function stripCredentialsKey(env) {
  const clean = { ...env };
  for (const key of Object.keys(clean)) {
    if (key.toLowerCase() === CREDENTIALS_KEY_ENV.toLowerCase()) delete clean[key];
  }
  return clean;
}

export function restoreOpenCodeCredentials({
  binary,
  env = process.env,
  key,
  execute = spawnSync,
  log = console.log,
  credentialsFile = ENCRYPTED_CREDENTIALS_FILE,
  databaseFile = opencodeDatabasePath(env),
}) {
  if (hasStoredCredentials(databaseFile)) {
    log('OpenCode credentials already exist; skipping encrypted credential import.');
    return false;
  }
  const credentials = readEncryptedCredentials(credentialsFile, key);
  const result = execute(binary, ['--standalone', 'auth', 'import'], {
    env: stripCredentialsKey(env),
    input: JSON.stringify(credentials),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error('Failed to import OpenCode credentials from the encrypted bundle.');
  }
  log(`Imported ${credentials.length} OpenCode credential${credentials.length === 1 ? '' : 's'} from the encrypted bundle.`);
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== 'encrypt') {
      throw new Error(`Usage: ${CREDENTIALS_KEY_ENV}=... node credentials.mjs encrypt < auth-export.json > credentials.enc.json`);
    }
    const secret = process.env[CREDENTIALS_KEY_ENV];
    if (!secret) throw new Error(`${CREDENTIALS_KEY_ENV} is required.`);
    let credentials;
    try {
      credentials = JSON.parse(fs.readFileSync(0, 'utf8'));
    } catch {
      throw new Error('Expected OpenCode auth export JSON on stdin.');
    }
    process.stdout.write(`${JSON.stringify(encryptCredentials(credentials, secret), null, 2)}\n`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
