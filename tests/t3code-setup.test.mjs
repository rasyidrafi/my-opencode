import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { configureExecutorMcp } from '../dot_config/t3code/executor-mcp.mjs';
import { connect, scheduleFromT3, setup as setupDefault } from '../dot_config/t3code/setup.mjs';

// Legacy community migration tests explicitly exercise the old activation path.
const setup = (input, options = { upstream: false }) => setupDefault(input, options);

const release = '0.1.17-c.1';
const latest = 'https://api.github.com/repos/rasyidrafi/t3code-deployment/releases/latest';
const officialLatest = 'https://github.com/pingdotgg/t3code/releases/latest';
const officialInstaller = 'https://t3.codes/install.sh';
const relay = 'https://relay.t3.codes';
const unlinked = { desired: false, linked: false, authenticated: false, revoked: false, relayUrl: null };
const linked = { desired: true, linked: true, authenticated: true, revoked: false, relayUrl: relay };
const reachable = { ...linked, reachability: { status: 'reachable' } };
const revoked = { ...linked, revoked: true };
const success = stdout => ({ status: 0, stdout });
const fail = { status: 1 };

function write(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

function machine(t, { customPaths = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3-setup-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = {
    HOME: home, T3CODE_CHANNEL: 'nightly', T3CODE_VERSION: '1.0.0-preview.1',
    T3CODE_RELEASE_BASE_URL: 'https://unwanted.example.test',
    T3CODE_HOSTED_APP_URL: 'https://unwanted.example.test', T3CODE_RELAY_URL: 'https://old.example.test',
    T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: 'old', T3CODE_CLERK_PUBLISHABLE_KEY: 'old', T3CODE_CLERK_JWT_TEMPLATE: 'old',
  };
  if (customPaths) {
    env.T3CODE_HOME = path.join(home, 'existing data');
    env.T3CODE_INSTALL_BIN_DIR = path.join(home, 'custom bin');
    env.XDG_CONFIG_HOME = path.join(home, 'config');
  }
  const base = env.T3CODE_HOME || path.join(home, '.t3');
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const launcher = path.join(env.T3CODE_INSTALL_BIN_DIR || path.join(home, '.local/bin'), 't3');
  const wrapper = path.join(config, 't3code/service.sh');
  const override = path.join(config, 'systemd/user/t3code-patched.service');
  const officialUnit = path.join(config, 'systemd/user/t3code.service');
  const dropIn = officialUnit + '.d/secrets-loader.conf';
  const serviceEnv = path.join(base, 'service.env');
  const serviceState = path.join(base, 'runtime/service-state.json');
  const runtime = path.join(base, 'userdata/server-runtime.json');
  write(wrapper, fs.readFileSync(new URL('../dot_config/t3code/service.sh', import.meta.url)));
  const calls = [];
  const m = {
    home, env, launcher, wrapper, override, officialUnit, dropIn, serviceState, serviceEnv, runtime, base, calls,
    prefix: path.join(home, 'node'), settings: path.join(base, 'userdata/settings.json'),
    release, target: release, upstreamTarget: '0.1.17', links: [], activations: 0, legacy: false,
    setCli(version) { write(launcher, version); },
    activate(version) {
      write(runtime, JSON.stringify({ serverVersion: version, port: 3774, pid: 42 }));
      m.installed = version;
      m.activations++;
    },
  };
  const execute = (command, args, options) => {
    if (command === 'tailscale' && args.join(' ') === 'serve status --json') {
      return m.statusResult ?? success(JSON.stringify(m.serveConfig ?? {}));
    }
    if (command === 'ss') return success(m.listeners ?? 'LISTEN 0 511 100.116.16.20:443 0.0.0.0:*');
    if (command === 'tailscale' || command === 'sudo') {
      calls.push([command, ...args].join(' '));
      if (command === 'sudo') {
        assert.equal(options.stdio, 'inherit');
        return m.sudoResult ?? success();
      }
      return m.serveResult ?? fail;
    }
    if (command === 'mise') return success(m.prefix);
    if (command === 'curl') {
      if (args.includes(officialLatest)) {
        calls.push('official latest');
        return success(JSON.stringify({ tag_name: 'v' + m.upstreamTarget }));
      }
      if (args.includes(officialInstaller)) {
        calls.push('download installer');
        write(args[args.indexOf('--output') + 1], '#!/bin/sh\n');
        return success();
      }
      if (args.includes(latest)) {
        calls.push('latest');
        return success(JSON.stringify({ tag_name: 'v' + m.target, assets: [{
          name: 't3-linux-' + process.arch + '.tar.gz',
          digest: 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        }] }));
      }
      if (args.at(-1).startsWith('http://127.0.0.1:3774/')) {
        calls.push('probe');
        return m.probes?.shift() ?? success();
      }
      calls.push('download');
      write(args[args.indexOf('--output') + 1], m.archive ?? '');
      return success();
    }
    if (command === 'tar') {
      write(path.join(args.at(-1), 'client/index.html'), '');
      write(path.join(args.at(-1), 'bin.mjs'), m.target);
      return success();
    }
    const preflight = (parameters, version) => {
      const [, flag, database, protocol, value] = parameters;
      assert.deepEqual([flag, protocol, value], ['--database-path', '--launcher-protocol', '4']);
      calls.push('preflight ' + version);
      const blocked = m.blockedMigrations && database === path.join(base, 'userdata/statev2.sqlite');
      return success(JSON.stringify(blocked
        ? { version, status: 'blocked', reason: m.blockedMigrations }
        : { version, status: 'ready', launcherProtocol: 4 }));
    };
    if (command === process.execPath) {
      const version = fs.readFileSync(args[0], 'utf8');
      if (args[1] === '__service-preflight') return preflight(args.slice(1), version);
      return success('t3 v' + version);
    }
    if (command === 'sh') {
      calls.push('official installer');
      assert.ok(fs.existsSync(args[0]));
      assert.equal(options.env.T3CODE_VERSION, m.upstreamTarget);
      assert.equal(options.env.T3CODE_INSTALL_BIN_DIR, customPaths ? path.dirname(launcher) : undefined);
      assert.equal(options.env.T3CODE_HOME, base);
      assert.equal(options.env.T3CODE_RELEASE_BASE_URL, undefined);
      assert.equal(options.env.T3CODE_CHANNEL, 'stable');
      if (m.installerResult) return m.installerResult;
      assert.ok(!fs.existsSync(launcher), 'the official installer will not replace the community launcher');
      m.installed = m.upstreamTarget;
      m.setCli(m.installed);
      return success();
    }
    if (command === 'systemctl') {
      assert.equal(args[0], '--user');
      if (args[1] === 'show') {
        if (args.includes('--property=MainPID')) return success('42');
        const present = args[2] === 't3-self-host-connect.service' ? m.legacy :
          fs.existsSync(path.join(config, 'systemd/user', args[2]));
        if (args.includes('--property=LoadState')) return success(present ? 'loaded' : 'not-found');
        if (args.includes('--property=UnitFileState')) return success(present ? 'enabled' : '');
        return success(present ? 'active' : 'inactive');
      }
      if (args.includes('t3-self-host-connect.service')) {
        calls.push('retire legacy');
        m.legacy = false;
      } else if (args[1] === 'restart') {
        if (args[2] === 't3code.service') {
          calls.push('restart official');
          return success();
        }
        assert.equal(args[2], 't3code-patched.service');
        assert.ok(fs.readFileSync(override, 'utf8').includes('"' + wrapper + '"'));
        calls.push('restart');
        if (m.serviceInstall) return m.serviceInstall();
        if (m.restart) return m.restart();
        m.activate(m.target);
      } else calls.push(args.slice(1).join(' '));
      return success();
    }
    assert.equal(command, '/bin/sh');
    assert.deepEqual(args.slice(0, 2), [wrapper, launcher]);
    const op = args.slice(2).join(' ');
    if (args[2] === '__service-preflight') return preflight(args.slice(2), m.installed);
    calls.push(op);
    if (op === '--version') {
      const cached = path.join(base, 'runtime/versions', m.upstreamTarget, 't3');
      if (fs.readFileSync(launcher, 'utf8') === `#!/bin/sh\nexec '${cached}' "$@"\n`) {
        m.installed = fs.readFileSync(cached, 'utf8');
      }
      return success('t3 v' + (m.installed ?? release));
    }
    if (op === 'service install') {
      assert.match(fs.readFileSync(dropIn, 'utf8'), /^# Managed T3 Code service wrapper [a-f0-9]{64}\n/);
      assert.ok(fs.readFileSync(dropIn, 'utf8').endsWith(`ExecStart=/bin/sh "${wrapper}" "${launcher}" __service-launcher\n`));
      write(officialUnit, 'official unit');
      write(serviceState, JSON.stringify({ activeVersion: m.upstreamTarget }));
      if (m.upstreamInstallResult) return m.upstreamInstallResult;
      return success();
    }
    if (op === 'status --json') return success(JSON.stringify({
      service: { supported: true, installed: true, installedVersion: m.upstreamTarget },
    }));
    if (op === 'connect status --json') {
      const status = m.links.shift() ?? unlinked;
      return typeof status === 'string' ? success(status) : success(JSON.stringify(status));
    }
    if (args[2] === 'pair') {
      assert.deepEqual(args.slice(2), ['pair', '--tailscale', '--tailscale-serve-port', args[5], '--base-dir', base]);
      assert.ok(options.stdio === 'inherit' || options.stdio[1] === 'inherit');
      return m.pairResults?.shift() ?? m.pairResult ?? success();
    }
    assert.ok(['connect logout', 'connect link --headless'].includes(op), op);
    return success();
  };
  m.options = { platform: 'linux', env, execute, uid: 1000 };
  return m;
}

test('replaces the old service after verification and restarts a cached release', t => {
  const m = machine(t, { customPaths: true });
  const old = path.join(path.dirname(m.override), 't3code.service');
  write(old, 'old');
  m.archive = 'corrupt';
  assert.throws(() => setup(m.options), /checksum/);
  assert.ok(fs.existsSync(old));
  assert.ok(!m.calls.includes('stop t3code.service'));
  m.archive = '';
  setup(m.options);
  assert.ok(!fs.existsSync(old));
  assert.ok(m.calls.indexOf('stop t3code.service') < m.calls.indexOf('restart'));
  assert.match(fs.readFileSync(m.override, 'utf8'), /3774/);
  const inodes = () => [m.launcher, m.override].map(file => fs.statSync(file).ino);
  const before = inodes();
  m.calls.length = 0;
  setup(m.options);
  assert.deepEqual(m.calls, ['latest', '--version', 'preflight ' + release, 'restart', 'probe']);
  assert.deepEqual(inodes(), before);
  assert.equal(m.activations, 2);
});

test('upstream replaces the community launcher and service, preserving data and restarting on rerun', t => {
  const m = machine(t, { customPaths: true });
  setup(m.options);
  const data = path.join(m.base, 'userdata', 'session.sqlite');
  write(data, 'shared session data');
  m.calls.length = 0;
  setupDefault(m.options);
  assert.ok(m.calls.includes('official installer'));
  assert.ok(!m.calls.includes('latest') && !m.calls.includes('download'));
  assert.ok(m.calls.indexOf('stop t3code-patched.service') < m.calls.indexOf('service install'));
  assert.ok(m.calls.includes('disable t3code-patched.service'));
  assert.ok(!fs.existsSync(m.override));
  assert.ok(fs.existsSync(m.officialUnit));
  assert.equal(fs.readFileSync(m.launcher, 'utf8'), m.upstreamTarget);
  assert.equal(fs.readFileSync(data, 'utf8'), 'shared session data');
  assert.ok(!m.calls.includes('connect logout'));

  const inode = fs.statSync(m.dropIn).ino;
  m.calls.length = 0;
  setup(m.options, { upstream: true });
  assert.deepEqual(m.calls, ['official latest', '--version', 'preflight ' + m.upstreamTarget, 'restart official', 'status --json']);
  assert.equal(fs.statSync(m.dropIn).ino, inode);

  setup(m.options);
  assert.ok(fs.existsSync(m.override));
  assert.ok(!fs.existsSync(m.officialUnit) && !fs.existsSync(m.dropIn));
  assert.equal(fs.readFileSync(data, 'utf8'), 'shared session data');
});

test('switching back to a cached official release restores its launcher and installs only the missing unit', t => {
  const m = machine(t, { customPaths: true });
  setup(m.options, { upstream: true });
  const cached = path.join(m.base, 'runtime/versions', m.upstreamTarget);
  write(path.join(cached, 'client/index.html'), '');
  write(path.join(cached, 't3'), m.upstreamTarget);
  fs.chmodSync(path.join(cached, 't3'), 0o755);
  setup(m.options);
  m.calls.length = 0;
  setup(m.options, { upstream: true });
  assert.ok(!m.calls.includes('download installer') && !m.calls.includes('official installer'));
  assert.ok(m.calls.includes('service install'));
  assert.equal(m.installed, m.upstreamTarget);
  assert.ok(!fs.existsSync(m.override));
});

const migration179 = 'This T3 Code build does not support database migration 179_ContextHandoffWindowIndex. Its latest migration is 164.';

for (const upstream of [false, true]) {
  test(`stable-based ${upstream ? 'upstream' : 'community'} deletes the c.1 database, WAL and legacy database`, t => {
    const m = machine(t);
    setup(m.options);
    const userdata = path.join(m.base, 'userdata');
    const database = path.join(userdata, 'statev2.sqlite');
    write(database, 'advanced database');
    write(database + '-wal', 'matching WAL');
    write(path.join(userdata, 'state.sqlite'), 'legacy database');
    m.blockedMigrations = migration179;
    m.calls.length = 0;
    m.target = '0.1.17-c.2';
    setup(m.options, { upstream });
    assert.equal(fs.existsSync(database), false, 'the target service will create a new database');
    assert.equal(fs.existsSync(database + '-wal'), false);
    assert.equal(fs.existsSync(path.join(userdata, 'state.sqlite')), false);
    assert.ok(!fs.readdirSync(userdata).some(name => name.startsWith('db-before-stable-')));
    assert.ok(fs.existsSync(m.settings), 'settings and the data home stay in place');
    assert.ok(m.calls.findIndex(op => op.startsWith('preflight ')) < m.calls.indexOf('stop t3code-patched.service'));
  });
}

test('a preflight failure unrelated to the c.1 downgrade does not stop the service or change its database', t => {
  const m = machine(t);
  setup(m.options);
  const database = path.join(m.base, 'userdata/statev2.sqlite');
  write(database, 'leave intact');
  m.blockedMigrations = 'Could not read this database.';
  m.calls.length = 0;
  assert.throws(() => setup(m.options, { upstream: true }), /Could not read this database.*No service was stopped/);
  assert.ok(!m.calls.includes('stop t3code-patched.service'));
  assert.equal(fs.readFileSync(database, 'utf8'), 'leave intact');
});

test('connect does not delete an incompatible c.1 database', async t => {
  const m = machine(t);
  setup(m.options);
  const database = path.join(m.base, 'userdata/statev2.sqlite');
  write(database, 'leave intact');
  m.target = '0.1.17-c.2';
  m.blockedMigrations = migration179;
  m.calls.length = 0;
  await connect(m.options, { tailscale: true });
  assert.deepEqual(m.calls, [`pair --tailscale --tailscale-serve-port 8443 --base-dir ${m.base}`]);
  assert.equal(fs.readFileSync(database, 'utf8'), 'leave intact');
});

test('failed upstream service install restores the community launcher and brings the patched unit back', t => {
  const m = machine(t);
  setup(m.options);
  const oldLauncher = fs.readFileSync(m.launcher, 'utf8');
  const oldEnv = 'T3CODE_RELAY_URL=https://old.example.test\n';
  write(m.serviceEnv, oldEnv);
  m.calls.length = 0;
  m.upstreamInstallResult = fail;
  assert.throws(() => setup(m.options, { upstream: true }), /service install.*failed/);
  assert.ok(fs.existsSync(m.override));
  assert.ok(!fs.existsSync(m.officialUnit) && !fs.existsSync(m.dropIn));
  assert.ok(!fs.existsSync(m.serviceState));
  assert.equal(fs.readFileSync(m.launcher, 'utf8'), oldLauncher);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), oldEnv);
  assert.ok(m.calls.indexOf('stop t3code.service') < m.calls.indexOf('start t3code-patched.service'));
  assert.ok(m.calls.includes('enable t3code-patched.service'));
});

test('failed official installer restores the launcher without stopping the patched service', t => {
  const m = machine(t);
  setup(m.options);
  const oldLauncher = fs.readFileSync(m.launcher, 'utf8');
  m.calls.length = 0;
  m.installerResult = fail;
  assert.throws(() => setup(m.options, { upstream: true }), /install\.sh.*failed/);
  assert.equal(fs.readFileSync(m.launcher, 'utf8'), oldLauncher);
  assert.ok(fs.existsSync(m.override));
  assert.ok(!m.calls.includes('stop t3code-patched.service') && !m.calls.includes('service install'));
});

test('upstream supports fresh installs and rejects older official release trains before touching the service', t => {
  const m = machine(t);
  m.upstreamTarget = '0.1.16';
  const official = setup(m.options, { upstream: true });
  assert.equal(official.port, 3773);
  assert.equal(fs.existsSync(m.runtime), false);
  assert.ok(!m.calls.includes('stop t3code-patched.service'));
  assert.ok(fs.existsSync(m.officialUnit));

  const community = setup(m.options);
  assert.equal(community.port, 3774);
  m.calls.length = 0;
  assert.throws(() => setup(m.options, { upstream: true }), /downgrade.*0\.1\.17-c\.1.*0\.1\.16/);
  assert.deepEqual(m.calls, ['official latest']);
  assert.ok(fs.existsSync(m.override));
});

test('Executor setup waits for the T3 environment to finish starting before issuing a session', async t => {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    const starting = requests.length === 1;
    response.writeHead(starting ? 503 : 200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(starting ? { status: 'starting', migration: null } : { orchestrationProtocolVersion: 2 }));
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const sessionIssue = new Error('Reached session issuance');
  await assert.rejects(configureExecutorMcp({
    port: server.address().port,
    cli(args) {
      assert.deepEqual(args.slice(0, 3), ['auth', 'session', 'issue']);
      throw sessionIssue;
    },
  }), sessionIssue);
  assert.deepEqual(requests, Array(2).fill('/.well-known/t3/environment'));
});

function installProvider(m, bin) {
  const name = { codex: '@openai/codex', pi: '@earendil-works/pi-coding-agent', opencode: '@opencode/cli' }[bin];
  const dir = path.join(m.prefix, 'lib/node_modules', name);
  write(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', bin: { [bin]: 'cli.js' } }));
  write(path.join(dir, 'cli.js'), '');
  const binary = path.join(m.prefix, 'bin', bin);
  write(binary, '#!/bin/sh\n');
  fs.chmodSync(binary, 0o755);
  return binary;
}

test('both setup modes link OpenCode and show all its models in T3', t => {
  const m = machine(t, { customPaths: true });
  const read = () => JSON.parse(fs.readFileSync(m.settings)).providerInstances.opencode;
  const preferences = () => JSON.parse(fs.readFileSync(m.settings)).providerModelPreferences;
  setup(m.options);
  assert.equal(read(), undefined);

  const binaryPath = installProvider(m, 'opencode');
  fs.chmodSync(binaryPath, 0o644);
  setup(m.options);
  assert.equal(read(), undefined);
  assert.equal(preferences(), undefined);
  fs.chmodSync(binaryPath, 0o755);
  setup(m.options);
  assert.deepEqual(read(), { driver: 'opencode', enabled: true, config: { binaryPath } });
  assert.deepEqual(preferences(), { opencode: { hiddenModels: [] } });

  const settings = JSON.parse(fs.readFileSync(m.settings));
  settings.providerInstances.opencode = { driver: 'opencode', enabled: false, displayName: 'Local',
    config: { enabled: false, binaryPath: '/old/bin/opencode', customModels: ['other/custom'] } };
  const modelOrder = ['opencode/muse-ember-1.1-free'];
  settings.providerModelPreferences = {
    opencode: { hiddenModels: ['opencode/big-pickle', 'rawroute/base-flash', 'rawroute/base-alpha', 'other/old'], modelOrder },
    pi: { hiddenModels: ['default'] },
  };
  write(m.settings, JSON.stringify(settings));
  m.prefix = path.join(m.home, 'new-node');
  const updated = installProvider(m, 'opencode');
  setup(m.options, { upstream: true });
  assert.deepEqual(read(), {
    driver: 'opencode', enabled: true, displayName: 'Local', config: { binaryPath: updated, customModels: ['other/custom'] },
  });
  assert.deepEqual(preferences(), {
    opencode: { hiddenModels: [], modelOrder },
    pi: { hiddenModels: ['default'] },
  });
  const before = fs.statSync(m.settings);
  setup(m.options, { upstream: true });
  assert.equal(fs.statSync(m.settings).ino, before.ino);
  assert.equal(fs.existsSync(path.join(m.home, '.config/opencode')), false);
});

test('connects official Codex without a config, catalog or activation override', t => {
  const m = machine(t, { customPaths: true });
  const binaryPath = installProvider(m, 'codex');
  setup(m.options);
  assert.deepEqual(JSON.parse(fs.readFileSync(m.settings)).providerInstances.codex, {
    driver: 'codex', config: { setupMode: 'existing', binaryPath, homePath: path.join(m.home, '.codex'), shadowHomePath: '' },
  });
});

test('links only managed CLIs, disables default Claude and preserves other instances and preferences', async t => {
  const m = machine(t, { customPaths: true });
  const codex = installProvider(m, 'codex');
  const pi = installProvider(m, 'pi');
  const customAcp = { driver: 'acpRegistry', enabled: true, config: { source: 'local' } };
  const piPrefs = { hiddenModels: ['other'], modelOrder: ['rawroute/model'] };
  write(m.settings, JSON.stringify({ theme: 'dark', promptSuggestionsEnabled: true, providerModelPreferences: { pi: piPrefs }, providerInstances: {
    claudeAgent: { driver: 'claudeAgent', enabled: true, config: { enabled: true, launchArgs: 'keep' } },
    codex: { driver: 'codex', enabled: false, config: { enabled: false, setupMode: 'managed', customModels: ['extra'] } },
    pi: { driver: 'pi', enabled: false, displayName: 'My Pi', config: { launchArgs: '--no-approve' } },
    customAcp,
  } }));
  const read = () => JSON.parse(fs.readFileSync(m.settings, 'utf8'));
  setup(m.options);
  assert.equal(read().providerInstances.claudeAgent.enabled, false);
  assert.equal(read().promptSuggestionsEnabled, false);
  assert.equal(read().providerInstances.claudeAgent.config.launchArgs, 'keep');
  assert.deepEqual(read().providerModelPreferences.pi, piPrefs);
  assert.equal(read().providerInstances.codex.enabled, false);
  assert.equal(read().providerInstances.pi.enabled, false);

  const homePath = path.join(m.home, '.codex');
  assert.deepEqual(read().providerInstances.codex, { driver: 'codex', enabled: false,
    config: { enabled: false, setupMode: 'existing', binaryPath: codex, homePath, shadowHomePath: '', customModels: ['extra'] } });

  write(path.join(m.home, '.pi/agent/extensions/rawroute.ts'), '');
  write(path.join(m.home, '.pi/agent/settings.json'), '{"defaultProvider":"rawroute"}');
  m.links.push(reachable);
  await connect(m.options);
  assert.equal(read().providerInstances.pi.enabled, false);
  setup(m.options);
  assert.deepEqual(read().providerInstances.pi, { driver: 'pi', enabled: true, displayName: 'My Pi',
    config: { launchArgs: '--no-approve', binaryPath: pi } });
  assert.deepEqual(read().providerModelPreferences.pi, { ...piPrefs, hiddenModels: ['other', 'default'] });
  assert.deepEqual(read().providerInstances.customAcp, customAcp);
  assert.equal(read().theme, 'dark');
  const before = fs.statSync(m.settings);
  setup(m.options);
  assert.equal(fs.statSync(m.settings).ino, before.ino);
});

test('links native Muse without requiring settings or RawRoute auth', t => {
  const m = machine(t, { customPaths: true });
  const binaryPath = path.join(m.home, '.local/bin/muse');
  const read = () => JSON.parse(fs.readFileSync(m.settings)).providerInstances.muse;
  write(binaryPath, '#!/bin/sh\n');
  fs.chmodSync(binaryPath, 0o644);
  setup(m.options);
  assert.equal(read(), undefined);

  fs.chmodSync(binaryPath, 0o755);
  setup(m.options);
  assert.deepEqual(read(), { driver: 'muse', enabled: true, config: { binaryPath, customModels: [] } });
  const previous = fs.readFileSync(m.settings, 'utf8');
  setup(m.options);
  assert.equal(fs.readFileSync(m.settings, 'utf8'), previous);
  assert.ok(!fs.existsSync(path.join(m.home, '.config/muse/settings.json')));
});

test('upstream setup links Muse from PATH when the official install location is absent', t => {
  const m = machine(t);
  const bin = path.join(m.home, 'custom bin');
  const binaryPath = path.join(bin, 'muse');
  const settingsPath = path.join(m.home, '.config/muse/settings.json');
  const settings = JSON.stringify({ model: 'muse-ember-1.1', contributor_mode_enabled: true });
  write(binaryPath, '#!/bin/sh\n');
  fs.chmodSync(binaryPath, 0o755);
  write(settingsPath, settings);
  m.env.PATH = bin;
  setup(m.options, { upstream: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(m.settings)).providerInstances.muse,
    { driver: 'muse', enabled: true, config: { binaryPath, customModels: [] } });
  assert.equal(fs.readFileSync(settingsPath, 'utf8'), settings);
});

test('invalid settings stop setup safely and a failed install rolls back provider changes', t => {
  const m = machine(t);
  for (const invalid of ['{', '{"providerInstances":[]}', '{"providerInstances":{"claudeAgent":{"driver":"other"}}}']) {
    write(m.settings, invalid);
    assert.throws(() => setup(m.options), /JSON|provider/);
    assert.equal(fs.readFileSync(m.settings, 'utf8'), invalid);
  }
  assert.ok(!m.calls.includes('restart'));
  write(m.settings, '{"theme":"dark"}');
  m.serviceInstall = () => {
    assert.equal(JSON.parse(fs.readFileSync(m.settings)).providerInstances.claudeAgent.enabled, false);
    return fail;
  };
  assert.throws(() => setup(m.options), /restart .*failed/);
  assert.equal(fs.readFileSync(m.settings, 'utf8'), '{"theme":"dark"}');
});

test('updates community revisions numerically and blocks runtime and selection downgrades', t => {
  const m = machine(t);
  setup(m.options);
  m.target = '0.1.17-c.10';
  setup(m.options);
  m.target = '0.1.17-c.2';
  assert.throws(() => setup(m.options), /downgrade/);
  write(m.serviceState, JSON.stringify({ activeVersion: '0.1.18' }));
  assert.throws(() => setup(m.options), /downgrade.*service-state/);
  m.target = '0.1.18';
  assert.throws(() => setup(m.options), /Invalid community/);
});

test('migrates the previous managed client once, removes only conflicting service.env values and keeps a good link', async t => {
  const m = machine(t);
  m.setCli(release);
  m.activate(release);
  write(m.override, '# Managed self-hosted T3 Connect\n[Service]\n');
  m.legacy = true;
  const unrelated = '# Keep this comment\nT3CODE_LAN=true\nOTHER="keep me"\n';
  write(m.serviceEnv, unrelated + 'T3CODE_RELAY_URL=https://old.example.test\n' +
    'export T3CODE_CLERK_CLI_OAUTH_CLIENT_ID=old\nT3CODE_CHANNEL=nightly\nT3CODE_VERSION=latest\n' +
    'T3CODE_RELEASE_BASE_URL=https://old.example.test\n');
  m.links.push({ ...reachable, relayUrl: relay + ':443/' }, reachable);
  setup(m.options);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), unrelated + 'T3CODE_TAILSCALE_SERVE=true\nT3CODE_TAILSCALE_SERVE_PORT=8443\n');
  assert.ok(m.calls.includes('retire legacy'));
  assert.equal(m.activations, 2);
  await connect(m.options);
  assert.equal(m.activations, 2);
  assert.ok(!m.calls.includes('connect logout') && !m.calls.includes('connect link --headless'));
  fs.appendFileSync(m.wrapper, '\n# Updated service wrapper\n');
  m.links.push(reachable);
  await connect(m.options);
  assert.equal(m.activations, 2);
  assert.ok(!m.calls.includes('connect logout'));
});

