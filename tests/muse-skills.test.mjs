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
const skillsDir = path.join(source, 'dot_agents', 'skills');
const museDir = path.join(source, 'workspace', 'custom-skills');
const skillNames = fs.readdirSync(skillsDir)
  .filter(name => fs.statSync(path.join(skillsDir, name)).isDirectory() && fs.existsSync(path.join(skillsDir, name, 'SKILL.md')))
  .sort();
const retiredNames = new Set(['classification', 'delegation', 'kenari-tts']);

test('every shared agent skill has a Muse symlink and vice versa', () => {
  assert.ok(skillNames.length > 0);
  for (const name of retiredNames) assert.ok(!skillNames.includes(name), `${name} must stay retired`);
  const links = fs.readdirSync(museDir).sort();
  assert.deepEqual(links, skillNames.map(name => `symlink_${name}.tmpl`));
});

test('Muse symlinks point at the global agent skill location', { skip: !available }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-skills-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const name of skillNames) {
    const result = spawnSync(resolvedBinary, [
      'execute-template', '--source', source,
      '--override-data', JSON.stringify({ chezmoi: { homeDir: home } }),
    ], {
      input: fs.readFileSync(path.join(museDir, `symlink_${name}.tmpl`)),
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), path.join(home, '.agents', 'skills', name));
  }
});

test('Muse skill symlinks are ignored when ~/workspace is absent', { skip: !available }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-skills-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const render = () => {
    const result = spawnSync(resolvedBinary, [
      'execute-template', '--source', source,
      '--override-data', JSON.stringify({ chezmoi: { homeDir: home } }),
    ], {
      input: fs.readFileSync(path.join(source, '.chezmoiignore')),
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  assert.match(render(), /^workspace$/m);
  assert.match(render(), /^workspace\/\*\*$/m);
  fs.mkdirSync(path.join(home, 'workspace'));
  assert.doesNotMatch(render(), /^workspace$/m);
  assert.doesNotMatch(render(), /^workspace\/\*\*$/m);
});
