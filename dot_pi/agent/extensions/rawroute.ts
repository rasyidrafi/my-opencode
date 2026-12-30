import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openAIResponsesApi } from '@earendil-works/pi-ai/compat';
import { continuationStream } from '../lib/rawroute-continuation.ts';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function (pi: ExtensionAPI) {
  // Follow provider:local/default without persisting either credential in Pi.
  const local = existsSync(join(homedir(), '.config/rawroute/local-enabled'));
  const prefix = local ? 'RAWROUTE_LOCAL' : 'RAWROUTE';
  const baseUrl = process.env[`${prefix}_BASE_URL`]?.trim();
  if (!baseUrl || !process.env[`${prefix}_API_KEY`]?.trim()) return;

  const common = {
    api: 'openai-responses' as const,
    // Pi must not choose an effort (even "none"); the router controls reasoning.
    reasoning: false,
    input: ['text', 'image'] as ('text' | 'image')[],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const resize = { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 };
  const compat = {
    supportsStrictMode: true,
    supportsMidConvoSystemMessages: true,
    supportsMidConvoEffort: false,
  };
  const gptModels = ['Core', 'Peak', 'Ultra', 'Void'].map(tier => ({
    ...common,
    id: `gpt-${tier.toLowerCase()}`,
    name: `GPT ${tier}`,
    contextWindow: 272000,
    maxTokens: 128000,
    compat: {
      ...compat,
      supportsOpenAIGrammarTools: true,
      supportsAdditionalTools: true,
      supportsToolSearch: true,
      supportsExplicitPromptCacheMode: true,
    },
    inputLimits: { maxRequestBytes: 536870912, images: { maxPerRequest: 1500, resize } },
  }));
  // Match the former DeepSeek Responses profile, without GPT-specific tool flags.
  const baseModel = (id: string, name: string) => ({
    ...common,
    id,
    name,
    contextWindow: 1000000,
    maxTokens: 256000,
    compat,
    inputLimits: { images: { resize } },
  });
  const baseFlash = baseModel('base-flash', 'Base Flash');
  const baseAlpha = baseModel('base-alpha', 'Base Alpha');
  pi.registerProvider('rawroute', {
    name: 'RawRoute',
    api: 'openai-responses',
    streamSimple: continuationStream(openAIResponsesApi().streamSimple, baseUrl),
    baseUrl,
    apiKey: `$${prefix}_API_KEY`,
    models: [...gptModels, baseFlash, baseAlpha],
  });
}
