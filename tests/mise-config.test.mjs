import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const binary = process.env.CHEZMOI_TEST_BINARY || 'chezmoi';
const available = spawnSync(binary, ['--version']).status === 0;
const source = fileURLToPath(new URL('..', import.meta.url));
const template = fs.readFileSync(new URL('../dot_config/mise/config.toml.tmpl', import.meta.url), 'utf8');
const catalog = JSON.parse(fs.readFileSync(new URL('../.chezmoidata/mise.json', import.meta.url))).mise;
function render(platform, extraEnv = {}, arch = 'amd64') {
  const result = spawnSync(binary, ['execute-template', '--source', source, '--override-data', JSON.stringify({ chezmoi: { os: platform, arch } })], {
    env: { ...process.env, TERMUX_VERSION: '', PREFIX: '', ...extraEnv }, input: template, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
test('Linux catalog renders all configured tools and tasks, excluding Codex from tools', { skip: !available }, () => {
  const result = render('linux');
  const names = [...result.matchAll(/\[tasks\."([^"]+)"\]/g)].map(match => match[1]);
  assert.deepEqual(names, catalog.tasks.map(task => task.name));
  assert.ok(catalog.tools.every(tool => JSON.stringify(tool.platforms) === '["linux"]' && result.includes(`"${tool.package}"`)));
  assert.ok(catalog.tasks.every(task => JSON.stringify(task.platforms) === '["linux"]'));
  assert.ok(!catalog.tools.some(tool => tool.package.includes('codex')));
  assert.equal(catalog.tasks.find(task => task.name === 'codex:setup').script, 'codex/setup.mjs');
  assert.equal(catalog.tasks.find(task => task.name === 'pi:setup').script, 'pi/setup.mjs');
  assert.deepEqual(names.filter(name => name.startsWith('openchamber:')), ['openchamber:uninstall']);
  assert.ok(result.includes(`run = 'bash "{{ env.HOME }}/.config/services/app-uninstall.sh" openchamber'`));
  assert.ok(result.includes(`run = 'node "{{ env.HOME }}/.config/services/opencode-setup.mjs"'`));
  assert.ok(result.includes(`run = 'node "{{ env.HOME }}/.config/services/opencode-uninstall.mjs"'`));
  for (const action of ['status', 'setup', 'rollback']) {
    const task = catalog.tasks.find((entry) => entry.name === `memory:${action}`);
    assert.equal(task.script, 'memory/setup.mjs');
    assert.equal(task.args, ` ${action}`);
    assert.ok(result.includes(`run = 'node "{{ env.HOME }}/.config/memory/setup.mjs" ${action}'\nraw = true`));
  }
  for (const app of ['codex', 'muse', 'pi']) {
    assert.equal(catalog.tasks.find(task => task.name === `${app}:uninstall`).script, `${app}/uninstall.mjs`);
  }
});
for (const [platform, env] of [['windows', {}], ['android', {}], ['linux', { TERMUX_VERSION: '1' }], ['linux', { PREFIX: '/data/data/com.termux/files/usr' }]]) {
  test(`Mise exposes no tools or tasks on unsupported ${platform} ${JSON.stringify(env)}`, { skip: !available }, () => {
    const result = render(platform, env);
    assert.doesNotMatch(result, /^\[tasks\./m);
    assert.doesNotMatch(result, /^"[^\n]+"\s*=/m);
  });
}
