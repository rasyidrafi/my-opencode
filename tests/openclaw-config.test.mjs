import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('..', import.meta.url));
const { rawroute } = JSON.parse(readFileSync(path.join(source, '.chezmoidata/rawroute.json')));

test('OpenClaw syncs the RawRoute catalog into an existing provider', t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'openclaw-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const target = path.join(home, '.openclaw/openclaw.json');
  const apply = () => execFileSync('chezmoi', ['--source', source, '--destination', home, 'apply', target]);

  apply();
  assert.equal(existsSync(target), false);
  mkdirSync(path.dirname(target));
  const unrelated = '{"gateway":{"mode":"local"}}\n';
  writeFileSync(target, unrelated);
  apply();
  assert.equal(readFileSync(target, 'utf8'), unrelated);

  const provider = {
    api: 'openai-responses',
    baseUrl: 'https://example.invalid/v1',
    apiKey: '${RAWROUTE_API_KEY}',
    models: [
      { id: 'retired', name: 'Retired' },
      { id: 'gpt-core', name: 'Old name', contextWindow: 128000, compat: { supportsStore: false } },
    ],
  };
  const config = {
    gateway: { mode: 'local' },
    agents: { defaults: { model: { primary: 'rawroute/gpt-core' } } },
    models: { providers: { rawroute: provider } },
  };
  writeFileSync(target, JSON.stringify(config));
  apply();
  const first = readFileSync(target, 'utf8');
  const ids = ['gpt-core', ...Object.keys(rawroute.models).sort().filter(id => id !== 'gpt-core')];
  const models = ids.map(id => {
    const model = rawroute.models[id];
    return {
      id,
      name: model.name,
      input: model.input.filter(type => type !== 'pdf'),
      reasoning: model.reasoning,
      contextWindow: model.context,
      maxTokens: model.maxOutput,
      compat: {
        supportsTools: model.tools,
        supportsTemperature: model.temperature,
        supportsReasoningEffort: false,
        ...(id === 'gpt-core' ? { supportsStore: false } : {}),
      },
    };
  });
  assert.deepEqual(JSON.parse(first), {
    ...config,
    models: { providers: { rawroute: { ...provider, models } } },
  });
  apply();
  assert.equal(readFileSync(target, 'utf8'), first);
});
