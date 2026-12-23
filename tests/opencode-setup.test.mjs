import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setup, openchamberReleaseVersion } from '../dot_config/opencode/setup.mjs';
import { encryptCredentials } from '../dot_config/opencode/credentials.mjs';
import { encryptVoiceKeys } from '../dot_config/openchamber/voice-keys.mjs';

const credentialsKey = 'test-credentials-key';

function credentialDataHome(t, { populated = false } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-credentials-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dataHome = path.join(directory, 'data');
  if (populated) {
    const file = path.join(dataHome, 'opencode', 'opencode.db');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const database = new DatabaseSync(file);
    database.exec('CREATE TABLE credential (id text PRIMARY KEY, integration_id text, label text, value text, active integer)');
    database.prepare('INSERT INTO credential VALUES (?, ?, ?, ?, ?)').run('cred_test', 'halotec', 'Halotec', '{"type":"key","key":"dummy"}', 1);
    database.close();
  }
  return { directory, dataHome };
}

function encryptedCredentialsFixture(t, secret = credentialsKey) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-encrypted-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const credentials = [{ id: 'cred_test', integrationID: 'halotec', label: 'Halotec', active: true, value: { type: 'key', key: 'dummy-secret' } }];
  const file = path.join(directory, 'credentials.enc.json');
  fs.writeFileSync(file, JSON.stringify(encryptCredentials(credentials, secret)));
  return { file, credentials };
}

function encryptedVoiceKeysFixture(t, secret = credentialsKey) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-voice-encrypted-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'voice-keys.enc.json');
  fs.writeFileSync(file, JSON.stringify(encryptVoiceKeys({ stt: 'dummy-transcribe-secret' }, secret)));
  return file;
}

function installedPrefix(t) {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-installed-'));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const bin = path.join(prefix, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const pkg of [
    { name: '@opencode/cli', version: '1.0.0', bin: 'opencode' },
    { name: '@openchamber/web', version: '1.0.0+c.1', bin: 'openchamber' },
  ]) {
    const directory = path.join(prefix, 'lib', 'node_modules', ...pkg.name.split('/'));
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'cli.js'), '');
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, bin: { [pkg.bin]: 'cli.js' } }));
    fs.writeFileSync(path.join(bin, pkg.bin), '');
  }
  return { prefix, bin, opencodeBinary: path.join(bin, 'opencode') };
}

