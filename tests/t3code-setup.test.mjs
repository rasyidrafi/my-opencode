import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { connect, setup } from '../dot_config/t3code/setup.mjs';

function mockInstallerExecute(home, calls, installed = false, legacyUnit = false) {
  const launcher = path.join(home, '.local/bin/t3');
  const wrapper = path.join(home, '.config/t3code/service.sh');
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  fs.writeFileSync(wrapper, '');
  fs.writeFileSync(path.join(path.dirname(wrapper), 'connect-env.sh'), '');
  return (command, args, options) => {
    calls.push([command, ...args]);
    if (args[0] === 'status') return { status: 0, stdout: JSON.stringify({ service: { supported: true, installed } }) };
    if (command === 'systemctl') {
      const override = fs.readFileSync(path.join(home, '.config/systemd/user/t3code.service.d/secrets-loader.conf'), 'utf8');
      assert.match(override, /^# Managed self-hosted T3 Connect\n/);
      assert.ok(override.endsWith(`ExecStart=/bin/sh "${wrapper}" "${launcher}" __service-launcher\n`));
      if (args[1] === 'show') return { status: 0, stdout: legacyUnit ? 'loaded\n' : 'not-found\n' };
    }
    if (command === 'sh') {
      assert.equal(options.env.T3CODE_INSTALL_BIN_DIR, path.join(home, '.local/bin'));
      assert.equal(options.env.T3CODE_HOME, path.join(home, '.t3'));
      fs.mkdirSync(path.dirname(launcher), { recursive: true });
      fs.writeFileSync(launcher, '#!/bin/sh\necho t3 test\n', { mode: 0o755 });
    }
    return { status: 0 };
  };
}

test('installs the CLI and service on first setup', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  try {
    const calls = [];
    setup({
      platform: 'linux',
      env: { HOME: home },
      execute: mockInstallerExecute(home, calls),
    });
    assert.equal(calls.length, 7);
    assert.equal(calls[0][0], 'curl');
    assert.ok(calls[0].includes('https://t3.codes/install.sh'));
    assert.equal(calls[1][0], 'sh');
    assert.deepEqual(calls[2], [path.join(home, '.local/bin/t3'), 'status', '--json']);
    assert.deepEqual(calls[3], [path.join(home, '.local/bin/t3'), 'service', 'install']);
    assert.deepEqual(calls[4], ['systemctl', '--user', 'daemon-reload']);
    assert.deepEqual(calls[5], [path.join(home, '.local/bin/t3'), 'service', 'restart']);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('migrates an existing service once and retires the deployment test service', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  try {
    const launcher = path.join(home, '.local/bin/t3');
    fs.mkdirSync(path.dirname(launcher), { recursive: true });
    fs.writeFileSync(launcher, '');
    const calls = [];
    const options = { platform: 'linux', env: { HOME: home }, execute: mockInstallerExecute(home, calls, true, true) };
    setup(options);
    const showLegacy = ['systemctl', '--user', 'show', 't3-self-host-connect.service', '--property=LoadState', '--value'];
    assert.deepEqual(calls.slice(2), [
      [launcher, 'status', '--json'],
      [launcher, 'connect', 'logout'],
      ['systemctl', '--user', 'daemon-reload'],
      [launcher, 'service', 'restart'],
      showLegacy,
      ['systemctl', '--user', 'disable', '--now', 't3-self-host-connect.service'],
    ]);
    calls.length = 0;
    setup({ ...options, execute: mockInstallerExecute(home, calls, true) });
    assert.deepEqual(calls.slice(2), [
      [launcher, 'status', '--json'],
      ['systemctl', '--user', 'daemon-reload'],
      [launcher, 'service', 'restart'],
      showLegacy,
    ]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('reconnects when the relay revokes a cached link and leaves a healthy link alone', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home };
  setup({ platform: 'linux', env, execute: mockInstallerExecute(home, []) });
  const linked = { desired: true, linked: true, authenticated: true, revoked: false };
  const reachable = { ...linked, reachability: { status: 'reachable' } };
  const calls = [];
  const states = [linked, { ...linked, revoked: true }, reachable, reachable];
  const execute = (command, args) => {
    const operation = command === '/bin/sh' ? args.slice(3).join(' ') : args.join(' ');
    calls.push(operation);
    return { status: 0, stdout: operation === 'status --json' ? JSON.stringify(states.shift()) : '' };
  };
  await connect({ platform: 'linux', env, execute });
  assert.deepEqual(calls, [
    'status --json', 'service restart', 'status --json', 'logout',
    'link --headless', 'service restart', 'status --json',
  ]);
  calls.length = 0;
  await connect({ platform: 'linux', env, execute });
  assert.deepEqual(calls, ['status --json']);
});

test('installs a missing service when the CLI is already present', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  try {
    const launcher = path.join(home, '.local/bin/t3');
    fs.mkdirSync(path.dirname(launcher), { recursive: true });
    fs.writeFileSync(launcher, '');
    const calls = [];
    setup({ platform: 'linux', env: { HOME: home }, execute: mockInstallerExecute(home, calls) });
    assert.deepEqual(calls.slice(2), [
      [launcher, 'status', '--json'],
      [launcher, 'service', 'install'],
      ['systemctl', '--user', 'daemon-reload'],
      [launcher, 'service', 'restart'],
      ['systemctl', '--user', 'show', 't3-self-host-connect.service', '--property=LoadState', '--value'],
    ]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('launches the service and link command with the self-hosted config and managed secrets', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.config/secrets'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config/secrets/load.sh'), 'export RAWROUTE_LOCAL_API_KEY=fixture\n');
  const launch = path.join(home, 't3');
  fs.writeFileSync(launch, `#!/bin/sh
[ "$RAWROUTE_LOCAL_API_KEY" = fixture ] &&
[ "$T3CODE_HOSTED_APP_URL" = https://t3.r45.qzz.io ] &&
[ "$T3CODE_RELAY_URL" = https://relay.r45.qzz.io ] &&
[ "$T3CODE_CLERK_JWT_TEMPLATE" = t3-relay ] &&
case "$T3CODE_CLERK_PUBLISHABLE_KEY" in pk_live_*) true ;; *) false ;; esac &&
[ -n "$T3CODE_CLERK_CLI_OAUTH_CLIENT_ID" ] || exit 1
printf '%s\\n' "$@"
`, { mode: 0o755 });
  const wrapper = new URL('../dot_config/t3code/service.sh', import.meta.url).pathname;
  for (const args of [['__service-launcher'], ['connect', 'link', '--headless']]) {
    const result = spawnSync('/bin/sh', [wrapper, launch, ...args], {
      env: { HOME: home, PATH: process.env.PATH, T3CODE_RELAY_URL: 'https://old.example.test' },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split('\n'), args);
  }
});

test('fails when installer does not create launcher and refuses non-linux platforms', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  try {
    assert.throws(
      () => {
        mockInstallerExecute(home, []);
        setup({ platform: 'linux', env: { HOME: home }, execute: () => ({ status: 0 }) });
      },
      /did not create/,
    );
    assert.throws(() => setup({ platform: 'win32', env: { HOME: home } }), /linux/i);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('does not restart the service if the installer fails', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  const calls = [];
  try {
    mockInstallerExecute(home, []);
    assert.throws(() => setup({
      platform: 'linux', env: { HOME: home },
      execute: (command) => { calls.push(command); return { status: command === 'sh' ? 1 : 0 }; },
    }), /failed with status 1/);
    assert.deepEqual(calls, ['curl', 'sh']);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
