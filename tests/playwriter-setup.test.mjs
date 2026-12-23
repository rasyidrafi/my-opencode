import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from '../dot_config/services/playwriter-setup.mjs';

test('Playwriter installs when missing and starts or restarts its relay on every setup', t => {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'playwriter-setup-test-'));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const pkg = path.join(prefix, 'lib/node_modules/playwriter');
  const binary = path.join(prefix, 'bin/playwriter');
  const calls = [];
  const execute = (command, args) => {
    calls.push([command, ...args]);
    if (command === binary) return { status: 0 };
    assert.equal(command, 'mise');
    if (args.includes('prefix')) return { status: 0, stdout: prefix };
    if (args.includes('view')) return { status: 0, stdout: '0.16.0\n' };
    assert.ok(args.includes('playwriter@0.16.0'));
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'playwriter', version: '0.16.0', bin: { playwriter: 'bin.js' } }));
    fs.writeFileSync(path.join(pkg, 'bin.js'), '');
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, '');
    return { status: 0 };
  };
  const options = { platform: 'linux', env: { HOME: prefix }, execute };
  setup(options);
  setup(options);
  assert.equal(calls.filter(call => call.includes('install')).length, 1);
  assert.deepEqual(calls.filter(call => call[0] === binary), [[binary, 'serve', 'restart'], [binary, 'serve', 'restart']]);
});
