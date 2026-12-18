import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { setup, openchamberAddresses } from './setup.mjs';

const PAIRING_URL = 'openchamber://connect?v=2&p=fake-pairing-link';

// Wrap an existing fake execute so the post-restart pairing steps succeed
// without changing what the older tests record or assert.
function withOnlinePairing(base) {
  return (command, args, options) => {
    if (command === 'openchamber' && args[0] === 'status') {
      return { status: 0, stdout: JSON.stringify({ instances: [{ port: 3563 }] }) };
    }
    if (command === 'openchamber' && args[0] === 'connect-url') {
      return { status: 0, stdout: JSON.stringify({ connectUrl: PAIRING_URL, expiresAt: '2026-12-18T06:00:00.000Z' }) };
    }
    return base(command, args, options);
  };
}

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
  setup('openchamber', { platform: 'linux', configureProxy: () => {}, wait: () => {}, env: { PATH: '/usr/bin' }, execute: withOnlinePairing((command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'mise') return { status: 0, stdout: fixture.listing };
    if (args[0] === 'startup') return { status: 0, stdout: JSON.stringify({ enabled: false }) };
    return { status: 0 };
  }) });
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
  setup('openchamber', { platform: 'linux', configureProxy: () => {}, wait: () => {}, env: { PATH: '/usr/bin' }, execute: withOnlinePairing((command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'mise') return { status: 0, stdout: JSON.stringify({ opencode: [{ version: '2.3.0', installed: true, install_path: installPath }] }) };
    if (args[0] === 'startup') return { status: 0, stdout: JSON.stringify({ enabled: false }) };
    return { status: 0 };
  }) });
  assert.equal(calls.at(-1).options.env.OPENCODE_BINARY, fs.realpathSync(binary));
});

test('Linux OpenChamber setup leaves the environment alone without a global OpenCode', () => {
  const calls = [];
  const env = { PATH: '/usr/bin', OPENCODE_BINARY: '/custom/opencode' };
  setup('openchamber', { platform: 'linux', configureProxy: () => {}, wait: () => {}, env, execute: withOnlinePairing((command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'mise') return { status: 0, stdout: '{}' };
    if (args[0] === 'startup') return { status: 0, stdout: JSON.stringify({ enabled: false }) };
    return { status: 0 };
  }) });
  assert.equal(calls[0].command, 'mise');
  assert.equal(calls.at(-1).options.env.OPENCODE_BINARY, '/custom/opencode');
});

test('Linux OpenChamber uses the explicit npm global OpenCode for the service', () => {
  const calls = [];
  setup('openchamber', { platform: 'linux', configureProxy: () => {}, wait: () => {}, env: { PATH: '/node/bin' }, opencodeBinary: '/node/bin/opencode', execute: withOnlinePairing((command, args, options) => {
    calls.push({ command, args, options });
    if (args[0] === 'startup' && args[1] === 'status') return { status: 0, stdout: '{"enabled":false}' };
    return { status: 0 };
  }) });
  assert.ok(calls.every(call => call.command !== 'mise'));
  assert.equal(calls.at(-1).options.env.OPENCODE_BINARY, '/node/bin/opencode');
});

test('Linux existing OpenChamber setup schedules the update, waits for it, and prints the pairing link in this terminal', t => {
  const fixture = fakeGlobalOpencode(t);
  const calls = [];
  let unitChecks = 0;
  const env = {
    HOME: '/home/user', XDG_RUNTIME_DIR: '/run/user/1000', PATH: '/home/user/.local/bin',
    OPENCODE_BINARY: '/old/opencode/2.2.6/node_modules/.bin/opencode',
    OPENCODE_CREDENTIALS_KEY: 'test-credentials-key',
  };
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    setup('openchamber', { platform: 'linux', configureProxy: () => {}, wait: () => {}, env, execute: (command, args, options) => {
      calls.push({ command, args, options });
      if (command === 'mise') return { status: 0, stdout: fixture.listing };
      if (command === 'systemctl' && args[1] === 'is-active') {
        unitChecks++;
        return { status: unitChecks < 3 ? 0 : 3, stdout: unitChecks < 3 ? 'active\n' : 'inactive\n' };
      }
      if (command === 'systemctl' && args[1] === 'is-failed') return { status: 1, stdout: 'inactive\n' };
      if (args[0] === 'startup') return { status: 0, stdout: JSON.stringify({ enabled: true }) };
      if (args[0] === 'status') return { status: 0, stdout: JSON.stringify({ instances: [{ port: 3563 }] }) };
      if (args[0] === 'connect-url') return { status: 0, stdout: JSON.stringify({ connectUrl: PAIRING_URL, expiresAt: '2026-12-18T06:00:00.000Z' }) };
      return { status: 0 };
    } });
  } finally {
    console.log = originalLog;
  }
  assert.deepEqual(calls.slice(0, 3).map(c => [c.command, c.args]), [
    ['mise', ['ls', '--global', '--json']],
    ['openchamber', ['startup', 'status', '--json']],
    ['systemd-run', calls[2].args],
  ]);
  const scheduled = calls[2];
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
  assert.equal(lines.filter(line => line.includes(PAIRING_URL)).length, 1, 'pairing link printed once, in this terminal');
  assert.ok(calls.some(c => c.command === 'openchamber' && c.args[0] === 'connect-url' && c.args.includes('--relay') && c.args.includes('--kind') && c.args.includes('hub')));
});

