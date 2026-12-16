import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { configure, modes, options } from './setup.mjs';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const catalog = JSON.parse(fs.readFileSync(path.join(repository, '.chezmoidata/rawroute.json'), 'utf8')).rawroute.models;
const modelsFor = harness => Object.fromEntries(Object.entries(catalog).filter(([, model]) => !Object.hasOwn(model, 'harnesses') || model.harnesses.includes(harness)));
const located = spawnSync('mise', ['which', 'chezmoi'], { encoding: 'utf8' });
const chezmoi = process.env.CHEZMOI_TEST_BINARY || (located.status === 0 ? located.stdout.trim() : null);

function fixture(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rawroute-test-'));
  const put = (name, text) => { const p = path.join(home, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: process.env.PATH, LANG: 'C.UTF-8', RAWROUTE_API_KEY: 'synthetic-default-key', RAWROUTE_BASE_URL: 'https://default.example.test/v1', RAWROUTE_LOCAL_API_KEY: 'synthetic-local-key', RAWROUTE_LOCAL_BASE_URL: 'http://local.example.test:8080/v1', XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'), XDG_STATE_HOME: path.join(home, '.local/state'), XDG_DATA_HOME: path.join(home, '.local/share') };
  try { fn({ home, put, env, source: repository, chezmoi }); }
  finally { fs.rmSync(home, { recursive: true, force: true }); }
}

function fakeRunner(home, apply) {
  return (_command, args) => {
    const i = args.indexOf('source-path');
    if (i !== -1) {
      const target = args[i + 1];
      const name = target.endsWith('.toml') ? 'dot_codex/modify_config.toml' : target.endsWith('.yml') ? 'dot_dsh/profiles/acp/modify_cordis.patch.yml' : 'dot_config/opencode/modify_opencode.json';
      return { status: 0, stdout: path.join(repository, name) };
    }
    if (args.includes('apply')) return apply();
    throw new Error('Unexpected invocation');
  };
}

function enableDsh({ home, put, env }) {
  put('.dsh/profiles/acp/package.json', '{}');
  put('bin/dsh', '#!/bin/sh\n');
  fs.chmodSync(path.join(home, 'bin/dsh'), 0o755);
  env.PATH = `${path.join(home, 'bin')}${path.delimiter}${env.PATH}`;
}

test('mode and CLI options are explicit', () => {
  assert.deepEqual(options(['local', '--dry-run', '--source', '/repo']), { mode: 'local', dryRun: true, source: '/repo' });
  for (const args of [[], ['other'], ['local', '--rawroute'], ['local', '--force'], ['local', '--source']]) assert.throws(() => options(args));
});

test('Base Flash matches Base Alpha and is shared by DSH and OpenCode', () => {
  const { name, harnesses, ...capabilities } = catalog['base-flash'];
  const { name: alphaName, harnesses: alphaHarnesses, ...alphaCapabilities } = catalog['base-alpha'];
  assert.equal(name, 'Base Flash');
  assert.deepEqual(harnesses, ['dsh', 'opencode']);
  assert.deepEqual(capabilities, alphaCapabilities);
  assert.deepEqual(catalog['base-pro'], { ...catalog['base-flash'], name: 'Base Pro', context: 272000 });
  assert.deepEqual(Object.keys(modelsFor('dsh')).sort(), ['base-flash', 'base-pro', 'gpt-base', 'gpt-core', 'gpt-peak']);
  assert.deepEqual(Object.keys(modelsFor('opencode')).sort(), ['base-alpha', 'base-beta', 'base-charlie', 'base-flash', 'base-pro', 'gpt-base', 'gpt-core', 'gpt-peak']);
});

test('dry-run validates ownership but writes no configs, marker or lock', () => fixture(args => {
  const result = configure({ ...args, mode: 'local', dryRun: true, execute: fakeRunner(args.home, () => assert.fail('must not apply')) });
  assert.equal(result.dryRun, true);
  assert.deepEqual(fs.readdirSync(args.home), []);
}));

test('a missing configured source is recovered from the current checkout', { skip: !chezmoi && 'chezmoi is required' }, () => fixture(({ put, source, ...args }) => {
  put('.config/chezmoi/chezmoi.toml', `sourceDir = ${JSON.stringify(path.join(args.home, 'missing-checkout'))}\n`);
  for (const name of ['my-opencode-infinix', 'another-checkout']) {
    const checkout = path.join(args.home, name);
    for (const file of ['dot_codex/modify_config.toml', 'dot_config/opencode/modify_opencode.json', 'dot_dsh/profiles/acp/modify_cordis.patch.yml']) {
      const destination = path.join(checkout, file);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(source, file), destination);
    }
    for (const mode of ['local', 'default']) {
      const result = configure({ ...args, cwd: path.join(checkout, 'dot_config'), mode, dryRun: true });
      assert.equal(result.dryRun, true);
    }
    const config = path.join(args.home, 'mise-test.toml');
    const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(repository, 'dot_config/rawroute/setup.mjs'))} local --dry-run`;
    fs.writeFileSync(config, `[tasks.probe]\nrun = ${JSON.stringify(command)}\n`);
    const task = spawnSync('mise', ['run', 'probe'], { cwd: path.join(checkout, 'dot_config'), env: { ...args.env, PATH: `${path.dirname(chezmoi)}${path.delimiter}${args.env.PATH}`, MISE_GLOBAL_CONFIG_FILE: config }, encoding: 'utf8', timeout: 60_000 });
    assert.equal(task.status, 0, task.stderr);
    assert.match(task.stdout, /Dry run; no changes/);
  }
  assert.throws(() => configure({ ...args, cwd: args.home, mode: 'default', dryRun: true }), /Run this task from the repository or update Chezmoi’s sourceDir/);
}));

test('partial apply failure restores configs and marker byte-for-byte', () => fixture(({ put, ...args }) => {
  put('.codex/config.toml', 'unrelated = "preserve"\n');
  put('.config/opencode/opencode.json', '{"original":true}\n');
  put('.config/rawroute/local-enabled', 'original-marker\n');
  put('.config/rawroute/rawroute-local-enabled', 'legacy-marker\n');
  const execute = fakeRunner(args.home, () => {
    put('.codex/config.toml', 'partial = true\n');
    put('.config/opencode/opencode.json', '{}\n');
    return { status: 1, stderr: 'sensitive output must not escape' };
  });
  assert.throws(() => configure({ ...args, mode: 'default', execute }), error => {
    assert.match(error.message, /previous configs and marker restored/);
    assert.ok(!error.message.includes('sensitive output must not escape'));
    return true;
  });
  assert.equal(fs.readFileSync(path.join(args.home, '.codex/config.toml'), 'utf8'), 'unrelated = "preserve"\n');
  assert.equal(fs.readFileSync(path.join(args.home, '.config/opencode/opencode.json'), 'utf8'), '{"original":true}\n');
  assert.equal(fs.readFileSync(path.join(args.home, '.config/rawroute/local-enabled'), 'utf8'), 'original-marker\n');
  assert.equal(fs.readFileSync(path.join(args.home, '.config/rawroute/rawroute-local-enabled'), 'utf8'), 'legacy-marker\n');
  assert.equal(fs.existsSync(path.join(args.home, '.config/rawroute/.switch.lock')), false);
}));

test('unsupported DSH YAML tags fail the switch and restore all files', { skip: !chezmoi && 'chezmoi is required' }, () => fixture(({ put, ...args }) => {
  enableDsh({ ...args, put });
  put('.codex/config.toml', 'local = "keep"\n');
  put('.config/opencode/opencode.json', '{"local":true}\n');
  const patch = '- id: other\n  config: !!js "example"\n';
  put('.dsh/profiles/acp/cordis.patch.yml', patch);
  assert.throws(() => configure({ ...args, mode: 'local' }), /previous configs and marker restored/);
  assert.equal(fs.readFileSync(path.join(args.home, '.codex/config.toml'), 'utf8'), 'local = "keep"\n');
  assert.equal(fs.readFileSync(path.join(args.home, '.config/opencode/opencode.json'), 'utf8'), '{"local":true}\n');
  assert.equal(fs.readFileSync(path.join(args.home, '.dsh/profiles/acp/cordis.patch.yml'), 'utf8'), patch);
  assert.equal(fs.existsSync(path.join(args.home, '.config/rawroute/local-enabled')), false);
}));

test('failed first opt-in removes newly created files and restores default marker state', () => fixture(({ put, ...args }) => {
  const execute = fakeRunner(args.home, () => { put('.codex/config.toml', 'partial = true\n'); return { status: 1 }; });
  assert.throws(() => configure({ ...args, mode: 'local', execute }), /restored/);
  for (const name of ['.codex/config.toml', '.config/opencode/opencode.json', '.config/rawroute/local-enabled']) assert.equal(fs.existsSync(path.join(args.home, name)), false);
}));

test('symlink targets and concurrent switches are refused', () => fixture(({ put, ...args }) => {
  put('original', 'safe'); fs.mkdirSync(path.join(args.home, '.codex'));
  if (process.platform === 'win32') {
    fs.mkdirSync(path.join(args.home, 'linked-directory'));
    fs.symlinkSync(path.join(args.home, 'linked-directory'), path.join(args.home, '.codex/config.toml'), 'junction');
  } else fs.symlinkSync(path.join(args.home, 'original'), path.join(args.home, '.codex/config.toml'));
  assert.throws(() => configure({ ...args, mode: 'local' }), /symlink/);
  fs.unlinkSync(path.join(args.home, '.codex/config.toml'));
  put('.config/rawroute/.switch.lock', 'another invocation');
  assert.throws(() => configure({ ...args, mode: 'local', execute: fakeRunner(args.home, () => assert.fail()) }), /Another Rawroute switch/);
  assert.equal(fs.readFileSync(path.join(args.home, 'original'), 'utf8'), 'safe');
}));

test('real chezmoi renders both modes, survives reapply and preserves local Codex/OpenCode choices', { skip: !chezmoi && 'Set CHEZMOI_TEST_BINARY to a real chezmoi executable.' }, () => fixture(({ put, ...args }) => {
  enableDsh({ ...args, put });
  put('.codex/config.toml', 'custom_setting = "keep-me"\n[projects."/example"]\ntrust_level = "trusted"\n');
  put('.config/opencode/opencode.json', JSON.stringify({ model: 'custom/main', agents: { custom: { model: 'custom/general#high' } } }));
  put('.dsh/profiles/acp/cordis.patch.yml', '- id: unrelated\n  config:\n    keep: true\n- id: llm-pi-ai\n  config:\n    providers:\n      custom:\n        api: openai-completions\n        baseURL: https://custom.example/v1\n        models:\n          - id: custom-model\n');
  put('.config/rawroute/rawroute-local-enabled', '1\n');
  put('.config/unrelated-file', 'must stay untouched\n');
  let expectedModel = 'gpt-6-luna';
  const readConfigs = mode => {
    const json = JSON.parse(fs.readFileSync(path.join(args.home, '.config/opencode/opencode.json'), 'utf8'));
    assert.ok(!Object.hasOwn(json.provider ?? {}, 'openai'));
    assert.equal(json.model, 'custom/main');
    assert.equal(json.agents.custom.model, 'custom/general#high');
    const toml = fs.readFileSync(path.join(args.home, '.codex/config.toml'), 'utf8');
    assert.match(toml, new RegExp(`^model = ['"]${expectedModel}['"]$`, 'm'));
    assert.match(toml, new RegExp(`^model_reasoning_effort = ['"]${expectedEffort}['"]$`, 'm'));
    const { urlEnv, envKey } = modes[mode];
    const patch = fs.readFileSync(path.join(args.home, '.dsh/profiles/acp/cordis.patch.yml'), 'utf8');
    const parsed = spawnSync(chezmoi, ['execute-template', '--with-stdin', '{{ fromYaml .chezmoi.stdin | toJson }}'], { input: patch, encoding: 'utf8' });
    assert.equal(parsed.status, 0);
    const entries = JSON.parse(parsed.stdout);
    assert.equal(entries.find(entry => entry.id === 'unrelated').config.keep, true);
    const routes = entries.find(entry => entry.id === 'llm-pi-ai').config.providers;
    assert.equal(routes.custom.models[0].id, 'custom-model');
    assert.equal(routes.rawroute.baseURL, args.env[urlEnv]);
    assert.equal(routes.rawroute.apiKeyEnv, envKey);
    assert.deepEqual(routes.rawroute.models.map(model => model.id).sort(), Object.keys(modelsFor('dsh')).sort());
    for (const model of routes.rawroute.models) {
      assert.equal(model.contextWindow, catalog[model.id].context);
      assert.equal(model.maxTokens, catalog[model.id].maxOutput);
      assert.deepEqual(model.input, catalog[model.id].input.filter(item => ['text', 'image'].includes(item)));
    }
    assert.ok(!patch.includes(args.env[envKey]));
    assert.deepEqual(Object.keys(json.providers.rawroute.models).sort(), Object.keys(modelsFor('opencode')).sort());
    for (const [id, source] of Object.entries(modelsFor('opencode'))) {
      const openCode = json.providers.rawroute.models[id];
      assert.equal(openCode.name, source.name);
      assert.deepEqual(openCode.limit, { context: source.context, output: source.maxOutput });
      assert.deepEqual(openCode.capabilities, { input: source.input, output: source.output, tools: source.tools, temperature: source.temperature, reasoning: { supported: source.reasoning } });
    }
    const reference = `{env:${urlEnv}}`;
    assert.ok(toml.includes(args.env[urlEnv]));
    assert.ok(!toml.includes(reference));
    assert.ok(toml.includes(envKey));
    assert.equal(json.providers.rawroute.settings.baseURL, reference);
    assert.deepEqual(json.providers.rawroute.env, [envKey]);
    assert.ok(toml.includes('keep-me')); assert.ok(toml.includes('trusted'));
    for (const { envKey } of Object.values(modes)) {
      assert.ok(!toml.includes(args.env[envKey]));
      assert.ok(!JSON.stringify(json).includes(args.env[envKey]));
    }
    return [toml, JSON.stringify(json)];
  };
  let expectedEffort = 'xhigh';
  configure({ ...args, mode: 'default', env: { ...args.env, RAWROUTE_LOCAL_API_KEY: '' } });
  readConfigs('default');
  assert.equal(fs.existsSync(path.join(args.home, '.config/rawroute/rawroute-local-enabled')), false);
  const codexFile = path.join(args.home, '.codex/config.toml');
  put('.codex/config.toml', fs.readFileSync(codexFile, 'utf8')
    .replace(/^model = .*$/m, 'model = "gpt-6-astra"')
    .replace(/^model_reasoning_effort = .*$/m, 'model_reasoning_effort = "low"'));
  expectedModel = 'gpt-6-astra';
  expectedEffort = 'low';
  configure({ ...args, mode: 'local' });
  const local = readConfigs('local');
  const staleSource = '{"sourceDir":"obsolete-checkout"}\n';
  put('.config/rawroute/source.json', staleSource);
  const r = spawnSync(chezmoi, ['--source', repository, '--destination', args.home, '--no-tty', 'apply', '--init', '--force'], { env: args.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, 'isolated full chezmoi apply failed (output withheld)');
  assert.equal(fs.readFileSync(path.join(args.home, '.config/rawroute/source.json'), 'utf8'), staleSource);
  assert.equal(readConfigs('local')[0], local[0]);
  const installed = path.join(args.home, '.config/rawroute/setup.mjs');
  const preview = spawnSync(process.execPath, [installed, 'local', '--dry-run'], { env: args.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(preview.status, 0, 'installed task should discover its source from Chezmoi');
  assert.ok(preview.stdout.includes('Dry run; no changes'));
  assert.equal(readConfigs('local')[0], local[0]);
  configure({ ...args, mode: 'local' });
  assert.equal(readConfigs('local')[0], local[0]);
  const reset = spawnSync(process.execPath, [installed, 'default'], { env: args.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(reset.status, 0, 'installed opt-out task failed (sensitive output withheld)');
  readConfigs('default');
  assert.equal(fs.existsSync(path.join(args.home, '.config/rawroute/local-enabled')), false);
  assert.equal(fs.readFileSync(path.join(args.home, '.config/unrelated-file'), 'utf8'), 'must stay untouched\n');
  const backups = path.join(args.home, '.local/state/rawroute-backups');
  for (const entry of fs.readdirSync(backups)) {
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(backups, entry)).mode & 0o777, 0o700);
      assert.equal(fs.statSync(path.join(backups, entry, 'manifest.json')).mode & 0o777, 0o600);
    }
  }
}));

test('switches both modes without an installed DSH profile', { skip: !chezmoi && 'chezmoi is required' }, () => fixture(({ put, ...args }) => {
  put('.dsh/profiles/acp/cordis.patch.yml', 'unmanaged\n');
  for (const mode of ['local', 'default']) {
    const result = configure({ ...args, mode });
    assert.equal(result.dshAvailable, false);
    const provider = JSON.parse(fs.readFileSync(path.join(args.home, '.config/opencode/opencode.json'), 'utf8')).providers.rawroute;
    assert.deepEqual(provider.env, [modes[mode].envKey]);
    assert.equal(fs.readFileSync(path.join(args.home, '.dsh/profiles/acp/cordis.patch.yml'), 'utf8'), 'unmanaged\n');
  }
}));

test('full apply and switches write references without any Rawroute env', { skip: !chezmoi && 'Set CHEZMOI_TEST_BINARY to a real chezmoi executable.' }, () => fixture(args => {
  const env = { ...args.env };
  for (const mode of Object.values(modes)) {
    delete env[mode.urlEnv];
    delete env[mode.envKey];
  }
  const apply = urlEnv => {
    const result = spawnSync(chezmoi, ['--source', repository, '--destination', args.home,
      '--no-tty', 'apply', '--init', '--force'], { env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, new RegExp(`warning: ${urlEnv} is empty or unset`));
  };
  const read = name => fs.readFileSync(path.join(args.home, name), 'utf8');
  const check = ({ urlEnv, envKey }) => {
    const reference = `{env:${urlEnv}}`;
    const codex = read('.codex/config.toml');
    assert.ok(codex.includes(reference));
    assert.ok(codex.includes(envKey));
    const provider = JSON.parse(read('.config/opencode/opencode.json')).providers.rawroute;
    assert.equal(provider.settings.baseURL, reference);
    assert.deepEqual(provider.env, [envKey]);
  };

  apply(modes.default.urlEnv);
  check(modes.default);
  assert.equal(fs.existsSync(path.join(args.home, '.config/rawroute/source.json')), false);
  const installed = path.join(args.home, '.config/rawroute/setup.mjs');
  const local = spawnSync(process.execPath, [installed, 'local'], { env, encoding: 'utf8' });
  assert.equal(local.status, 0, local.stderr);
  assert.match(local.stderr, /Warning: RAWROUTE_LOCAL_BASE_URL is empty or unset/);
  check(modes.local);
  apply(modes.local.urlEnv);
  check(modes.local);
  configure({ ...args, env, mode: 'default' });
  check(modes.default);
}));