const communityShortcuts = [
  { key: 'mod+k backspace', command: 'thread.settle', when: '!terminalFocus' },
  { key: 'mod+,', command: 'settings.open', when: '!terminalFocus' },
];

test('community setup adds shortcuts without replacing existing preferences', t => {
  const m = machine(t, { customPaths: true });
  const file = path.join(m.base, 'userdata/keybindings.json');
  const existing = [
    { key: 'mod+k', command: 'commandPalette.toggle', when: '!terminalFocus' },
    { key: 'mod+shift+m', command: 'modelPicker.toggle', when: '!terminalFocus' },
    { key: 'mod+shift+s', command: 'thread.settle', when: '!terminalFocus' },
    { key: 'mod+,', command: 'usage.open', when: '!terminalFocus' },
  ];
  write(file, JSON.stringify(existing));
  m.target = '0.1.18-c.4';
  setup(m.options);
  assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(existing));
  m.target = '0.1.18-c.5';
  setup(m.options);
  const after = fs.readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(after), [...existing, ...communityShortcuts]);
  const inode = fs.statSync(file).ino;
  setup(m.options);
  assert.equal(fs.readFileSync(file, 'utf8'), after);
  assert.equal(fs.statSync(file).ino, inode);

  m.upstreamTarget = '0.1.18';
  setup(m.options, { upstream: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), existing);
});

