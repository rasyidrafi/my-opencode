import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { syncProviders } from '../dot_config/opencode/providers.mjs';

test('provider sync repairs drift, preserves local settings, and does not rewrite unchanged config', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-sync-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, '.config');
  fs.mkdirSync(path.join(root, 'my-opencode'), { recursive: true });
  fs.mkdirSync(path.join(root, 'opencode'), { recursive: true });
  const source = path.join(root, 'my-opencode/opencode-providers.json');
  const target = path.join(root, 'opencode/opencode.json');
  fs.writeFileSync(source, JSON.stringify({ halotec: { models: { fast: { modelID: 'fast', limit: { context: 272000 } } } } }));
  fs.writeFileSync(target, JSON.stringify({ model: 'local/model', providers: { halotec: { models: { fast: { modelID: 'wrong', local: true }, custom: {} } }, local: {}, opendesign: { name: 'Local' } } }));
  const options = { env: { HOME: home }, log: () => {} };
  assert.equal(syncProviders(options), true);
  const result = JSON.parse(fs.readFileSync(target));
  assert.equal(result.model, 'local/model');
  assert.deepEqual(result.providers.halotec.models.fast, { modelID: 'fast', local: true, limit: { context: 272000 } });
  assert.deepEqual(result.providers.halotec.models.custom, {});
  assert.deepEqual(result.providers.local, {});
  assert.deepEqual(result.providers.opendesign, { name: 'Local' });
  const before = fs.statSync(target, { bigint: true });
  assert.equal(syncProviders(options), false);
  const after = fs.statSync(target, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
});

test('provider sync fails safely on malformed source or config', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-sync-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, '.config');
  fs.mkdirSync(path.join(dir, 'my-opencode'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'opencode'), { recursive: true });
  const source = path.join(dir, 'my-opencode/opencode-providers.json');
  const target = path.join(dir, 'opencode/opencode.json');
  fs.writeFileSync(source, '{');
  assert.throws(() => syncProviders({ env: { HOME: home } }), /Cannot read managed/);
  fs.writeFileSync(source, '{}');
  fs.writeFileSync(target, '{');
  assert.throws(() => syncProviders({ env: { HOME: home } }), /Cannot read OpenCode config/);
  assert.equal(fs.readFileSync(target, 'utf8'), '{');
});
