import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repository = fileURLToPath(new URL('../', import.meta.url));
const located = spawnSync('mise', ['which', 'chezmoi'], { encoding: 'utf8' });
const chezmoi = process.env.CHEZMOI_TEST_BINARY || (located.status === 0 ? located.stdout.trim() : 'chezmoi');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-config-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, PATH: process.env.PATH };
  const applyAll = () => {
    const result = spawnSync(chezmoi, ['--source', repository, '--destination', home,
      '--config', path.join(home, 'chezmoi.toml'), '--persistent-state', path.join(home, 'state.boltdb'),
      '--no-tty', 'apply'], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const put = (name, contents) => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  };
  return { applyAll, home, put };
}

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
  const retired = [
    path.join(home, '.config/opencode/plugins/my-opencode/sanitize.js'),
    path.join(home, 'xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml'),
    path.join(home, 'xfce4/xfconf/xfce-perchannel-xml/xsettings.xml'),
    path.join(home, '.agents/skills/simulator-hub/SKILL.md'),
  ];
  for (const file of retired) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'retired');
  }
  applyAll();
  for (const file of retired) assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(path.join(home, 'xfce4')), false);
  assert.equal(fs.existsSync(path.join(home, '.agents/skills/simulator-hub')), false);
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

test('chezmoi deploys gemini-tts and removes the retired kenari-tts skill and link', t => {
  const { applyAll, home, put } = fixture(t);
  const oldSkill = path.join(home, '.agents/skills/kenari-tts');
  const target = path.join(home, '.agents/skills/gemini-tts');
  const links = path.join(home, 'workspace/custom-skills');
  put('.agents/skills/kenari-tts/SKILL.md', 'retired');
  put('.agents/skills/kenari-tts/scripts/speech.mjs', 'retired');
  fs.mkdirSync(links, { recursive: true });
  fs.symlinkSync(oldSkill, path.join(links, 'kenari-tts'));

  applyAll();
  assert.equal(fs.existsSync(oldSkill), false);
  assert.throws(() => fs.lstatSync(path.join(links, 'kenari-tts')), { code: 'ENOENT' });
  assert.equal(fs.readlinkSync(path.join(links, 'gemini-tts')), target);
  for (const file of ['SKILL.md', 'scripts/speech.sh', 'references/payloads.md']) {
    assert.equal(fs.readFileSync(path.join(target, file), 'utf8'),
      fs.readFileSync(path.join(repository, 'dot_agents/skills/gemini-tts', file), 'utf8'));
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
