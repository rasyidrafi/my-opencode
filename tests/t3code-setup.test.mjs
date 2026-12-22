import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { connect, setup } from '../dot_config/t3code/setup.mjs';

const release = '0.1.16';
const latest = 'https://github.com/pingdotgg/t3code/releases/latest';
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
  const override = path.join(config, 'systemd/user/t3code.service.d/secrets-loader.conf');
  const serviceEnv = path.join(base, 'service.env');
  const serviceState = path.join(base, 'runtime/service-state.json');
  const runtime = path.join(base, 'userdata/server-runtime.json');
  write(wrapper, fs.readFileSync(new URL('../dot_config/t3code/service.sh', import.meta.url)));
  const calls = [];
  const m = {
    home, env, launcher, wrapper, override, serviceState, serviceEnv, runtime, base, calls,
    prefix: path.join(home, 'node'), settings: path.join(base, 'userdata/settings.json'),
    release, target: release, links: [], activations: 0, legacy: false,
    setCli(version) { write(launcher, version); },
    activate(version) {
      write(serviceState, JSON.stringify({ protocol: 4, activeVersion: version }));
      write(runtime, JSON.stringify({ serverVersion: version, origin: 'http://127.0.0.1:3773' }));
      m.activations++;
    },
  };
  const execute = (command, args, options) => {
    if (command === 'mise') {
      assert.deepEqual(args, ['exec', '--', 'npm', 'prefix', '-g']);
      return success(m.prefix);
    }
    assert.ok(options.timeout > 0 && options.timeout <= 900_000);
    if (command === 'curl') {
      if (args.at(-1) === 'http://127.0.0.1:3773/.well-known/t3/environment') {
        assert.equal(options.stdio, 'ignore');
        assert.ok(args.includes('--noproxy'));
        calls.push('probe');
        return m.probes?.shift() ?? success();
      }
      assert.ok(args.includes('--max-time') && args.includes('--connect-timeout') && args.includes('=https'));
      if (args.includes(latest)) {
        calls.push('latest');
        assert.ok(args.includes('--location'));
        assert.ok(args.join(' ').includes('Accept: application/json'));
        return m.latestMetadata ?? success(JSON.stringify({ tag_name: 'v' + m.release }));
      }
      assert.ok(args.includes('https://t3.codes/install.sh'));
      calls.push('install.sh');
      m.installer = args[args.indexOf('--output') + 1];
      write(m.installer, '#!/bin/sh\n');
      return success();
    }
    assert.equal(options.env.T3CODE_VERSION, m.target);
    assert.equal(options.env.T3CODE_CHANNEL, 'stable');
    assert.equal(options.env.T3CODE_HOME, base);
    assert.equal(options.env.T3CODE_INSTALL_BIN_DIR, customPaths ? path.dirname(launcher) : undefined);
    assert.ok(!Object.hasOwn(options.env, 'T3CODE_RELEASE_BASE_URL'));
    assert.ok(!Object.hasOwn(options.env, 'T3CODE_RELAY_URL'));
    assert.ok(!Object.hasOwn(options.env, 'T3CODE_HOSTED_APP_URL'));
    assert.ok(!Object.keys(options.env).some(key => key.startsWith('T3CODE_CLERK_')));
    if (command === 'sh') {
      calls.push('install CLI');
      assert.deepEqual(args, [m.installer]);
      if (m.install) return m.install();
      m.setCli(m.target);
      return success();
    }
    if (command === 'systemctl') {
      assert.equal(args[0], '--user');
      assert.ok(args.includes('t3-self-host-connect.service'));
      if (args[1] === 'show') return success(m.legacy ? 'loaded\n' : 'not-found\n');
      assert.deepEqual(args.slice(1, 3), ['disable', '--now']);
      calls.push('retire legacy');
      m.legacy = false;
      return success();
    }
    assert.equal(command, '/bin/sh');
    assert.deepEqual(args.slice(0, 2), [wrapper, launcher]);
    const op = args.slice(2).join(' ');
    calls.push(op);
    const version = fs.readFileSync(launcher, 'utf8');
    if (op === '--version') return success('t3 v' + version + '\n');
    const overrideText = fs.readFileSync(override, 'utf8');
    assert.match(overrideText, /^# Managed T3 Code service wrapper /);
    assert.ok(overrideText.endsWith(`ExecStart=/bin/sh "${wrapper}" "${launcher}" __service-launcher\n`));
    const active = fs.existsSync(serviceState) && JSON.parse(fs.readFileSync(serviceState)).activeVersion;
    if (op === 'service install') {
      if (m.serviceInstall) return m.serviceInstall();
      // The official command is a no-op on a current, healthy service.
      if (active !== version) m.activate(version);
      return success();
    }
    if (op === 'service restart') {
      if (m.restart) return m.restart();
      m.activate(version);
      return success();
    }
    assert.equal(active, version, 'the old service still owns SQLite');
    if (op === 'status --json') {
      return m.serviceStatus ?? success(JSON.stringify({ service: { supported: true, installed: true, installedVersion: active } }));
    }
    if (op === 'connect status --json') {
      const status = m.links.shift() ?? unlinked;
      return typeof status === 'string' ? success(status) : success(JSON.stringify(status));
    }
    if (args[2] === 'pair') {
      assert.deepEqual(args.slice(2), ['pair', '--tailscale', '--base-dir', base]);
      assert.equal(options.stdio, 'inherit');
      return m.pairResult ?? success();
    }
    assert.ok(['connect logout', 'connect link --headless'].includes(op), op);
    return success();
  };
  m.options = { platform: 'linux', env, execute };
  return m;
}

