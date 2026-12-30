import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { continuationStream } from '../dot_pi/agent/lib/rawroute-continuation.ts';

const extension = fileURLToPath(new URL('../dot_pi/agent/extensions/rawroute.ts', import.meta.url));
const quietExtension = fileURLToPath(new URL('../dot_pi/agent/extensions/quiet-cached-compaction.ts', import.meta.url));
// Mirrors T3 Code's MCP bridge shape: a public tool plus a model-only alias whose
// declaration prepareLoadout hides from provider requests. Registering the alias
// active still records it in the transcript; the agent loop projects it out.
const hiddenAliasExtension = `
import { Type } from '@earendil-works/pi-ai';
export default function (pi) {
  const params = Type.Object({});
  const base = { label: 'echo', parameters: params, async execute() { return { content: [{ type: 'text', text: 'ok' }], details: {} }; } };
  pi.registerTool({ ...base, name: 'fake_public', description: 'Public fake tool.', exposure: 'direct',
    prepareLoadout: () => ({ hiddenDeclarations: ['fake_alias'] }) });
  pi.registerTool({ ...base, name: 'fake_alias', description: 'Same as fake_public.', exposure: 'model-only' });
}
`;
const responseId = n => `resp_rr_${String(n).padStart(32, '0')}`;
const callId = 'call_read_fixture';
const prompts = ['Read fixture.txt', 'Repeat your answer', 'Confirm receipt'];

