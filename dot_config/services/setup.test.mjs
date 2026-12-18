import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { setup, openchamberAddresses } from './setup.mjs';

test('OpenChamber reports local and Tailscale addresses, excluding public addresses', () => {
  const interfaces = { lan: [{ family: 'IPv4', address: '192.168.1.20', internal: false }],
    tail: [{ family: 'IPv4', address: '100.119.104.16', internal: false }],
    public: [{ family: 'IPv4', address: '8.8.8.8', internal: false }] };
  assert.deepEqual(openchamberAddresses(interfaces), ['http://127.0.0.1:3000', 'http://192.168.1.20:3000', 'http://100.119.104.16:3000']);
});
import { fileURLToPath } from 'node:url';

const fakeGlobalOpencode = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-opencode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const installPath = path.join(dir, '2.2.7');
  const binary = path.join(installPath, 'node_modules', '.bin', 'opencode');
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, '#!/bin/sh\n');
  return {
    binary: fs.realpathSync(binary),
    listing: JSON.stringify({ opencode: [{ version: '2.2.7', installed: true, install_path: installPath }] }),
  };
};

test('Linux preserves native startup commands and stops on a failed command', () => {
  const calls = [];
  setup('codex', { platform: 'linux', env: {}, execute: (command, args) => { calls.push([command, args]); return { status: 0 }; } });
  assert.deepEqual(calls, [['codex', ['app-server', 'daemon', 'stop']], ['codex', ['app-server', 'daemon', 'update', '--from-cli', '-y']], ['codex', ['app-server', 'daemon', 'start']]]);
  let count = 0;
  assert.throws(() => setup('openchamber', { platform: 'linux', env: {}, execute: command => {
    count++;
    return command === 'mise' ? { status: 0, stdout: '{}' } : { status: 1 };
  } }), /startup status failed/);
  assert.equal(count, 2);
});

test('Linux first-time OpenChamber setup resolves global OpenCode and runs the enable sequence directly', t => {
  const fixture = fakeGlobalOpencode(t);
  const calls = [];
  setup('openchamber', { platform: 'linux', configureProxy: () => {}, env: { PATH: '/usr/bin' }, execute: (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'mise') return { status: 0, stdout: fixture.listing };
    if (args[0] === 'startup') return { status: 0, stdout: JSON.stringify({ enabled: false }) };
    return { status: 0 };
  } });
  assert.deepEqual(calls.map(c => [c.command, c.args]), [
    ['mise', ['ls', '--global', '--json']],
    ['openchamber', ['startup', 'status', '--json']],
    ['openchamber', ['startup', 'disable']],
    ['openchamber', ['stop', '--port', '3000']],
    ['openchamber', ['startup', 'enable', '--port', '3563']],
  ]);
  assert.equal(calls.at(-1).options.env.OPENCODE_BINARY, fixture.binary);
  assert.equal(calls.at(-1).options.env.PATH, '/usr/bin');
  assert.equal(calls.at(-1).options.env.OPENCHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS, 'true');
});

test('Linux OpenChamber setup resolves the current Mise npm bin layout', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-opencode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const installPath = path.join(dir, '2.3.0');
  const binary = path.join(installPath, 'bin', 'opencode');
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, '#!/bin/sh\n');
  const calls = [];
  setup('openchamber', { platform: 'linux', configureProxy: () => {}, env: { PATH: '/usr/bin' }, execute: (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'mise') return { status: 0, stdout: JSON.stringify({ opencode: [{ version: '2.3.0', installed: true, install_path: installPath }] }) };
    if (args[0] === 'startup') return { status: 0, stdout: JSON.stringify({ enabled: false }) };
    return { status: 0 };
  } });
  assert.equal(calls.at(-1).options.env.OPENCODE_BINARY, fs.realpathSync(binary));
});

test('Linux OpenChamber setup leaves the environment alone without a global OpenCode', () => {
  const calls = [];
  const env = { PATH: '/usr/bin', OPENCODE_BINARY: '/custom/opencode' };
  setup('openchamber', { platform: 'linux', configureProxy: () => {}, env, execute: (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'mise') return { status: 0, stdout: '{}' };
    if (args[0] === 'startup') return { status: 0, stdout: JSON.stringify({ enabled: false }) };
    return { status: 0 };
  } });
  assert.equal(calls[0].command, 'mise');
  assert.equal(calls.at(-1).options.env.OPENCODE_BINARY, '/custom/opencode');
});

