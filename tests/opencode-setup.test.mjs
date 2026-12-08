import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setup } from '../dot_config/opencode/setup.mjs';

for (const platform of ['linux', 'win32']) {
  test(`${platform}: OpenCode is independent; OpenChamber installs both; repeating skips installs`, t => {
    const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-npm-'));
    t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
    const modules = path.join(prefix, ...(platform === 'win32' ? [] : ['lib']), 'node_modules');
    const bin = path.join(prefix, ...(platform === 'win32' ? [] : ['bin']));
    const calls = [], services = [];
    const execute = (command, args) => {
      calls.push([command, ...args]);
      if (args.includes('prefix')) return { status: 0, stdout: prefix };
      const spec = args.at(-1);
      const match = /^(.*)@(\d+\.\d+\.\d+)$/.exec(spec);
      assert.ok(match);
      const name = match[1], version = match[2];
      const executable = name === '@opencode/cli' ? 'opencode' : 'openchamber';
      const dir = path.join(modules, ...name.split('/'));
      fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(dir, 'cli.js'), '');
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, bin: { [executable]: 'cli.js' } }));
      fs.writeFileSync(path.join(bin, platform === 'win32' ? `${executable}.cmd` : executable), '');
      return { status: 0 };
    };
    const service = (app, options) => services.push({ app, options });
    const options = { platform, env: { PATH: '/original' }, execute, service };
    setup('opencode', options);
    assert.equal(calls.filter(c => c.includes('install')).length, 1);
    assert.equal(services.length, 0);
    setup('openchamber', options);
    setup('openchamber', options);
    assert.equal(calls.filter(c => c.includes('install')).length, 2);
    assert.equal(services.length, 2);
    assert.equal(services[0].options.opencodeBinary, path.join(bin, platform === 'win32' ? 'opencode.cmd' : 'opencode'));
    assert.ok(services[0].options.env.PATH.startsWith(bin + (platform === 'win32' ? ';' : ':')));
  });
}

test('failed installation does not start the service', () => {
  let serviceCalled = false;
  assert.throws(() => setup('openchamber', { platform: 'linux', env: {},
    execute: (_, args) => args.includes('prefix') ? { status: 0, stdout: '/nonexistent/test-prefix' } : { status: 1 },
    service: () => { serviceCalled = true; },
  }), /Failed to install/);
  assert.equal(serviceCalled, false);
});
