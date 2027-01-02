import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

test('Selkies setup is retired while uninstall remains available', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../.chezmoidata/mise.json', import.meta.url), 'utf8'));
  assert.equal(data.mise.tasks.some(task => task.name === 'selkies:setup'), false);
  assert.ok(data.mise.tasks.some(task => task.name === 'selkies:uninstall'));
  const removed = fs.readFileSync(new URL('../.chezmoiremove', import.meta.url), 'utf8').split('\n');
  for (const file of ['setup.sh', 'prepare-web.py', 'selkies-desktop.service', 'SHA256SUMS']) {
    assert.ok(removed.includes(`.config/selkies/${file}`));
    assert.equal(fs.existsSync(new URL(`../dot_config/selkies/${file}`, import.meta.url)), false);
  }
  assert.ok(fs.existsSync(new URL('../dot_config/selkies/uninstall.sh', import.meta.url)));
});
