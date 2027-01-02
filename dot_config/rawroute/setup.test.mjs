import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { configure, modes, options } from './setup.mjs';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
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
      const name = 'dot_codex/modify_config.toml';
      return { status: 0, stdout: path.join(repository, name) };
    }
    if (args.includes('apply')) return apply();
    throw new Error('Unexpected invocation');
  };
}

test('mode and CLI options are explicit', () => {
  assert.deepEqual(options(['local', '--dry-run', '--source', '/repo']), { mode: 'local', dryRun: true, source: '/repo' });
  for (const args of [[], ['other'], ['local', '--rawroute'], ['local', '--force'], ['local', '--source']]) assert.throws(() => options(args));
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
    for (const file of ['dot_codex/modify_config.toml']) {
      const destination = path.join(checkout, file);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(source, file), destination);
    }
    for (const mode of ['local', 'default']) {
      const result = configure({ ...args, cwd: path.join(checkout, 'dot_codex'), mode, dryRun: true });
      assert.equal(result.dryRun, true);
    }
    const config = path.join(args.home, 'mise-test.toml');
    const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(repository, 'dot_config/rawroute/setup.mjs'))} local --dry-run`;
    fs.writeFileSync(config, `[tasks.probe]\nrun = ${JSON.stringify(command)}\n`);
    const task = spawnSync('mise', ['run', 'probe'], { cwd: path.join(checkout, 'dot_codex'), env: { ...args.env, PATH: `${path.dirname(chezmoi)}${path.delimiter}${args.env.PATH}`, MISE_GLOBAL_CONFIG_FILE: config }, encoding: 'utf8', timeout: 60_000 });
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

test('switching on a fresh home sets the mode without provisioning optional apps', () => fixture(args => {
  const execute = fakeRunner(args.home, () => assert.fail('must not apply optional configs'));
  assert.deepEqual(configure({ ...args, mode: 'local', execute }).updated, []);
  assert.equal(fs.readFileSync(path.join(args.home, '.config/rawroute/local-enabled'), 'utf8'), '1\n');
  for (const name of ['.codex', '.config/opencode', '.dsh', '.config/muse']) {
    assert.equal(fs.existsSync(path.join(args.home, name)), false);
  }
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

test('switches retire old Codex defaults and preserve trust while only a full apply resets OpenCode', { skip: !chezmoi && 'Set CHEZMOI_TEST_BINARY to a real chezmoi executable.' }, () => fixture(({ put, ...args }) => {
  put('.codex/rawroute-models.json', '{}');
  put('.codex/config.toml', `model_catalog_json = "${args.home}/.codex/rawroute-models.json"
