import assert from 'node:assert/strict';
import { test } from 'node:test';
import plugin from '../dot_config/opencode/plugins/my-opencode/index.js';

test('my-opencode removes worktree removal without adding tools', async () => {
  const removed = [];
  const added = [];
  const hookKinds = [];
  await plugin.setup({
    agent: { transform: async () => assert.fail('must not transform agents') },
    tool: { transform: async transform => transform({
      add: tool => added.push(tool),
      remove: name => removed.push(name),
    }) },
    model: { transform: async () => assert.fail('must not restrict the model catalog') },
    provider: { transform: async () => assert.fail('must not transform providers') },
    aisdk: { hook: async () => assert.fail('must not register AI SDK hooks') },
    session: { hook: async kind => hookKinds.push(kind) },
  });
  assert.equal(plugin.id, 'local.my-opencode');
  assert.deepEqual(removed, ['opencode_worktree_remove']);
  assert.deepEqual(added, []);
  assert.deepEqual(hookKinds.sort(), ['compaction', 'context', 'generate', 'title']);
});

async function captureHooks() {
  const hooks = new Map();
  await plugin.setup({
    tool: { transform: async transform => transform({ remove: () => {} }) },
    session: { hook: async (kind, callback) => hooks.set(kind, callback) },
  });
  return hooks;
}

const HEAVY_PARAGRAPH = 'Before starting a build, simulator, test suite or stand here, run '
  + '\'/node/bin/heavy.cjs\' wait "short label" through your shell with a short foreground timeout. '
  + 'The helper\'s status command shows running and waiting labels in order.';

test('my-opencode strips the heavy paragraph and keeps the rest of the guidance', async () => {
  const hooks = await captureHooks();
  const event = {
    system: [{
      type: 'text',
      text: `<context key="openchamber.guidance">\n${HEAVY_PARAGRAPH}\n\nLink to this session with session.link.\n</context>`,
      metadata: { experimental: { instructions: [
        { key: 'openchamber.guidance', text: HEAVY_PARAGRAPH },
        { key: 'core/environment', text: 'Linux' },
      ] } },
    }],
  };
  hooks.get('context')(event);
  assert.match(event.system[0].text, /Link to this session/);
  assert.doesNotMatch(event.system[0].text, /Before starting a build/);
  assert.doesNotMatch(event.system[0].text, /heavy\.cjs/);
});

test('my-opencode heavy stripping is idempotent and a no-op once the guidance is gone', async () => {
  const hooks = await captureHooks();
  const clean = 'Link to this session with session.link.';
  const event = { system: [{ type: 'text', text: clean }] };
  hooks.get('context')(event);
  hooks.get('context')(event);
  assert.equal(event.system[0].text, clean);

  const stripped = { system: [{ type: 'text', text: `${HEAVY_PARAGRAPH}\n\n${clean}` }] };
  hooks.get('context')(stripped);
  const once = stripped.system[0].text;
  hooks.get('context')(stripped);
  assert.equal(stripped.system[0].text, once);
  assert.equal(once, clean);
});

test('my-opencode drops a reworded heavy paragraph by marker, keeping other paragraphs', async () => {
  const hooks = await captureHooks();
  const event = {
    system: [{ type: 'text', text: 'Run openchamber-heavy wait "build" before tests.\n\nKeep answers brief.' }],
  };
  hooks.get('generate')(event);
  assert.equal(event.system[0].text, 'Keep answers brief.');
});

test('my-opencode heavy stripping tolerates missing or malformed system parts', async () => {
  const hooks = await captureHooks();
  const strip = hooks.get('context');
  assert.doesNotThrow(() => strip(undefined));
  assert.doesNotThrow(() => strip({}));
  assert.doesNotThrow(() => strip({ system: 'not-an-array' }));
  assert.doesNotThrow(() => strip({ system: [null, undefined, {}, { type: 'text' }, { type: 'text', text: 42 }] }));
});

test('my-opencode setup still applies the tool transform without a session hook API', async () => {
  const removed = [];
  await assert.doesNotReject(plugin.setup({
    tool: { transform: async transform => transform({ remove: name => removed.push(name) }) },
  }));
  assert.deepEqual(removed, ['opencode_worktree_remove']);
});
