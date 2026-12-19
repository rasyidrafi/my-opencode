import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VOICE_KEYS_KEY_ENV = 'OPENCODE_CREDENTIALS_KEY';
export const ENCRYPTED_VOICE_KEYS_FILE = fileURLToPath(new URL('./voice-keys.enc.json', import.meta.url));

const FORMAT_VERSION = 1;
const KDF = 'scrypt';
const CIPHER = 'aes-256-gcm';
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const AAD = Buffer.from(`opencode-credentials:v${FORMAT_VERSION}`, 'utf8');
const VOICE_KEY_KINDS = ['openai', 'openaiCompatible', 'stt'];

function validateVoiceKeys(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected an object of OpenChamber voice keys.');
  }
  for (const [kind, key] of Object.entries(value)) {
    if (!VOICE_KEY_KINDS.includes(kind)) continue;
    if (typeof key !== 'string' || key.length === 0) {
      throw new Error(`Invalid OpenChamber voice key ${kind}.`);
    }
  }
  if (!Object.keys(value).some((kind) => VOICE_KEY_KINDS.includes(kind))) {
    throw new Error('Expected at least one OpenChamber voice key.');
  }
  return value;
}

function deriveKey(secret, salt) {
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    throw new Error(`${VOICE_KEYS_KEY_ENV} is not set.`);
  }
  return scryptSync(secret, salt, KEY_LENGTH, SCRYPT_OPTIONS);
}

function decodeField(value, name, { exactLength, minLength = 1 } = {}) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(`Invalid encrypted voice keys ${name}.`);
  }
  const decoded = Buffer.from(value, 'base64');
  if (exactLength !== undefined && decoded.length !== exactLength) {
    throw new Error(`Invalid encrypted voice keys ${name} length.`);
  }
  if (decoded.length < minLength) throw new Error(`Invalid encrypted voice keys ${name} length.`);
  return decoded;
}

export function encryptVoiceKeys(voiceKeys, secret) {
  validateVoiceKeys(voiceKeys);
  const salt = randomBytes(SALT_LENGTH);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(CIPHER, deriveKey(secret, salt), iv, { authTagLength: AUTH_TAG_LENGTH });
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(voiceKeys), 'utf8')), cipher.final()]);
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

export function decryptVoiceKeys(envelope, secret) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new Error('Invalid encrypted voice keys envelope.');
  }
  if (envelope.version !== FORMAT_VERSION) {
    throw new Error(`Unsupported encrypted voice keys version: ${envelope.version}.`);
  }
  if (envelope.kdf !== KDF || envelope.cipher !== CIPHER) {
    throw new Error('Unsupported encrypted voice keys format.');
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
    throw new Error(`Could not decrypt OpenChamber voice keys; check ${VOICE_KEYS_KEY_ENV} and the encrypted bundle.`);
  }
  let voiceKeys;
  try {
    voiceKeys = JSON.parse(plaintext.toString('utf8'));
  } catch {
    throw new Error('Decrypted OpenChamber voice keys are not valid JSON.');
  }
  return validateVoiceKeys(voiceKeys);
}

export function readEncryptedVoiceKeys(file, secret) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Encrypted OpenChamber voice keys not found: ${file}`);
    throw error;
  }
  let envelope;
  try {
    envelope = JSON.parse(raw);
  } catch {
    throw new Error(`Encrypted OpenChamber voice keys are not valid JSON: ${file}`);
  }
  return decryptVoiceKeys(envelope, secret);
}

export function writeEncryptedVoiceKeys(file, voiceKeys, secret) {
  const envelope = encryptVoiceKeys(voiceKeys, secret);
  fs.writeFileSync(file, `${JSON.stringify(envelope, null, 2)}\n`, { mode: 0o600 });
}

export function openchamberConfigDir(env = process.env) {
  if (env.OPENCHAMBER_DATA_DIR) return path.resolve(env.OPENCHAMBER_DATA_DIR);
  const configHome = env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config');
  return path.join(configHome, 'openchamber');
}

export function voiceKeysFilePath(env = process.env) {
  return path.join(openchamberConfigDir(env), 'voice-keys.json');
}

export function stripVoiceKeysKey(env) {
  const clean = { ...env };
  for (const key of Object.keys(clean)) {
    if (key.toLowerCase() === VOICE_KEYS_KEY_ENV.toLowerCase()) delete clean[key];
  }
  return clean;
}

export function restoreVoiceKeys({
  env = process.env,
  key,
  log = console.log,
  voiceKeysFile = ENCRYPTED_VOICE_KEYS_FILE,
  targetFile = voiceKeysFilePath(env),
} = {}) {
  if (fs.existsSync(targetFile)) {
    let current = null;
    try {
      current = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
    } catch {
      current = null;
    }
    if (current && typeof current === 'object' && !Array.isArray(current)) {
      log('OpenChamber voice keys already exist; skipping encrypted voice key import.');
      return false;
    }
  }
  const voiceKeys = readEncryptedVoiceKeys(voiceKeysFile, key);
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  const document = { openaiCompatibleOrigins: [], ...voiceKeys };
  const temporaryPath = `${targetFile}.restore-${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporaryPath, targetFile);
  fs.chmodSync(targetFile, 0o600);
  const kinds = VOICE_KEY_KINDS.filter((kind) => document[kind]);
  log(`Imported ${kinds.length} OpenChamber voice key${kinds.length === 1 ? '' : 's'} (${kinds.join(', ')}).`);
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== 'encrypt') {
      throw new Error(`Usage: ${VOICE_KEYS_KEY_ENV}=... node voice-keys.mjs encrypt < voice-keys.json > voice-keys.enc.json`);
    }
    const secret = process.env[VOICE_KEYS_KEY_ENV];
    if (!secret) throw new Error(`${VOICE_KEYS_KEY_ENV} is required.`);
    let voiceKeys;
    try {
      voiceKeys = JSON.parse(fs.readFileSync(0, 'utf8'));
    } catch {
      throw new Error('Expected OpenChamber voice keys JSON on stdin.');
    }
    process.stdout.write(`${JSON.stringify(encryptVoiceKeys(voiceKeys, secret), null, 2)}\n`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