test('failed community restart rolls back the managed keybindings', t => {
  const m = machine(t);
  m.target = '0.1.18-c.6';
  const file = path.join(m.base, 'userdata/keybindings.json');
  m.restart = () => {
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), communityShortcuts);
    return fail;
  };
  assert.throws(() => setup(m.options), /restart .*failed/);
  assert.ok(!fs.existsSync(file));
});

test('failed service setup restores the original override and service.env and remains retryable', t => {
  const m = machine(t);
  const previous = '# original override\n';
  const original = '# original service configuration\nT3CODE_RELAY_URL=https://old.example.test\nA=value\n';
  write(m.override, previous);
  write(m.serviceEnv, original);
  m.serviceInstall = () => {
    assert.ok(!Object.hasOwn(parseEnv(fs.readFileSync(m.serviceEnv, 'utf8')), 'T3CODE_RELAY_URL'));
    return fail;
  };
  assert.throws(() => setup(m.options), /restart .*failed/);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), original);
  assert.equal(fs.readFileSync(m.override, 'utf8'), previous);
  m.serviceInstall = undefined;
  setup(m.options);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), '# original service configuration\nA=value\nT3CODE_TAILSCALE_SERVE=true\nT3CODE_TAILSCALE_SERVE_PORT=8443\n');
  assert.equal(m.activations, 1);
});

