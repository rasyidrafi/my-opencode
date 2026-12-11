import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { integrateT3Code, setup } from '../dot_config/dsh/setup.mjs';
import { uninstall } from '../dot_config/dsh/uninstall.mjs';

function mockHomeWithShim() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-setup-test-'));
  const shim = path.join(home, '.local', 'share', 'mise', 'shims', 'dsh');
  fs.mkdirSync(path.dirname(shim), { recursive: true });
  fs.writeFileSync(shim, '');
  return { home, shim };
}

function mockInstalledDsh() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-uninstall-test-'));
  const prefix = path.join(home, 'node');
  const dir = path.join(prefix, 'lib', 'node_modules', '@deepseek-ai', 'dsh');
  const entry = path.join(dir, 'lib', 'bin.js');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, '');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-rc.5', bin: { dsh: 'lib/bin.js' } }));
  const profile = path.join(home, '.dsh', 'profiles', 'acp');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'package.json'), '{}');
  const session = path.join(home, '.dsh', 'sessions', 'work', 'session-1');
  fs.mkdirSync(session, { recursive: true });
  fs.writeFileSync(path.join(session, 'events.jsonl'), 'history');
  const launcher = path.join(home, '.config', 'dsh', 'acp.mjs');
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(launcher, 'launcher');
  return { home, prefix, dir, launcher };
}

function mockUninstallExecute(calls, { prefix, dir, failUninstall = false, failPrefix = false } = {}) {
  return (command, args) => {
    calls.push([command, ...args]);
    if (args.includes('prefix')) return failPrefix ? { status: 1 } : { status: 0, stdout: prefix + '\n' };
    if (args.includes('uninstall')) {
      if (failUninstall) return { status: 1 };
      fs.rmSync(dir, { recursive: true, force: true });
      return { status: 0 };
    }
    if (args[0] === 'reshim') return { status: 0 };
    if (args.includes('status')) return { status: null };
    return { status: 0 };
  };
}

