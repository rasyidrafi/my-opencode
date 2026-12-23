import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { uninstall } from './uninstall.mjs';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-uninstall-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const put = (file, contents = '') => { const p = path.join(home, file); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, contents); return p; };
  return { home, put };
}

test('stops daemon and uninstalls all discovered Node packages and local data', t => {
  const { home, put } = fixture(t);
  const prefixes = [path.join(home, 'active'), path.join(home, '.local/share/mise/installs/node/22.1.0')];
  for (const prefix of prefixes) {
    for (const file of ['bin/node', 'bin/codex', 'lib/node_modules/npm/bin/npm-cli.js', 'lib/node_modules/@openai/codex/package.json']) put(path.relative(home, path.join(prefix, file)));
  }
  put('.codex/app-server-daemon/daemon.pid');
  put('.codex/sessions/a', 'history');
  put('custom-codex/archived_sessions/a', 'history');
  put('.cache/codex/a');
  put('.config/codex/a');
  put('.local/share/codex/a');
  put('.local/state/codex/a');
  put('.config/other/keep');
  const custom = { driver: 'codex', enabled: true, config: { setupMode: 'managed' } };
  const settings = put('.t3/userdata/settings.json', JSON.stringify({
    providerInstances: {
      codex: { driver: 'codex', enabled: true, config: { setupMode: 'existing', binaryPath: path.join(prefixes[0], 'bin/codex'), homePath: path.join(home, '.codex'), customModels: [] } },
      custom,
    },
    projectSettingsOverrides: { project: { providerInstances: { codex: { enabled: true }, custom: { enabled: true } } } },
  }));
  const calls = [];
  const execute = (cmd, args, options) => {
    calls.push([cmd, args, options.env]);
    if (cmd === 'mise') return { status: 0, stdout: prefixes[0] };
    if (args.includes('uninstall')) fs.rmSync(path.join(args[args.indexOf('--prefix') + 1], 'lib/node_modules/@openai/codex'), { recursive: true });
    return { status: 0 };
  };
  const options = { env: { HOME: home, CODEX_HOME: path.join(home, 'custom-codex') }, execute, log: () => {} };
  uninstall(options);
  assert.ok(calls.some(([cmd, args, env]) => args.includes('stop') && env.CODEX_HOME === path.join(home, '.codex')));
  assert.equal(calls.filter(([, args]) => args.includes('uninstall')).length, 2);
  for (const item of ['.codex', 'custom-codex', '.cache/codex', '.config/codex', '.local/share/codex', '.local/state/codex']) assert.equal(fs.existsSync(path.join(home, item)), false);
  assert.equal(fs.existsSync(path.join(home, '.config/other/keep')), true);
  const updated = fs.readFileSync(settings, 'utf8');
  assert.deepEqual(JSON.parse(updated), {
    providerInstances: { codex: { driver: 'codex', enabled: false, config: {} }, custom },
    projectSettingsOverrides: { project: { providerInstances: { custom: { enabled: true } } } },
  });
  uninstall(options);
  assert.equal(fs.readFileSync(settings, 'utf8'), updated);
});

test('refuses unsafe CODEX_HOME and does not remove files', t => {
  const { home, put } = fixture(t);
  put('keep');
  assert.throws(() => uninstall({ env: { HOME: home, CODEX_HOME: home } }), /unsafe CODEX_HOME/);
  assert.equal(fs.existsSync(path.join(home, 'keep')), true);
});

test('does not delete state if stopping the daemon fails', t => {
  const { home, put } = fixture(t);
  put('.codex/app-server-daemon/daemon.pid');
  put('.codex/packages/app-server-daemon/releases/test/bin/codex');
  assert.throws(() => uninstall({ env: { HOME: home }, execute: cmd => cmd === 'mise' ? { status: 1 } : { status: 1 }, log: () => {} }), /failed/);
  assert.equal(fs.existsSync(path.join(home, '.codex/app-server-daemon/daemon.pid')), true);
});
