import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import zenModels from '../dot_config/opencode/zen-models/index.js';

const repository = fileURLToPath(new URL('../', import.meta.url));
const located = spawnSync('mise', ['which', 'chezmoi'], { encoding: 'utf8' });
const chezmoi = process.env.CHEZMOI_TEST_BINARY || (located.status === 0 ? located.stdout.trim() : 'chezmoi');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-config-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, PATH: process.env.PATH };
  const apply = (setup, targets = []) => {
    const result = spawnSync(chezmoi, ['--source', repository, '--destination', home,
      '--config', path.join(home, 'chezmoi.toml'), '--persistent-state', path.join(home, 'state.boltdb'),
      '--no-tty', 'apply', ...targets.map(target => path.join(home, target))],
    { env: { ...env, MY_OPENCODE_SETUP_CONFIG: setup }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const put = (name, contents) => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  };
  return { apply, applyAll: () => apply(''), home, put };
}

test('OpenCode registers both Base models, preserves local settings and follows the RawRoute mode on apply', t => {
  const { apply, applyAll, home, put } = fixture(t);
  const target = '.config/opencode/opencode.json';
  const localSettings = { model: 'custom/other', providers: { custom: { name: 'Custom' } }, plugins: ['custom-plugin'] };
  put(target, JSON.stringify(localSettings));
  const read = () => JSON.parse(fs.readFileSync(path.join(home, target), 'utf8'));
  const expected = prefix => ({
    ...localSettings,
    plugins: ['custom-plugin', '-opencode.tool.subagent', { package: './zen-models' }],
    providers: {
      ...localSettings.providers,
      rawroute: {
        name: 'RawRoute',
        package: '@opencode/ai/providers/openai-compatible/responses',
        env: [`${prefix}_API_KEY`],
        settings: { baseURL: `{env:${prefix}_BASE_URL}` },
        models: Object.fromEntries([['base-flash', 'Base Flash'], ['base-alpha', 'Base Alpha']].map(([id, name]) => [id, {
          name,
          capabilities: { tools: true, input: ['text', 'image'], output: ['text'], reasoning: { supported: false } },
          limit: { context: 1000000, output: 256000 },
          cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
        }])),
      },
    },
  });
  apply('opencode', [target]);
  assert.deepEqual(read(), expected('RAWROUTE'));
  apply('opencode', [target]);
  assert.deepEqual(read(), expected('RAWROUTE'));
  put('.config/rawroute/local-enabled', '1\n');
  applyAll();
  assert.deepEqual(read(), expected('RAWROUTE_LOCAL'));
  assert.ok(fs.existsSync(path.join(home, '.config/opencode/zen-models/index.js')));
});

test('the Zen filter disables newly discovered models and keeps Muse Ember and RawRoute', async () => {
  const providers = {
    opencode: ['big-pickle', 'muse-ember-1.1-free', 'future-zen-model'],
    rawroute: ['base-flash', 'base-alpha'],
  };
  const models = Object.fromEntries(Object.entries(providers).map(([provider, ids]) => [
    provider, ids.map(id => ({ id, enabled: true })),
  ]));
  await zenModels.setup({ model: { transform(apply) {
    apply({
      list: provider => models[provider],
      update: (provider, id, edit) => edit(models[provider].find(entry => entry.id === id)),
    });
  } } });

  assert.deepEqual(models.opencode.filter(model => model.enabled).map(model => model.id), ['muse-ember-1.1-free']);
  assert.ok(models.rawroute.every(model => model.enabled));
});

test('plain apply resets OpenCode to just the subagent opt-out and retires managed customization', t => {
  const { applyAll, home, put } = fixture(t);
  const config = '.config/opencode/opencode.json';
  put(config, JSON.stringify({
    plugins: ['custom', '-opencode.tool.subagent'], enabled_providers: ['opencode'], model: 'custom/main',
    default_agent: 'build', agents: { title: { mode: 'primary' } }, policies: [{ action: 'skill.use' }],
    websearch: false, compaction: { background: false }, experimental: { mcp_skills: false },
  }));
  const retired = [
    ...['build', 'explore', 'general', 'plan', 'reviewer', 'multi_reviewer'].map(name => `.config/opencode/agents/${name}.md`),
    '.config/opencode/plugins/my-opencode/index.js', '.config/opencode/plugins/my-opencode/agent-policy.json',
    '.config/opencode/plugins/my-opencode/fusion.js', '.config/opencode/plugins/openai-allowlist/index.js',
    '.config/opencode/setup.mjs', '.config/opencode/credentials.mjs', '.config/opencode/credentials.enc.json',
    '.config/opencode/providers.mjs', '.config/my-opencode/opencode-providers.json',
    '.config/openchamber/settings.json', '.config/openchamber/preferences.json', '.config/openchamber/voice-keys.json',
    '.config/openchamber/provider-logos/provider-0eb67fd0ddab47bc30e456659c2b0f949883b420-1797668459840.svg',
    '.config/services/openchamber-proxy.mjs', '.config/services/openchamber-proxy.test.mjs',
    '.config/my-opencode/github-release-package.mjs',
  ];
  const local = ['.config/opencode/plugins/openai-allowlist/notes.txt', '.local/share/opencode/auth.json',
    '.local/share/opencode/opencode.db', '.local/share/openchamber/session.db'];
  for (const name of retired) put(name, 'retired');
  for (const name of local) put(name, 'keep');
  for (let i = 0; i < 2; i++) {
    applyAll();
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, config))), { plugins: ['-opencode.tool.subagent'] });
    for (const name of retired) assert.equal(fs.existsSync(path.join(home, name)), false, name);
    for (const name of local) assert.equal(fs.readFileSync(path.join(home, name), 'utf8'), 'keep', name);
  }
});