test('rollback keeps unrelated service.env writes made by T3 during a failed install', async t => {
  const m = machine(t);
  write(m.serviceEnv, 'export T3CODE_RELAY_URL=https://old.example.test\nOTHER=before\n');
  m.serviceInstall = () => {
    write(m.serviceEnv, '# added by T3\nOTHER=after\nT3CODE_LAN=false\n');
    return fail;
  };
  assert.throws(() => setup(m.options), /restart .*failed/);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'),
    'export T3CODE_RELAY_URL=https://old.example.test\n# added by T3\nOTHER=after\nT3CODE_LAN=false\n');
  assert.ok(!fs.existsSync(m.override));
  assert.ok(!m.calls.includes('connect logout'));
});

test('failed restart restores stale client settings even when the service override was current', t => {
  const m = machine(t);
  setup(m.options);
  const old = 'T3CODE_HOSTED_APP_URL=https://old.example.test\n';
  write(m.serviceEnv, old);
  m.restart = () => fail;
  assert.throws(() => setup(m.options), /restart .*failed/);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), old);
  m.restart = undefined;
  m.links.push(reachable);
  setup(m.options);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), 'T3CODE_TAILSCALE_SERVE=true\nT3CODE_TAILSCALE_SERVE_PORT=8443\n');
  assert.equal(m.activations, 2);
});

