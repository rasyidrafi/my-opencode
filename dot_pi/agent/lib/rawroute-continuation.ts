import { createHash } from 'node:crypto';
import type { Api, Model, SimpleStreamOptions, TranscriptContext, AssistantMessageEventStream } from '@earendil-works/pi-ai/compat';

type Stream = (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => AssistantMessageEventStream;
type Item = Record<string, unknown>;
type Body = Item & { input: Item[] };
type Baseline = { scope: string; id: string; length: number; input: string; output: string; outputLength: number };

function digest(value: unknown, replacer?: (key: string, value: unknown) => unknown) {
  return createHash('sha256').update(JSON.stringify(value, replacer)).digest('hex');
}

// Compare the replayable fields: Pi drops server metadata and reserializes tool arguments.
// Unknown items or an edited assistant response require a full request, never a guessed offset.
function replayDigest(items: Item[]) {
  const replay = [];
  for (const item of items) {
    if (item?.type === 'message' && item.role === 'assistant' && Array.isArray(item.content)) {
      if (!item.content.every(part => part?.type === 'output_text' && typeof part.text === 'string')) return;
      replay.push(['message', item.phase, item.content.map(part => part.text).join('')]);
    } else if (item?.type === 'function_call' && typeof item.arguments === 'string') {
      try {
        replay.push([item.type, item.call_id, item.name, item.namespace, JSON.parse(item.arguments)]);
      } catch { return; }
    } else if (item?.type === 'custom_tool_call') {
      replay.push([item.type, item.call_id, item.name, item.namespace, item.input]);
    } else if (item?.type === 'reasoning') {
      replay.push(item);
    } else return;
  }
  // Different serializers can reorder object keys between output_item.done and
  // response.completed (including nested reasoning items). Array order matters.
  return digest(replay, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, Reflect.get(value, key)]));
  });
}

function delta(body: Body, last: Baseline) {
  const end = last.length + last.outputLength;
  if (body.input.length <= end || digest(body.input.slice(0, last.length)) !== last.input ||
      replayDigest(body.input.slice(last.length, end)) !== last.output) return;
  return { ...body, previous_response_id: last.id, input: body.input.slice(end) };
}

// A provider instance retains only one immutable prefix fingerprint, not a copy of the transcript.
export function continuationStream(native: Stream, baseUrl: string): Stream {
  let last: Baseline | undefined;
  let generation = 0;
  return (model, context, options = {}) => {
    const turn = ++generation;
    const previous = last;
    last = undefined;
    if (process.env.RAWROUTE_STATEFUL === '0' || model.baseUrl !== baseUrl ||
        !options.sessionId || options.cacheRetention === 'none') return native(model, context, options);

    let full: Body | undefined;
    let scope: string;
    let sentDelta = false;
    let completed: Item | undefined;
    const send = options.fetch ?? globalThis.fetch;
    const stream = native(model, context, {
      ...options,
      // Never let a configured provider retry replay a stale delta after recovery.
      ...(previous ? { maxRetries: 0 } : {}),
      async onPayload(payload, target) {
        const replacement = await options.onPayload?.(payload, target);
        const body = (replacement === undefined ? payload : replacement) as Body;
        if (!Array.isArray(body?.input) || body.previous_response_id || body.conversation) return body;
        // Pi supplies {} for normal turns but omits empty headers on extension calls.
        scope = digest([options.sessionId, model.id, options.apiKey, model.headers, options.headers ?? {},
          body.model, body.tools, body.instructions]);
        full = { ...body, store: true };
        const next = previous?.scope === scope && delta(full, previous);
        sentDelta = !!next;
        return next || full;
      },
      async onProviderStreamEvent(data, target) {
        const event = data as Item;
        if (event?.type === 'response.completed') completed = event.response as Item;
        await options.onProviderStreamEvent?.(data, target);
      },
      // Pi's per-request transport option, not a global fetch patch. Only a definitive
      // pre-dispatch cache miss may be retried, never a stream/network failure.
      async fetch(url, init) {
        const response = await send(url, init);
        if (!sentDelta || !full || response.status !== 404 || options.signal?.aborted) return response;
        const failure = await response.clone().json().catch(() => null);
        if (failure?.error?.type !== 'invalid_request_error' ||
            failure.error.code !== 'previous_response_not_found' ||
            failure.error.param !== 'previous_response_id') return response;
        sentDelta = false;
        await options.onResponse?.({ status: 404, headers: Object.fromEntries(response.headers) }, model);
        options.signal?.throwIfAborted();
        const headers = new Headers(init?.headers);
        headers.delete('content-length');
        return send(url, { ...init, headers, body: JSON.stringify(full) });
      },
    });
    // Only the final Responses object confirms storage. The gateway can still
    // serve an oversized request successfully without retaining its history.
    void stream.result().then(message => {
      if (turn !== generation || !full || options.signal?.aborted ||
          (message.stopReason !== 'stop' && message.stopReason !== 'toolUse') ||
          !message.responseId || completed?.id !== message.responseId || completed.status !== 'completed' ||
          completed.store !== true || !Array.isArray(completed.output) || !completed.output.length) return;
      const output = replayDigest(completed.output);
      if (output) last = { scope, id: message.responseId, length: full.input.length,
        input: digest(full.input), output, outputLength: completed.output.length };
    });
    return stream;
  };
}