test('setup installs the latest official CLI, then restarts the installed service on rerun without rewriting the unit', t => {
  const m = machine(t, { customPaths: true });
  setup(m.options);
  assert.deepEqual(m.calls, ['latest', 'install.sh', 'install CLI', '--version', 'service install', 'status --json']);
  assert.equal(fs.existsSync(m.installer), false);
  const before = fs.statSync(m.override);
  m.calls.length = 0;
  setup(m.options);
  assert.deepEqual(m.calls, ['latest', '--version', 'service install', 'service restart', 'status --json']);
  assert.equal(fs.statSync(m.override).ino, before.ino);
  assert.equal(m.activations, 2);
  assert.equal(m.env.T3CODE_CHANNEL, 'nightly');
});

test('the default install path does not change a current systemd unit on repeated runs, but still restarts the service', async t => {
  const m = machine(t);
  setup(m.options);
  m.env.T3CODE_INSTALL_BIN_DIR = path.dirname(m.launcher);
  m.links.push(reachable);
  m.calls.length = 0;
  await connect(m.options);
  assert.equal(m.activations, 2);
  assert.deepEqual(m.calls, ['latest', '--version', 'service install', 'service restart', 'status --json', 'connect status --json']);
});

function installProvider(m, bin) {
  const name = bin === 'codex' ? '@openai/codex' : '@earendil-works/pi-coding-agent';
  const dir = path.join(m.prefix, 'lib/node_modules', name);
  write(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', bin: { [bin]: 'cli.js' } }));
  write(path.join(dir, 'cli.js'), '');
  const binary = path.join(m.prefix, 'bin', bin);
  write(binary, '#!/bin/sh\n');
  fs.chmodSync(binary, 0o755);
  return binary;
}

test('links only managed CLIs, disables default Claude and preserves other instances and preferences', async t => {
  const m = machine(t, { customPaths: true });
  const codex = installProvider(m, 'codex');
  const pi = installProvider(m, 'pi');
  const dsh = { driver: 'acpRegistry', enabled: true, config: { source: 'local' } };
  write(m.settings, JSON.stringify({ theme: 'dark', providerInstances: {
    claudeAgent: { driver: 'claudeAgent', enabled: true, config: { enabled: true, launchArgs: 'keep' } },
    codex: { driver: 'codex', enabled: false, config: { enabled: false, setupMode: 'managed', customModels: ['extra'] } },
    pi: { driver: 'pi', enabled: false, displayName: 'My Pi', config: { launchArgs: '--no-approve' } },
    dsh,
  } }));
  const read = () => JSON.parse(fs.readFileSync(m.settings, 'utf8'));
  setup(m.options);
  assert.equal(read().providerInstances.claudeAgent.enabled, false);
  assert.equal(read().providerInstances.claudeAgent.config.launchArgs, 'keep');
  assert.equal(read().providerInstances.codex.enabled, false);
  assert.equal(read().providerInstances.pi.enabled, false);

  const homePath = path.join(m.home, '.codex');
  const catalog = path.join(homePath, 'rawroute-models.json');
  write(path.join(homePath, 'config.toml'), `model_provider = 'rawroute'\nmodel_catalog_json = '${catalog}'\n`);
  write(catalog, JSON.stringify({ models: [{ slug: 'gpt-6-luna' }] }));
  setup(m.options);
  assert.deepEqual(read().providerInstances.codex, { driver: 'codex', enabled: true,
    config: { setupMode: 'existing', binaryPath: codex, homePath, shadowHomePath: '', customModels: [] } });
  assert.equal(read().providerInstances.pi.enabled, false);

  write(path.join(m.home, '.pi/agent/extensions/rawroute.ts'), '');
  write(path.join(m.home, '.pi/agent/settings.json'), '{"defaultProvider":"rawroute"}');
  m.links.push(reachable);
  await connect(m.options);
  assert.deepEqual(read().providerInstances.pi, { driver: 'pi', enabled: true, displayName: 'My Pi',
    config: { launchArgs: '--no-approve', binaryPath: pi } });
  assert.deepEqual(read().providerInstances.dsh, dsh);
  assert.equal(read().theme, 'dark');
  const before = fs.statSync(m.settings);
  setup(m.options);
  assert.equal(fs.statSync(m.settings).ino, before.ino);
});

test('links the managed Muse launcher with its native catalog independently of npm providers', t => {
  const m = machine(t, { customPaths: true });
  const binaryPath = path.join(m.home, '.local/bin/muse');
  write(binaryPath, '#!/bin/sh\n');
  fs.chmodSync(binaryPath, 0o755);
  const read = () => JSON.parse(fs.readFileSync(m.settings)).providerInstances.muse;
  setup(m.options);
  assert.equal(read(), undefined);
  write(path.join(m.home, '.config/muse/settings.json'), JSON.stringify({
    model: 'muse-ember-1-1', endpoint_transport: { auth: 'command' },
  }));
  setup(m.options);
  assert.deepEqual(read(), { driver: 'muse', enabled: true, config: { binaryPath, customModels: [] } });
  const previous = fs.readFileSync(m.settings, 'utf8');
  setup(m.options);
  assert.equal(fs.readFileSync(m.settings, 'utf8'), previous);
});

test('invalid settings stop setup safely and a failed install rolls back provider changes', t => {
  const m = machine(t);
  for (const invalid of ['{', '{"providerInstances":[]}', '{"providerInstances":{"claudeAgent":{"driver":"other"}}}']) {
    write(m.settings, invalid);
    assert.throws(() => setup(m.options), /JSON|provider/);
    assert.equal(fs.readFileSync(m.settings, 'utf8'), invalid);
  }
  assert.ok(!m.calls.includes('service install'));
  write(m.settings, '{"theme":"dark"}');
  m.serviceInstall = () => {
    assert.equal(JSON.parse(fs.readFileSync(m.settings)).providerInstances.claudeAgent.enabled, false);
    return fail;
  };
  assert.throws(() => setup(m.options), /service install failed/);
  assert.equal(fs.readFileSync(m.settings, 'utf8'), '{"theme":"dark"}');
});

test('both tasks follow official releases before SQLite queries and preserve machine state and links', async t => {
  const m = machine(t);
  m.release = '0.1.9';
  m.target = '0.1.9';
  setup(m.options);
  const identity = path.join(m.base, 'userdata/environment-id');
  const settings = path.join(m.base, 'userdata/settings.json');
  write(identity, 'existing-machine');
  const originalSettings = fs.readFileSync(settings, 'utf8');
  assert.equal(JSON.parse(originalSettings).providerInstances.claudeAgent.enabled, false);
  for (const [task, version] of [[setup, '0.1.10'], [connect, '0.1.16'], [connect, '0.2.0']]) {
    m.release = version;
    m.target = version;
    m.calls.length = 0;
    const before = m.activations;
    if (task === connect) m.links.push(linked, reachable);
    await task(m.options);
    assert.equal(m.calls[0], 'latest');
    assert.ok(m.calls.includes('install CLI'));
    assert.ok(m.calls.indexOf('service install') < m.calls.indexOf('status --json'));
    assert.ok(!m.calls.includes('connect logout') && !m.calls.includes('connect link --headless'));
    assert.equal(m.activations, before + 1);
    assert.equal(fs.readFileSync(identity, 'utf8'), 'existing-machine');
    assert.equal(fs.readFileSync(settings, 'utf8'), originalSettings);
  }
  m.calls.length = 0;
  m.links.push({ ...reachable, authenticated: false });
  await connect(m.options);
  assert.deepEqual(m.calls, ['latest', '--version', 'service install', 'service restart', 'status --json', 'connect status --json']);
  assert.equal(m.activations, 5);
});

test('refuses missing, malformed and noncanonical metadata without falling back', async t => {
  const m = machine(t);
  for (const version of [undefined, null, 1, ['0.1.16'], '', 'vv0.1.16', '0.1', '1.2.3.4', '0.01.16',
    '0.1.16-nightly.1.2', '0.1.16-preview.1.2', '0.1.16-source.gXYZ', '0.1.16-source', '0.1.16+build',
    ' 0.1.16', '0.1.16\n', 'latest', '../1.2.3']) {
    m.latestMetadata = success(JSON.stringify({ tag_name: version }));
    assert.throws(() => setup(m.options), /T3 Code .*releases\/latest/);
  }
  m.latestMetadata = success('<html>error</html>');
  await assert.rejects(connect(m.options), /JSON.*releases\/latest/);
  m.latestMetadata = fail;
  assert.throws(() => setup(m.options), /releases\/latest.*status 1/);
  m.latestMetadata = { error: Object.assign(new Error(), { code: 'ETIMEDOUT' }) };
  await assert.rejects(connect(m.options), /releases\/latest.*timed out/);
  assert.ok(m.calls.every(op => op === 'latest'));
  assert.ok(!fs.existsSync(m.launcher) && !fs.existsSync(m.override));
});

test('legacy patched builds are replaced even on the same release train', t => {
  const m = machine(t);
  m.activate('0.1.16-source.gfd416074f43c22503c93fc08da2a51d50dc2e42e');
  m.setCli('0.1.16-deployment.17');
  setup(m.options);
  assert.ok(m.calls.includes('install CLI'), 'patched CLI on the same train is replaced');
  assert.equal(fs.readFileSync(m.launcher, 'utf8'), release);
});

test('a newer official CLI blocks a stale latest release', t => {
  const m = machine(t);
  m.setCli('0.1.17');
  assert.throws(() => setup(m.options), /Refusing to downgrade.*0\.1\.17.*0\.1\.16/);
});

test('blocks downgrades from the launcher, selected runtime or data directory even without a CLI', async t => {
  const m = machine(t);
  m.setCli('0.1.100');
  assert.throws(() => setup(m.options), /Refusing to downgrade.*0\.1\.100.*0\.1\.16/);
  fs.rmSync(m.launcher);
  write(m.serviceState, JSON.stringify({ activeVersion: '0.2.0' }));
  await assert.rejects(connect(m.options), /Refusing to downgrade.*0\.2\.0/);
  write(m.serviceState, JSON.stringify({ activeVersion: release, update: { status: 'pending' } }));
  assert.throws(() => setup(m.options), /pending/);
  write(m.serviceState, '{}');
  assert.throws(() => setup(m.options), /stable T3 Code version.*service-state\.json/);
  fs.rmSync(m.serviceState);
  write(m.runtime, JSON.stringify({ serverVersion: '1.0.0' }));
  await assert.rejects(connect(m.options), /Refusing to downgrade.*1\.0\.0/);
  write(m.runtime, JSON.stringify({ serverVersion: '0.1.17-preview.1.1' }));
  assert.throws(() => setup(m.options), /stable T3 Code version/);
  assert.ok(m.calls.every(op => ['latest', '--version'].includes(op)));
});

test('installer failure, missing launcher and version mismatch all stop before service changes', t => {
  const m = machine(t);
  for (const [install, error] of [
    [() => fail, /failed with status 1/],
    [() => success(), /did not create/],
    [() => { m.setCli('0.1.15'); return success(); }, /did not select T3 Code 0\.1\.16/],
    [() => { m.setCli('0.1.16-deployment.2'); return success(); }, /did not select T3 Code 0\.1\.16/],
  ]) {
    m.install = install;
    assert.throws(() => setup(m.options), error);
    assert.ok(!fs.existsSync(m.installer));
    assert.ok(!fs.existsSync(m.override));
  }
  assert.equal(m.activations, 0);
});

test('repairs a partly upgraded service before status even if the launcher already matches', t => {
  const m = machine(t);
  m.setCli(release);
  m.activate('0.1.15');
  m.links.push(reachable);
  setup(m.options);
  assert.ok(!m.calls.includes('install CLI'));
  assert.equal(m.activations, 2);
  assert.ok(!m.calls.includes('connect logout'));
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
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), unrelated);
  assert.ok(m.calls.includes('retire legacy'));
  assert.equal(m.activations, 2);
  await connect(m.options);
  assert.equal(m.activations, 3);
  assert.ok(!m.calls.includes('connect logout') && !m.calls.includes('connect link --headless'));
  fs.appendFileSync(m.wrapper, '\n# Updated service wrapper\n');
  m.links.push(reachable);
  await connect(m.options);
  assert.equal(m.activations, 4);
  assert.ok(!m.calls.includes('connect logout'));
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
  assert.throws(() => setup(m.options), /service install failed/);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), original);
  assert.equal(fs.readFileSync(m.override, 'utf8'), previous);
  m.serviceInstall = undefined;
  setup(m.options);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), '# original service configuration\nA=value\n');
  assert.equal(m.activations, 1);
});

