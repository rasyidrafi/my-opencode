import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from './setup.mjs';

const luna = { slug: 'gpt-6-luna', supported_reasoning_levels: [{ effort: 'max' }], model_messages: { instructions_template: 'official' } };
const astra = { slug: 'gpt-6.3-astra', supported_reasoning_levels: [{ effort: 'persistent' }] };
const bundled = { status: 0, stdout: JSON.stringify({ models: [{ slug: 'other' }, luna, astra] }) };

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
    if (command === f.binary) return bundled;
    if (args.includes('prefix')) return { status: 0, stdout: f.prefix };
    if (args.includes('view')) return { status: 0, stdout: '1.0.0\n' };
    f.install(); return { status: 0 };
  }, service: (app, options) => { assert.equal(app, 'codex'); assert.equal(options.codexBinary, f.binary); calls.push(['service']); } });
  assert.equal(calls.length, present ? 5 : 6);
  assert.deepEqual(calls.at(-3), [f.binary, ['debug', 'models', '--bundled']]);
  assert.deepEqual(calls.at(-2), ['chezmoi', ['--destination', f.prefix, '--no-tty', 'apply', '--force', path.join(f.prefix, '.codex')]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.catalog)), { models: [astra, luna] });
  if (!present) assert.deepEqual(calls[2][1], ['exec', '--', 'npm', 'install', '-g', '@openai/codex@1.0.0']);
});
test('Codex upgrades the installed CLI and replaces the old Luna-only catalog', t => {
  const f = fixture(t);
  f.install();
  fs.writeFileSync(path.join(f.prefix, 'lib/node_modules/@openai/codex/package.json'), JSON.stringify({ name: '@openai/codex', version: '0.9.0', bin: { codex: 'bin/codex.js' } }));
  const calls = [];
  fs.mkdirSync(path.dirname(f.catalog));
  fs.writeFileSync(f.catalog, JSON.stringify({ models: [luna] }));
  setup({ platform: 'linux', env: { HOME: f.prefix }, log: () => {}, warn: () => {}, execute: (command, args) => {
    calls.push([command, args]);
    if (command === f.binary) return bundled;
    if (args.includes('prefix')) return { status: 0, stdout: f.prefix };
    if (args.includes('view')) return { status: 0, stdout: '1.0.0\n' };
    f.install(); return { status: 0 };
  }, service: () => calls.push(['service']) });
  assert.ok(calls.some(([command, args]) => command === 'mise' && args.includes('@openai/codex@1.0.0')));
  assert.deepEqual(JSON.parse(fs.readFileSync(f.catalog)), { models: [astra, luna] });
});

test('failed export or missing required reasoning leaves the previous catalog and daemon untouched', t => {
  const f = fixture(t);
  f.install();
  fs.mkdirSync(path.dirname(f.catalog));
  fs.writeFileSync(f.catalog, 'previous');
  for (const result of [{ status: 1 }, { status: 0, stdout: '{"models":[]}' },
    { status: 0, stdout: JSON.stringify({ models: [luna, { ...astra, supported_reasoning_levels: [] }] }) },
    { status: 0, stdout: JSON.stringify({ models: [{ ...luna, supported_reasoning_levels: [] }] }) }]) {
    assert.throws(() => setup({ platform: 'linux', env: { HOME: f.prefix }, log: () => {},
      execute: (cmd, args) => cmd === f.binary ? result : { status: 0, stdout: args.includes('prefix') ? f.prefix : '1.0.0' },
      service: () => assert.fail('service called'),
    }), /bundled model catalog|gpt-6-luna|gpt-6\.3-astra/);
    assert.equal(fs.readFileSync(f.catalog, 'utf8'), 'previous');
  }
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
