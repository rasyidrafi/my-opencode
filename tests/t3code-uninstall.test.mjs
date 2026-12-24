import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { uninstall } from '../dot_config/t3code/uninstall.mjs';

const T3_PROXY = 'http://127.0.0.1:3773';
const success = stdout => ({ status: 0, stdout });

function write(file, contents, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, mode === undefined ? undefined : { mode });
}

function machine(t, { customPaths = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-uninstall-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home };
  if (customPaths) {
    env.T3CODE_HOME = path.join(home, 'existing data');
    env.T3CODE_INSTALL_BIN_DIR = path.join(home, 'custom bin');
    env.XDG_CONFIG_HOME = path.join(home, 'config');
    env.XDG_CACHE_HOME = path.join(home, 'cache');
    env.XDG_DATA_HOME = path.join(home, 'data');
    env.XDG_STATE_HOME = path.join(home, 'state');
  }
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const base = env.T3CODE_HOME || path.join(home, '.t3');
  const bin = env.T3CODE_INSTALL_BIN_DIR || path.join(home, '.local', 'bin');
  const cache = env.XDG_CACHE_HOME || path.join(home, '.cache');
  const data = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const state = env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  const unitDir = path.join(config, 'systemd', 'user');
  const defaultUnitDir = path.join(home, '.config', 'systemd', 'user');
  const calls = [];
  const logs = [];
  let tailscale = { status: 'missing' };
  const unitStates = new Map([
    ['t3code-patched.service', { load: 'not-found', active: 'inactive' }],
    ['t3code.service', { load: 'not-found', active: 'inactive' }],
    ['t3-self-host-connect.service', { load: 'not-found', active: 'inactive' }],
  ]);
  const execute = (command, args, options) => {
    assert.ok(options.timeout > 0 && options.timeout <= 900_000);
    calls.push([command, ...args].join(' '));
    if (command === 'systemctl') {
      assert.equal(args[0], '--user');
      if (args[1] === 'show') {
        const unit = args.at(-1);
        const state = unitStates.get(unit);
        assert.ok(state, `unexpected unit ${unit}`);
        if (args.includes('--property=LoadState')) return success(state.load + '\n');
        if (args.includes('--property=ActiveState')) return success(state.active + '\n');
      }
      assert.ok(['stop', 'disable', 'daemon-reload', 'reset-failed'].includes(args[1]), args.join(' '));
      if (args[1] === 'stop') unitStates.get(args[2]).active = 'inactive';
      if (args[1] === 'reset-failed') unitStates.get(args[2]).active = 'inactive';
      if (args[1] === 'daemon-reload') {
        for (const [unit, state] of unitStates) {
          const fileExists = [unitDir, defaultUnitDir].some(directory =>
            fs.existsSync(path.join(directory, unit)) || fs.existsSync(path.join(directory, `${unit}.d`)));
          if (!fileExists) Object.assign(state, { load: 'not-found', active: 'inactive' });
        }
      }
      return success();
    }
    if (command === 'tailscale') {
      if (tailscale.status === 'missing') {
        return { error: Object.assign(new Error('spawn tailscale ENOENT'), { code: 'ENOENT' }) };
      }
      if (tailscale.status === 'fail') return { status: 1 };
      if (args[0] === 'serve' && args[1] === 'status') {
        return success(typeof tailscale.json === 'string' ? tailscale.json : JSON.stringify(tailscale.json));
      }
      if (args.includes('off') && tailscale.denyOff) return { status: 1 };
      if (args.includes('off')) tailscale = { status: 'missing' };
      return success();
    }
    if (command === 'sudo') {
      assert.deepEqual(args.slice(0, 2), ['--', 'tailscale']);
      assert.ok(args.includes('off'), args.join(' '));
      tailscale = { status: 'missing' };
      return success();
    }
    assert.fail(`unexpected command ${command}`);
  };
  return {
    home, env, config, base, bin, cache, data, state, unitDir, defaultUnitDir, calls, logs,
    unitStates, setTailscale: value => { tailscale = value; },
    options: { platform: 'linux', env, execute, log: line => logs.push(line) },
  };
}

