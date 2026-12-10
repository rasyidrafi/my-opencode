import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ensureNpmPackage } from './npm-package.mjs';

function fixture(t, { installedVersion = null, latest = '2.0.0', viewFails = false } = {}) {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'npm-package-test-'));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const directory = path.join(prefix, 'lib/node_modules/@scope/demo');
  const write = version => {
    fs.mkdirSync(path.join(directory, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: '@scope/demo', version, bin: { demo: 'bin/cli.js' } }));
    fs.writeFileSync(path.join(directory, 'bin/cli.js'), '');
    fs.writeFileSync(path.join(prefix, 'bin/demo'), '');
  };
  if (installedVersion) write(installedVersion);
  const calls = [], warnings = [];
  const execute = (command, args) => {
    calls.push([command, ...args]);
    assert.equal(command, 'mise');
    if (args.includes('prefix')) return { status: 0, stdout: prefix + '\n' };
    if (args.includes('view')) return viewFails ? { status: 1 } : { status: 0, stdout: latest + '\n' };
    const spec = args.at(-1);
    assert.ok(args.includes('install'));
    write(spec.endsWith('@latest') ? latest : spec.split('@').at(-1));
    return { status: 0 };
  };
  return {
    prefix, calls, warnings, write,
    run: () => ensureNpmPackage({ name: '@scope/demo', bin: 'demo', env: {}, execute, log: () => {}, warn: message => warnings.push(message) }),
  };
}

test('installs the pinned latest version when the package is missing', t => {
  const f = fixture(t);
  assert.equal(f.run().version, '2.0.0');
  assert.deepEqual(f.calls.filter(call => call.includes('install')), [['mise', 'exec', '--', 'npm', 'install', '-g', '@scope/demo@2.0.0']]);
});

test('updates when the installed version differs from the latest', t => {
  const f = fixture(t, { installedVersion: '1.0.0' });
  assert.equal(f.run().version, '2.0.0');
  assert.equal(f.calls.filter(call => call.includes('install')).length, 1);
});

test('skips reinstall when the installed version is already the latest', t => {
  const f = fixture(t, { installedVersion: '2.0.0' });
  assert.equal(f.run().version, '2.0.0');
  assert.equal(f.calls.filter(call => call.includes('install')).length, 0);
});

test('keeps a valid installation when the latest version cannot be determined', t => {
  const f = fixture(t, { installedVersion: '1.0.0', viewFails: true });
  assert.equal(f.run().version, '1.0.0');
  assert.equal(f.calls.filter(call => call.includes('install')).length, 0);
  assert.equal(f.warnings.length, 1);
});

test('falls back to @latest when missing and the latest version cannot be determined', t => {
  const f = fixture(t, { viewFails: true });
  assert.equal(f.run().version, '2.0.0');
  assert.deepEqual(f.calls.filter(call => call.includes('install')), [['mise', 'exec', '--', 'npm', 'install', '-g', '@scope/demo@latest']]);
  assert.equal(f.warnings.length, 1);
});

test('reinstalls to repair an installation whose shim is missing', t => {
  const f = fixture(t, { installedVersion: '2.0.0' });
  fs.rmSync(path.join(f.prefix, 'bin/demo'));
  assert.equal(f.run().version, '2.0.0');
  assert.equal(f.calls.filter(call => call.includes('install')).length, 1);
});

test('install failure throws instead of returning unverified state', t => {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'npm-package-test-'));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  assert.throws(() => ensureNpmPackage({
    name: '@scope/demo', bin: 'demo', env: {}, log: () => {}, warn: () => {},
    execute: (command, args) => args.includes('prefix') ? { status: 0, stdout: prefix } : { status: 1 },
  }), /Failed to install or verify @scope\/demo@latest\./);
});

test('prefix failure throws before probing npm view or install', t => {
  assert.throws(() => ensureNpmPackage({
    name: '@scope/demo', bin: 'demo', env: {}, log: () => {}, warn: () => {},
    execute: () => { throw new Error('unexpected command'); },
  }), /unexpected command/);
  assert.throws(() => ensureNpmPackage({
    name: '@scope/demo', bin: 'demo', env: {}, log: () => {}, warn: () => {},
    execute: () => ({ status: 1 }),
  }), /Unable to determine npm global prefix through Mise\./);
});
