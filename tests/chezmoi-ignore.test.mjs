import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('..', import.meta.url));
const binary = process.env.CHEZMOI_TEST_BINARY || 'chezmoi';
const available = spawnSync(binary, ['--version']).status === 0;
const resolvedBinary = path.isAbsolute(binary) ? binary : spawnSync('which', [binary], { encoding: 'utf8' }).stdout?.trim();

test('opt-in app config stays out of base apply', { skip: !available }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chezmoi-opt-in-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  const render = (setup = '') => {
    const result = spawnSync(resolvedBinary, ['execute-template', '--source', source, '--override-data', JSON.stringify({ chezmoi: { homeDir: home } })], {
      input: fs.readFileSync(path.join(source, '.chezmoiignore')), encoding: 'utf8', env: { ...process.env, PATH: bin, MY_OPENCODE_SETUP_CONFIG: setup },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const base = render().split('\n');
  for (const [setup, target] of [
    ['codex', '.codex/**'], ['pi', '.pi/**'], ['muse', '.config/muse/settings.json'],
  ]) {
    assert.ok(base.includes(target), `${target} should be ignored on base apply`);
    assert.ok(!render(setup).split('\n').includes(target), `${target} should be included for ${setup}`);
  }
  assert.ok(base.includes('m4'));
});

test('base apply configures a Mise gh shim without provisioning opt-in app configs', {
  skip: !available || process.platform !== 'linux' || spawnSync('git', ['--version']).status !== 0,
}, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chezmoi-mise-config-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, 'bin');
  const miseData = path.join(home, 'mise');
  const shim = path.join(miseData, 'shims/gh');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.dirname(shim), { recursive: true });
  fs.writeFileSync(path.join(bin, 'mise'), `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(process.execPath)}\n`, { mode: 0o755 });
  const env = {
    ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, MISE_DATA_DIR: miseData, MY_OPENCODE_SETUP_CONFIG: '',
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_DATA_HOME: path.join(home, '.local/share'), XDG_STATE_HOME: path.join(home, '.local/state'),
    GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
  };
  const apply = () => {
    const result = spawnSync(resolvedBinary, ['--source', source, '--destination', home, '--no-tty', 'apply', '--force'], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const git = (...args) => spawnSync('git', ['config', '--global', ...args], { env, encoding: 'utf8' });
  const retiredSkill = path.join(home, '.agents/skills/you-search');
  const retiredLink = path.join(home, 'workspace/custom-skills/you-search');
  fs.mkdirSync(retiredSkill, { recursive: true });
  fs.mkdirSync(path.dirname(retiredLink), { recursive: true });
  fs.writeFileSync(path.join(retiredSkill, 'SKILL.md'), 'old skill');
  fs.symlinkSync(retiredSkill, retiredLink);
  apply();
  for (const target of [retiredSkill, retiredLink]) {
    assert.equal(fs.lstatSync(target, { throwIfNoEntry: false }), undefined, `${target} should be retired`);
  }
  assert.equal(fs.existsSync(env.GIT_CONFIG_GLOBAL), false);
  fs.writeFileSync(shim, '#!/bin/sh\n', { mode: 0o755 });
  apply();
  for (const host of ['github.com', 'gist.github.com']) {
    assert.equal(git('--get-all', `credential.https://${host}.helper`).stdout, `\n!'${shim}' auth git-credential\n`);
  }
  assert.equal(git('--replace-all', 'credential.https://github.com.helper', 'custom').status, 0);
  apply();
  assert.equal(git('--get-all', 'credential.https://github.com.helper').stdout, 'custom\n');
  const opencode = path.join(home, '.config/opencode');
  assert.deepEqual(fs.readdirSync(opencode).sort(), ['opencode.json', 'zen-models']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(opencode, 'opencode.json'))), { plugins: ['-opencode.tool.subagent'] });
  for (const target of ['.codex', '.pi', '.dsh', '.config/muse/settings.json', '.config/openchamber']) {
    assert.ok(!fs.existsSync(path.join(home, target)), `${target} should not exist`);
  }
});

test('opt-in Muse settings keep only Ember 1.1 and preserve unrelated settings', { skip: !available }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chezmoi-muse-settings-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const target = path.join(home, '.config/muse/settings.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const apply = () => {
    const result = spawnSync(resolvedBinary, ['--source', source, '--destination', home, '--no-tty', 'apply', '--force', target], {
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), MY_OPENCODE_SETUP_CONFIG: 'muse' },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
  };
  apply();
  const managedTools = { web_search: { mode: 'off' }, web_fetch: { enabled: false } };
  const model = 'muse-ember-1.1';
  const ember = { model_id: model, provider_id: 'meta', profile_id: 'tbh', display_label: 'Muse Ember 1.1' };
  assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), { schema_version: 1, model, model_catalog: [{ ...ember, is_default: true }],
    contributor_mode_enabled: true, agents: { execution_capacity: 1 }, tools: managedTools });
  const nativeEmber = { ...ember, context_limit: 1234, output_limit: 567, is_default: false };
  const existing = { schema_version: 1, model: 'native-model', model_catalog: [{ model_id: 'native-model', is_default: true }, null, nativeEmber],
    endpoint_transport: { auth: 'command', bearer_command: ['key-helper'] },
    agents: { execution_capacity: 2, custom: {} }, contributor_mode_enabled: false,
    tools: { custom: {}, web_search: { mode: 'client' }, web_fetch: { enabled: true, timeout_seconds: 15 } } };
  fs.writeFileSync(target, JSON.stringify(existing));
  apply();
  const updated = fs.readFileSync(target, 'utf8');
  assert.deepEqual(JSON.parse(updated), { ...existing, model, model_catalog: [{ ...nativeEmber, is_default: true }], contributor_mode_enabled: true,
    agents: { ...existing.agents, execution_capacity: 1 },
    tools: { ...existing.tools, ...managedTools, web_fetch: { ...existing.tools.web_fetch, ...managedTools.web_fetch } } });
  apply();
  assert.equal(fs.readFileSync(target, 'utf8'), updated);

  for (const envKey of ['RAWROUTE_API_KEY', 'RAWROUTE_LOCAL_API_KEY']) {
    fs.writeFileSync(target, JSON.stringify({ ...existing,
      endpoint_transport: { auth: 'command', base_url: 'https://legacy.example/v1', bearer_command: ['printenv', envKey] } }));
    apply();
    const expected = JSON.parse(updated);
    delete expected.endpoint_transport;
    assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), expected);
  }
});
