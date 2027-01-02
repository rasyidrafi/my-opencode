import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

test('Playwriter installation is retired while relay shutdown remains available', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../.chezmoidata/mise.json', import.meta.url), 'utf8'));
  const tasks = data.mise.tasks;
  assert.equal(tasks.some(task => task.name === 'playwriter:setup'), false);
  assert.ok(tasks.some(task => task.name === 'playwriter:uninstall'));
  assert.ok(fs.readFileSync(new URL('../.chezmoiremove', import.meta.url), 'utf8').split('\n').includes('.config/services/playwriter-setup.mjs'));
  assert.equal(fs.existsSync(new URL('../dot_config/services/playwriter-setup.mjs', import.meta.url)), false);
  assert.equal(fs.existsSync(new URL('../dot_config/services/playwriter-uninstall.mjs', import.meta.url)), true);
});
