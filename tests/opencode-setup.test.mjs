import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from '../dot_config/services/opencode-setup.mjs';

test('OpenCode setup applies the model registry even when the CLI is current', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-setup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const prefix = path.join(home, 'node');
  const pkg = path.join(prefix, 'lib/node_modules/@opencode/cli');
  const bin = path.join(prefix, 'bin');
  const calls = [];
  const execute = (command, args, { env }) => {
    assert.equal(env.OPENCODE_CREDENTIALS_KEY, undefined);
    if (command === 'chezmoi') {
      assert.equal(env.MY_OPENCODE_SETUP_CONFIG, 'opencode');
      assert.ok(fs.statSync(path.join(home, '.config/opencode')).isDirectory());
      assert.deepEqual(args, ['--destination', home, '--no-tty', 'apply', '--force',
        path.join(home, '.config/opencode/opencode.json'), path.join(home, '.config/opencode/zen-models/index.js')]);
      calls.push(['configure']);
      return { status: 0 };
    }
    assert.equal(command, 'mise');
    assert.deepEqual(args.slice(0, 3), ['exec', '--', 'npm']);
    calls.push(args.slice(3));
    if (args[3] === 'prefix') return { status: 0, stdout: prefix };
    if (args[3] === 'view') return { status: 0, stdout: '2.3.0' };
    assert.deepEqual(args.slice(3), ['install', '-g', '@opencode/cli@2.3.0']);
    fs.mkdirSync(pkg, { recursive: true });
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@opencode/cli', version: '2.3.0', bin: { opencode: 'cli.js' } }));
    fs.writeFileSync(path.join(pkg, 'cli.js'), '');
    fs.writeFileSync(path.join(bin, 'opencode'), '');
    return { status: 0 };
  };
  const options = { platform: 'linux', env: { HOME: home, OPENCODE_CREDENTIALS_KEY: 'retired' }, execute, log: () => {} };
  setup(options);
  setup(options);
  const check = [['prefix', '-g'], ['view', '@opencode/cli', 'version']];
  assert.deepEqual(calls, [...check, ['install', '-g', '@opencode/cli@2.3.0'], ['configure'], ...check, ['configure']]);
});

test('OpenCode setup rejects Termux before invoking npm and reports installation failures', () => {
  assert.throws(() => setup({ platform: 'linux', env: { TERMUX_VERSION: 'test' }, execute: assert.fail }), /Android\/Termux/);
  assert.throws(() => setup({
    platform: 'linux', env: {}, warn: () => {},
    execute: (_, args) => args.includes('prefix') ? { status: 0, stdout: '/nonexistent/test-prefix' } : { status: 1 },
  }), /Failed to install/);
});