test('installs DSH once, skips reinstall when current, and keeps the configured ACP bridge', () => {
  const { home } = mockHomeWithShim();
  try {
    const calls = [];
    const prefix = path.join(home, 'node');
    const dir = path.join(prefix, 'lib', 'node_modules', '@deepseek-ai', 'dsh');
    const entry = path.join(dir, 'lib', 'bin.js');
    const profile = path.join(home, '.dsh', 'profiles', 'acp');
    const execute = (command, args) => {
      calls.push([command, ...args]);
      if (args.includes('prefix')) return { status: 0, stdout: prefix + '\n' };
      if (args.includes('view')) return { status: 0, stdout: '0.2.2-rc.5\n' };
      if (args.includes('install')) {
        fs.mkdirSync(path.dirname(entry), { recursive: true });
        fs.writeFileSync(entry, '');
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-rc.5', bin: { dsh: 'lib/bin.js' } }));
        fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
        fs.writeFileSync(path.join(prefix, 'bin', 'dsh'), '');
      } else {
        const plugin = path.join(profile, 'node_modules', '@openma', 'deepseek-harness-acp');
        fs.mkdirSync(plugin, { recursive: true });
        fs.writeFileSync(path.join(plugin, 'package.json'), JSON.stringify({ version: '0.2.2-rc.5' }));
        fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ dependencies: { '@openma/deepseek-harness-acp': '^1' }, dsh: { profile: { bundles: ['@openma/deepseek-harness-acp'] } } }));
      }
      return { status: 0 };
    };
    const options = {
      platform: 'linux',
      home,
      env: { HOME: home },
      execute,
      log: () => {},
      warn: () => {},
    };
    setup(options);
    setup(options);
    assert.equal(calls.filter(c => c.includes('install')).length, 1);
    assert.equal(calls.filter(c => c.includes('plugin')).length, 1);
    assert.ok(calls.some(c => c.includes('@deepseek-ai/dsh@0.2.2-rc.5')));
    assert.ok(calls.some(c => c.includes(entry)));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('ACP launcher maps local credentials for the bridge without changing the parent environment', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-acp-test-'));
  try {
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'mise'), '#!/bin/sh\nprintf "%s\n" "$HOME/empty-prefix"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'dsh'), '#!/bin/sh\n[ "$1" = --profile ] && [ "$2" = acp ] && [ "$3" = --patch ] && grep -q "provider: rawroute" "$4" && [ "$RAWROUTE_API_KEY" = "$EXPECTED_KEY" ]\n', { mode: 0o755 });
    const launcher = fileURLToPath(new URL('../dot_config/dsh/acp.mjs', import.meta.url));
    const env = { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, RAWROUTE_API_KEY: 'default-test', RAWROUTE_LOCAL_API_KEY: 'local-test', EXPECTED_KEY: 'default-test' };
    assert.equal(spawnSync(process.execPath, [launcher], { env }).status, 0);
    fs.mkdirSync(path.join(home, '.config/rawroute'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config/rawroute/local-enabled'), '1');
    assert.equal(spawnSync(process.execPath, [launcher], { env: { ...env, EXPECTED_KEY: 'local-test' } }).status, 0);
    const missing = spawnSync(process.execPath, [launcher], { env: { ...env, RAWROUTE_LOCAL_API_KEY: '' }, encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /RAWROUTE_LOCAL_API_KEY is missing/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('ACP launcher passes MCP registrations through unchanged', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mcp-test-'));
  try {
    const shim = path.join(home, 'dsh');
    fs.writeFileSync(path.join(home, 'mise'), '#!/bin/sh\nprintf "%s\n" "$HOME/empty-prefix"\n', { mode: 0o755 });
    fs.writeFileSync(shim, '#!/bin/sh\nexec cat\n', { mode: 0o755 });
    const launcher = fileURLToPath(new URL('../dot_config/dsh/acp.mjs', import.meta.url));
    const env = { ...process.env, HOME: home, PATH: `${home}${path.delimiter}${process.env.PATH}` };
    const requests = ['new', 'load', 'resume', 'fork'].map((method, id) => ({
      jsonrpc: '2.0', id, method: `session/${method}`,
      params: { cwd: home, mcpServers: [{ name: 't3-code' }, { name: 'external' }] },
    }));
    const prompt = { jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { prompt: [{ type: 'text', text: 'Hello' }] } };
    const response = { jsonrpc: '2.0', id: 5, result: { mcpServers: ['unrelated response data'] } };
    const result = spawnSync(process.execPath, [launcher], {
      env, input: [...requests, prompt, response].map(message => JSON.stringify(message)).join('\n') + '\n',
      encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split('\n').map(line => JSON.parse(line)), [
      ...requests,
      prompt,
      response,
    ]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('ACP patch keeps DSH MCP resource tools enabled', () => {
  const patch = fs.readFileSync(new URL('../dot_config/dsh/rawroute-acp.yml', import.meta.url), 'utf8');
  assert.match(patch, /id: acp-plugin/);
  assert.equal(patch.includes('mcp-resources'), false);
});

test('fails when npm prefix cannot be determined and refuses unsupported platforms', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-setup-test-'));
  try {
    assert.throws(
      () => setup({ platform: 'linux', home, env: { HOME: home }, execute: (_, args) => ({ status: args.includes('prefix') ? 1 : 0 }) }),
      /Unable to determine npm global prefix/,
    );
    assert.throws(
      () => setup({ platform: 'android', home, env: { HOME: home, TERMUX_VERSION: '0.118.3' } }),
      /not supported on Android\/Termux/,
    );
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('fails when npm installation fails', () => {
  const { home } = mockHomeWithShim();
  try {
    assert.throws(
      () => setup({ platform: 'linux', home, env: { HOME: home }, log: () => {}, warn: () => {}, execute: (command, args) => args.includes('prefix') ? { status: 0, stdout: home } : { status: 1 } }),
      /Failed to install or verify @deepseek-ai\/dsh@latest\./,
    );
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('offers T3 Code integration only when detected and preserves existing settings', async t => {
  const { home } = mockHomeWithShim();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const options = { platform: 'linux', home, env: { HOME: home, T3CODE_HOME: path.join(home, 'custom-t3') } };
  const settingsPath = path.join(options.env.T3CODE_HOME, 'userdata', 'settings.json');
  const missing = () => ({ status: null });
  const unexpectedPrompt = () => assert.fail('unexpected integration prompt');
  await integrateT3Code({ ...options, execute: missing, confirm: unexpectedPrompt });
  assert.equal(fs.existsSync(settingsPath), false);

  const launcher = path.join(home, '.config', 'dsh', 'acp.mjs');
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(launcher, '');
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  const original = { idleCompaction: false, providerInstances: { codex: { driver: 'codex' } } };
  fs.writeFileSync(settingsPath, JSON.stringify(original));
  let prompts = 0;
  await integrateT3Code({ ...options, execute: missing, confirm: () => { prompts++; return false; } });
  assert.equal(prompts, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), original);

  await integrateT3Code({ ...options, execute: missing, yes: true, confirm: unexpectedPrompt });
  const registered = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const provider = {
    driver: 'acpRegistry', enabled: true, displayName: 'DeepSeek',
    config: { source: 'local', commandPath: 'node', commandArgs: [launcher] },
  };
  assert.deepEqual(registered, {
    ...original, providerInstances: { ...original.providerInstances, acpRegistry_dsh: provider },
  });
  registered.providerInstances.custom = { ...provider, enabled: false };
  delete registered.providerInstances.acpRegistry_dsh;
  fs.writeFileSync(settingsPath, JSON.stringify(registered));
  await integrateT3Code({ ...options, execute: missing, yes: true, confirm: unexpectedPrompt });
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), registered);
});

test('uninstall removes the npm package, all DSH state, and the T3 Code registration', () => {
  const { home, prefix, dir, launcher } = mockInstalledDsh();
  try {
    const t3Home = path.join(home, 'custom-t3');
    const settingsPath = path.join(t3Home, 'userdata', 'settings.json');
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    const provider = {
      driver: 'acpRegistry', enabled: true, displayName: 'DeepSeek',
      config: { source: 'local', commandPath: 'node', commandArgs: [launcher] },
    };
    fs.writeFileSync(settingsPath, JSON.stringify({
      idleCompaction: false,
      providerInstances: {
        acpRegistry_dsh: provider,
        custom: { ...provider, enabled: false },
        codex: { driver: 'codex' },
      },
    }));
    const calls = [];
    const options = {
      platform: 'linux', home,
      env: { HOME: home, T3CODE_HOME: t3Home },
      execute: mockUninstallExecute(calls, { prefix, dir }),
    };
    uninstall(options);
    assert.ok(calls.some(c => JSON.stringify(c) === JSON.stringify(['mise', 'exec', '--', 'npm', 'uninstall', '-g', '@deepseek-ai/dsh'])));
    assert.ok(calls.some(c => c[0] === 'mise' && c[1] === 'reshim'));
    assert.equal(fs.existsSync(dir), false);
    assert.equal(fs.existsSync(path.join(home, '.dsh')), false);
    // Chezmoi-managed launcher/config stays so dsh:setup can reinstall later.
    assert.equal(fs.existsSync(launcher), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), {
      idleCompaction: false,
      providerInstances: { codex: { driver: 'codex' } },
    });
    const uninstalls = calls.filter(c => c.includes('uninstall')).length;
    uninstall(options);
    assert.equal(calls.filter(c => c.includes('uninstall')).length, uninstalls);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('uninstall keeps state when npm removal fails and refuses unsupported platforms', () => {
  const { home, prefix, dir } = mockInstalledDsh();
  try {
    const calls = [];
    assert.throws(
      () => uninstall({
        platform: 'linux', home, env: { HOME: home },
        execute: mockUninstallExecute(calls, { prefix, dir, failUninstall: true }),
      }),
      /Failed to remove DeepSeek harness globally with npm/,
    );
    assert.equal(fs.existsSync(dir), true);
    assert.equal(fs.existsSync(path.join(home, '.dsh')), true);
    assert.throws(
      () => uninstall({ platform: 'android', home, env: { HOME: home, TERMUX_VERSION: '0.118.3' } }),
      /not supported on Android\/Termux/,
    );
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('uninstall fails before deleting state when the npm prefix cannot be determined', () => {
  const { home, prefix, dir } = mockInstalledDsh();
  try {
    const calls = [];
    assert.throws(
      () => uninstall({
        platform: 'linux', home, env: { HOME: home },
        execute: mockUninstallExecute(calls, { prefix, dir, failPrefix: true }),
      }),
      /Unable to determine npm global prefix/,
    );
    assert.equal(fs.existsSync(dir), true);
    assert.equal(fs.existsSync(path.join(home, '.dsh')), true);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('updates an outdated ACP bridge in its existing profile', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-update-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const prefix = path.join(home, 'node');
  const pkgDir = path.join(prefix, 'lib/node_modules/@deepseek-ai/dsh');
  const profile = path.join(home, '.dsh/profiles/acp');
  const bridge = path.join(profile, 'node_modules/@openma/deepseek-harness-acp/package.json');
  fs.mkdirSync(path.join(pkgDir, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
  fs.mkdirSync(path.dirname(bridge), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'lib/bin.js'), '');
  fs.writeFileSync(path.join(prefix, 'bin/dsh'), '');
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.0.0', bin: { dsh: 'lib/bin.js' } }));
  fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ dependencies: { '@openma/deepseek-harness-acp': '^1' }, dsh: { profile: { bundles: ['@openma/deepseek-harness-acp'] } } }));
  fs.writeFileSync(bridge, JSON.stringify({ version: '1.0.0' }));
  const calls = [];
  const execute = (command, args) => {
    calls.push([command, ...args]);
    if (args.includes('prefix')) return { status: 0, stdout: `${prefix}\n` };
    if (args.includes('view')) return { status: 0, stdout: args.includes('@deepseek-ai/dsh') ? '1.0.0\n' : '1.1.0\n' };
    if (args.includes('install')) fs.writeFileSync(bridge, JSON.stringify({ version: '1.1.0' }));
    return { status: 0 };
  };
  setup({ platform: 'linux', home, env: { HOME: home }, execute, log: () => {}, warn: () => {} });
  assert.ok(calls.some(call => call.includes('--prefix') && call.includes(profile) && call.includes('@openma/deepseek-harness-acp@latest')));
  assert.equal(JSON.parse(fs.readFileSync(bridge, 'utf8')).version, '1.1.0');
});