test('removes the service, drop-ins, CLI launcher, data, caches, live releases and Tailscale route', t => {
  const m = machine(t);
  write(path.join(m.unitDir, 't3code.service'), '[Service]\n');
  write(path.join(m.unitDir, 't3code.service.d/secrets-loader.conf'), '[Service]\n');
  write(path.join(m.unitDir, 't3code.service.d/zz-live-release.conf'), '[Service]\n');
  fs.mkdirSync(path.join(m.unitDir, 'default.target.wants'), { recursive: true });
  fs.symlinkSync(path.join(m.unitDir, 't3code.service'), path.join(m.unitDir, 'default.target.wants/t3code.service'));
  fs.mkdirSync(path.join(m.unitDir, 'timers.target.wants'), { recursive: true });
  fs.symlinkSync(path.join(m.unitDir, 't3code.service'), path.join(m.unitDir, 'timers.target.wants/t3code.service'));
  write(path.join(m.unitDir, 'other.service'), 'keep');
  m.unitStates.set('t3code.service', { load: 'loaded', active: 'active' });
  write(path.join(m.unitDir, 't3-self-host-connect.service'), '[Service]\n');
  write(path.join(m.unitDir, 't3-self-host-connect.service.d/old.conf'), '[Service]\n');
  m.unitStates.set('t3-self-host-connect.service', { load: 'loaded', active: 'inactive' });

  write(path.join(m.bin, 't3'), `#!/bin/sh\nexec '${m.base}/runtime/versions/0.1.16/t3' "$@"\n`);
  write(path.join(m.bin, 'other'), 'keep');
  const extraLauncher = path.join(m.home, 'alt bin', 't3');
  write(extraLauncher, `#!/bin/sh\nexec '${m.base}/runtime/versions/0.1.16/t3' "$@"\n`);
  write(path.join(m.home, 'alt bin', 'other'), 'keep');
  write(path.join(m.base, 'runtime', 'launchers'), `${extraLauncher}\n`);
  write(path.join(m.base, 'runtime/versions/0.1.16/t3'), 'binary');
  write(path.join(m.base, 'userdata/settings.json'), '{}');
  write(path.join(m.base, 'userdata/secrets/token'), 'secret');
  write(path.join(m.base, 'service.env'), 'T3CODE_LAN=false\n');
  write(path.join(m.base, 'projects/repo/.git'), 'gitdir');
  write(path.join(m.base, 'scratch/notes'), 'scratch');
  write(path.join(m.base, 'worktrees/repo'), 'worktree');

  write(path.join(m.cache, 't3code', 'compile-cache', 'entry'), 'cache');
  write(path.join(m.state, 't3code', 'state'), 'state');
  write(path.join(m.data, 't3code', 'file'), 'data');
  write(path.join(m.data, 't3-deployment', 'releases/0.1.16b/bin.mjs'), 'release');
  write(path.join(m.data, 'mise', 'installs', 'npm-t3', 'latest'), 'old');
  write(path.join(m.data, 'mise', 'downloads', 'npm-t3', 'old'), 'old');
  write(path.join(m.state, 'mise', 'incomplete-installs', 'npm-t3', 'old'), 'old');
  write(path.join(m.config, 't3code', 'service.sh'), 'managed wrapper');
  write(path.join(m.config, 't3code', 'setup.mjs'), 'managed setup');
  write(path.join(m.config, 't3code', 'uninstall.mjs'), 'managed task');
  write(path.join(m.cache, 'unrelated', 'file'), 'keep');
  m.setTailscale({
    json: {
      TCP: { 443: { HTTPS: true } },
      Web: {
        't3.example.ts.net:443': { Handlers: { '/': { Proxy: T3_PROXY } } },
        'other.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } },
      },
    },
  });

  uninstall(m.options);
  assert.equal(fs.existsSync(path.join(m.unitDir, 't3code.service')), false);
  assert.equal(fs.existsSync(path.join(m.unitDir, 't3code.service.d')), false);
  assert.equal(fs.existsSync(path.join(m.unitDir, 'default.target.wants/t3code.service')), false);
  assert.equal(fs.existsSync(path.join(m.unitDir, 'timers.target.wants/t3code.service')), false);
  assert.equal(fs.existsSync(path.join(m.unitDir, 't3-self-host-connect.service')), false);
  assert.equal(fs.existsSync(path.join(m.unitDir, 't3-self-host-connect.service.d')), false);
  assert.equal(fs.existsSync(path.join(m.unitDir, 'other.service')), true);
  assert.equal(fs.existsSync(path.join(m.bin, 't3')), false);
  assert.equal(fs.existsSync(path.join(m.bin, 'other')), true);
  assert.equal(fs.existsSync(extraLauncher), false);
  assert.equal(fs.existsSync(path.join(m.home, 'alt bin', 'other')), true);
  for (const directory of [
    m.base,
    path.join(m.cache, 't3code'),
    path.join(m.state, 't3code'),
    path.join(m.data, 't3code'),
    path.join(m.data, 't3-deployment'),
    path.join(m.data, 'mise', 'installs', 'npm-t3'),
    path.join(m.data, 'mise', 'downloads', 'npm-t3'),
    path.join(m.state, 'mise', 'incomplete-installs', 'npm-t3'),
  ]) assert.equal(fs.existsSync(directory), false, directory);
  assert.equal(fs.existsSync(path.join(m.cache, 'unrelated', 'file')), true);
  for (const file of ['service.sh', 'setup.mjs', 'uninstall.mjs']) {
    assert.equal(fs.existsSync(path.join(m.config, 't3code', file)), true, file);
  }
  assert.ok(m.calls.includes('systemctl --user stop t3code.service'));
  assert.ok(m.calls.includes('systemctl --user reset-failed t3code.service'));
  assert.ok(m.calls.includes('systemctl --user disable t3code.service'));
  assert.ok(m.calls.includes('systemctl --user stop t3-self-host-connect.service'));
  assert.ok(m.calls.includes('systemctl --user reset-failed t3-self-host-connect.service'));
  assert.ok(m.calls.includes('systemctl --user disable t3-self-host-connect.service'));
  assert.ok(m.calls.includes('systemctl --user daemon-reload'));
  assert.ok(m.calls.includes(`tailscale serve --bg --https=443 --set-path=/ off`));
  assert.ok(m.logs.includes('T3 Code Tailscale route removed.'));

  m.calls.length = 0;
  uninstall(m.options);
  assert.ok(!m.calls.some(call => /systemctl --user (stop|disable|daemon-reload|reset-failed)/.test(call)));
  assert.ok(!m.calls.includes(`tailscale serve --bg --https=443 --set-path=/ off`));
});

