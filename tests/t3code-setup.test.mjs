import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from '../dot_config/t3code/setup.mjs';

function mockInstallerExecute(home, calls, installed = false) {
  const launcher = path.join(home, '.local/bin/t3');
  const wrapper = path.join(home, '.config/t3code/service.sh');
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  fs.writeFileSync(wrapper, '');
  return (command, args, options) => {
    calls.push([command, ...args]);
    if (args[0] === 'status') return { status: 0, stdout: JSON.stringify({ service: { supported: true, installed } }) };
    if (command === 'systemctl') {
      const override = fs.readFileSync(path.join(home, '.config/systemd/user/t3code.service.d/secrets-loader.conf'), 'utf8');
      assert.equal(override, `[Service]\nExecStart=\nExecStart=/bin/sh "${wrapper}" "${launcher}"\n`);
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
    assert.equal(calls.length, 6);
    assert.equal(calls[0][0], 'curl');
    assert.ok(calls[0].includes('https://t3.codes/install.sh'));
    assert.equal(calls[1][0], 'sh');
    assert.deepEqual(calls[2], [path.join(home, '.local/bin/t3'), 'status', '--json']);
    assert.deepEqual(calls[3], [path.join(home, '.local/bin/t3'), 'service', 'install']);
    assert.deepEqual(calls[4], ['systemctl', '--user', 'daemon-reload']);
    assert.deepEqual(calls[5], [path.join(home, '.local/bin/t3'), 'service', 'restart']);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('restarts an existing service without reinstalling the CLI', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  try {
    const launcher = path.join(home, '.local/bin/t3');
    fs.mkdirSync(path.dirname(launcher), { recursive: true });
    fs.writeFileSync(launcher, '');
    const calls = [];
    setup({ platform: 'linux', env: { HOME: home }, execute: mockInstallerExecute(home, calls, true) });
    assert.deepEqual(calls, [
      [launcher, 'status', '--json'],
      ['systemctl', '--user', 'daemon-reload'],
      [launcher, 'service', 'restart'],
    ]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('installs a missing service when the CLI is already present', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  try {
    const launcher = path.join(home, '.local/bin/t3');
    fs.mkdirSync(path.dirname(launcher), { recursive: true });
    fs.writeFileSync(launcher, '');
    const calls = [];
    setup({ platform: 'linux', env: { HOME: home }, execute: mockInstallerExecute(home, calls) });
    assert.deepEqual(calls, [
      [launcher, 'status', '--json'],
      [launcher, 'service', 'install'],
      ['systemctl', '--user', 'daemon-reload'],
      [launcher, 'service', 'restart'],
    ]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('fails when installer does not create launcher and refuses non-linux platforms', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  try {
    assert.throws(
      () => setup({ platform: 'linux', env: { HOME: home }, execute: () => ({ status: 0 }) }),
      /did not create/,
    );
    assert.throws(() => setup({ platform: 'win32', env: { HOME: home } }), /linux/i);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('does not restart the service if the installer fails', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  const calls = [];
  try {
    assert.throws(() => setup({
      platform: 'linux', env: { HOME: home },
      execute: (command) => { calls.push(command); return { status: command === 'sh' ? 1 : 0 }; },
    }), /failed with status 1/);
    assert.deepEqual(calls, ['curl', 'sh']);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