test('chezmoi retires the OpenCode coding-workflow and delegation skills', t => {
  const { applyAll, home, put } = fixture(t);
  const retired = ['.agents/skills/openchamber-delegation/SKILL.md', '.agents/skills/openchamber-delegation/model-routing.md',
    ...['coding-workflow', 'delegation-rule', 'openchamber-delegation'].map(name => `.config/opencode/skills/${name}/SKILL.md`)];
  for (const file of retired) put(file, 'retired');
  applyAll();
  for (const file of retired) assert.equal(fs.existsSync(path.join(home, file)), false, file);
});

test('chezmoi restores t3code-delegation but retires the generic delegation skill', t => {
  const { applyAll, home } = fixture(t);
  const legacy = path.join(home, '.agents/skills/t3code-delegation');
  const target = path.join(home, '.agents/skills/delegation');
  const workspace = path.join(home, 'workspace/custom-skills');
  fs.mkdirSync(legacy, { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'SKILL.md'), 'retired');
  fs.writeFileSync(path.join(legacy, 'local.txt'), 'keep');
  fs.writeFileSync(path.join(target, 'SKILL.md'), 'retired');
  fs.symlinkSync(legacy, path.join(workspace, 't3code-delegation'));
  fs.symlinkSync(target, path.join(workspace, 'delegation'));

  for (let i = 0; i < 2; i++) {
    applyAll();
    assert.match(fs.readFileSync(path.join(legacy, 'SKILL.md'), 'utf8'), /^name: t3code-delegation$/m);
    assert.equal(fs.readFileSync(path.join(legacy, 'local.txt'), 'utf8'), 'keep');
    assert.equal(fs.existsSync(path.join(target, 'SKILL.md')), false);
    assert.equal(fs.readlinkSync(path.join(workspace, 't3code-delegation')), legacy);
    assert.throws(() => fs.lstatSync(path.join(workspace, 'delegation')), { code: 'ENOENT' });
    assert.equal(fs.existsSync(path.join(repository, 'dot_agents/skills/delegation/SKILL.md')), false);
    assert.equal(fs.existsSync(path.join(repository, 'workspace/custom-skills/symlink_delegation.tmpl')), false);
  }
});

test('chezmoi removes the classification skill and workspace symlink', t => {
  const { applyAll, home } = fixture(t);
  const target = path.join(home, '.agents/skills/classification');
  const link = path.join(home, 'workspace/custom-skills/classification');
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.writeFileSync(path.join(target, 'SKILL.md'), 'retired');
  fs.symlinkSync(target, link);
  applyAll();
  assert.equal(fs.existsSync(path.join(target, 'SKILL.md')), false);
  assert.throws(() => fs.lstatSync(link), { code: 'ENOENT' });
  assert.equal(fs.existsSync(path.join(repository, 'dot_agents/skills/classification/SKILL.md')), false);
  assert.equal(fs.existsSync(path.join(repository, 'workspace/custom-skills/symlink_classification.tmpl')), false);
});

