import { existsSync } from 'node:fs';
import type { ExtensionAPI, ExtensionContext, ExtensionFactory } from '@earendil-works/pi-coding-agent';

type Payload = Record<string, unknown>;

function toolName(entry: unknown): string | undefined {
  const name = (entry as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name : undefined;
}

// Names the provider request actually declared, read from the payload itself:
// the top-level tool list plus inline declaration items (`additional_tools` on
// OpenAI-compatible "changes" transports, `tool_search_output` on synthetic
// search transports). Conversation tool calls are not declarations and are ignored.
function visibleToolNames(payload: unknown): ReadonlySet<string> | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const body = payload as Payload;
  const names = new Set<string>();
  const collect = (tools: unknown) => {
    if (!Array.isArray(tools)) return;
    for (const tool of tools) {
      const name = toolName(tool);
      if (name) names.add(name);
    }
  };
  collect(body.tools);
  const items = Array.isArray(body.input) ? body.input : Array.isArray(body.messages) ? body.messages : [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Payload;
    if (record.type === 'additional_tools' || record.type === 'tool_search_output') collect(record.tools);
    if (Array.isArray(record.content)) {
      for (const block of record.content) {
        if (block && typeof block === 'object' && (block as Payload).type === 'tool_definition') {
          const name = toolName(block);
          if (name) names.add(name);
        }
      }
    }
  }
  return names.size > 0 ? names : undefined;
}

// Drop transcript tool declarations the last request did not carry. This mirrors
// Pi's hidden-declarations projection for the agent loop, which the compaction
// rebuild (a direct modelRegistry call) does not pass through.
function filterDeclarations(context: unknown, visible: ReadonlySet<string>): unknown {
  if (!context || typeof context !== 'object') return context;
  const messages = (context as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return context;
  let changed = false;
  const filtered = messages.map(message => {
    if (!message || typeof message !== 'object') return message;
    const record = message as Record<string, unknown>;
    if (record.role !== 'system' || (!Array.isArray(record.toolsAdded) && !Array.isArray(record.toolsRemoved))) return message;
    const keep = (entries: unknown) => Array.isArray(entries)
      ? entries.filter(entry => visible.has(toolName(entry) ?? ''))
      : entries;
    const added = keep(record.toolsAdded);
    const removed = keep(record.toolsRemoved);
    if (added === record.toolsAdded && removed === record.toolsRemoved) return message;
    changed = true;
    const next: Record<string, unknown> = { ...record };
    if (Array.isArray(added)) { if (added.length > 0) next.toolsAdded = added; else delete next.toolsAdded; }
    if (Array.isArray(removed)) { if (removed.length > 0) next.toolsRemoved = removed; else delete next.toolsRemoved; }
    return next;
  });
  return changed ? { ...context, messages: filtered } : context;
}

export default async function (pi: ExtensionAPI) {
  // Pi still installs the pinned package; settings disable its unwrapped entry point.
  const entry = '../npm/node_modules/pi-cached-compaction/index.ts';
  if (!existsSync(new URL(entry, import.meta.url))) return;
  const { default: cachedCompaction }: { default: ExtensionFactory } = await import(entry);

  // Some extensions hide tool declarations from provider requests (T3 Code's
  // model-only MCP aliases). The agent loop projects those out, but the cached
  // compaction rebuild goes through modelRegistry directly, so hidden
  // declarations reappear and its prefix check rejects the request. Remember
  // what the last real request declared and replay only that when compacting.
  let visibleTools: ReadonlySet<string> | undefined;
  let compactionDepth = 0;
  pi.on('before_provider_request', event => {
    visibleTools = visibleToolNames(event.payload);
  });
  const forgetVisibleTools = () => { visibleTools = undefined; };
  pi.on('model_select', forgetVisibleTools);
  pi.on('session_tree', forgetVisibleTools);
  pi.on('session_compact', forgetVisibleTools);

  const proxiedRegistry = (registry: ExtensionContext['modelRegistry']) => new Proxy(registry, {
    get(target, property) {
      if (property !== 'streamSimple') return Reflect.get(target, property);
      const streamSimple = target.streamSimple;
      return (...args: Parameters<typeof streamSimple>) => {
        if (compactionDepth > 0 && visibleTools) args[1] = filterDeclarations(args[1], visibleTools) as typeof args[1];
        return Reflect.apply(streamSimple, target, args);
      };
    },
  });

  const on: ExtensionAPI['on'] = <E, C>(name: string, handler: (event: E, ctx: C) => unknown) =>
    Reflect.apply(pi.on, pi, [name, async (event: E, ctx: C & ExtensionContext) => {
      if (name === 'project_trust') return handler(event, ctx);
      // Wrap only this extension's context; the shared Pi UI and other statuses are untouched.
      const ui = new Proxy(ctx.ui, {
        get(target, property) {
          if (property !== 'setStatus') return Reflect.get(target, property);
          return (key: string, text: string | undefined) => {
            if (key !== 'cached-compaction') target.setStatus(key, text);
          };
        },
      });
      const proxied = new Proxy(ctx, {
        get(target, property) {
          if (property === 'ui') return ui;
          if (property === 'modelRegistry' && name === 'session_before_compact') return proxiedRegistry(target.modelRegistry);
          return Reflect.get(target, property);
        },
      });
      if (name !== 'session_before_compact') return handler(event, proxied);
      compactionDepth++;
      try {
        return await handler(event, proxied);
      } finally {
        compactionDepth--;
      }
    }]);
  return cachedCompaction({ ...pi, on });
}