test('honors custom paths and removes stale default systemd unit files without touching unrelated data', t => {
  const m = machine(t, { customPaths: true });
  write(path.join(m.unitDir, 't3code.service'), '[Service]\n');
  write(path.join(m.unitDir, 't3code.service.d/override.conf'), '[Service]\n');
  write(path.join(m.defaultUnitDir, 't3code.service'), '[Service]\n');
  write(path.join(m.defaultUnitDir, 't3code.service.d/old.conf'), '[Service]\n');
  write(path.join(m.unitDir, 'other.service'), 'keep');
  write(path.join(m.bin, 't3'), 'launcher');
  write(path.join(m.base, 'userdata/data'), 'data');
  write(path.join(m.home, '.t3', 'unrelated'), 'keep default home');
  write(path.join(m.home, '.local', 'bin', 'other'), 'keep');
  write(path.join(m.cache, 't3code', 'cache'), 'cache');
  write(path.join(m.data, 't3-deployment', 'release'), 'release');
  write(path.join(m.config, 't3code', 'service.sh'), 'managed');
  uninstall(m.options);
  assert.equal(fs.existsSync(path.join(m.unitDir, 't3code.service')), false);
  assert.equal(fs.existsSync(path.join(m.unitDir, 't3code.service.d')), false);
  assert.equal(fs.existsSync(path.join(m.defaultUnitDir, 't3code.service')), false);
  assert.equal(fs.existsSync(path.join(m.defaultUnitDir, 't3code.service.d')), false);
  assert.equal(fs.existsSync(path.join(m.unitDir, 'other.service')), true);
  assert.equal(fs.existsSync(path.join(m.bin, 't3')), false);
  assert.equal(fs.existsSync(m.base), false);
  assert.equal(fs.existsSync(path.join(m.home, '.t3', 'unrelated')), true);
  assert.equal(fs.existsSync(path.join(m.home, '.local', 'bin', 'other')), true);
  assert.equal(fs.existsSync(path.join(m.cache, 't3code')), false);
  assert.equal(fs.existsSync(path.join(m.data, 't3-deployment')), false);
  assert.equal(fs.existsSync(path.join(m.config, 't3code', 'service.sh')), true);
});

