import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup } from './setup.mjs';

test('wraps the official command, reloads and restarts, and remains idempotent', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-setup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = path.join(home, '.config');
  fs.mkdirSync(path.join(config, 'openclaw'), { recursive: true });
  fs.writeFileSync(path.join(config, 'openclaw/service.sh'), '');
  const fragment = path.join(home, 'gateway.service');
  fs.writeFileSync(fragment, '[Service]\nExecStart=/usr/bin/node /opt/openclaw.js gateway --port 18789\n');
  const override = path.join(config, 'systemd/user/openclaw-gateway.service.d/my-opencode-environment.conf');
  const calls = [];
  const execute = (command, args) => {
    calls.push(args);
    if (args.includes('--property=FragmentPath')) return { status: 0, stdout: fragment };
    if (args.includes('--property=DropInPaths')) return { status: 0, stdout: fs.existsSync(override) ? override : '' };
    return { status: 0 };
  };
  const options = { platform: 'linux', env: { HOME: home }, execute };
  setup(options);
  const first = fs.readFileSync(override, 'utf8');
  assert.match(first, /ExecStart=\/bin\/sh .*\/usr\/bin\/node \/opt\/openclaw.js gateway --port 18789/);
  setup(options);
  assert.equal(fs.readFileSync(override, 'utf8'), first);
  assert.deepEqual(calls.slice(-2), [['--user', 'daemon-reload'], ['--user', 'restart', 'openclaw-gateway.service']]);
});

test('refuses to override another ExecStart drop-in', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-setup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.config/openclaw'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config/openclaw/service.sh'), '');
  const fragment = path.join(home, 'unit');
  const dropin = path.join(home, 'other.conf');
  fs.writeFileSync(fragment, '[Service]\nExecStart=/usr/bin/openclaw gateway\n');
  fs.writeFileSync(dropin, '[Service]\nExecStart=\nExecStart=/other\n');
  const execute = (_, args) => ({ status: 0, stdout: args.includes('--property=FragmentPath') ? fragment : dropin });
  assert.throws(() => setup({ platform: 'linux', env: { HOME: home }, execute }), /Another drop-in/);
});
