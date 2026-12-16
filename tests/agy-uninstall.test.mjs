import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { uninstall } from '../dot_config/agy/uninstall.mjs';

test('removes the CLI, shared configuration and backend data, without deleting unrelated files', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-uninstall-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const file of ['.local/bin/agy', '.gemini/antigravity-cli/conversations/one', '.gemini/config/config.json', '.gemini/antigravity/brain/data', '.gemini/jetski/brain/data', '.gemini/settings.json', '.local/bin/other']) {
    const target = path.join(home, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'data');
  }
  const options = { platform: 'linux', env: { HOME: home }, log: () => {} };
  uninstall(options);
  uninstall(options);
  assert.equal(fs.existsSync(path.join(home, '.local/bin/agy')), false);
  assert.equal(fs.existsSync(path.join(home, '.gemini/antigravity-cli')), false);
  for (const name of ['config', 'antigravity', 'jetski']) assert.equal(fs.existsSync(path.join(home, '.gemini', name)), false);
  assert.equal(fs.existsSync(path.join(home, '.gemini/settings.json')), true);
  assert.equal(fs.existsSync(path.join(home, '.local/bin/other')), true);
  assert.throws(() => uninstall({ ...options, platform: 'android' }), /not supported/);
});