for (const platform of ['linux']) {
  test(`${platform}: OpenCode is independent; OpenChamber installs both; repeating skips current versions`, async t => {
    const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-npm-'));
    t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
    const modules = path.join(prefix, 'lib', 'node_modules');
    const bin = path.join(prefix, 'bin');
    const tarball = 'openchamber release tarball';
    const checksum = createHash('sha256').update(tarball).digest('hex');
    const releaseTag = 'v1.0.0-c.1';
    const releaseVersion = '1.0.0+c.1';
    const requests = [], calls = [], services = [], providerSyncs = [];
    const execute = (command, args) => {
      calls.push([command, ...args]);
      if (command === 'chezmoi') return { status: 0 };
      assert.equal(command, 'mise');
      if (args.includes('prefix')) return { status: 0, stdout: prefix };
      if (args.includes('view')) return { status: 0, stdout: '1.0.0\n' };
      const spec = args.at(-1);
      let name, version;
      if (spec.endsWith('openchamber-web.tgz')) {
        name = '@openchamber/web';
        version = releaseVersion;
      } else {
        const match = /^(.*)@(latest|[0-9].*)$/.exec(spec);
        assert.ok(match, spec);
        name = match[1];
        version = match[2] === 'latest' ? '1.0.0' : match[2];
      }
      const executable = name === '@opencode/cli' ? 'opencode' : 'openchamber';
      const dir = path.join(modules, ...name.split('/'));
      fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(dir, 'cli.js'), '');
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, bin: { [executable]: 'cli.js' } }));
      fs.writeFileSync(path.join(bin, executable), '');
      return { status: 0 };
    };
    const fetchImpl = async url => {
      requests.push(url);
      if (url === 'https://api.github.com/repos/rasyidrafi/openchamber/releases?per_page=100') {
        // Newest first: a draft community tag and a newer upstream tag must
        // both be skipped in favour of the newest community release.
        return Response.json([
          { tag_name: 'v9.9.9-c.2', draft: true },
          { tag_name: 'v9.9.9' },
          { tag_name: releaseTag },
          { tag_name: 'v0.9.0-c.1' },
        ]);
      }
      if (url === `https://github.com/rasyidrafi/openchamber/releases/download/${releaseTag}/SHA256SUMS`) {
        return new Response(`${checksum}  openchamber-web.tgz\n`);
      }
      if (url === `https://github.com/rasyidrafi/openchamber/releases/download/${releaseTag}/openchamber-web.tgz`) {
        return new Response(tarball);
      }
      throw new Error(`unexpected request ${url}`);
    };
    const service = (app, options) => services.push({ app, options });
    const { directory, dataHome } = credentialDataHome(t, { populated: true });
    const options = {
      platform,
      providers: options => providerSyncs.push(options),
      env: { HOME: directory, PATH: '/original', XDG_DATA_HOME: dataHome, OPENCODE_CREDENTIALS_KEY: credentialsKey },
      execute, fetchImpl, service, log: () => {}, warn: () => {},
      credentialsFile: path.join(directory, 'unused-encrypted-credentials.json'),
      voiceKeysFile: encryptedVoiceKeysFixture(t),
    };
    await setup('opencode', options);
    assert.equal(calls.filter(c => c.includes('install')).length, 1);
    assert.ok(calls.some(c => c.includes('@opencode/cli@1.0.0')));
    assert.equal(services.length, 0);
    assert.equal(requests.length, 0);
    await setup('openchamber', options);
    await setup('openchamber', options);
    assert.equal(calls.filter(c => c.includes('install')).length, 2);
    assert.ok(calls.some(c => c.at(-1).endsWith('openchamber-web.tgz')));
    assert.equal(requests.filter(url => url.endsWith('/openchamber-web.tgz')).length, 1);
    assert.equal(requests.filter(url => url.endsWith('/releases?per_page=100')).length, 2);
    assert.equal(requests.filter(url => url.includes('/releases/latest')).length, 0);
    assert.equal(services.length, 2);
    assert.equal(providerSyncs.length, 2);
    const applies = calls.filter(c => c[0] === 'chezmoi');
    assert.equal(applies.length, 3);
    assert.ok(applies.every(c => c.includes(path.join(directory, '.config/opencode'))));
    assert.ok(!applies[0].includes(path.join(directory, '.config/openchamber')));
    assert.ok(applies.slice(1).every(c => c.includes(path.join(directory, '.config/openchamber'))));
    assert.ok(providerSyncs.every(({ env }) => !Object.hasOwn(env, 'OPENCODE_CREDENTIALS_KEY')));
    assert.equal(services[0].options.opencodeBinary, path.join(bin, 'opencode'));
    assert.ok(services[0].options.env.PATH.startsWith(bin + ':'));
    assert.ok(!Object.hasOwn(services[0].options.env, 'OPENCODE_CREDENTIALS_KEY'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(modules, '@openchamber/web/package.json'), 'utf8')).version, releaseVersion);
  });
}

test('maps community release tags to package versions', () => {
  assert.equal(openchamberReleaseVersion('v2.10.2-c.1'), '2.10.2+c.1');
  assert.equal(openchamberReleaseVersion('v2.10.2-c.10'), '2.10.2+c.10');
  assert.equal(openchamberReleaseVersion('v2.10.2'), null);
  assert.equal(openchamberReleaseVersion('v2.10.2-oc.1'), null);
  assert.equal(openchamberReleaseVersion('2.10.2-c.1'), null);
});

test('failed installation does not start the service', async () => {
  let serviceCalled = false;
  await assert.rejects(setup('openchamber', {
    platform: 'linux', env: { OPENCODE_CREDENTIALS_KEY: credentialsKey }, log: () => {}, warn: () => {},
    execute: (_, args) => args.includes('prefix') ? { status: 0, stdout: '/nonexistent/test-prefix' } : { status: 1 },
    service: () => { serviceCalled = true; },
  }), /Failed to install/);
  assert.equal(serviceCalled, false);
});

test('unavailable OpenChamber release does not start the service', async t => {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-release-'));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const bin = path.join(prefix, 'bin');
  const modules = path.join(prefix, 'lib', 'node_modules', '@opencode', 'cli');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(modules, { recursive: true });
  fs.writeFileSync(path.join(bin, 'opencode'), '');
  fs.writeFileSync(path.join(modules, 'cli.js'), '');
  fs.writeFileSync(path.join(modules, 'package.json'), JSON.stringify({ name: '@opencode/cli', version: '1.0.0', bin: { opencode: 'cli.js' } }));
  const { dataHome } = credentialDataHome(t, { populated: true });
  let serviceCalled = false;
  await assert.rejects(setup('openchamber', {
    platform: 'linux',
    env: { XDG_DATA_HOME: dataHome, OPENCODE_CREDENTIALS_KEY: credentialsKey },
    providers: () => {},
    log: () => {}, warn: () => {},
    credentialsFile: path.join(prefix, 'unused-encrypted-credentials.json'),
    execute: (_, args) => args.includes('prefix') ? { status: 0, stdout: prefix } : args.includes('view') ? { status: 0, stdout: '1.0.0\n' } : { status: 0 },
    fetchImpl: async () => new Response(null, { status: 503 }),
    service: () => { serviceCalled = true; },
  }), /Could not determine the latest @openchamber\/web release/);
  assert.equal(serviceCalled, false);
});