test('setup normalizes stale Tailscale Serve settings without losing unrelated service.env values', t => {
  const m = machine(t);
  const unrelated = '# Keep this comment\nOTHER="keep me"\n';
  write(m.serviceEnv, unrelated +
    'export T3CODE_TAILSCALE_SERVE=false\nT3CODE_TAILSCALE_SERVE_PORT=443\nT3CODE_TAILSCALE_SERVE_PORT=8444\n');
  setup(m.options);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), unrelated + 'T3CODE_TAILSCALE_SERVE=true\nT3CODE_TAILSCALE_SERVE_PORT=8443\n');
  setup(m.options);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), unrelated + 'T3CODE_TAILSCALE_SERVE=true\nT3CODE_TAILSCALE_SERVE_PORT=8443\n');
});

test('connect never bootstraps a missing or ambiguous installation', async t => {
  const m = machine(t);
  for (const tailscale of [true, false]) await assert.rejects(connect(m.options, { tailscale }), /t3code:setup/);
  m.setCli(release);
  write(m.override, '');
  write(m.officialUnit, '');
  await assert.rejects(connect(m.options), /t3code:setup/);
  assert.deepEqual(m.calls, []);
});

test('both connect modes use the build selected by setup without installing or updating', async t => {
  const m = machine(t);
  for (const upstream of [false, true, false]) {
    setup(m.options, { upstream });
    m.calls.length = 0;
    m.links.push(unlinked, reachable);
    await connect(m.options);
    await connect(m.options, { tailscale: true });
    assert.deepEqual(m.calls, ['connect status --json', 'connect link --headless',
      upstream ? 'restart official' : 'restart', 'connect status --json', `pair --tailscale --tailscale-serve-port 8443 --base-dir ${m.base}`]);
  }
});

