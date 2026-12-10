import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from '../dot_config/opencode/setup.mjs';

for (const platform of ['linux']) {
  test(`${platform}: OpenCode is independent; OpenChamber installs both; repeating skips current versions`, t => {
    const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-npm-'));
    t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
    const modules = path.join(prefix, 'lib', 'node_modules');
    const bin = path.join(prefix, 'bin');
    const calls = [], services = [];
    const execute = (command, args) => {
      calls.push([command, ...args]);
      if (args.includes('prefix')) return { status: 0, stdout: prefix };
      if (args.includes('view')) return { status: 0, stdout: '1.0.0\n' };
      const spec = args.at(-1);
      const match = /^(.*)@(latest|[0-9].*)$/.exec(spec);
      assert.ok(match, spec);
      const name = match[1], version = match[2] === 'latest' ? '1.0.0' : match[2];
      const executable = name === '@opencode/cli' ? 'opencode' : 'openchamber';
      const dir = path.join(modules, ...name.split('/'));
      fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(dir, 'cli.js'), '');
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, bin: { [executable]: 'cli.js' } }));
      fs.writeFileSync(path.join(bin, executable), '');
      return { status: 0 };
    };
    const service = (app, options) => services.push({ app, options });
    const options = { platform, env: { PATH: '/original' }, execute, service, log: () => {}, warn: () => {} };
    setup('opencode', options);
    assert.equal(calls.filter(c => c.includes('install')).length, 1);
    assert.ok(calls.some(c => c.includes('@opencode/cli@1.0.0')));
    assert.equal(services.length, 0);
    setup('openchamber', options);
    setup('openchamber', options);
    assert.equal(calls.filter(c => c.includes('install')).length, 2);
    assert.equal(services.length, 2);
    assert.equal(services[0].options.opencodeBinary, path.join(bin, 'opencode'));
    assert.ok(services[0].options.env.PATH.startsWith(bin + ':'));
  });
}

test('failed installation does not start the service', () => {
  let serviceCalled = false;
  assert.throws(() => setup('openchamber', { platform: 'linux', env: {}, log: () => {}, warn: () => {},
    execute: (_, args) => args.includes('prefix') ? { status: 0, stdout: '/nonexistent/test-prefix' } : { status: 1 },
    service: () => { serviceCalled = true; },
  }), /Failed to install/);
  assert.equal(serviceCalled, false);
});
