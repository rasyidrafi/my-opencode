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

  const catalog = [
    ['openai', 'gpt-6.2-sol', 'gpt-6.2-sol'],
    ['openai', 'gpt-6.3-astra', 'gpt-6.3-astra'],
    // Use the same RawRoute model ID as the managed Muse Code catalog.
    ['meta', 'muse-ember-1.1', 'muse-ember-1-1'],
  ] as const;
  const models = catalog.map(([sourceProvider, sourceId, id]) => {
    const model = getBuiltinModel(sourceProvider, sourceId);
    if (!model) throw new Error(`Update Pi for ${sourceProvider}/${sourceId} support.`);
    // Inherit the built-in model's capabilities, but never its routing or headers.
    const { provider, baseUrl, headers, ...definition } = model;
    // RawRoute reads reasoning.effort directly, not in-conversation updates.
    return { ...definition, id, compat: { ...definition.compat, supportsMidConvoEffort: false } };
  });
  pi.registerProvider('rawroute', {
    name: 'RawRoute',
    baseUrl,
    apiKey: `$${prefix}_API_KEY`,
    models,
  });
}
