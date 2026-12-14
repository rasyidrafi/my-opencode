import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup, isPaired } from './setup.mjs';

const latest = '0.12.0';
const installerUrl = 'https://downloads.capy.ai/stable/dock/install.sh';
const latestUrl = 'https://downloads.capy.ai/stable/dock/latest';
const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));

function harness(t, { installed, paired = true, active = true, latestVersion = latest, unit = 'unit v1', installedUnit, exitBeforePairing = false, deployed = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'capy-setup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const binary = path.join(home, '.capy', 'bin', 'capy');
  const credentialPath = path.join(home, '.capy', 'dock', 'credential.json');
  const unitPath = path.join(home, '.config', 'systemd', 'user', 'capy-dock.service');
  const calls = [];
  const state = { installed, active, unit };

  function write(file, contents) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }

  if (installed) write(binary, '');
  if (deployed) {
    write(path.join(home, '.config/capy/service.sh'), '#!/bin/bash\n');
    write(path.join(home, '.config/systemd/user/capy-dock.service.d/10-my-opencode-env.conf'), '[Service]\n');
  }
  if (paired) write(credentialPath, JSON.stringify({ version: 1, deviceId: 'device_1', token: 'capyd_token', name: 'host' }));
  if (installedUnit !== undefined) write(unitPath, installedUnit);

  const execute = (command, args) => {
    calls.push([command, args]);
    if (command === 'curl' && args.at(-1) === latestUrl) return { status: 0, stdout: `${latestVersion}\n` };
    if (command === 'curl') return { status: 0, stdout: '' };
    if (command === 'sh') {
      state.installed = latestVersion;
      write(binary, '');
      return { status: 0 };
    }
    if (command === binary && args.join(' ') === 'dock version') return { status: 0, stdout: `${state.installed}\n` };
    if (command === binary && args.join(' ') === 'dock service install') {
      write(unitPath, state.unit);
      state.active = true;
      return { status: 0 };
    }
    if (command === 'systemctl' && args.at(-1) === 'capy-dock.service') {
      if (args.includes('is-active')) return { status: state.active ? 0 : 3 };
      if (args.includes('restart')) { state.active = true; return { status: 0 }; }
    }
    throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
  };

  const spawn = () => {
    const listeners = [];
    const child = {
      once(event, handler) { if (event === 'exit') listeners.push(handler); return child; },
      kill(signal) {
        assert.equal(signal, 'SIGINT');
        for (const handler of listeners) handler(0, signal);
        return true;
      },
    };
    if (exitBeforePairing) setImmediate(() => { for (const handler of listeners) handler(130, null); });
    else setImmediate(() => write(credentialPath, JSON.stringify({ version: 1, deviceId: 'device_1', token: 'capyd_token', name: 'host' })));
    return child;
  };

  return {
    calls, state, home, binary, credentialPath, unitPath, write, execute,
    run: () => setup({ platform: 'linux', env: { HOME: home }, execute, spawn, log: () => {}, sleep: yieldToEventLoop, pairingTimeoutMs: 5000 }),
    args: () => calls.map(([, args]) => args.join(' ')),
    ran: (needle) => calls.some(([command, args]) => command === needle || args.join(' ').includes(needle)),
  };
}

test('installs the latest CLI, pairs, installs the service, and restarts the running service', async (t) => {
  const f = harness(t, { installed: undefined, paired: false, active: true, installedUnit: 'unit v1', unit: 'unit v1' });
  await f.run();
  assert.ok(f.ran(installerUrl));
  assert.ok(f.calls.some(([command, args]) => command === 'sh' && args.at(-1) === '--no-modify-path'));
  assert.ok(f.calls.some(([command, args]) => command === f.binary && args.join(' ') === 'dock service install'));
  assert.ok(f.calls.some(([command, args]) => command === 'systemctl' && args.join(' ') === '--user restart capy-dock.service'));
  assert.equal(isPaired(f.credentialPath), true);
});

test('skips the download when the installed version is current and lets the installer restart a rewritten unit', async (t) => {
  const f = harness(t, { installed: latest, paired: true, active: true, installedUnit: 'unit v1', unit: 'unit v2' });
  await f.run();
  assert.equal(f.calls.filter(([command]) => command === 'sh').length, 0);
  assert.ok(!f.args().some((args) => args.includes('restart')));
  assert.ok(f.ran('dock service install'));
});

test('starts the service without restarting it when it was stopped', async (t) => {
  const f = harness(t, { installed: latest, paired: true, active: false, installedUnit: 'unit v1', unit: 'unit v1' });
  await f.run();
  assert.ok(!f.args().some((args) => args.includes('restart')));
  assert.equal(f.state.active, true);
});

test('does not run capy dock on a machine that is already paired', async (t) => {
  const f = harness(t, { installed: latest, paired: true, installedUnit: 'unit v1' });
  let spawned = false;
  await setup({ platform: 'linux', env: { HOME: f.home }, execute: f.execute, spawn: () => { spawned = true; }, log: () => {}, sleep: yieldToEventLoop });
  assert.equal(spawned, false);
});

test('fails when capy dock exits before this machine is paired', async (t) => {
  const f = harness(t, { installed: latest, paired: false, exitBeforePairing: true });
  await assert.rejects(f.run(), /exited before this machine was paired/);
});

test('requires the deployed service wrapper and systemd drop-in before installing the service', async (t) => {
  const f = harness(t, { installed: latest, paired: true, deployed: false });
  await assert.rejects(f.run(), /run chezmoi apply/);
  assert.ok(!f.ran('dock service install'));
});

test('fails when the installer does not create the CLI', async (t) => {
  const f = harness(t, { installed: undefined, paired: true });
  await assert.rejects(setup({
    platform: 'linux',
    env: { HOME: f.home },
    log: () => {},
    sleep: yieldToEventLoop,
    execute: (command, args) => ({ status: 0, stdout: args.at(-1) === latestUrl ? `${latest}\n` : '' }),
    spawn: () => assert.fail('spawned capy dock'),
  }), /did not create/);
});

test('rejects unsupported platforms and Termux before any network access', async () => {
  for (const [platform, env] of [['win32', {}], ['darwin', {}], ['android', {}], ['linux', { TERMUX_VERSION: '1' }]]) {
    await assert.rejects(setup({ platform, env, execute: () => assert.fail('network access'), spawn: () => assert.fail('spawned capy dock') }), /not supported/);
  }
});

test('treats a revoked device as unpaired', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'capy-setup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const credentialPath = path.join(home, 'credential.json');
  assert.equal(isPaired(credentialPath), false);
  fs.writeFileSync(credentialPath, JSON.stringify({ kind: 'tombstone', deviceId: 'device_1' }));
  assert.equal(isPaired(credentialPath), false);
  fs.writeFileSync(credentialPath, JSON.stringify({ kind: 'credential', token: 'capyd_token' }));
  assert.equal(isPaired(credentialPath), true);
});