test('chezmoi retires the orphaned plugin helper, stray xfce4 tree, and simulator-hub skill', t => {
  const { applyAll, home } = fixture(t);
  const simulatorSkills = [
    path.join(home, '.agents/skills/simulator-hub'),
    path.join(home, '.local/share/my-opencode/optional-skills/simulator-hub'),
  ];
  const retired = [
    path.join(home, '.config/opencode/plugins/my-opencode/sanitize.js'),
    path.join(home, 'xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml'),
    path.join(home, 'xfce4/xfconf/xfce-perchannel-xml/xsettings.xml'),
    ...simulatorSkills.map(skill => path.join(skill, 'SKILL.md')),
  ];
  for (const file of retired) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'retired');
  }
  applyAll();
  for (const file of retired) assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(path.join(home, 'xfce4')), false);
  for (const skill of simulatorSkills) assert.equal(fs.existsSync(skill), false);
  assert.equal(fs.existsSync(path.join(repository, 'dot_config/opencode/plugins/my-opencode/sanitize.js')), false);
  assert.equal(fs.existsSync(path.join(repository, 'xfce4')), false);
  assert.equal(fs.existsSync(path.join(repository, 'dot_agents/skills/remove_simulator-hub')), false);
});

test('chezmoi installs the WhatsApp skill and its reference globally', t => {
  const { applyAll, home } = fixture(t);
  const source = path.join(repository, 'dot_agents/skills/whatsapp');
  const target = path.join(home, '.agents/skills/whatsapp');
  applyAll();

  const skill = fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8');
  assert.equal(skill, fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8'));
  assert.match(skill, /^---\nname: whatsapp\ndescription: Use when .+\n---/);
  const reference = skill.match(/\[REST API reference\]\(([^)]+)\)/)?.[1];
  assert.equal(reference, 'references/rest-api.md');
  const references = [...skill.matchAll(/\]\((references\/[^)#]+\.md)/g)].map(match => match[1]);
  for (const file of new Set([...references, 'scripts/read-messages.ts', 'scripts/wa.ts', 'scripts/wa-core.ts'])) {
    assert.equal(fs.readFileSync(path.join(target, file), 'utf8'),
      fs.readFileSync(path.join(source, file), 'utf8'), file);
  }
});

test('chezmoi removes the retired TTS skills and workspace links', t => {
  const { applyAll, home, put } = fixture(t);
  const skills = ['kenari-tts', 'gemini-tts'];
  const links = path.join(home, 'workspace/custom-skills');
  put('.agents/skills/kenari-tts/scripts/speech.mjs', 'retired');
  put('.agents/skills/gemini-tts/scripts/speech.sh', 'retired');
  put('.agents/skills/gemini-tts/references/payloads.md', 'retired');
  fs.mkdirSync(links, { recursive: true });
  for (const skill of skills) {
    put(`.agents/skills/${skill}/SKILL.md`, 'retired');
    fs.symlinkSync(path.join(home, '.agents/skills', skill), path.join(links, skill));
  }

  applyAll();
  for (const skill of skills) {
    assert.equal(fs.existsSync(path.join(home, '.agents/skills', skill)), false);
    assert.throws(() => fs.lstatSync(path.join(links, skill)), { code: 'ENOENT' });
  }
});

test('chezmoi removes the communication-style skill and workspace symlink', t => {
  const { applyAll, home } = fixture(t);
  const target = path.join(home, '.agents/skills/communication-style');
  const link = path.join(home, 'workspace/custom-skills/communication-style');
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.writeFileSync(path.join(target, 'SKILL.md'), 'retired');
  fs.symlinkSync(target, link);
  applyAll();
  assert.equal(fs.existsSync(path.join(target, 'SKILL.md')), false);
  assert.throws(() => fs.lstatSync(link), { code: 'ENOENT' });
});

test('the shared filen-s3 skill still requires explicit invocation', t => {
  const { applyAll, home } = fixture(t);
  applyAll();
  const skill = fs.readFileSync(path.join(home, '.agents/skills/filen-s3/SKILL.md'), 'utf8');
  assert.match(skill, /\ndisable-model-invocation: true\n/);
  assert.match(skill, /\nmetadata:\n  opencode\/autoinvoke: false\n/);
});