test('connect links an installed machine and migrates a different relay', async t => {
  for (const state of [unlinked, { ...reachable, relayUrl: 'https://old.example.test' }]) {
    const m = machine(t);
    setup(m.options);
    m.links.push(state);
    if (state !== unlinked) m.links.push(unlinked);
    m.links.push(reachable);
    await connect(m.options);
    assert.deepEqual(m.calls.filter(op => op.startsWith('connect ') && op !== 'connect status --json'),
      state === unlinked ? ['connect link --headless'] : ['connect logout', 'connect link --headless']);
    assert.equal(m.activations, 2);
  }
});

test('Tailscale mode pairs the managed service directly without changing a relay login', async t => {
  const m = machine(t, { customPaths: true });
  setup(m.options);
  const existingLink = { ...reachable, relayUrl: 'https://old.example.test' };
  m.links.push(existingLink);
  const pair = `pair --tailscale --tailscale-serve-port 8443 --base-dir ${m.base}`;
  await connect(m.options, { tailscale: true });
  assert.equal(m.calls.at(-1), pair);

  m.calls.length = 0;
  m.probes = [fail, success()];
  m.pairResult = fail;
  await assert.rejects(connect(m.options, { tailscale: true }), /pair --tailscale --tailscale-serve-port 8443.*failed/);
  assert.equal(m.calls.at(-1), pair);
  assert.deepEqual(m.links, [existingLink]);
});

function privateRoutes(ports) {
  const config = { TCP: {}, Web: {} };
  for (const [port, target] of Object.entries(ports)) {
    config.TCP[port] = { HTTPS: true };
    config.Web[`bull.ts.net:${port}`] = { Handlers: { '/': { Proxy: `http://127.0.0.1:${target}` } } };
  }
  return config;
}

for (const upstream of [false, true]) {
  test(`setup repairs stale private routes after ${upstream ? 'official' : 'community'} activation and is idempotent`, t => {
    const m = machine(t);
    const target = upstream ? 3773 : 3774;
    const old = upstream ? 3774 : 3773;
    m.serveConfig = privateRoutes({ 443: old, 8443: old, 10443: target, 11443: old });
    m.serveConfig.AllowFunnel = { 'bull.ts.net:8443': true };
    const original = m.options.execute;
    const writes = [];
    m.options.execute = (command, args, options) => {
      if (command !== 'tailscale' || args[1] !== '--bg') return original(command, args, options);
      assert.ok(m.calls.includes(upstream ? 'status --json' : 'restart'));
      const port = Number(args[3].split('=')[1]);
      assert.deepEqual(args, ['serve', '--bg', '--yes', `--https=${port}`, `http://127.0.0.1:${target}`]);
      writes.push(port);
      m.serveConfig.Web[`bull.ts.net:${port}`].Handlers['/'].Proxy = args[4];
      return success();
    };
    setup(m.options, { upstream });
    setup(m.options, { upstream });
    assert.deepEqual(writes, [443, 11443]);
    assert.match(fs.readFileSync(m.serviceEnv, 'utf8'), /SERVE_PORT=443\n/);
  });
}

test('setup restores a private endpoint removed by shutdown, but not a reclaimed port', t => {
  const m = machine(t);
  m.listeners = '';
  m.serveConfig = privateRoutes({ 443: 3774, 10443: 3774, 11443: 3773 });
  const original = m.options.execute;
  let reads = 0;
  const restored = [];
  m.options.execute = (command, args, options) => {
    if (command === 'tailscale' && args[1] === 'status' && ++reads === 2) {
      m.serveConfig = privateRoutes({ 11443: 8080 });
    }
    if (command === 'tailscale' && args[1] === '--bg') {
      const port = Number(args[3].split('=')[1]);
      restored.push(port);
      const added = privateRoutes({ [port]: 3774 });
      Object.assign(m.serveConfig.TCP, added.TCP);
      Object.assign(m.serveConfig.Web, added.Web);
      return success();
    }
    return original(command, args, options);
  };
  setup(m.options);
  assert.deepEqual(restored, [443, 10443]);
});