test('Tailscale cleanup handles funnel and services status formats without touching other routes', t => {
  for (const [config, expected] of [
    [{
      TCP: { 443: { HTTPS: true } },
      Web: { 't3.example.ts.net:443': { Handlers: { '/': { Proxy: T3_PROXY } } } },
      AllowFunnel: { 't3.example.ts.net:443': true },
    }, 'tailscale funnel --bg --https=443 --set-path=/ off'],
    [{
      Services: {
        'svc:t3': {
          TCP: { 443: { HTTPS: true } },
          Web: { 't3.example.ts.net:443': { Handlers: { '/': { Proxy: T3_PROXY } } } },
        },
        'svc:other': {
          TCP: { 443: { HTTPS: true } },
          Web: { 'other.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
        },
      },
    }, 'tailscale serve --service=svc:t3 --bg --https=443 --set-path=/ off'],
  ]) {
    const m = machine(t);
    m.setTailscale({ json: config });
    uninstall(m.options);
    assert.ok(m.calls.includes(expected), expected);
    assert.ok(!m.calls.some(call => call.includes('svc:other') || call.includes('127.0.0.1:3000')));
  }
  for (const config of [
    {},
    { TCP: { 443: { HTTPS: true } }, Web: { 't3.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3775' } } } } },
    {
      Services: {
        'svc:a': { TCP: { 443: { HTTPS: true } }, Web: { 'a.example.ts.net:443': { Handlers: { '/': { Proxy: T3_PROXY } } } } },
        'svc:b': { TCP: { 443: { HTTPS: true } }, Web: { 'b.example.ts.net:443': { Handlers: { '/': { Proxy: T3_PROXY } } } } },
      },
    },
  ]) {
    const m = machine(t);
    m.setTailscale({ json: config });
    uninstall(m.options);
    assert.ok(!m.calls.some(call => /^tailscale (serve|funnel) --.* off$/.test(call)));
  }
});

test('uninstall removes only the selected private T3 route on a shared host', t => {
  const m = machine(t);
  write(path.join(m.base, 'service.env'), 'T3CODE_TAILSCALE_SERVE_PORT=10443\n');
  m.setTailscale({ status: 'ok', json: {
    TCP: { 8443: { HTTPS: true }, 10443: { HTTPS: true } },
    Web: {
      'node.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:28468' } } },
      'node.ts.net:10443': { Handlers: { '/': { Proxy: T3_PROXY } } },
    },
    AllowFunnel: { 'node.ts.net:8443': true },
  } });
  uninstall(m.options);
  assert.deepEqual(m.calls.filter(call => call.endsWith(' off')), ['tailscale serve --bg --https=10443 --set-path=/ off']);
});

test('a denied Tailscale route removal retries through sudo', t => {
  const m = machine(t);
  m.setTailscale({
    denyOff: true,
    json: {
      TCP: { 443: { HTTPS: true } },
      Web: { 't3.example.ts.net:443': { Handlers: { '/': { Proxy: T3_PROXY } } } },
    },
  });
  uninstall(m.options);
  assert.ok(m.calls.includes(`tailscale serve --bg --https=443 --set-path=/ off`));
  assert.ok(m.calls.includes(`sudo -- tailscale serve --bg --https=443 --set-path=/ off`));
  assert.ok(m.logs.includes('T3 Code Tailscale route removed.'));
});

