import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import agentPolicyData from '../dot_config/opencode/plugins/my-opencode/agent-policy.json' with { type: 'json' };

const repository = fileURLToPath(new URL('../', import.meta.url));
const located = spawnSync('mise', ['which', 'chezmoi'], { encoding: 'utf8' });
const chezmoi = process.env.CHEZMOI_TEST_BINARY || (located.status === 0 ? located.stdout.trim() : 'chezmoi');
const agents = ['build', 'plan', 'general', 'explore', 'reviewer'];
const disabledSubagent = '-opencode.tool.subagent';
const managedProviders = JSON.parse(fs.readFileSync(path.join(repository, '.chezmoitemplates/opencode-providers.json'), 'utf8'));
const managedAntigravity = home => ({ package: path.join(home, 'projects', 'opencode-antigrvity') });

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-config-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const directory = path.join(home, '.config/opencode');
  fs.mkdirSync(path.join(directory, 'agents'), { recursive: true });
  const env = { ...process.env, HOME: home, MY_OPENCODE_SETUP_CONFIG: 'opencode', RAWROUTE_BASE_URL: 'https://rawroute.example.test/v1', XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'), XDG_CACHE_HOME: path.join(home, '.cache') };
  const cm = (args, input) => {
    const result = spawnSync(chezmoi, ['--source', repository, '--destination', home,
      '--config', path.join(home, 'chezmoi.toml'), '--persistent-state', path.join(home, 'state.boltdb'),
      '--no-tty', ...args], { env, input, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const put = (name, content) => fs.writeFileSync(path.join(directory, name), content);
  const read = name => fs.readFileSync(path.join(directory, name), 'utf8');
  const apply = () => {
    cm(['apply', '--force', path.join(directory, 'opencode.json'), ...agents.map(name => path.join(directory, 'agents', `${name}.md`))]);
    return [read('opencode.json'), ...agents.map(name => read(`agents/${name}.md`))];
  };
  const applyAll = () => {
    const result = spawnSync(chezmoi, ['--source', repository, '--destination', home,
      '--config', path.join(home, 'chezmoi.toml'), '--persistent-state', path.join(home, 'state.boltdb'),
      '--no-tty', 'apply'], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const agent = name => {
    const text = read(`agents/${name}.md`);
    const frontmatter = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
    assert.ok(frontmatter, 'valid Markdown frontmatter');
    return JSON.parse(cm(['execute-template', '--with-stdin', '{{ .chezmoi.stdin | fromYaml | toJson }}'], frontmatter[1]));
  };
  const agentBody = name => {
    const text = read(`agents/${name}.md`);
    const frontmatter = text.match(/^---\n[\s\S]*?\n---(?:\n|$)/);
    assert.ok(frontmatter, 'valid Markdown frontmatter');
    return text.slice(frontmatter[0].length).trimEnd();
  };
  return { apply, applyAll, put, read, agent, agentBody, directory, home };
}

function expectedAgentFrontmatter(name) {
  const { system, ...frontmatter } = agentPolicyData.agents[name];
  return frontmatter;
}

test('rendered Halotec provider includes GPT Peak Fast and GPT Ultra', t => {
  const { apply } = fixture(t);
  const [config] = apply();
  assert.deepEqual(JSON.parse(config).providers.halotec.models['gpt-peak-fast'], {
    modelID: 'gpt-peak-fast',
    name: 'GPT Peak Fast',
    capabilities: { input: ['text', 'image', 'pdf'] },
    limit: { context: 272000, output: 128000 },
  });
  assert.deepEqual(JSON.parse(config).providers.halotec.models['gpt-ultra'], {
    modelID: 'gpt-ultra',
    name: 'GPT Ultra',
    capabilities: { input: ['text', 'image', 'pdf'] },
    limit: { context: 272000, output: 128000 },
  });
});

test('chezmoi deploys the same managed provider definitions for setup', t => {
  const { applyAll, home } = fixture(t);
  applyAll();
  const deployed = JSON.parse(fs.readFileSync(path.join(home, '.config/my-opencode/opencode-providers.json'), 'utf8'));
  assert.deepEqual(deployed, managedProviders);
});

test('chezmoi retires the OpenCode coding-workflow and delegation skills', t => {
  const { applyAll, home } = fixture(t);
  const legacy = path.join(home, '.agents/skills/openchamber-delegation');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'SKILL.md'), 'retired');
  fs.writeFileSync(path.join(legacy, 'model-routing.md'), 'retired');
  for (const name of ['coding-workflow', 'openchamber-delegation']) {
    const retired = path.join(home, '.config/opencode/skills', name);
    fs.mkdirSync(retired, { recursive: true });
    fs.writeFileSync(path.join(retired, 'SKILL.md'), 'retired');
  }
  applyAll();
  assert.equal(fs.existsSync(path.join(legacy, 'SKILL.md')), false);
  assert.equal(fs.existsSync(path.join(legacy, 'model-routing.md')), false);
  for (const name of ['coding-workflow', 'openchamber-delegation']) {
    assert.equal(fs.existsSync(path.join(repository, 'dot_config/opencode/skills', name)), false);
    assert.equal(fs.existsSync(path.join(home, '.config/opencode/skills', name)), false);
  }
  assert.equal(fs.existsSync(path.join(home, '.config/opencode/skills/delegation-rule')), false);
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

test('the build agent prompt requires explicit delegation requests', () => {
  assert.match(agentPolicyData.agents.build.system, /Do all work yourself by default/);
  assert.match(agentPolicyData.agents.build.system, /any delegation tool only when the user explicitly requests delegation.*the harness supports it/);
  assert.doesNotMatch(agentPolicyData.agents.build.system, /delegation skill/);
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

test('skill invocation settings preserve unrelated policies and remain idempotent', t => {
  const { apply, applyAll, put, read, home } = fixture(t);
  const unrelated = { action: 'skill.use', resource: 'another-skill', effect: 'ask' };
  put('opencode.json', JSON.stringify({ policies: [
    unrelated,
    { action: 'skill.use', resource: 'opencode', effect: 'allow' },
    { action: 'skill.use', resource: 'report', effect: 'deny' },
  ] }));
  const first = apply();
  assert.deepEqual(JSON.parse(read('opencode.json')).policies, [
    unrelated,
    ...['cua-driver', 'opencode', 'report'].map(resource => ({ action: 'skill.use', resource, effect: 'deny' })),
  ]);
  assert.deepEqual(apply(), first);
  applyAll();
  for (const name of ['filen-s3']) {
    const skill = fs.readFileSync(path.join(home, '.agents/skills', name, 'SKILL.md'), 'utf8');
    assert.match(skill, /\ndisable-model-invocation: true\n/);
    assert.match(skill, /\nmetadata:\n  opencode\/autoinvoke: false\n/);
  }
});

test('applying retires explicit local plugin paths without changing other plugins', t => {
  const { apply, put, read, directory, home } = fixture(t);
  const others = ['another-plugin', { package: 'custom-plugin', options: { keep: true } }];
  put('opencode.json', JSON.stringify({ plugins: [
    others[0],
    path.join(directory, 'plugins/openai-allowlist'),
    path.join(directory, 'plugins/my-opencode'),
    others[1],
  ] }));
  const first = apply();
  assert.deepEqual(JSON.parse(read('opencode.json')).plugins, [...others, disabledSubagent]);
  assert.deepEqual(apply(), first);
});

test('applying removes Antigravity packages and paths', t => {
  const { apply, put, read, home } = fixture(t);
  put('opencode.json', JSON.stringify({ plugins: [
    '@rasyid_rafi/opencode-antigravity@1.0.0',
    { package: '@rasyid_rafi/opencode-antigravity@0.8.0', options: { keep: false } },
    managedAntigravity(home),
    'another-plugin',
    { package: 'custom-plugin', options: { keep: true } },
    disabledSubagent,
  ] }));
  const first = apply();
  assert.deepEqual(JSON.parse(read('opencode.json')).plugins, [
    'another-plugin',
    { package: 'custom-plugin', options: { keep: true } },
    disabledSubagent,
  ]);
  assert.deepEqual(apply(), first);
});

test('applying retires Muse packages and local checkout duplicates', t => {
  const { apply, put, read, home } = fixture(t);
  const checkout = path.join(home, 'projects', 'opencode-muse');
  fs.mkdirSync(checkout, { recursive: true });
  fs.writeFileSync(path.join(checkout, 'package.json'), JSON.stringify({ name: '@rasyid_rafi/opencode-muse', version: '0.1.4' }));
  const others = ['another-plugin', { package: 'custom-plugin', options: { keep: true } }];
  put('opencode.json', JSON.stringify({ plugins: [checkout, '@rasyid_rafi/opencode-muse@0.1.2', { package: '@rasyid_rafi/opencode-muse@0.1.12' }, ...others] }));
  const first = apply();
  assert.deepEqual(JSON.parse(read('opencode.json')).plugins, [...others, disabledSubagent]);
  assert.deepEqual(apply(), first);
});

test('applying removes a missing retired checkout by directory name', t => {
  const { apply, put, read, home } = fixture(t);
  const checkout = path.join(home, 'projects', 'opencode-antigravity');
  const others = ['another-plugin'];
  put('opencode.json', JSON.stringify({ plugins: [checkout, ...others] }));
  const first = apply();
  assert.deepEqual(JSON.parse(read('opencode.json')).plugins, [...others, disabledSubagent]);
  assert.deepEqual(apply(), first);
});

test('applying keeps a local checkout that is not a retired package', t => {
  const { apply, put, read, home } = fixture(t);
  const checkout = path.join(home, 'projects', 'other-plugin');
  fs.mkdirSync(checkout, { recursive: true });
  fs.writeFileSync(path.join(checkout, 'package.json'), JSON.stringify({ name: '@someone/other-plugin', version: '1.0.0' }));
  const others = ['another-plugin'];
  put('opencode.json', JSON.stringify({ plugins: [checkout, ...others] }));
  const first = apply();
  assert.deepEqual(JSON.parse(read('opencode.json')).plugins, [checkout, ...others, disabledSubagent]);
  assert.deepEqual(apply(), first);
});

test('applying replaces object plugin entries for managed local paths', t => {
  const { apply, put, read, home } = fixture(t);
  put('opencode.json', JSON.stringify({ plugins: [
    managedAntigravity(home),
    'another-plugin',
    disabledSubagent,
  ] }));
  const first = apply();
  assert.deepEqual(JSON.parse(read('opencode.json')).plugins, [
    'another-plugin',
    disabledSubagent,
  ]);
  assert.deepEqual(apply(), first);
});

test('applying OpenCode configuration preserves configured instructions', t => {
  const { applyAll, put, read } = fixture(t);
  put('opencode.json', JSON.stringify({ instructions: ['~/existing.md'] }));
  applyAll();
  assert.deepEqual(JSON.parse(read('opencode.json')).instructions, ['~/existing.md']);
});

test('chezmoi apply removes the stale renamed plugin file but preserves unrelated files', t => {
  const { applyAll, directory } = fixture(t);
  const legacy = path.join(directory, 'plugins/openai-allowlist');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'index.js'), "export default { id: 'local.openai-allowlist' };\n");
  fs.writeFileSync(path.join(legacy, 'notes.txt'), 'unrelated local file');

  applyAll();

  assert.ok(!fs.existsSync(path.join(legacy, 'index.js')));
  assert.equal(fs.readFileSync(path.join(legacy, 'notes.txt'), 'utf8'), 'unrelated local file');
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(directory, 'plugins/my-opencode/agent-policy.json'), 'utf8')),
    JSON.parse(fs.readFileSync(path.join(repository, 'dot_config/opencode/plugins/my-opencode/agent-policy.json'), 'utf8')),
  );
});

test('fresh installs generate agent policy without OpenAI provider overrides', t => {
  const { apply, read, agent, home } = fixture(t);
  const first = apply();
  assert.deepEqual(apply(), first);
  const config = JSON.parse(read('opencode.json'));
  assert.deepEqual(config.plugins, [disabledSubagent]);
  for (const name of agents) {
    assert.deepEqual(agent(name), expectedAgentFrontmatter(name));
  }
  assert.deepEqual(agent('plan'), expectedAgentFrontmatter('plan'));
  assert.deepEqual(config.agents, { title: { mode: 'primary' } });
  assert.deepEqual(config.experimental, { mcp_skills: false });
  assert.deepEqual(config.compaction, { background: false });
  assert.equal(config.default_agent, 'build');
  assert.ok(!Object.hasOwn(config, 'provider'));
  assert.ok(!Object.hasOwn(config.providers ?? {}, 'openai'));
  assert.deepEqual(config.providers, managedProviders);
});

test('managed custom providers override stale definitions and preserve local providers and extra settings', t => {
  const { apply, put, read } = fixture(t);
  put('opencode.json', JSON.stringify({
    providers: {
      halotec: { name: 'Stale', settings: { baseURL: 'https://stale.example', timeout: 1234 }, models: { local: { name: 'Local model' } } },
      local: { name: 'Keep' },
    },
    experimental: { keep: true, mcp_skills: true },
    compaction: { auto: false, background: true, buffer: '20%' },
    agents: { custom: { description: 'keep' } },
  }));
  const first = apply();
  const config = JSON.parse(read('opencode.json'));
  for (const [id, provider] of Object.entries(managedProviders)) {
    assert.equal(config.providers[id].name, provider.name);
    assert.equal(config.providers[id].package, provider.package);
    assert.equal(config.providers[id].settings?.baseURL, provider.settings?.baseURL);
    for (const [modelId, model] of Object.entries(provider.models)) {
      assert.deepEqual(config.providers[id].models[modelId], model);
    }
  }
  assert.equal(config.providers.halotec.settings.timeout, 1234);
  assert.deepEqual(config.providers.halotec.models.local, { name: 'Local model' });
  assert.deepEqual(config.providers.local, { name: 'Keep' });
  assert.equal(config.experimental.keep, true);
  assert.equal(config.experimental.mcp_skills, false);
  assert.deepEqual(config.compaction, { auto: false, background: false, buffer: '20%' });
  assert.deepEqual(config.agents.custom, { description: 'keep' });
  assert.deepEqual(config.agents.title, { mode: 'primary' });
  assert.deepEqual(apply(), first);
});

test('generated agent files expose the repo policy to the UI', t => {
  const { apply, agent, agentBody } = fixture(t);
  apply();
  for (const name of agents) {
    const expected = expectedAgentFrontmatter(name);
    assert.deepEqual(agent(name), expected);
    assert.equal(agent(name).description, agentPolicyData.agents[name].description);
    assert.equal(agentBody(name), agentPolicyData.agents[name].system ?? '');
  }
  assert.deepEqual(agent('plan'), expectedAgentFrontmatter('plan'));
});

test('agent files replace local permission overrides with the managed policy', t => {
  const { apply, put, agent } = fixture(t);
  for (const name of agents) put(`agents/${name}.md`, '---\npermissions:\n  - action: read\n    resource: "*"\n    effect: deny\n---\n');
  const first = apply();
  assert.deepEqual(agent('build').permissions, [
    { action: '*', resource: '*', effect: 'deny' },
    ...['shell', 'edit', 'patch', 'skill', 'external_directory', 'openchamber', 'openchamber_render', 'openchamber_secret', 'read']
      .map(action => ({ action, resource: '*', effect: 'allow' })),
  ]);
  for (const name of ['general', 'explore', 'reviewer']) {
    assert.equal(agent(name).disabled, true);
    assert.equal(agent(name).mode, 'primary');
    const actions = name === 'general' ? ['shell', 'patch', 'edit', 'skill', 'read', 'external_directory'] : ['read', 'shell', 'skill', 'external_directory'];
    assert.deepEqual(agent(name).permissions, [
      { action: '*', resource: '*', effect: 'deny' },
      ...actions.map(action => ({ action, resource: '*', effect: 'allow' })),
    ]);
  }
  assert.deepEqual(apply(), first);
});

test('apply removes retired multi-reviewer files', t => {
  const { applyAll, home } = fixture(t);
  const paths = ['agents/multi_reviewer.md', 'plugins/my-opencode/fusion.js', 'plugins/my-opencode/fusion.json', 'plugins/my-opencode/simulated.js', 'plugins/my-opencode/read-media.js'];
  for (const name of paths) {
    const file = path.join(home, '.config/opencode', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'retired');
  }
  applyAll();
  for (const name of paths) assert.equal(fs.existsSync(path.join(home, '.config/opencode', name)), false);
  assert.equal(Object.hasOwn(agentPolicyData.agents, 'multi_reviewer'), false);
});

test('managed role profiles and disabled plan replace local overrides', t => {
  const { apply, put, read, agent, agentBody } = fixture(t);
  const overrides = { general: { model: 'custom/general' }, explore: { permissions: [] }, reviewer: { disabled: true }, plan: { model: 'custom/plan', disabled: false } };
  put('opencode.json', JSON.stringify({ agents: overrides, agent: overrides }));
  const first = apply();
  for (const name of Object.keys(overrides)) {
    assert.deepEqual(agent(name), expectedAgentFrontmatter(name));
    assert.equal(agentBody(name), agentPolicyData.agents[name].system ?? '');
  }
  const config = JSON.parse(read('opencode.json'));
  assert.deepEqual(config.agents, { title: { mode: 'primary' } });
  assert.ok(!Object.hasOwn(config, 'agent'));
  assert.deepEqual(apply(), first);
});

test('plan agent remains disabled and rejects local policy overrides', t => {
  const { apply, put, agent } = fixture(t);
  apply();
  assert.equal(agent('plan').disabled, true);
  put('agents/plan.md', '---\ndisabled: false\nmodel: custom/plan\n---\n');
  const first = apply();
  assert.equal(agent('plan').disabled, true);
  assert.ok(!Object.hasOwn(agent('plan'), 'model'));
  assert.deepEqual(apply(), first);
});

test('applying overwrites a local default agent with the managed primary agent', t => {
  const { apply, put, read } = fixture(t);
  put('opencode.json', JSON.stringify({ default_agent: 'general', keepLocal: true }));
  const first = apply();
  const config = JSON.parse(read('opencode.json'));
  assert.equal(config.default_agent, 'build');
  assert.equal(config.keepLocal, true);
  assert.deepEqual(apply(), first);
});

test('retired models and selections are removed while local providers and selections survive', t => {
  const { apply, put, read } = fixture(t);
  put('opencode.json', JSON.stringify({
    model: 'rawroute/gpt-base#high', small_model: 'rawroute/oai-core',
    agents: { title: { model: 'rawroute/base-alpha' }, custom: { model: 'rawroute/gpt-core', description: 'keep' }, other: { model: 'custom/model' } },
    providers: { rawroute: { models: { 'base-alpha': {}, 'gpt-core': {}, 'oai-core': {}, personal: { name: 'Personal' } } }, other: { name: 'Keep' } },
  }));
  const first = apply();
  const config = JSON.parse(read('opencode.json'));
  assert.ok(!Object.hasOwn(config, 'model'));
  assert.ok(!Object.hasOwn(config, 'small_model'));
  assert.deepEqual(config.agents.title, { mode: 'primary' });
  assert.deepEqual(config.agents.custom, { description: 'keep' });
  assert.equal(config.agents.other.model, 'custom/model');
  assert.deepEqual(config.providers.rawroute.models, { personal: { name: 'Personal' } });
  assert.deepEqual(config.providers.other, { name: 'Keep' });
  assert.deepEqual(apply(), first);
});

test('renamed managed providers drop their previous IDs while local providers survive', t => {
  const { apply, put, read } = fixture(t);
  put('opencode.json', JSON.stringify({
    providers: {
      'kenari-personal': { name: 'Old' },
      kenari: { models: { local: { name: 'Keep' } } },
      'kenari-id': { models: { 'deepseek-v4-1-flash-1214': { name: 'Old' } } },
      'tokenharbor-personal': { name: 'Old' },
      local: { name: 'Keep' },
    },
  }));
  const first = apply();
  const config = JSON.parse(read('opencode.json'));
  for (const id of ['kenari', 'tokenharbor']) {
    assert.deepEqual(Object.keys(config.providers[id]), ['models']);
    assert.ok(!Object.hasOwn(config.providers, `${id}-personal`));
  }
  assert.equal(config.providers.kenari.models.local.name, 'Keep');
  assert.ok(!Object.hasOwn(config.providers, 'kenari-id'));
  assert.deepEqual(config.providers.local, { name: 'Keep' });
  assert.deepEqual(Object.keys(config.providers).sort(), [...Object.keys(managedProviders), 'local'].sort());
  assert.deepEqual(apply(), first);
});

test('built-in OpenDesign provider and selections survive apply', t => {
  const { apply, put, read } = fixture(t);
  put('opencode.json', JSON.stringify({
    model: 'opendesign/deepseek-v4.1-flash-1214',
    small_model: 'opendesign/deepseek-v4.1-flash-eco',
    providers: {
      opendesign: { name: 'OpenDesign', models: { 'deepseek-v4.1-flash-1214': { name: 'Customized' } } },
      local: { name: 'Keep' },
    },
    agents: { custom: { model: 'opendesign/deepseek-v4.1-flash-1214' } },
  }));
  const first = apply();
  const config = JSON.parse(read('opencode.json'));
  assert.deepEqual(config.providers.opendesign, { name: 'OpenDesign', models: { 'deepseek-v4.1-flash-1214': { name: 'Customized' } } });
  assert.deepEqual(config.providers.local, { name: 'Keep' });
  assert.equal(config.model, 'opendesign/deepseek-v4.1-flash-1214');
  assert.equal(config.small_model, 'opendesign/deepseek-v4.1-flash-eco');
  assert.equal(config.agents.custom.model, 'opendesign/deepseek-v4.1-flash-1214');
  assert.deepEqual(apply(), first);
});

test('retired managed provider is removed when no local models remain', t => {
  const { apply, put, read } = fixture(t);
  put('opencode.json', JSON.stringify({ providers: { rawroute: { models: { 'base-alpha': {} } } }, agents: { title: { model: 'rawroute/base-alpha' } } }));
  const first = apply();
  const config = JSON.parse(read('opencode.json'));
  assert.ok(!Object.hasOwn(config.providers, 'rawroute'));
  assert.deepEqual(config.providers, managedProviders);
  assert.deepEqual(config.agents, { title: { mode: 'primary' } });
  assert.deepEqual(apply(), first);
});

test('applying replaces local agent edits with the canonical repo policy', t => {
  const { apply, put, agent, agentBody } = fixture(t);
  for (const name of agents) put(`agents/${name}.md`, `---\r\nmodel: 'custom/${name}#high' # local selection\r\npermissions: []\r\n---\r\nOld instructions\r\n`);
  const first = apply();
  for (const name of agents) {
    assert.deepEqual(agent(name), expectedAgentFrontmatter(name));
    assert.equal(agentBody(name), agentPolicyData.agents[name].system ?? '');
  }
  assert.deepEqual(apply(), first);
  put('agents/general.md', '---\nmodel: custom/another-model#low\npermissions: []\n---\nLocal prompt');
  apply();
  assert.deepEqual(agent('general'), expectedAgentFrontmatter('general'));
  assert.equal(agentBody('general'), agentPolicyData.agents.general.system);
});

test('OpenCode retires OpenAI overrides in both shapes while preserving unrelated settings', t => {
  const { apply, put, read } = fixture(t);
  const selections = { custom: { model: 'custom/custom#high' }, personal: { model: 'custom/personal' } };
  put('opencode.json', JSON.stringify({
    model: 'custom/main', agents: selections, disabled_providers: ['other', 'opencode'],
    providers: { openai: { settings: { baseURL: 'https://old.example', apiKey: 'old-key-reference' }, models: { personal: {} } }, custom: { name: 'Keep' } },
    provider: { custom: { models: { personal: {} } }, openai: {
      options: { baseURL: 'https://old.example', timeout: 1234 },
      models: { 'gpt-6-luna-fast': { name: 'Local name', limit: { context: 1 } }, personal: { limit: { context: 42 } } },
    } },
  }));
  const first = apply();
  const config = JSON.parse(read('opencode.json'));
  assert.equal(config.model, 'custom/main');
  assert.deepEqual(config.agents, { ...selections, title: { mode: 'primary' } });
  assert.deepEqual(config.disabled_providers, ['other']);
  assert.deepEqual(config.provider.custom, { models: { personal: {} } });
  assert.ok(!Object.hasOwn(config.provider, 'openai'));
  assert.ok(!Object.hasOwn(config.providers ?? {}, 'openai'));
  assert.deepEqual(config.providers.custom, { name: 'Keep' });
  assert.deepEqual(apply(), first);
});
