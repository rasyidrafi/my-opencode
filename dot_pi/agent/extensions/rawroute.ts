import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function (pi: ExtensionAPI) {
  // Follow provider:local/default without persisting either credential in Pi.
  const local = existsSync(join(homedir(), '.config/rawroute/local-enabled'));
  const prefix = local ? 'RAWROUTE_LOCAL' : 'RAWROUTE';
  const baseUrl = process.env[`${prefix}_BASE_URL`]?.trim();
  if (!baseUrl || !process.env[`${prefix}_API_KEY`]?.trim()) return;

  const model = getBuiltinModel('openai', 'gpt-6-luna');
  if (!model) throw new Error('Update Pi for GPT-6 Luna support.');
  const { id, name, reasoning, input, cost, contextWindow, maxTokens, thinkingLevelMap } = model;
  pi.registerProvider('rawroute', {
    name: 'RawRoute',
    baseUrl,
    apiKey: `$${prefix}_API_KEY`,
    api: 'openai-responses',
    models: [{ id, name, reasoning, input, cost, contextWindow, maxTokens, thinkingLevelMap }],
  });
}