test('missing Tailscale is ignored, while Tailscale errors and malformed status fail after cleanup', t => {
  const missing = machine(t);
  missing.setTailscale({ status: 'missing' });
  write(path.join(missing.base, 'data'), 'data');
  uninstall(missing.options);
  assert.equal(fs.existsSync(missing.base), false);

  const badJson = machine(t);
  badJson.setTailscale({ json: 'not json' });
  assert.throws(() => uninstall(badJson.options), /JSON.*tailscale serve status/);
  assert.equal(fs.existsSync(badJson.base), false);

  const failure = machine(t);
  failure.setTailscale({ status: 'fail' });
  assert.throws(() => uninstall(failure.options), /tailscale serve status --json failed with status 1/);
});

test('a failed service stop aborts before deleting user data', t => {
  const m = machine(t);
  write(path.join(m.base, 'data'), 'data');
  m.unitStates.set('t3code.service', { load: 'loaded', active: 'active' });
  const execute = (command, args, options) => {
    if (command === 'systemctl' && args[1] === 'stop') return { status: 1 };
    return m.options.execute(command, args, options);
  };
  assert.throws(() => uninstall({ ...m.options, execute }), /systemctl --user stop t3code\.service failed with status 1/);
  assert.equal(fs.existsSync(path.join(m.base, 'data')), true);
});

test('clears a leftover failed unit without trying to stop it', t => {
  const m = machine(t);
  m.unitStates.set('t3code.service', { load: 'not-found', active: 'failed' });
  uninstall(m.options);
  assert.ok(m.calls.includes('systemctl --user reset-failed t3code.service'));
  assert.ok(!m.calls.includes('systemctl --user stop t3code.service'));
});

test('refuses unsafe T3 home paths and unsupported platforms before doing anything', t => {
  const m = machine(t);
  assert.throws(() => uninstall({ ...m.options, env: { ...m.env, T3CODE_HOME: m.home } }), /unsafe T3 home/);
  for (const [platform, env] of [['win32', {}], ['android', {}], ['linux', { TERMUX_VERSION: '1' }],
    ['linux', { PREFIX: '/data/data/com.termux/files/usr' }]]) {
    const options = { platform, env: { HOME: m.home, ...env }, execute: () => assert.fail('unexpected execution') };
    assert.throws(() => uninstall(options), /not supported/);
  }
});

test('CLI entrypoint runs under node and rejects arguments', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-uninstall-cli-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const fakeBin = path.join(home, 'fake-bin');
  write(path.join(fakeBin, 'systemctl'), `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    --property=LoadState) printf 'not-found\\n'; exit 0 ;;
    --property=ActiveState) printf 'inactive\\n'; exit 0 ;;
  esac
done
exit 0
`, 0o755);
  write(path.join(fakeBin, 'tailscale'), `#!/bin/sh
printf '{}\\n'
`, 0o755);
  write(path.join(home, '.t3/userdata/settings.json'), '{}');
  write(path.join(home, '.local/bin/t3'), 'launcher');
  write(path.join(home, '.config/t3code/service.sh'), 'managed');
  const script = new URL('../dot_config/t3code/uninstall.mjs', import.meta.url).pathname;
  const env = { HOME: home, PATH: `${fakeBin}:${process.env.PATH}` };
  const result = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(home, '.t3')), false);
  assert.equal(fs.existsSync(path.join(home, '.local/bin/t3')), false);
  assert.equal(fs.existsSync(path.join(home, '.config/t3code/service.sh')), true);
  const extra = spawnSync(process.execPath, [script, '--unexpected'], { env, encoding: 'utf8' });
  assert.equal(extra.status, 1);
  assert.match(extra.stderr, /Usage: mise run t3code:uninstall/);
});