test('openchamber:setup fails before installing or starting the service when the credentials key is missing', async () => {
  const calls = [];
  await assert.rejects(setup('openchamber', {
    platform: 'linux',
    env: { PATH: '/original' },
    log: () => {}, warn: () => {},
    execute: (...args) => { calls.push(['execute', ...args]); return { status: 0 }; },
    fetchImpl: async () => { calls.push(['fetch']); return new Response(null, { status: 503 }); },
    service: () => { calls.push(['service']); },
  }), /OPENCODE_CREDENTIALS_KEY is not set/);
  assert.deepEqual(calls, []);
});

test('openchamber:setup decrypts and imports credentials into an empty OpenCode database without leaking the key', async t => {
  const { directory, dataHome } = credentialDataHome(t);
  const { file: credentialsFile, credentials } = encryptedCredentialsFixture(t);
  const voiceKeysFile = encryptedVoiceKeysFixture(t);
  const installed = installedPrefix(t);
  const calls = [];
  const logs = [];
  let importedInput = null;
  const env = { PATH: '/original', HOME: directory, XDG_DATA_HOME: dataHome, OPENCODE_CREDENTIALS_KEY: credentialsKey };
  const execute = (command, args, options = {}) => {
    calls.push({ command, args, options });
    if (command === 'mise') {
      if (args.includes('prefix')) return { status: 0, stdout: installed.prefix };
      if (args.includes('view')) return { status: 0, stdout: '1.0.0\n' };
      throw new Error(`Unexpected mise invocation: ${args.join(' ')}`);
    }
    if (command === 'chezmoi') return { status: 0 };
    if (command === installed.opencodeBinary && args.join(' ') === '--standalone auth import') {
      importedInput = options.input;
      return { status: 0, stdout: 'Imported 1 credentials' };
    }
    throw new Error(`Unexpected command: ${command}`);
  };
  const services = [];
  await setup('openchamber', {
    platform: 'linux',
    env,
    providers: () => {},
    execute,
    fetchImpl: async url => {
      if (url === 'https://api.github.com/repos/rasyidrafi/openchamber/releases?per_page=100') {
        return Response.json([{ tag_name: 'v1.0.0-c.1' }]);
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    service: (app, options) => services.push({ app, options }),
    log: message => logs.push(message),
    warn: message => logs.push(message),
    credentialsFile,
    voiceKeysFile,
  });
  assert.deepEqual(JSON.parse(importedInput), credentials);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, '.config', 'openchamber', 'voice-keys.json'), 'utf8')), { openaiCompatibleOrigins: [], stt: 'dummy-transcribe-secret' });
  assert.ok(calls.every(call => !call.options?.env || !Object.hasOwn(call.options.env, 'OPENCODE_CREDENTIALS_KEY')));
  assert.equal(services.length, 1);
  assert.equal(services[0].app, 'openchamber');
  assert.equal(services[0].options.opencodeBinary, installed.opencodeBinary);
  assert.ok(!Object.hasOwn(services[0].options.env, 'OPENCODE_CREDENTIALS_KEY'));
  assert.ok(logs.some(message => message.includes('Imported 1 OpenCode credential')));
  assert.ok(logs.some(message => message.includes('Imported 1 OpenChamber voice key')));
  assert.ok(!logs.join('\n').includes(credentialsKey));
  assert.ok(!logs.join('\n').includes('dummy-secret'));
  assert.ok(!logs.join('\n').includes('dummy-transcribe-secret'));
});

test('openchamber:setup does not start the service when the encrypted bundle cannot be decrypted', async t => {
  const { directory, dataHome } = credentialDataHome(t);
  const { file: credentialsFile } = encryptedCredentialsFixture(t, 'different-key');
  const installed = installedPrefix(t);
  let serviceCalled = false;
  await assert.rejects(setup('openchamber', {
    platform: 'linux',
    env: { PATH: '/original', HOME: directory, XDG_DATA_HOME: dataHome, OPENCODE_CREDENTIALS_KEY: credentialsKey },
    execute: (command, args) => {
      if (command === 'mise' && args.includes('prefix')) return { status: 0, stdout: installed.prefix };
      if (command === 'mise' && args.includes('view')) return { status: 0, stdout: '1.0.0\n' };
      return { status: 0 };
    },
    fetchImpl: async () => Response.json([{ tag_name: 'v1.0.0-c.1' }]),
    providers: () => {},
    service: () => { serviceCalled = true; },
    log: () => {}, warn: () => {},
    credentialsFile,
  }), /Could not decrypt OpenCode credentials/);
  assert.equal(serviceCalled, false);
});
