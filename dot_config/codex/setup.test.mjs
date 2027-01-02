import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from './setup.mjs';

function fixture(t) {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-setup-'));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const directory = path.join(prefix, 'lib/node_modules/@openai/codex');
  const binary = path.join(prefix, 'bin/codex');
  const catalog = path.join(prefix, '.codex/rawroute-models.json');
  return { prefix, binary, catalog, install() {
    fs.mkdirSync(directory, { recursive: true });
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: '@openai/codex', version: '1.0.0', bin: { codex: 'bin/codex.js' } }));
    fs.mkdirSync(path.join(directory, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(directory, 'bin/codex.js'), '');
    fs.writeFileSync(binary, '');
  } };
}
for (const present of [false, true]) test(`Codex ${present ? 'reuses' : 'installs'} npm package and restarts using its exact binary`, t => {
  const f = fixture(t);
  if (present) f.install();
  const calls = [];
  setup({ platform: 'linux', env: { HOME: f.prefix }, log: () => {}, warn: () => {}, execute: (command, args) => {
    calls.push([command, args]);
    assert.notEqual(command, f.binary);
    if (args.includes('prefix')) return { status: 0, stdout: f.prefix };
    if (args.includes('view')) return { status: 0, stdout: '1.0.0\n' };
    f.install(); return { status: 0 };
  }, service: (app, options) => { assert.equal(app, 'codex'); assert.equal(options.codexBinary, f.binary); calls.push(['service']); } });
  assert.equal(calls.length, present ? 4 : 5);
  assert.deepEqual(calls.at(-2), ['chezmoi', ['--destination', f.prefix, '--no-tty', 'apply', '--force', path.join(f.prefix, '.codex')]]);
  assert.ok(!fs.existsSync(f.catalog));
  if (!present) assert.deepEqual(calls[2][1], ['exec', '--', 'npm', 'install', '-g', '@openai/codex@1.0.0']);
});
test('Codex upgrades the installed CLI without generating a catalog', t => {
  const f = fixture(t);
  f.install();
  fs.writeFileSync(path.join(f.prefix, 'lib/node_modules/@openai/codex/package.json'), JSON.stringify({ name: '@openai/codex', version: '0.9.0', bin: { codex: 'bin/codex.js' } }));
  const calls = [];
  setup({ platform: 'linux', env: { HOME: f.prefix }, log: () => {}, warn: () => {}, execute: (command, args) => {
    calls.push([command, args]);
    assert.notEqual(command, f.binary);
    if (args.includes('prefix')) return { status: 0, stdout: f.prefix };
    if (args.includes('view')) return { status: 0, stdout: '1.0.0\n' };
    f.install(); return { status: 0 };
  }, service: () => calls.push(['service']) });
  assert.ok(calls.some(([command, args]) => command === 'mise' && args.includes('@openai/codex@1.0.0')));
  assert.ok(!fs.existsSync(f.catalog));
});

test('installation failure prevents daemon setup', t => {
  const f = fixture(t);
  assert.throws(() => setup({ platform: 'linux', env: {}, log: () => {}, warn: () => {}, execute: (cmd, args) => args.includes('prefix') ? { status: 0, stdout: f.prefix } : { status: 1 }, service: () => assert.fail('service called') }), /Failed to install/);
});

test('unsupported systems fail before invoking npm or restarting the service', () => {
  for (const [platform, env] of [['win32', {}], ['android', {}], ['linux', { TERMUX_VERSION: '1' }]]) {
    assert.throws(() => setup({ platform, env, execute: () => assert.fail('npm invoked'), service: () => assert.fail('service invoked') }), /not supported/);
  }
});