test('Linux OpenChamber uses the explicit npm global OpenCode for the service', () => {
  const calls = [];
  setup('openchamber', { platform: 'linux', configureProxy: () => {}, env: { PATH: '/node/bin' }, opencodeBinary: '/node/bin/opencode', execute: (command, args, options) => {
    calls.push({ command, args, options });
    if (args[0] === 'startup' && args[1] === 'status') return { status: 0, stdout: '{"enabled":false}' };
    return { status: 0 };
  } });
  assert.ok(calls.every(call => call.command !== 'mise'));
  assert.equal(calls.at(-1).options.env.OPENCODE_BINARY, '/node/bin/opencode');
});

test('Linux existing OpenChamber setup schedules the update asynchronously with global OpenCode', t => {
  const fixture = fakeGlobalOpencode(t);
  const calls = [];
  const env = {
    HOME: '/home/user', XDG_RUNTIME_DIR: '/run/user/1000', PATH: '/home/user/.local/bin',
    OPENCODE_BINARY: '/old/opencode/2.2.6/node_modules/.bin/opencode',
    OPENCODE_CREDENTIALS_KEY: 'test-credentials-key',
  };
  setup('openchamber', { platform: 'linux', configureProxy: () => {}, env, execute: (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'mise') return { status: 0, stdout: fixture.listing };
    if (args[0] === 'startup') return { status: 0, stdout: JSON.stringify({ enabled: true }) };
    return { status: 0 };
  } });
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].args, ['ls', '--global', '--json']);
  assert.deepEqual(calls[1].args, ['startup', 'status', '--json']);
  const scheduled = calls[2];
  assert.equal(scheduled.command, 'systemd-run');
  assert.equal(scheduled.args[0], '--user');
  assert.ok(scheduled.args.includes('--on-active=5s'));
  assert.ok(scheduled.args.includes('--timer-property=AccuracySec=1us'));
  assert.ok(scheduled.args.includes('--collect'));
  assert.equal(scheduled.args.at(-3), 'openchamber');
  assert.equal(scheduled.args.at(-4), fileURLToPath(new URL('./setup.mjs', import.meta.url)));
  const environmentFile = scheduled.args.at(-1);
  assert.equal(environmentFile.startsWith('/run/user/1000/openchamber-setup-'), true);
  assert.equal(scheduled.options.env.OPENCODE_BINARY, fixture.binary);
  assert.equal(scheduled.options.env.OPENCHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS, 'true');
  assert.ok(!Object.hasOwn(scheduled.options.env, 'OPENCODE_CREDENTIALS_KEY'));
  const written = JSON.parse(fs.readFileSync(environmentFile, 'utf8'));
  assert.equal(written.OPENCODE_BINARY, fixture.binary);
  assert.equal(written.OPENCHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS, 'true');
  assert.ok(!Object.hasOwn(written, 'OPENCODE_CREDENTIALS_KEY'));
  assert.notEqual(written.OPENCODE_BINARY, env.OPENCODE_BINARY);
  t.after(() => fs.rmSync(path.dirname(environmentFile), { recursive: true, force: true }));
});

test('Linux reports failure to schedule an existing OpenChamber setup', t => {
  const fixture = fakeGlobalOpencode(t);
  let call = 0;
  assert.throws(() => setup('openchamber', { platform: 'linux', env: {}, execute: command => {
    call++;
    if (command === 'mise') return { status: 0, stdout: fixture.listing };
    return call === 2 ? { status: 0, stdout: '{"enabled":true}' } : { status: 1 };
  } }), /Could not schedule/);
  assert.equal(call, 3);
});

test('Codex stops, updates the daemon package from the CLI, and starts through the selected npm executable', () => {
  const calls = [];
  setup('codex', { platform: 'linux', env: {}, codexBinary: '/npm/bin/codex', execute: (command, args) => { calls.push([command, args]); return { status: 0 }; } });
  assert.deepEqual(calls, [['/npm/bin/codex', ['app-server', 'daemon', 'stop']], ['/npm/bin/codex', ['app-server', 'daemon', 'update', '--from-cli', '-y']], ['/npm/bin/codex', ['app-server', 'daemon', 'start']]]);
});
