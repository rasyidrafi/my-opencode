import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { uninstall } from './uninstall.mjs';

test('removes managed installation and code-server data in default and custom XDG locations, and is repeatable', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'code-server-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = path.join(home, 'custom-config');
  const unit = path.join(config, 'systemd/user/code-server.service');
  const release = path.join(home, '.local/lib/code-server-4.145.0/bin');
  const bin = path.join(home, '.local/bin/code-server');
  fs.mkdirSync(path.dirname(unit), { recursive: true });
  fs.mkdirSync(release, { recursive: true });
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(unit, '# Managed by mise run code-server:setup\n');
  fs.writeFileSync(path.join(release, 'code-server'), '');
  fs.symlinkSync(path.join(release, 'code-server'), bin);
  fs.mkdirSync(path.join(config, 'code-server'));
  fs.writeFileSync(path.join(config, 'code-server/config.yaml'), 'keep');
  const data = path.join(home, 'custom-data');
  const cache = path.join(home, 'custom-cache');
  const roots = [data, cache, path.join(home, '.config'), path.join(home, '.local/share'), path.join(home, '.cache')];
  for (const root of roots) {
    fs.mkdirSync(path.join(root, 'code-server'), { recursive: true });
    fs.writeFileSync(path.join(root, 'code-server', 'data'), 'remove');
    fs.writeFileSync(path.join(root, 'unrelated'), 'keep');
  }
  const calls = [];
  const options = { env: { HOME: home, XDG_CONFIG_HOME: config, XDG_DATA_HOME: data, XDG_CACHE_HOME: cache }, execute: (cmd, args) => { calls.push([cmd, ...args]); return { status: 0 }; }, log: () => {} };
  uninstall(options);
  uninstall(options);
  assert.deepEqual(calls, [['systemctl', '--user', 'disable', '--now', 'code-server.service'], ['systemctl', '--user', 'daemon-reload']]);
  assert.equal(fs.existsSync(unit), false);
  assert.equal(fs.existsSync(bin), false);
  assert.equal(fs.existsSync(release), false);
  assert.equal(fs.existsSync(path.join(config, 'code-server')), false);
  for (const root of roots) {
    assert.equal(fs.existsSync(path.join(root, 'code-server')), false);
    assert.equal(fs.readFileSync(path.join(root, 'unrelated'), 'utf8'), 'keep');
  }
});

test('refuses to remove an unmanaged service', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'code-server-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const unit = path.join(home, '.config/systemd/user/code-server.service');
  fs.mkdirSync(path.dirname(unit), { recursive: true });
  fs.writeFileSync(unit, 'custom service');
  assert.throws(() => uninstall({ env: { HOME: home }, log: () => {} }), /unmanaged service/);
  assert.equal(fs.readFileSync(unit, 'utf8'), 'custom service');
});

test('refuses an unmanaged binary and does not remove releases', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'code-server-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, '.local/bin/code-server');
  const release = path.join(home, '.local/lib/code-server-1.0');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.mkdirSync(release, { recursive: true });
  fs.writeFileSync(bin, 'custom binary');
  assert.throws(() => uninstall({ env: { HOME: home }, log: () => {} }), /unmanaged binary/);
  assert.equal(fs.existsSync(release), true);
});
