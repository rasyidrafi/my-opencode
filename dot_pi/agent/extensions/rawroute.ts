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
    ['openai', 'gpt-6.2-sol'],
    ['openai', 'gpt-6.3-astra'],
    ['openai', 'gpt-6.1-terra'],
    ['meta', 'muse-ember-1.1'],
    ['deepseek', 'deepseek-flash', 'deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash 1214'],
    ['deepseek', 'deepseek-flash', 'deepseek-v4.1-flash-1214-2', 'DeepSeek V4.1 Flash 1214 CH2'],
  ] as const;
  const models = catalog.map(([sourceProvider, sourceId, id = sourceId, name]) => {
    const model = getBuiltinModel(sourceProvider, sourceId);
    if (!model) throw new Error(`Update Pi for ${sourceProvider}/${sourceId} support.`);
    // Inherit the built-in model's capabilities, but never its routing or headers.
    const { provider, baseUrl, headers, ...definition } = model;
    const alias = { ...definition, id, name: name ?? definition.name };
    if (sourceProvider === 'deepseek') {
      // RawRoute serves DeepSeek over the Responses API, not its built-in Chat Completions API.
      const { supportsStrictMode, supportsMidConvoSystemMessages } = definition.compat ?? {};
      return {
        ...alias,
        api: 'openai-responses' as const,
        compat: { supportsStrictMode, supportsMidConvoSystemMessages, supportsMidConvoEffort: false },
      };
    }
    // RawRoute Responses reads reasoning.effort directly, not in-conversation updates.
    return alias.api === 'openai-responses'
      ? { ...alias, compat: { ...alias.compat, supportsMidConvoEffort: false } }
      : alias;
  });
  pi.registerProvider('rawroute', {
    name: 'RawRoute',
    baseUrl,
    apiKey: `$${prefix}_API_KEY`,
    models,
  });
}
