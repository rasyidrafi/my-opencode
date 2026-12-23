import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { uninstall } from '../dot_config/pi/uninstall.mjs';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-uninstall-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const put = (name, text = '') => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  return { home, put };
}

const packagePath = 'lib/node_modules/@earendil-works/pi-coding-agent';
for (const stale of [false, true]) test(`Pi unlinks T3 Code ${stale ? 'after Mise pruned that Node version' : 'after removing installed packages'}`, t => {
  const { home, put } = fixture(t);
  const old = 'mise-data/installs/node/24.0.0';
  const prefixes = ['active-node', old];
  if (!stale) {
    for (const prefix of prefixes) {
      for (const name of ['bin/node', 'bin/pi', 'lib/node_modules/npm/bin/npm-cli.js', `${packagePath}/package.json`]) put(`${prefix}/${name}`);
    }
  }
  const anotherPi = { driver: 'pi', config: { binaryPath: path.join(home, 'custom/pi') } };
  const settings = put('.t3/userdata/settings.json', JSON.stringify({ providerInstances: {
    pi: { driver: 'pi', enabled: true, config: { binaryPath: path.join(home, old, 'bin/pi') } }, anotherPi,
  } }));
  put('.pi/agent/settings.json');
  put('.pi/agent/sessions/history.jsonl');
  const keep = put('custom-agent/sessions/history.jsonl');
  const calls = [];
  const execute = (command, args) => {
    if (command === 'mise') return { status: stale ? 1 : 0, stdout: path.join(home, prefixes[0]) };
    const prefix = args[args.indexOf('--prefix') + 1];
    calls.push(prefix);
    assert.equal(command, path.join(prefix, 'bin/node'));
    assert.equal(args.at(-1), '@earendil-works/pi-coding-agent');
    fs.rmSync(path.join(prefix, packagePath), { recursive: true });
    return { status: 0 };
  };
  const options = { platform: 'linux', env: { HOME: home, MISE_DATA_DIR: path.join(home, 'mise-data'), PI_CODING_AGENT_DIR: path.join(home, 'custom-agent') }, execute, log() {} };
  uninstall(options);
  uninstall(options);
  assert.deepEqual(calls.sort(), stale ? [] : prefixes.map(prefix => path.join(home, prefix)).sort());
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { providerInstances: { anotherPi } });
  assert.equal(fs.existsSync(path.join(home, '.pi/agent')), false);
  assert.ok(fs.existsSync(keep));
});

test('Pi leaves a T3 default instance linked to a different CLI unchanged', t => {
  const { home, put } = fixture(t);
  const content = JSON.stringify({ providerInstances: { pi: { driver: 'pi', config: { binaryPath: '/opt/another/pi' } } } });
  const file = put('.t3/userdata/settings.json', content);
  uninstall({ platform: 'linux', env: { HOME: home }, execute: () => ({ status: 1 }), log() {} });
  assert.equal(fs.readFileSync(file, 'utf8'), content);
});

test('Pi refuses to follow a symlinked home directory and makes no npm changes', t => {
  const { home, put } = fixture(t);
  const file = put('elsewhere/agent/settings.json');
  fs.symlinkSync(path.join(home, 'elsewhere'), path.join(home, '.pi'));
  assert.throws(() => uninstall({ platform: 'linux', env: { HOME: home }, execute: () => assert.fail('npm called') }), /symlink/);
  assert.ok(fs.existsSync(file));
});