test('rollback keeps unrelated service.env writes made by T3 during a failed install', async t => {
  const m = machine(t);
  write(m.serviceEnv, 'export T3CODE_RELAY_URL=https://old.example.test\nOTHER=before\n');
  m.serviceInstall = () => {
    write(m.serviceEnv, '# added by T3\nOTHER=after\nT3CODE_LAN=false\n');
    return fail;
  };
  await assert.rejects(connect(m.options), /service install failed/);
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
  assert.throws(() => setup(m.options), /service restart failed/);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), old);
  m.restart = undefined;
  m.links.push(reachable);
  setup(m.options);
  assert.equal(fs.readFileSync(m.serviceEnv, 'utf8'), '');
  assert.equal(m.activations, 2);
});

test('connect can bootstrap a machine and migrate a different relay or old cached login', async t => {
  for (const state of [unlinked, { ...reachable, relayUrl: 'https://old.example.test' },
    { ...unlinked, authenticated: true }]) {
    const m = machine(t);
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
  const existingLink = { ...reachable, relayUrl: 'https://old.example.test' };
  m.links.push(existingLink);
  const pair = `pair --tailscale --base-dir ${m.base}`;
  await connect(m.options, { tailscale: true });
  assert.deepEqual(m.calls, ['latest', 'install.sh', 'install CLI', '--version', 'service install', 'status --json', 'probe', pair]);

  m.calls.length = 0;
  m.probes = [fail, success()];
  m.pairResult = fail;
  await assert.rejects(connect(m.options, { tailscale: true }), /pair --tailscale.*failed/);
  assert.deepEqual(m.calls, ['latest', '--version', 'service install', 'service restart', 'status --json', 'probe', 'probe', pair]);
  assert.deepEqual(m.links, [existingLink]);
});

test('CLI rejects invalid combinations rather than starting a setup or sign-in', () => {
  const script = new URL('../dot_config/t3code/setup.mjs', import.meta.url);
  for (const args of [['--tailscale'], ['--connect', '--unknown'], ['--connect', '--tailscale', '--tailscale']]) {
    const result = spawnSync(process.execPath, [fileURLToPath(script), ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Usage: mise run t3code:setup/);
    assert.equal(result.stdout, '');
  }
});

test('connect never accepts a self-hosted relay after linking', async t => {
  const m = machine(t);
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

test('refuses a different service home, unsupported service or wrong installed version before linking', async t => {
  for (const service of [{ otherBaseDir: '/other' }, { supported: false },
    { installed: false }, { installedVersion: '0.1.15' }]) {
    const m = machine(t);
    m.serviceStatus = success(JSON.stringify({ service: { supported: true, installed: true, installedVersion: release, ...service } }));
    await assert.rejects(connect(m.options), /different data directory|Could not confirm/);
    assert.ok(!m.calls.some(op => op.startsWith('connect ')));
    assert.ok(!fs.existsSync(m.override));
  }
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