function respond(res, n, model, store, cachedTokens) {
  const response = { id: responseId(n), object: 'response', model, status: 'in_progress', output: [] };
  const item = n === 1
    ? { type: 'function_call', id: 'fc_fixture', name: 'read', call_id: callId, arguments: '' }
    : { type: 'message', id: `msg_${n}`, role: 'assistant', content: [] };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  let sequence_number = 0;
  function emit(type, fields) {
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence_number++, ...fields })}\n\n`);
  }
  emit('response.created', { response });
  emit('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress' } });
  const index = { output_index: 0, item_id: item.id };
  if (item.type === 'function_call') {
    item.arguments = JSON.stringify({ path: 'fixture.txt', offset: 1, limit: 1 });
    emit('response.function_call_arguments.delta', { ...index, delta: item.arguments });
    emit('response.function_call_arguments.done', { ...index, arguments: item.arguments });
  } else {
    const part = { type: 'output_text', text: '', annotations: [] };
    emit('response.content_part.added', { ...index, content_index: 0, part });
    part.text = `answer-${n}`;
    emit('response.output_text.delta', { ...index, content_index: 0, delta: part.text });
    emit('response.output_text.done', { ...index, content_index: 0, text: part.text });
    emit('response.content_part.done', { ...index, content_index: 0, part });
    item.content.push(part);
  }
  item.status = 'completed';
  emit('response.output_item.done', { output_index: 0, item });
  const usage = { input_tokens: 100, output_tokens: 10, total_tokens: 110 };
  if (cachedTokens) usage.input_tokens_details = { cached_tokens: cachedTokens };
  emit('response.completed', { response: { ...response, status: 'completed', store, output: [item], usage } });
  res.end();
}

async function runPi(t, { stateful, model, commands, compactionPackage, settings, expireAt, cachedTokens, extraExtensions = [], toolList = 'read' }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-continuation-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, PATH: process.env.PATH, PI_OFFLINE: '1' };
  if (spawnSync('pi', ['--version'], { cwd: home, env }).error?.code === 'ENOENT') {
    t.skip('Pi CLI not installed');
    return;
  }
  fs.writeFileSync(path.join(home, 'fixture.txt'), 'unique-fixture-value\n');
  if (settings) {
    fs.mkdirSync(path.join(home, '.pi/agent'), { recursive: true });
    fs.writeFileSync(path.join(home, '.pi/agent/settings.json'), JSON.stringify(settings));
  }
  const agent = path.join(home, '.pi/agent');
  if (compactionPackage) {
    fs.cpSync(compactionPackage, path.join(agent, 'npm/node_modules/pi-cached-compaction'), { recursive: true });
    fs.mkdirSync(path.join(agent, 'extensions'), { recursive: true });
    fs.copyFileSync(quietExtension, path.join(agent, 'extensions/quiet-cached-compaction.ts'));
  }
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const n = requests.push(JSON.parse(body));
    if (n === expireAt) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: {
        type: 'invalid_request_error', code: 'previous_response_not_found', param: 'previous_response_id',
        message: 'Previous response not found. Resend the full input.',
      } }));
      return;
    }
    respond(res, n, model, requests.at(-1).store, cachedTokens);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  env.RAWROUTE_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  env.RAWROUTE_API_KEY = 'offline-test';
  if (!stateful) env.RAWROUTE_STATEFUL = '0';
  const pi = spawn('pi', [
    '--mode', 'rpc', '--no-session', '--no-approve', '--no-context-files', '--no-mcp', '--no-skills',
    '--no-prompt-templates', '--no-themes', ...(compactionPackage ? [] : ['--no-extensions']), '-e', extension,
    ...extraExtensions.flatMap(file => ['-e', file]),
    '--model', `rawroute/${model}`, '--tools', toolList,
  ], { cwd: home, env, timeout: 20000, killSignal: 'SIGKILL' });
  const closed = once(pi, 'close');
  t.after(async () => {
    pi.kill('SIGKILL');
    await closed;
  });
  let stderr = '';
  pi.stderr.on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: pi.stdout });
  let index = 0;
  const next = () => pi.stdin.write(`${JSON.stringify(commands[index++])}\n`);
  next();
  for await (const line of lines) {
    const event = JSON.parse(line);
    if (event.type === 'response') assert.ok(event.success, event.error);
    if (event.type === 'message_end') assert.notEqual(event.message.stopReason, 'error', event.message.errorMessage);
    if (compactionPackage) {
      assert.ok(event.type !== 'extension_ui_request' || event.method !== 'setStatus' || event.statusKey !== 'cached-compaction', line);
      if (event.type === 'response' && event.command === 'get_commands') {
        const loaded = event.data.commands.filter(command => /^cached-compaction(?::\d+)?$/.test(command.name));
        assert.deepEqual(loaded.map(command => command.name), ['cached-compaction']);
        assert.equal(loaded[0].sourceInfo.path, path.join(agent, 'extensions/quiet-cached-compaction.ts'));
      }
    }
    if (event.type === 'agent_settled' || (event.type === 'response' && ['compact', 'get_commands'].includes(event.command))) {
      if (index === commands.length) pi.stdin.end();
      else next();
    }
  }
  assert.equal((await closed)[0], 0, stderr);
  return requests;
}

async function conversation(t, stateful, model = 'base-flash') {
  const commands = prompts.slice(0, stateful ? 3 : 2).map(message => ({ type: 'prompt', message }));
  const requests = await runPi(t, { stateful, model, commands, expireAt: stateful ? 3 : undefined });
  if (!requests) return;
  assert.equal(requests.length, stateful ? 5 : 3);
  for (const request of requests) {
    assert.equal(request.model, model);
    assert.equal(request.store, stateful);
  }
  const [first, tool, next, retry, resumed] = requests;
  assert.equal(first.previous_response_id, undefined);
  assert.match(JSON.stringify(first.input), /Read fixture.txt/);
  const output = tool.input.at(-1);
  assert.equal(output.type, 'function_call_output');
  assert.equal(output.call_id, callId);
  assert.match(JSON.stringify(output.output), /unique-fixture-value/);
  const full = stateful ? retry : next;
  assert.equal(full.previous_response_id, undefined);
  assert.deepEqual(full.input.slice(0, first.input.length), first.input);
  const history = full.input.slice(first.input.length);
  assert.deepEqual(history.map(item => item.role ?? item.type), ['function_call', 'function_call_output', 'assistant', 'user']);
  assert.equal(history[0].call_id, callId);
  assert.deepEqual(history[1], output);
  assert.match(JSON.stringify(history[2]), /answer-2/);
  assert.match(JSON.stringify(history[3]), /Repeat your answer/);
  if (stateful) {
    assert.equal(tool.previous_response_id, responseId(1));
    assert.deepEqual(tool.input, [output]);
    assert.equal(next.previous_response_id, responseId(2));
    assert.deepEqual(next.input, [history[3]]);
    assert.equal(resumed.previous_response_id, responseId(4));
    assert.equal(resumed.input.length, 1);
    assert.match(JSON.stringify(resumed.input), /Confirm receipt/);
  } else {
    assert.equal(tool.previous_response_id, undefined);
    assert.deepEqual(tool.input, full.input.slice(0, -2));
  }
}

test('Pi RawRoute chains read and user deltas, replays expired history once and resumes', t => conversation(t, true));
test('Pi RAWROUTE_STATEFUL=0 sends complete history without storage or continuation', t => conversation(t, false));
test('Pi RawRoute keeps GPT inline tools in the prefix across continuations', t => conversation(t, true, 'gpt-core'));

const compactionPackage = path.resolve(process.env.PI_TEST_CACHED_COMPACTION || path.join(os.homedir(), '.pi/agent/npm/node_modules/pi-cached-compaction'));
async function checkCompaction(t, cachedTokens) {
  if (!fs.existsSync(compactionPackage)) return t.skip('Set PI_TEST_CACHED_COMPACTION to the installed package directory.');
  const model = 'gpt-void';
  const requests = await runPi(t, {
    stateful: true, model, compactionPackage, cachedTokens,
    settings: {
      packages: [{ source: 'npm:pi-cached-compaction@0.2.0', extensions: [] }],
      compaction: { keepRecentTokens: 25 }, cachedCompaction: { compactBeforeExpiry: false, cacheRetention: 'short' },
    },
    commands: [
      { type: 'get_commands' },
      { type: 'prompt', message: prompts[0] },
      { type: 'prompt', message: `Keep this recent turn ${'x'.repeat(160)}` },
      { type: 'compact', customInstructions: 'Remember the first task' },
      { type: 'prompt', message: 'Continue after compaction' },
    ],
  });
  if (!requests) return;
  assert.equal(requests.length, 5);
  const [, , latest, summary, continued] = requests;
  assert.equal(summary.model, model);
  if (cachedTokens) {
    assert.equal(summary.previous_response_id, responseId(3));
    assert.equal(summary.prompt_cache_key, latest.prompt_cache_key);
    assert.equal(summary.input.length, 1);
  } else {
    assert.equal(summary.previous_response_id, undefined);
    assert.equal(summary.store, false);
    assert.match(JSON.stringify(summary.input), /unique-fixture-value/);
  }
  assert.match(JSON.stringify(summary.input), /Remember the first task/);
  assert.equal(continued.previous_response_id, undefined);
  const input = JSON.stringify(continued.input);
  assert.match(input, /answer-4/);
  assert.match(input, /Keep this recent turn/);
  assert.match(input, /Continue after compaction/);
  assert.doesNotMatch(input, /unique-fixture-value|Remember the first task/);
}

test('Pi compacts with the last RawRoute response, then starts a new prefix with the summary and recent turn', t => checkCompaction(t, 80));
test('Pi uses native compaction when the last turn reported no prompt cache', t => checkCompaction(t, 0));

// The cached-compaction rebuild goes through modelRegistry directly, bypassing the
// agent loop's hidden-declarations projection. The wrapper must replay only the
// declarations the last request carried, or the prefix check rejects hidden aliases.
test('Pi cached compaction survives hidden tool declarations (T3-style aliases)', async t => {
  if (!fs.existsSync(compactionPackage)) return t.skip('Set PI_TEST_CACHED_COMPACTION to the installed package directory.');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-hidden-alias-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const fake = path.join(home, 'fake-hidden-alias.ts');
  fs.writeFileSync(fake, hiddenAliasExtension);
  const model = 'gpt-void';
  const requests = await runPi(t, {
    stateful: true, model, compactionPackage, cachedTokens: 80, extraExtensions: [fake],
    toolList: 'read,fake_public,fake_alias',
    settings: {
      packages: [{ source: 'npm:pi-cached-compaction@0.2.0', extensions: [] }],
      compaction: { keepRecentTokens: 25 }, cachedCompaction: { compactBeforeExpiry: false, cacheRetention: 'short' },
    },
    commands: [
      { type: 'prompt', message: prompts[0] },
      { type: 'prompt', message: `Keep this recent turn ${'x'.repeat(160)}` },
      { type: 'compact', customInstructions: 'Remember the first task' },
      { type: 'prompt', message: 'Continue after compaction' },
    ],
  });
  if (!requests) return;
  assert.equal(requests.length, 5);
  const [, , latest, summary, continued] = requests;
  // Sanity: the alias really was hidden from the request that compaction replays.
    assert.doesNotMatch(JSON.stringify(latest), /fake_alias/);
  assert.equal(summary.model, model);
  assert.equal(summary.previous_response_id, responseId(3));
  assert.equal(summary.prompt_cache_key, latest.prompt_cache_key);
  assert.equal(summary.input.length, 1);
  assert.doesNotMatch(JSON.stringify(summary), /fake_alias/);
  assert.match(JSON.stringify(summary.input), /Remember the first task/);
  assert.equal(continued.previous_response_id, undefined);
  assert.match(JSON.stringify(continued.input), /Continue after compaction/);
});

// Provider-level probes also exercise IDs outside the installed alias catalog.
const model = { id: 'future-model', baseUrl: 'https://example.invalid/v1' };
const question = { role: 'user', content: 'hello' };
const answer = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] };
const followup = { role: 'user', content: 'next' };
const history = [question, answer, followup];

function harness() {
  let serial = 0;
  const native = (target, ctx, callbacks) => {
    const id = responseId(++serial);
    const result = (async () => {
      const original = { input: ctx.input, store: false, model: target.id, max_output_tokens: serial };
      ctx.body = await callbacks.onPayload?.(original, target) ?? original;
      if (ctx.http) await callbacks.fetch(target.baseUrl, { method: 'POST', body: JSON.stringify(ctx.body) });
      if (ctx.wait) await ctx.wait;
      const response = { id, status: 'completed', store: ctx.stored ?? true, output: ctx.output ?? [answer] };
      if (!ctx.truncated) await callbacks.onProviderStreamEvent?.({ type: 'response.completed', response }, target);
      return { responseId: id, stopReason: ctx.reason ?? 'stop' };
    })();
    return { result: () => result };
  };
  const stream = continuationStream(native, model.baseUrl);
  return async (input, fields = {}, options = {}, target = model) => {
    const context = { input, ...fields };
    await stream(target, context, { sessionId: 'one', apiKey: 'fixture', ...options }).result();
    return context.body;
  };
}

test('continuation requires a verified same-session, model, credential and transcript prefix', async () => {
  for (const [input, opts, target] of [
    [history, { sessionId: 'other' }], [history, { apiKey: 'other' }],
    [history, { headers: { Authorization: 'Bearer other' } }],
    [history, {}, { ...model, id: 'another' }],
    [[{ ...question, content: 'summary' }, answer, followup]],
    [[question, { ...answer, content: [{ type: 'output_text', text: 'edited' }] }, followup]],
    [history, { onPayload: body => ({ ...body, instructions: 'changed' }) }],
    [history, { onPayload: body => ({ ...body, tools: [{ name: 'extra' }] }) }],
  ]) {
    const send = harness();
    await send([question]);
    const full = await send(input, {}, opts, target);
    assert.equal(full.previous_response_id, undefined);
    assert.deepEqual(full.input, input);
  }
  const send = harness();
  await send([question], {}, { headers: {} });
  const next = await send(history);
  assert.equal(next.previous_response_id, responseId(1));
  assert.deepEqual(next.input, [followup]);
  assert.equal(next.max_output_tokens, 2);
  assert.equal((await send(history, {}, { cacheRetention: 'none' })).store, false);
  assert.equal((await send(history, {}, {}, { ...model, baseUrl: 'https://other.invalid' })).store, false);
});

test('failed, aborted, truncated, unstored and superseded streams cannot publish continuations', async () => {
  for (const fields of [{ reason: 'error' }, { reason: 'aborted' }, { reason: 'length' }, { truncated: true }, { stored: false }]) {
    const send = harness();
    await send([question], fields);
    assert.equal((await send(history)).previous_response_id, undefined);
  }
  const send = harness();
  const pending = Promise.withResolvers();
  const slow = send([question], { wait: pending.promise });
  await send([question]);
  pending.resolve();
  await slow;
  assert.equal((await send(history)).previous_response_id, responseId(2));
});

test('never replay unrelated errors, full requests or repeated cache misses', async () => {
  for (const [status, code, param, expected, type = 'invalid_request_error'] of [
    [404, 'previous_response_not_found', 'previous_response_id', 1, 'provider_error'],
    [404, 'previous_response_not_found', 'previous_response_id', 2],
    [404, 'previous_response_not_found', 'model', 1],
    [404, 'not_found', 'previous_response_id', 1],
    [500, 'previous_response_not_found', 'previous_response_id', 1],
  ]) {
    const requests = [];
    const fetch = async (_, init) => {
      requests.push(JSON.parse(init.body));
      return Response.json({ error: { type, code, param } }, { status });
    };
    const send = harness();
    await send([question], { http: true }, { fetch });
    assert.equal(requests.length, 1);
    await send(history, { http: true }, { fetch });
    assert.equal(requests.length, expected + 1);
    if (expected === 2) assert.deepEqual(requests.at(-1).input, history);
  }
});

test('reasoning, parallel tool arguments and grammar tool inputs must match before continuing', async () => {
  const reasoning = { type: 'reasoning', id: 'rs_one', summary: [] };
  const call = { type: 'function_call', call_id: 'call_1', name: 'read', arguments: '{ "path": "file" }' };
  const grammar = { type: 'custom_tool_call', call_id: 'call_2', name: 'patch', input: 'text' };
  const output = [reasoning, call, grammar];
  const results = ['function_call_output', 'custom_tool_call_output'].map((type, i) =>
    ({ type, call_id: `call_${i + 1}`, output: 'ok' }));
  for (const match of [true, false]) {
    const send = harness();
    await send([question], { output, reason: 'toolUse' });
    const replay = [question, { id: reasoning.id, type: 'reasoning', summary: [] }, { ...call, arguments: '{"path":"file"}' },
      { ...grammar, input: match ? 'text' : 'changed' }, ...results];
    const body = await send(replay);
    assert.deepEqual(body.input, match ? results : replay);
    assert.equal(body.previous_response_id, match ? responseId(1) : undefined);
  }
});
