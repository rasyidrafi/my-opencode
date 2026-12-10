import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const binary = process.env.CHEZMOI_TEST_BINARY || 'chezmoi';
const available = spawnSync(binary, ['--version']).status === 0;
const template = fs.readFileSync(new URL('../dot_config/mise/config.toml.tmpl', import.meta.url), 'utf8');
function render(platform, extraEnv = {}) {
  const env = { ...process.env, TERMUX_VERSION: '', PREFIX: '', ...extraEnv };
  const result = spawnSync(binary, ['execute-template', '--source', fileURLToPath(new URL('..', import.meta.url)), '--override-data', JSON.stringify({ chezmoi: { os: platform, arch: 'arm64' } })], { env, input: template, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
function tools(config) {
  return config.split('[tools]\n')[1].split('[tasks.')[0].split('\n')
    .filter(line => line.trim() && !line.startsWith('#'));
}
for (const [platform, env] of [['android', {}], ['linux', { TERMUX_VERSION: '0.118.3' }], ['linux', { PREFIX: '/data/data/com.termux/files/usr' }]]) {
  test(`Android defaults via ${platform} ${JSON.stringify(env)}`, { skip: !available }, () => {
    const config = render(platform, env);
    assert.equal(tools(config).length, 5);
    assert.ok(config.includes('"http:codex" = '));
    assert.deepEqual(tools(config).slice(0, 2), ['"npm:@bitwarden/cli" = "2026.11.1"', '"chezmoi" = "2.74.2"']);
    assert.match(tools(config)[2], /^"http:gh" = /);
    const gh = catalog.tools.find(tool => tool.package === 'gh');
    assert.ok(config.includes(`gh_${gh.android.version ?? gh.version}_aarch64.deb`));
    assert.ok(config.includes(`checksum = "sha256:${gh.android.checksums.arm64}"`));
    assert.ok(!config.includes('github:cli/cli'));
    assert.ok(config.includes('[settings.npm]\nshell_out = true'));
    assert.ok(config.includes('"http:node" = '));
    assert.ok(config.includes('nodejs_26.13.1_aarch64.deb'));
    assert.ok(config.includes('codex_0.167.2_aarch64.deb'));
    assert.ok(!config.includes('vfox:gcloud'));
    assert.ok(config.includes('{{ env.USERPROFILE }}'));
    assert.ok(config.includes('{{ env.HOME }}'));
  });
}
test('Linux and Windows use the shared desktop tool defaults', { skip: !available }, () => {
  const linux = render('linux');
  const windows = tools(render('windows'));
  assert.ok(!tools(linux).some(line => line.includes('github:pingdotgg/t3code')));
  assert.ok(!tools(render('android')).some(line => line.includes('github:pingdotgg/t3code')));
  assert.deepEqual(tools(linux), windows);
  assert.ok(!tools(linux).some(line => line.startsWith('\"npm:t3\"')));
  assert.ok(!windows.some(line => line.startsWith('\"npm:t3\"')));
  assert.ok(!tools(render('android')).some(line => line.startsWith('\"npm:t3\"')));
  assert.ok(tools(linux).includes('"npm:@bitwarden/cli" = "2026.11.1"'));
  assert.ok(!tools(linux).some(line => line.includes('pi-coding-agent')));
  assert.ok(!tools(render('android')).some(line => line.includes('npm:@earendil-works/pi-coding-agent')));
  assert.ok(tools(linux).includes('"node" = "26.14.0"'));
  assert.equal(tools(linux).length, 15);
  assert.ok(!tools(linux).some(line => /^"(gcloud|kubectl)"/.test(line)));
  assert.ok(!tools(linux).some(line => line.startsWith('"azure"')));
  assert.ok(!tools(linux).some(line => line.includes('npm:@deepseek-ai/dsh')));
  assert.ok(tools(linux).includes('"github:Tencent/BrowserSkill" = "cli-v0.6.0"'));
  assert.ok(!tools(linux).some(line => line.startsWith('"agy"')));
  assert.ok(!tools(linux).some(line => line.includes('npm:@opencode/cli') || line.includes('npm:@openchamber/web')));
  assert.ok(!tools(linux).some(line => line.includes('npm:zcode-acp-server')));
  assert.ok(!windows.some(line => line.includes('npm:zcode-acp-server')));
  assert.ok(!tools(render('android')).some(line => line.includes('npm:zcode-acp-server')));
  assert.ok(!tools(render('android')).some(line => /^"(npm:@opencode\/cli|npm:@openchamber\/web)"/.test(line)));
  assert.ok(linux.includes('[settings.npm]\nshell_out = true'));
});

const catalog = JSON.parse(fs.readFileSync(new URL('../.chezmoidata/mise.json', import.meta.url))).mise;
test('Termux GitHub CLI version and package checksums stay in sync', () => {
  const gh = catalog.tools.find(tool => tool.package === 'gh');
  assert.equal(gh.android.version ?? gh.version, '2.105.0');
  assert.deepEqual(gh.android.checksums, {
    '386': '658a95c8fad418c3127447d7a41bfed10580ec3b4a9aac6ad950f9f1145fdfc5',
    arm64: '73a364d6afeb91f0a51fc0507c29f161dee7fff0fc060383f7d556216ce31eb7',
    arm: 'c9c614bc00ea2d2b9eda440d3b94f78536f3b1eb31d6d3aa1955b2f705479aa9',
    amd64: '521e8949289b00159a310ffa9fb54afa4de47a4dbca6abd6494c47105c732154',
  });
});
for (const platform of ['linux', 'windows', 'android']) {
  test(platform + ' exposes exactly its supported tasks', { skip: !available }, () => {
    const config = render(platform);
    const names = [...config.matchAll(/\[tasks\."([^"]+)"\]/g)].map(match => match[1]);
    assert.deepEqual(names, catalog.tasks.filter(task => task.platforms.includes(platform)).map(task => task.name));
    assert.equal(names.length, { linux: 39, windows: 22, android: 11 }[platform]);
    assert.ok(names.includes('agy:setup'));
    assert.equal(names.includes('gcloud:setup'), platform !== 'android');
    assert.equal(names.includes('azcli:setup'), platform !== 'android');
    assert.ok(names.includes('provider:default'));
    assert.ok(names.includes('provider:local'));
    assert.ok(!names.includes('rawroute:default'));
    assert.ok(!names.includes('rawroute:local'));
    assert.equal(names.includes('crd:uninstall'), platform === 'linux');
    assert.equal(names.includes('desktop:setup'), platform === 'linux');
    assert.equal(names.includes('selkies:setup'), platform !== 'windows');
    assert.equal(names.includes('selkies:uninstall'), platform === 'linux');
    assert.equal(names.includes('termux:xfce:setup'), platform === 'android');
    assert.equal(names.includes('mpv:setup'), platform === 'linux');
    assert.ok(!names.includes('waydroid:setup'));
    assert.equal(names.includes('muse:setup'), platform !== 'android');
    assert.equal(names.includes('t3code:setup'), platform === 'linux');
    assert.equal(names.includes('t3code:connect'), platform === 'linux');
    assert.equal(names.includes('zcode:setup'), platform === 'linux');
    assert.equal(names.includes('t3code:uninstall'), platform === 'linux');
    assert.equal(names.includes('cua:setup'), platform === 'linux');
    assert.equal(names.includes('cua:startup'), false);
    assert.equal(names.includes('crd:setup'), platform === 'linux');
    assert.equal(names.includes('codex:setup'), platform !== 'android');
    assert.equal(names.includes('dsh:setup'), platform !== 'android');
    assert.equal(names.includes('dsh:uninstall'), platform !== 'android');
    assert.equal(names.includes('playwriter:setup'), platform !== 'android');
    assert.equal(names.includes('playwriter:uninstall'), platform !== 'android');
    assert.equal(names.includes('openchamber:setup'), platform !== 'android');
    assert.equal(names.includes('opencode:setup'), platform !== 'android');
    assert.equal(names.includes('openchamber:uninstall'), platform !== 'android');
    assert.equal(names.includes('openchamber:restart'), false);
  });
}

for (const [arch, termuxArch] of Object.entries({ arm64: 'aarch64', arm: 'arm', amd64: 'x86_64', '386': 'i686' })) {
  test('Termux GitHub CLI retains verified metadata for ' + arch, { skip: !available }, () => {
    const result = spawnSync(binary, ['execute-template', '--source', fileURLToPath(new URL('..', import.meta.url)), '--override-data', JSON.stringify({ chezmoi: { os: 'android', arch } })], {
      input: template, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const gh = catalog.tools.find(tool => tool.package === 'gh');
    assert.ok(result.stdout.includes(`gh_${gh.android.version ?? gh.version}_${termuxArch}.deb`));
    assert.ok(result.stdout.includes(`sha256:${gh.android.checksums[arch]}`));
  });
}

for (const [arch, termuxArch] of Object.entries({ arm64: 'aarch64', arm: 'arm', amd64: 'x86_64', '386': 'i686' })) {
  test('Termux Node and bundled npm retain verified metadata for ' + arch, { skip: !available }, () => {
    const result = spawnSync(binary, ['execute-template', '--source', fileURLToPath(new URL('..', import.meta.url)), '--override-data', JSON.stringify({ chezmoi: { os: 'android', arch } })], { input: template, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const node = catalog.tools.find(tool => tool.package === 'node');
    assert.ok(result.stdout.includes(`nodejs_${node.android.version ?? node.version}_${termuxArch}.deb`));
    assert.ok(result.stdout.includes(`sha256:${node.android.checksums[arch]}`));
    assert.ok(result.stdout.includes(node.android.npm.checksum));
    assert.ok(result.stdout.includes(`"${node.android.npm.version}"`));
  });
}

for (const arch of ['arm64', 'amd64', 'arm', '386']) {
  test('Termux Codex architecture availability: ' + arch, { skip: !available }, () => {
    const result = spawnSync(binary, ['execute-template', '--source', fileURLToPath(new URL('..', import.meta.url)), '--override-data', JSON.stringify({ chezmoi: { os: 'android', arch } })], { input: template, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const codex = catalog.tools.find(tool => tool.package === 'npm:@openai/codex');
    const checksum = codex.android.checksums[arch];
    assert.equal(result.stdout.includes('"http:codex" = '), Boolean(checksum));
    if (checksum) {
      const termuxArch = arch === 'arm64' ? 'aarch64' : 'x86_64';
      assert.ok(result.stdout.includes(`codex_${codex.android.version}_${termuxArch}.deb`));
      assert.ok(result.stdout.includes('sha256:' + checksum));
    }
  });
}