test('deferred OpenChamber setup does the restart without printing a pairing link', () => {
  const calls = [];
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    setup('openchamber', {
      platform: 'linux', configureProxy: () => {}, wait: () => {}, deferred: true,
      env: { PATH: '/usr/bin', OPENCODE_BINARY: '/opencode' },
      execute: (command, args) => {
        calls.push([command, args]);
        if (args[0] === 'status') return { status: 0, stdout: JSON.stringify({ instances: [{ port: 3563 }] }) };
        if (args[0] === 'connect-url') return { status: 0, stdout: JSON.stringify({ connectUrl: PAIRING_URL }) };
        return { status: 0 };
      },
    });
  } finally {
    console.log = originalLog;
  }
  assert.deepEqual(calls, [
    ['openchamber', ['startup', 'disable']],
    ['openchamber', ['stop', '--port', '3000']],
    ['openchamber', ['startup', 'enable', '--port', '3563']],
  ]);
  assert.equal(lines.filter(line => line.includes(PAIRING_URL)).length, 0);
});

test('OpenChamber setup fails clearly when the deferred setup unit fails', () => {
  let unitChecks = 0;
  assert.throws(() => setup('openchamber', {
    platform: 'linux', configureProxy: () => {}, wait: () => {}, env: { PATH: '/usr/bin' }, opencodeBinary: '/opencode',
    execute: (command, args) => {
      if (args[0] === 'startup' && args[1] === 'status') return { status: 0, stdout: '{"enabled":true}' };
      if (command === 'systemctl' && args[1] === 'is-active') {
        unitChecks++;
        return { status: unitChecks < 2 ? 0 : 3, stdout: unitChecks < 2 ? 'active\n' : 'inactive\n' };
      }
      if (command === 'systemctl' && args[1] === 'is-failed') return { status: 0, stdout: 'failed\n' };
      return { status: 0 };
    },
  }), /Deferred OpenChamber setup failed/);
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

test('OpenChamber setup waits for the restarted server, then generates and prints a fresh relay pairing link', () => {
  const calls = [];
  let statusChecks = 0;
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    setup('openchamber', {
      platform: 'linux', configureProxy: () => {}, wait: () => {}, env: { PATH: '/usr/bin' }, opencodeBinary: '/opencode',
      execute: (command, args) => {
        calls.push([command, args]);
        if (args[0] === 'startup' && args[1] === 'status') return { status: 0, stdout: '{"enabled":false}' };
        if (args[0] === 'status') {
          statusChecks++;
          return { status: 0, stdout: JSON.stringify({ instances: statusChecks < 3 ? [] : [{ port: 3563 }] }) };
        }
        if (args[0] === 'connect-url') {
          return { status: 0, stdout: JSON.stringify({ connectUrl: PAIRING_URL, expiresAt: '2026-12-18T06:00:00.000Z', candidates: [{ type: 'relay' }] }) };
        }
        return { status: 0 };
      },
    });
  } finally {
    console.log = originalLog;
  }
  assert.deepEqual(calls.filter(([, args]) => args[0] === 'connect-url'), [['openchamber', ['connect-url', '--port', '3563', '--relay', '--kind', 'hub', '--json']]]);
  assert.ok(calls.findIndex(([, args]) => args[0] === 'connect-url') > calls.findIndex(([, args]) => args[0] === 'startup' && args[1] === 'enable'));
  assert.equal(lines.filter(line => line.includes(PAIRING_URL)).length, 1);
});

test('OpenChamber setup fails clearly when the restarted server never comes up', () => {
  assert.throws(() => setup('openchamber', {
    platform: 'linux', configureProxy: () => {}, wait: () => {}, env: {}, opencodeBinary: '/opencode',
    execute: (command, args) => {
      if (args[0] === 'startup' && args[1] === 'status') return { status: 0, stdout: '{"enabled":false}' };
      if (args[0] === 'status') return { status: 0, stdout: JSON.stringify({ instances: [] }) };
      return { status: 0 };
    },
  }), /did not come up on port 3563/);
});

test('OpenChamber setup fails clearly when generating the pairing link fails', () => {
  for (const result of [
    { status: 1, stderr: 'relay unavailable' },
    { status: 0, stdout: 'not json' },
    { status: 0, stdout: JSON.stringify({ connectUrl: 'https://example.invalid' }) },
  ]) {
    assert.throws(() => setup('openchamber', {
      platform: 'linux', configureProxy: () => {}, wait: () => {}, env: {}, opencodeBinary: '/opencode',
      execute: (command, args) => {
        if (args[0] === 'startup' && args[1] === 'status') return { status: 0, stdout: '{"enabled":false}' };
        if (args[0] === 'status') return { status: 0, stdout: JSON.stringify({ instances: [{ port: 3563 }] }) };
        if (args[0] === 'connect-url') return result;
        return { status: 0 };
      },
    }), /generating its online pairing link failed/);
  }
});

test('Codex stops, updates the daemon package from the CLI, and starts through the selected npm executable', () => {
  const calls = [];
  setup('codex', { platform: 'linux', env: {}, codexBinary: '/npm/bin/codex', execute: (command, args) => { calls.push([command, args]); return { status: 0 }; } });
  assert.deepEqual(calls, [['/npm/bin/codex', ['app-server', 'daemon', 'stop']], ['/npm/bin/codex', ['app-server', 'daemon', 'update', '--from-cli', '-y']], ['/npm/bin/codex', ['app-server', 'daemon', 'start']]]);
});
