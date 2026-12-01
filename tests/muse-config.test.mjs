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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-config-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const target = path.join(home, '.config/muse/settings.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'), XDG_CACHE_HOME: path.join(home, '.cache') };
  const apply = () => spawnSync(chezmoi, ['--source', repository, '--destination', home,
    '--config', path.join(home, 'chezmoi.toml'), '--persistent-state', path.join(home, 'state.boltdb'),
    '--no-tty', 'apply', '--force', target], { env, encoding: 'utf8' });
  const put = raw => { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, raw); };
  return { target, apply, put, read: () => fs.readFileSync(target, 'utf8') };
}

test('creates Muse settings and reapplies without changes', t => {
  const f = fixture(t);
  let result = f.apply();
  assert.equal(result.status, 0, result.stderr);
  const first = f.read();
  assert.deepEqual(JSON.parse(first), { schema_version: 1, agents: { execution_capacity: 1 } });
  result = f.apply();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.read(), first);
});

test('only overrides agent capacity and preserves all other settings', t => {
  const f = fixture(t);
  const original = { schema_version: 1, model: 'example', agents: { execution_capacity: 8, other: { enabled: false } }, mcp_servers: { local: { args: ['a', 'b'] } } };
  f.put(JSON.stringify(original));
  let result = f.apply();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(f.read()), { ...original, agents: { ...original.agents, execution_capacity: 1 } });
  const customized = '{ "schema_version": 1, "agents": { "execution_capacity": 1, "other": false }, "model": "local" }';
  f.put(customized);
  result = f.apply();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.read(), customized);
});

test('repairs missing schema version while preserving existing fields and versions', t => {
  const f = fixture(t);
  f.put('{"agents":{"execution_capacity":1},"tui":{"theme":"default"}}');
  let result = f.apply();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(f.read()), { schema_version: 1, agents: { execution_capacity: 1 }, tui: { theme: 'default' } });
  f.put('{"schema_version":2,"agents":{"execution_capacity":4}}');
  result = f.apply();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(f.read()), { schema_version: 2, agents: { execution_capacity: 1 } });
});

test('rejects invalid settings without overwriting them', t => {
  const f = fixture(t);
  for (const raw of ['{"agents":null}', '{"agents":"keep"}', '[1,2]', '{bad']) {
    f.put(raw);
    const result = f.apply();
    assert.notEqual(result.status, 0);
    assert.equal(f.read(), raw);
  }
});