test('setup moves a displaced private endpoint past occupied ports without claiming free 443', t => {
  const m = machine(t);
  m.listeners = 'LISTEN 0 512 0.0.0.0:12443 0.0.0.0:*';
  m.serveConfig = privateRoutes({ 10443: 3774 });
  const original = m.options.execute;
  let reads = 0;
  m.options.execute = (command, args, options) => {
    if (command === 'tailscale' && args[1] === 'status' && ++reads === 2) {
      m.serveConfig = privateRoutes({ 8443: 28468, 10443: 8888, 11443: 3000 });
      m.serveConfig.AllowFunnel = { 'bull.ts.net:8443': true };
    }
    if (command === 'tailscale' && args[1] === '--bg') {
      assert.equal(args[3], '--https=13443');
      const added = privateRoutes({ 13443: 3774 });
      Object.assign(m.serveConfig.TCP, added.TCP);
      Object.assign(m.serveConfig.Web, added.Web);
      return success();
    }
    return original(command, args, options);
  };
  setup(m.options);
  assert.ok(m.serveConfig.Web['bull.ts.net:13443']);
  assert.match(fs.readFileSync(m.serviceEnv, 'utf8'), /SERVE_PORT=13443\n/);
});

test('setup skips shared, foreground, unrelated and live targets', t => {
  const m = machine(t);
  m.serveConfig = privateRoutes({ 443: 3773, 8443: 3773, 10443: 28468 });
  m.serveConfig.Web['bull.ts.net:443'].Handlers['/other'] = { Proxy: 'http://127.0.0.1:3000' };
  m.serveConfig.Foreground = { session: privateRoutes({ 8443: 3773 }) };
  setup(m.options);
  m.serveConfig = privateRoutes({ 443: 3773 });
  m.listeners = 'LISTEN 0 512 127.0.0.1:3773 0.0.0.0:*';
  setup(m.options);
  assert.ok(!m.calls.some(call => call.startsWith('tailscale serve')));
});

test('setup verifies Serve writes and retries on rerun without rolling back the healthy server', t => {
  const m = machine(t);
  m.serveConfig = privateRoutes({ 443: 3773 });
  m.serveResult = success();
  assert.throws(() => setup(m.options), /Failed to verify Tailscale route/);
  assert.equal(m.installed, release);
  m.serveConfig = privateRoutes({ 443: 3774 });
  setup(m.options);
});

test('Bull reuses private 443 and never pairs through or changes the unrelated 8443 Funnel', async t => {
  const m = machine(t);
  m.listeners = 'LISTEN 0 4096 100.119.104.16%tailscale0:443 0.0.0.0:*\nLISTEN 0 4096 0.0.0.0:8443 0.0.0.0:*';
  m.serveConfig = {
    TCP: { 443: { HTTPS: true }, 8443: { HTTPS: true } },
    Web: {
      'bull.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3773' } } },
      'bull.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:28468' } } },
    },
    AllowFunnel: { 'bull.ts.net:8443': true },
  };
  setup(m.options, { upstream: true });
  assert.match(fs.readFileSync(m.serviceEnv, 'utf8'), /SERVE_PORT=443\n/);
  write(m.runtime, JSON.stringify({ port: 3773 }));
  write(m.serviceEnv, 'OTHER=preserved\nT3CODE_TAILSCALE_SERVE_PORT=8443\n');
  m.calls.length = 0;
  await connect(m.options, { tailscale: true });
  assert.deepEqual(m.calls, [`pair --tailscale --tailscale-serve-port 443 --base-dir ${m.base}`]);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), 'OTHER=preserved\nT3CODE_TAILSCALE_SERVE=true\nT3CODE_TAILSCALE_SERVE_PORT=443\n');
});

test('new pairing defaults to 8443 and never falls back to free port 443', async t => {
  const m = machine(t);
  m.listeners = '';
  setup(m.options);
  assert.match(fs.readFileSync(m.serviceEnv, 'utf8'), /SERVE_PORT=8443\n/);
  const pair = port => `pair --tailscale --tailscale-serve-port ${port} --base-dir ${m.base}`;
  m.calls.length = 0;
  await connect(m.options, { tailscale: true });
  assert.deepEqual(m.calls, [pair(8443)]);

  m.serveConfig = privateRoutes({ 8443: 3774 });
  m.serveConfig.AllowFunnel = { 'bull.ts.net:8443': true };
  m.calls.length = 0;
  m.pairResults = [{ status: 1, stderr: 'ServePortOccupiedError' }, success()];
  await connect(m.options, { tailscale: true });
  assert.deepEqual(m.calls, [pair(10443), pair(11443)]);
  assert.match(fs.readFileSync(m.serviceEnv, 'utf8'), /SERVE_PORT=11443\n/);

  m.serveConfig = privateRoutes({ 11443: 3774 });
  m.calls.length = 0;
  await connect(m.options, { tailscale: true });
  assert.deepEqual(m.calls, [pair(11443)]);
});

test('setup works without tailscaled; pairing refuses to guess when routes cannot be inspected', async t => {
  const m = machine(t);
  m.statusResult = fail;
  setup(m.options);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), 'T3CODE_TAILSCALE_SERVE=false\n');
  m.calls.length = 0;
  await assert.rejects(connect(m.options, { tailscale: true }), /Serve status/);
  assert.deepEqual(m.calls, []);
});

test('Tailscale pairing elevates only denied Serve writes and retries pairing as the user', async t => {
  for (const upstream of [false, true]) {
    const m = machine(t);
    setup(m.options, { upstream });
    const port = upstream ? 3773 : 3774;
    write(m.runtime, JSON.stringify({ port }));
    m.calls.length = 0;
    m.pairResults = [{ status: 1, stderr: upstream ? 'tailscale serve failed for HTTPS port 8443.' :
      'Tailscale refused the Serve config because this user is not its operator.' }, success()];
    m.serveResult = { status: 1, stderr: 'Access denied: serve config denied' };
    await connect(m.options, { tailscale: true });
    const pair = `pair --tailscale --tailscale-serve-port 8443 --base-dir ${m.base}`;
    const serve = `tailscale serve --bg --https=8443 http://127.0.0.1:${port}`;
    assert.deepEqual(m.calls, [pair, ...(upstream ? [serve] : []), `sudo -- ${serve}`, pair]);
  }
});