model = "gpt-6.3-astra"
model_reasoning_effort = "persistent"
approval_policy = "never"
sandbox_mode = "danger-full-access"
custom_setting = "keep-me"
[agents]
enabled = false
[projects."/example"]
trust_level = "trusted"
`);
  const localOpenCode = { model: 'custom/main', agents: { custom: { model: 'custom/general#high' } } };
  put('.config/opencode/opencode.json', JSON.stringify(localOpenCode));
  put('.config/rawroute/rawroute-local-enabled', '1\n');
  put('.config/unrelated-file', 'must stay untouched\n');
  const readConfigs = (mode, expectedOpenCode = { plugins: ['-opencode.tool.subagent'] }) => {
    const json = JSON.parse(fs.readFileSync(path.join(args.home, '.config/opencode/opencode.json'), 'utf8'));
    assert.deepEqual(json, expectedOpenCode);
    const toml = fs.readFileSync(path.join(args.home, '.codex/config.toml'), 'utf8');
    assert.match(toml, /^approval_policy = ['"]never['"]$/m);
    assert.match(toml, /^sandbox_mode = ['"]danger-full-access['"]$/m);
    assert.doesNotMatch(toml, /^enabled =/m);
    const { urlEnv, envKey } = modes[mode];
    const reference = `{env:${urlEnv}}`;
    assert.ok(toml.includes(args.env[urlEnv]));
    assert.ok(!toml.includes(reference));
    assert.ok(toml.includes(envKey));
    assert.ok(toml.includes('keep-me')); assert.ok(toml.includes('trusted'));
    for (const { envKey } of Object.values(modes)) {
      assert.ok(!toml.includes(args.env[envKey]));
      assert.ok(!JSON.stringify(json).includes(args.env[envKey]));
    }
    return toml;
  };
  configure({ ...args, mode: 'default', env: { ...args.env, RAWROUTE_LOCAL_API_KEY: '' } });
  const setup = spawnSync(chezmoi, ['--source', repository, '--destination', args.home, '--no-tty',
    'apply', '--force', path.join(args.home, '.codex')], {
    env: { ...args.env, MY_OPENCODE_SETUP_CONFIG: 'codex' }, encoding: 'utf8',
  });
  assert.equal(setup.status, 0, setup.stderr);
  assert.ok(!fs.existsSync(path.join(args.home, '.codex/rawroute-models.json')));
  assert.doesNotMatch(readConfigs('default', localOpenCode), /^model(?:_catalog_json|_reasoning_effort)? =/m);
  assert.equal(fs.existsSync(path.join(args.home, '.config/rawroute/rawroute-local-enabled')), false);
  const codexFile = path.join(args.home, '.codex/config.toml');
  put('.codex/config.toml', 'model = "custom"\nmodel_reasoning_effort = "low"\nmodel_catalog_json = "/custom.json"\n' + fs.readFileSync(codexFile, 'utf8'));
  configure({ ...args, mode: 'local' });
  const local = readConfigs('local', localOpenCode);
  assert.match(local, /^model = ['"]custom['"]$/m);
  assert.match(local, /^model_reasoning_effort = ['"]low['"]$/m);
  assert.match(local, /^model_catalog_json = ['"]\/custom.json['"]$/m);
  const staleSource = '{"sourceDir":"obsolete-checkout"}\n';
  put('.config/rawroute/source.json', staleSource);
  const r = spawnSync(chezmoi, ['--source', repository, '--destination', args.home, '--no-tty', 'apply', '--init', '--force'], { env: args.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, 'isolated full chezmoi apply failed (output withheld)');
  assert.equal(fs.readFileSync(path.join(args.home, '.config/rawroute/source.json'), 'utf8'), staleSource);
  assert.equal(readConfigs('local'), local);
  const installed = path.join(args.home, '.config/rawroute/setup.mjs');
  const preview = spawnSync(process.execPath, [installed, 'local', '--dry-run'], { env: args.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(preview.status, 0, 'installed task should discover its source from Chezmoi');
  assert.ok(preview.stdout.includes('Dry run; no changes'));
  assert.equal(readConfigs('local'), local);
  configure({ ...args, mode: 'local' });
  assert.equal(readConfigs('local'), local);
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

test('RawRoute switches leave Muse settings untouched, even with legacy command auth', { skip: !chezmoi && 'chezmoi is required' }, () => fixture(({ put, ...args }) => {
  const file = '.config/muse/settings.json';
  const settings = JSON.stringify({ schema_version: 1, endpoint_transport: { auth: 'command', bearer_command: ['printenv', 'RAWROUTE_API_KEY'] } });
  put(file, settings);
  for (const mode of ['local', 'default']) {
    const result = configure({ ...args, mode });
    assert.ok(!result.updated.includes('Muse Code'));
    assert.equal(fs.readFileSync(path.join(args.home, file), 'utf8'), settings);
    assert.ok(!fs.existsSync(path.join(result.backup, file)));
  }
}));

test('opt-in config and switches write references without any RawRoute env', { skip: !chezmoi && 'Set CHEZMOI_TEST_BINARY to a real chezmoi executable.' }, () => fixture(args => {
  const env = { ...args.env };
  for (const mode of Object.values(modes)) {
    delete env[mode.urlEnv];
    delete env[mode.envKey];
  }
  args.put('.codex/config.toml', '');
  args.put('.config/opencode/opencode.json', '{}');
  const apply = urlEnv => {
    const result = spawnSync(chezmoi, ['--source', repository, '--destination', args.home,
      '--no-tty', 'apply', '--init', '--force'], { env: { ...env, MY_OPENCODE_SETUP_CONFIG: 'rawroute' }, encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, new RegExp(`warning: ${urlEnv} is empty or unset`));
  };
  const read = name => fs.readFileSync(path.join(args.home, name), 'utf8');
  const check = ({ urlEnv, envKey }) => {
    const reference = `{env:${urlEnv}}`;
    const codex = read('.codex/config.toml');
    assert.match(codex, /^approval_policy = ['"]never['"]$/m);
    assert.match(codex, /^sandbox_mode = ['"]danger-full-access['"]$/m);
    assert.doesNotMatch(codex, /^(model|model_catalog_json|model_reasoning_effort|enabled) =/m);
    assert.ok(codex.includes(reference));
    assert.ok(codex.includes(envKey));
    const config = JSON.parse(read('.config/opencode/opencode.json'));
    assert.ok(!Object.hasOwn(config.providers ?? {}, 'rawroute'));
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