test('Tailscale never elevates a collision or unrelated failure, and stops on sudo cancellation', async t => {
  const m = machine(t);
  setup(m.options);
  m.calls.length = 0;
  m.pairResult = { status: 1, stderr: 'ServePortOccupiedError: HTTPS port 8443 already serves something else.\n' };
  await assert.rejects(connect(m.options, { tailscale: true }), /No available private/);
  assert.equal(m.calls.length, 7);
  assert.ok(m.calls.every(call => call.startsWith('pair --tailscale')));
  m.pairResult = { status: 1, stderr: 'tailscale serve failed for HTTPS port 8443.' };
  m.serveResult = { status: 1, stderr: 'tailscaled is not running\n' };
  await assert.rejects(connect(m.options, { tailscale: true }), /tailscale serve .*failed/);
  assert.ok(!m.calls.some(call => call.startsWith('sudo')));
  m.pairResult = { status: 1, stderr: 'TailscaleOperatorRequiredError' };
  m.sudoResult = fail;
  await assert.rejects(connect(m.options, { tailscale: true }), /sudo -- tailscale serve .*failed/);
  assert.match(m.calls.at(-1), /^sudo -- tailscale serve /);
});

test('CLI rejects invalid combinations rather than starting a setup or sign-in', () => {
  const script = new URL('../dot_config/t3code/setup.mjs', import.meta.url);
  for (const args of [['--tailscale'], ['--upstream', '--tailscale'], ['--upstream', '--upstream'],
    ['--connect', '--upstream'], ['--connect', '--unknown'], ['--connect', '--tailscale', '--tailscale']]) {
    const result = spawnSync(process.execPath, [fileURLToPath(script), ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Usage: mise run t3code:setup/);
    assert.equal(result.stdout, '');
  }
});

test('connect never accepts a self-hosted relay after linking', async t => {
  const m = machine(t);
  setup(m.options);
  m.links.push(unlinked, { ...reachable, relayUrl: 'https://old.example.test' });
  await assert.rejects(connect(m.options), /non-official relay/);
});

test('connect recovers a revoked link once, including revocation discovered after restart', async t => {
  for (const states of [[revoked, reachable], [linked, revoked, reachable], [revoked, revoked]]) {
    const m = machine(t);
    setup(m.options);
    const stillRevoked = states.at(-1) === revoked;
    m.links.push(...states);
    if (stillRevoked) await assert.rejects(connect(m.options), /relay revoked/);
    else await connect(m.options);
    assert.deepEqual(m.calls.filter(op => ['connect logout', 'connect link --headless'].includes(op)),
      ['connect logout', 'connect link --headless']);
  }
});

test('transient reachability failure and invalid status never sign out or relink a working machine', async t => {
  const m = machine(t);
  setup(m.options);
  m.links.push({ ...linked, reachability: { status: 'unreachable' } }, reachable);
  await connect(m.options);
  m.links.push('bad json', {}, { ...reachable, relayUrl: 123 });
  await assert.rejects(connect(m.options), /JSON.*Connect status/);
  await assert.rejects(connect(m.options), /determine whether T3 Connect is linked/);
  await assert.rejects(connect(m.options), /determine whether T3 Connect is linked/);
  assert.ok(!m.calls.includes('connect logout') && !m.calls.includes('connect link --headless'));
});

test('both tasks reject non-Linux, Android and Termux before I/O or network access', async () => {
  for (const [platform, env] of [['win32', {}], ['android', {}], ['linux', { TERMUX_VERSION: '1' }],
    ['linux', { PREFIX: '/data/data/com.termux/files/usr' }]]) {
    const options = { platform, env, execute: () => assert.fail('unexpected execution') };
    assert.throws(() => setup(options), /not supported/);
    await assert.rejects(connect(options), /not supported/);
  }
});

test('wrapper removes custom overrides after managed secrets for service, login and CLI calls', t => {
  const m = machine(t);
  write(path.join(m.home, '.config/secrets/load.sh'), 'export RAWROUTE_LOCAL_API_KEY=fixture\nexport T3CODE_RELAY_URL=https://old.example.test\n');
  write(m.launcher, `#!/bin/sh
[ "$RAWROUTE_LOCAL_API_KEY" = fixture ] &&
[ "$T3CODE_CHANNEL" = stable ] || exit 1
if env | grep -Eq '^T3CODE_(HOSTED_APP_URL|RELAY_URL|CLERK_.*|RELEASE_BASE_URL)='; then exit 1; fi
printf '%s\\n' "$@"
`);
  fs.chmodSync(m.launcher, 0o755);
  for (const args of [[], ['__service-launcher'], ['service', 'install'], ['status', '--json'],
    ['connect', 'login', '--headless'], ['connect', 'link', '--headless'], ['connect', 'status', '--json']]) {
    const result = spawnSync('/bin/sh', [m.wrapper, m.launcher, ...args], {
      env: { ...m.env, PATH: process.env.PATH }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split('\n'), args.length ? args : ['__service-launcher']);
  }
});

test('T3 setup hands off once to a named timer without forwarding agent credentials', () => {
  const env = { PATH: '/bin', T3_MCP_BEARER_TOKEN: 'private' };
  const cgroup = '0::/user.slice/app-t3code.slice/t3code-terminal-123.scope\n';
  const execute = (bin, args) => {
    assert.equal(bin, 'systemd-run');
    for (const arg of ['--user', '--unit=t3code-setup', '--on-active=5s', '--timer-property=AccuracySec=1s',
      '--setenv=PATH', '--setenv=T3_SETUP_WORKER=1']) assert.ok(args.includes(arg));
    assert.doesNotMatch(args.join(' '), /TOKEN|private/);
    assert.deepEqual(args.slice(-3), [process.execPath, fileURLToPath(new URL('../dot_config/t3code/setup.mjs', import.meta.url)), '--upstream']);
    return { status: 0 };
  };
  assert.equal(scheduleFromT3('--upstream', { env, cgroup, execute }), true);
  assert.equal(scheduleFromT3(undefined, { env, cgroup: '/session-1.scope', execute: assert.fail }), false);
  assert.equal(scheduleFromT3(undefined, { env: { T3_SETUP_WORKER: '1' }, cgroup, execute: assert.fail }), false);
  assert.throws(() => scheduleFromT3(undefined, { env, cgroup, execute: () => ({ status: 1 }) }), /systemd-run/);
});
