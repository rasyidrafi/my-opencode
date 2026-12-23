// Phase 2 unified WhatsApp CLI contract tests.
// Everything runs against synthetic env + mocked fetch/Turso — no real sends,
// calls, pairing, schedulers, receipts, or external writes. The CLI under test
// is the real entrypoint (dot_agents/skills/whatsapp/scripts/wa.ts) imported
// in-process via Node's TypeScript type-stripping, with deps injected.

import assert from 'node:assert/strict';
import { test } from 'node:test';

// Import the real CLI entrypoint + pure core.
const { main } = await import('../dot_agents/skills/whatsapp/scripts/wa.ts');
const core = await import('../dot_agents/skills/whatsapp/scripts/wa-core.ts');
const { parseArgs, parseMuseRegistry, normalizePhoneDigits, classifyTarget, resolveMuseAlias, pickCandidate, resolveAccount, validateSchedule, resolveSlots, pinDbIdentity, correlateReply, WaError } = core;

// ---------------------------------------------------------------------------
// Fixtures

const AGENT_SLOT = 'slot-agent-test';
const PERSONAL_SLOT = 'slot-personal-test';
const AGENT_JID = '6281000000001@s.whatsapp.net';
const PERSONAL_JID = '6281000000002@s.whatsapp.net';
const OWNER_DIGITS = PERSONAL_JID.split('@')[0];
const BASE = 'https://gowa.example.test/api';

function syntheticEnv(overrides = {}) {
  return {
    GOWA_BASE_URL: BASE,
    GOWA_USERNAME: 'synthetic-user',
    GOWA_PASSWORD: 'synthetic-pass-do-not-log',
    WHATSAPP_AGENT_DEVICE_ID: AGENT_SLOT,
    WHATSAPP_PERSONAL_DEVICE_ID: PERSONAL_SLOT,
    WHATSAPP_OWNER_PHONE: OWNER_DIGITS,
    WHATSAPP_MUSE_REGISTRY: JSON.stringify({
      muse1: { name: 'Muse One', jid: '6287770000001@bot', account: 'personal' },
      museagent: { name: 'Muse Agent', jid: '6287770000002@bot', account: 'agent' },
    }),
    WHATSAPP_DB_URL: 'turso://synthetic.invalid',
    WHATSAPP_DB_AUTH_TOKEN: 'synthetic-db-token',
    ...overrides,
  };
}

function deviceList() {
  return [
    { id: AGENT_SLOT, jid: AGENT_JID, display_name: 'Agent', state: 'connected' },
    { id: PERSONAL_SLOT, jid: PERSONAL_JID, display_name: 'Personal', state: 'connected' },
  ];
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

// Fake GOWA: records every call; routes by method+path. `state` lets a test
// mutate behaviour (e.g. inject an inbox row during send).
function makeFakeGowa(state = {}) {
  const calls = [];
  const contacts = state.contacts ?? [
    { jid: '6281234567001@s.whatsapp.net', name: 'Alice Example' },
    { jid: '6281234567002@s.whatsapp.net', name: 'Bob Example' },
  ];
  const chats = state.chats ?? [
    { jid: '6281234567001@s.whatsapp.net', name: 'Alice Example' },
    { jid: '120363001@g.us', name: 'Team Group' },
    { jid: '6281234567003@s.whatsapp.net', name: 'Alice Example' },
  ];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    calls.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams), headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined, url: u.toString() });
    const rel = u.pathname.replace(/^\/api/, '');
    if (method === 'GET' && rel === '/devices') return jsonResponse(200, { code: 'SUCCESS', results: state.devices ?? deviceList() });
    if (method === 'GET' && rel === '/app/info') return jsonResponse(200, { code: 'SUCCESS', results: { scheduled_sends: state.scheduledSends ?? true, version: 'test' } });
    if (method === 'GET' && rel === '/app/status') {
      const loggedIn = state.loggedIn ?? true;
      return jsonResponse(200, { code: 'SUCCESS', results: { is_connected: loggedIn, is_logged_in: loggedIn } });
    }
    if (method === 'GET' && rel === '/user/my/contacts') return jsonResponse(200, { code: 'SUCCESS', results: { data: contacts } });
    if (method === 'GET' && rel === '/chats') {
      const search = u.searchParams.get('search') ?? '';
      const limit = u.searchParams.get('limit');
      assert.ok(limit === null || (Number(limit) >= 1 && Number(limit) <= 100), `/chats limit must be <=100, got ${limit}`);
      const filtered = search ? chats.filter((c) => (c.name ?? '').toLowerCase().includes(search.toLowerCase())) : chats;
      return jsonResponse(200, { code: 'SUCCESS', results: { data: filtered } });
    }
    if (method === 'GET' && rel.startsWith('/chat/')) {
      const data = state.history ?? [];
      return jsonResponse(200, { code: 'SUCCESS', results: { data } });
    }
    if (method === 'POST' && rel === '/send/message') {
      if (state.onSend) state.onSend(calls[calls.length - 1]);
      if (state.sendFails) return jsonResponse(500, { code: 'INTERNAL', message: 'synthetic send failure' });
      const body = JSON.parse(init.body);
      if (state.sendNoId) return jsonResponse(200, { code: 'SUCCESS', results: {} });
      if (body.scheduled_at) return jsonResponse(200, { code: 'SUCCESS', results: { schedule_id: 'sched-1', next_run_at: body.scheduled_at } });
      return jsonResponse(200, { code: 'SUCCESS', results: { message_id: state.sentId ?? 'sent-1', status: 'sent' } });
    }
    if (method === 'POST' && rel === '/call/start') {
      if (state.callFails) return jsonResponse(500, { code: 'INTERNAL', message: 'synthetic call failure' });
      if (state.callNoId) return jsonResponse(200, { code: 'SUCCESS', results: {} });
      return jsonResponse(200, { code: 'SUCCESS', results: { call_id: 'call-1' } });
    }
    return jsonResponse(404, { code: 'NOT_FOUND', message: `no fake route ${method} ${rel}` });
  };
  return { fetchFn, calls };
}

// Fake Turso: in-memory rows; SQL is matched loosely (the CLI's parameterized
// queries are the contract — args are asserted where it matters).
function makeFakeDb(state = {}) {
  const canonical = state.canonical ?? [];
  const inbox = state.inbox ?? [];
  const queries = [];
  const execute = async ({ sql, args = [] }) => {
    queries.push({ sql, args });
    const text = sql.replace(/\s+/g, ' ').toLowerCase();
    const rows = [];
    const cols = [];
    const push = (obj) => { rows.push(obj); };
    if (text.includes('group by device_id, session_id')) {
      cols.push('device_id', 'session_id', 'message_count', 'latest');
      const groups = new Map();
      for (const r of canonical) {
        const k = `${r.device_id}|${r.session_id}`;
        const g = groups.get(k) ?? { device_id: r.device_id, session_id: r.session_id, message_count: 0, latest: null };
        g.message_count += 1;
        if (!g.latest || (r.timeline_timestamp ?? '') > g.latest) g.latest = r.timeline_timestamp;
        groups.set(k, g);
      }
      for (const g of groups.values()) push(g);
      return { rows: rows.map((r) => cols.map((c) => r[c])), columns: cols };
    }
    if (text.includes('select distinct device_id, session_id')) {
      cols.push('device_id', 'session_id');
      const seen = new Set();
      for (const r of [...canonical, ...inbox]) {
        // emulate WHERE device_id IN (args): args are the 3 JID variants, twice
        if (!args.includes(r.device_id)) continue;
        const k = `${r.device_id}|${r.session_id}`;
        if (!seen.has(k)) { seen.add(k); push({ device_id: r.device_id, session_id: r.session_id }); }
      }
      return { rows: rows.map((r) => cols.map((c) => r[c])), columns: cols };
    }
    if (text.includes('from canonical_messages') && text.includes('group by chat_id')) {
      cols.push('chat_id', 'session_id', 'message_count', 'latest');
      const sessionArgs = args.filter((a) => typeof a === 'string' && (a === AGENT_SLOT || a === PERSONAL_SLOT || a === ''));
      for (const r of canonical) {
        if (sessionArgs.length && !sessionArgs.includes(r.session_id)) continue;
        push({ chat_id: r.chat_id, session_id: r.session_id, message_count: 1, latest: r.timeline_timestamp });
      }
      return { rows: rows.map((r) => cols.map((c) => r[c])), columns: cols };
    }
    if (text.includes('coalesce(max(id)')) {
      cols.push('max_id');
      const maxId = inbox.filter((r) => args.includes(r.device_id) || args.includes(r.session_id)).reduce((m, r) => Math.max(m, r.id ?? 0), 0);
      // maxInboxId scopes by device+session; approximate with session filter.
      const scoped = inbox.filter((r) => args.includes(r.session_id));
      const v = scoped.length ? Math.max(...scoped.map((r) => r.id)) : maxId;
      return { rows: [[v]], columns: cols };
    }
    if (text.includes('from webhook_inbox') && text.includes('order by id asc')) {
      cols.push('id', 'device_id', 'session_id', 'chat_id', 'msg_id', 'receipt_type', 'raw_body');
      const cursor = args[args.length - 1];
      const chatId = args[args.length - 2];
      const sessionArgs = args.filter((a) => typeof a === 'string' && (a === AGENT_SLOT || a === PERSONAL_SLOT || a === ''));
      for (const r of inbox.filter((x) => x.chat_id === chatId && x.id > cursor && (!sessionArgs.length || sessionArgs.includes(x.session_id))).sort((a, b) => a.id - b.id)) {
        push({ id: r.id, device_id: r.device_id, session_id: r.session_id, chat_id: r.chat_id, msg_id: r.msg_id, receipt_type: r.receipt_type ?? null, raw_body: r.raw_body });
      }
      return { rows: rows.map((r) => cols.map((c) => r[c])), columns: cols };
    }
    if (text.includes('from canonical_messages') && text.includes('message_id = ?') && text.includes('limit 1') && text.includes('chat_id = ?')) {
      // canonical lookup for a single inbox row (pollInbox) or reply verify.
      cols.push('message_id', 'body', 'replied_to_id', 'is_from_me', 'sender_jid', 'chat_id');
      const [chatId, messageId] = [args[args.length - 2], args[args.length - 1]];
      if (text.includes('select 1 as found')) { cols.length = 0; cols.push('found'); }
      for (const r of canonical.filter((x) => x.chat_id === chatId && x.message_id === messageId)) {
        push(text.includes('select 1 as found') ? { found: 1 } : r);
      }
      return { rows: rows.map((r) => cols.map((c) => r[c])), columns: cols };
    }
    if (text.includes('from canonical_messages') && text.includes('message_id = ?')) {
      cols.push('chat_id');
      const messageId = args[args.length - 1];
      const sessionArgs = args.filter((a) => typeof a === 'string' && (a === AGENT_SLOT || a === PERSONAL_SLOT || a === ''));
      for (const r of canonical.filter((x) => x.message_id === messageId && (!sessionArgs.length || sessionArgs.includes(x.session_id)))) push({ chat_id: r.chat_id });
      return { rows: rows.map((r) => cols.map((c) => r[c])), columns: cols };
    }
    if (text.includes('select 1 as found from canonical_messages')) {
      cols.push('found');
      const chatId = args[args.length - 1];
      if (canonical.some((r) => r.chat_id === chatId)) push({ found: 1 });
      return { rows: rows.map((r) => cols.map((c) => r[c])), columns: cols };
    }
    if (text.includes('select distinct chat_id from canonical_messages')) {
      cols.push('chat_id');
      const seen = new Set();
      for (const r of canonical) if (!seen.has(r.chat_id)) { seen.add(r.chat_id); push({ chat_id: r.chat_id }); }
      return { rows: rows.map((r) => cols.map((c) => r[c])), columns: cols };
    }
    if (text.includes('from canonical_messages')) {
      const fields = ['id', 'device_id', 'session_id', 'chat_id', 'message_id', 'message_timestamp', 'timeline_timestamp', 'is_from_me', 'sender_jid', 'sender_display_name', 'from_name', 'body', 'replied_to_id', 'quoted_body'];
      cols.push(...fields);
      const limit = typeof args[args.length - 1] === 'number' ? args[args.length - 1] : 50;
      let pool = [...canonical];
      // session scope: args contain device variants + session ids before limit
      const sessionArgs = args.filter((a) => typeof a === 'string' && (a === AGENT_SLOT || a === PERSONAL_SLOT || a === ''));
      if (sessionArgs.length) pool = pool.filter((r) => sessionArgs.includes(r.session_id));
      const deviceArgs = args.filter((a) => typeof a === 'string' && a.includes('@') && (a.includes('s.whatsapp.net') || /^\d+$/.test(a.split('@')[0])));
      // chat filter: when SQL has `chat_id = ?`, the chat arg is the string arg
      // immediately before LIMIT (or body pattern) — parse positionally instead
      // of matching known fixture ids (which can't distinguish PN vs @lid targets).
      if (text.includes('chat_id = ?')) {
        const chatArg = args.find((a) => typeof a === 'string' && a.includes('@') && !args.includes(a) === false && a !== PERSONAL_JID && a !== AGENT_JID && !/^(slot-|)/.test(a) && a.includes('@') && (a.endsWith('@s.whatsapp.net') || a.endsWith('@lid') || a.endsWith('@g.us') || a.endsWith('@bot') || a.endsWith('@newsletter')) && !a.startsWith('628100000000'));
        // device variants also end in @s.whatsapp.net; the chat arg follows the session args.
        const sessionIdx = args.findIndex((a) => a === PERSONAL_SLOT || a === AGENT_SLOT || a === '');
        const chatPos = args.findIndex((a, i) => i > sessionIdx && typeof a === 'string' && a.includes('@'));
        const exactChat = chatPos >= 0 ? args[chatPos] : chatArg;
        if (exactChat) pool = pool.filter((r) => r.chat_id === exactChat);
      } else {
        const knownChats = new Set(pool.map((r) => r.chat_id));
        const chatArgs = args.filter((a) => typeof a === 'string' && knownChats.has(a));
        if (chatArgs.length) pool = pool.filter((r) => chatArgs.includes(r.chat_id));
      }
      if (text.includes('body like')) {
        const pattern = args.find((a) => typeof a === 'string' && a.startsWith('%'));
        const needle = String(pattern ?? '').replace(/%/g, '').replace(/\\([%_\\])/g, '$1').toLowerCase();
        pool = pool.filter((r) => (r.body ?? '').toLowerCase().includes(needle));
      }
      pool.sort((a, b) => String(b.timeline_timestamp ?? '').localeCompare(String(a.timeline_timestamp ?? '')) || (b.id ?? 0) - (a.id ?? 0));
      for (const r of pool.slice(0, limit)) push(r);
      return { rows: rows.map((r) => cols.map((c) => r[c] ?? null)), columns: cols };
    }
    return { rows: [], columns: [] };
  };
  return { execute, queries, canonical, inbox };
}

function canonicalRow(overrides = {}) {
  return {
    id: 1,
    device_id: PERSONAL_JID,
    session_id: PERSONAL_SLOT,
    chat_id: '6281234567001@s.whatsapp.net',
    message_id: 'msg-alice-1',
    chat_lid: null,
    message_timestamp: '2026-01-01T10:00:00Z',
    timeline_timestamp: '2026-01-01T10:00:00Z',
    is_from_me: 0,
    sender_jid: '6281234567001@s.whatsapp.net',
    sender_lid: null,
    sender_display_name: 'Alice Example',
    from_name: 'Alice',
    body: 'hello from alice',
    replied_to_id: null,
    quoted_body: null,
    ...overrides,
  };
}

async function runCli(argv, { gowaState = {}, dbState = {}, envOverrides = {}, sleepImpl, fetchFn } = {}) {
  const gowa = makeFakeGowa(gowaState);
  const db = makeFakeDb(dbState);
  const logs = [];
  const errors = [];
  const origLog = console.log;
  const origErr = console.error;
  const clock = { t: new Date('2026-06-01T00:00:00Z').getTime() };
  const deps = {
    env: syntheticEnv(envOverrides),
    fetchFn: fetchFn ?? gowa.fetchFn,
    sleep: sleepImpl ? (() => sleepImpl(clock)) : (async () => { clock.t += 2000; }),
    now: () => new Date(clock.t),
    openDb: async () => ({
      execute: async (q) => {
        const r = await db.execute(q);
        // TursoDb contract: object rows (realEnvDeps maps array rows -> objects).
        const rows = r.rows.map((row) =>
          Array.isArray(row) ? Object.fromEntries(r.columns.map((c, i) => [c, row[i]])) : row,
        );
        return { rows, columns: r.columns };
      },
      close: () => {},
    }),
  };
  console.log = (...a) => logs.push(a.join(' '));
  console.error = (...a) => errors.push(a.join(' '));
  let code;
  try {
    code = await main(argv, deps);
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
  const tryParse = (s) => { try { return JSON.parse(s); } catch { return null; } };
  const out = logs.length ? tryParse(logs[logs.length - 1]) : null;
  const err = errors.length ? tryParse(errors[errors.length - 1]) : null;
  return { code, out, err, logs, errors, gowa, db, clock };
}

test('first valid hit binds each key across restarts, routes and upstream failures', async t => {
  const { gateway, fileBindings } = await import('../dot_config/whatsapp-api/server.mjs');
  const { mkdtempSync, rmSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(`${tmpdir()}/wa-bind-`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keys = ['a'.repeat(64), 'b'.repeat(64)];
  let writes = 0;
  const start = () => gateway(syntheticEnv(), keys, async () => {
    writes++;
    return Response.json({}, { status: 500 });
  }, fileBindings(dir));
  let serve = start();
  const hit = async (key, to, route = 'calls', extra = {}) => (await serve(new Request(`https://test/v1/${route}`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ to, ...extra }),
  }))).status;
  assert.equal(await hit('bad', OWNER_DIGITS), 401);
  assert.equal(await hit(keys[0], OWNER_DIGITS, 'messages/location', { latitude: '91', longitude: '0' }), 400);
  assert.deepEqual(readdirSync(dir), []);
  const other = '6281000000003';
  const race = await Promise.all([hit(keys[0], other), hit(keys[0], OWNER_DIGITS)]);
  assert.deepEqual([...race].sort(), [403, 502]);
  const bound = race[0] === 502 ? other : OWNER_DIGITS;
  const different = bound === other ? OWNER_DIGITS : other;
  serve = start();
  assert.equal(await hit(keys[0], different, 'messages/send', { message: 'test' }), 403);
  assert.equal(await hit(keys[0], bound), 502);
  assert.equal(await hit(keys[1], different), 502);
  assert.equal(writes, 3);
});

test('public CLI and gateway match GOWA file caps and count multipart overhead', async t => {
  const { gateway } = await import('../dot_config/whatsapp-api/server.mjs');
  const { mkdtempSync, rmSync, writeFileSync, truncateSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(`${tmpdir()}/wa-upload-`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = `${dir}/sample`;
  writeFileSync(path, '');
  const key = 'd'.repeat(64);
  const serve = gateway(syntheticEnv(), key, async () => Response.json({ results: { message_id: 'ok' } }));
  for (const [kind, size, ok] of [
    ['image', 20_000_000, true], ['image', 20_000_001, false],
    ['file', 50_000_000, true], ['file', 50_000_001, false],
    ['video', 99_999_000, true], ['video', 100_000_000, false], ['audio', 99_999_999, false],
  ]) {
    truncateSync(path, size);
    const preview = await runCli(['send', '--to', 'me', `--${kind}`, path, '--dry-run'], {
      envOverrides: { GOWA_BASE_URL: '', WA_API_KEY: key, WA_CLIENT_PHONE: OWNER_DIGITS },
    });
    assert.equal(preview.code, ok ? 0 : 1);
    const req = new Request(`https://test/v1/messages/${kind}`, { method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'multipart/form-data' } });
    const form = new FormData();
    form.set('to', OWNER_DIGITS);
    form.set(kind, new File(['x'], 'sample'));
    // Model a large parsed file without allocating its contents in the test.
    Object.defineProperty(form.get(kind), 'size', { value: size });
    req.formData = async () => form;
    assert.equal((await serve(req)).status, ok ? 200 : 413);
  }
});

test('public media and location use only local recipient and fixed upstream routes', async () => {
  const { gateway } = await import('../dot_config/whatsapp-api/server.mjs');
  const key = 'c'.repeat(64);
  const writes = [];
  const serve = gateway(syntheticEnv(), key, async (url, init) => {
    writes.push({ url, ...init });
    return Response.json({ results: { message_id: 'ok' } });
  });
  const run = (...flags) => runCli(['send', '--to', 'me', ...flags], {
    envOverrides: { GOWA_BASE_URL: '', WA_API_KEY: key, WA_CLIENT_PHONE: OWNER_DIGITS },
    fetchFn: (url, init) => serve(new Request(url, init)),
  });
  const path = new URL(import.meta.url).pathname;
  for (const kind of ['image', 'video', 'audio', 'file']) {
    const flags = [`--${kind}`, path];
    if (kind !== 'audio') flags.push('--caption', 'hello');
    assert.equal((await run(...flags, '--dry-run')).out.dry_run, true);
    assert.equal((await run(...flags)).out.accepted, true);
    const write = writes.at(-1);
    assert.equal(write.url, `http://127.0.0.1:28467/send/${kind}`);
    assert.equal(write.headers['X-Device-Id'], AGENT_SLOT);
    assert.equal(write.body.get('phone'), OWNER_DIGITS);
    assert.equal(write.body.get(kind).name, 'whatsapp.test.mjs');
    assert.equal(write.body.get('caption'), kind === 'audio' ? null : 'hello');
  }
  assert.equal((await run('--location', '-6.2,106.8')).out.accepted, true);
  assert.deepEqual(JSON.parse(writes.at(-1).body), { phone: OWNER_DIGITS, latitude: '-6.2', longitude: '106.8' });
  assert.equal((await run('--location', '91,0')).code, 1);
  assert.equal((await run('--image', path, '--message', 'no')).code, 1);
  assert.equal((await run('--file', 'https://example.test/file')).code, 1);
  const form = new FormData();
  form.set('to', OWNER_DIGITS);
  form.set('image', new Blob(['test']), 'test.png');
  form.set('image_url', 'https://example.test/remote');
  assert.equal((await serve(new Request('https://test/v1/messages/image', {
    method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form,
  }))).status, 400);
  assert.equal(writes.length, 5);
});

test('gateway accepts independent keys and rejects revoked keys before processing payloads', async () => {
  const { gateway } = await import('../dot_config/whatsapp-api/server.mjs');
  const keys = ['a', 'b', 'c'].map(c => c.repeat(64));
  const probe = (serve, key) => serve(new Request('https://test/v1/calls', {
    method: 'POST', headers: { authorization: `Bearer ${key}` },
  }));
  const serve = gateway(syntheticEnv(), keys);
  for (const key of keys) assert.equal((await probe(serve, key)).status, 415);
  assert.equal((await probe(gateway(syntheticEnv(), keys.slice(1)), keys[0])).status, 401);
  assert.throws(() => gateway(syntheticEnv(), []));
});

test('public mode requires client settings even with an internal owner configured', async () => {
  for (const settings of [{}, { WA_API_KEY: 'secret' }, { WA_CLIENT_PHONE: '6281000000003' },
    { WA_API_KEY: 'secret', WA_CLIENT_PHONE: 'me' }]) {
    const options = { envOverrides: { GOWA_BASE_URL: '', ...settings } };
    assert.equal((await runCli(['mode'], options)).out.mode, 'public');
    for (const argv of [['notify', '--message', 'hello'], ['call', '--to', 'me']]) {
      assert.match((await runCli(argv, options)).err.message, /WA_CLIENT_PHONE.*WA_API_KEY/);
    }
  }
  assert.deepEqual((await runCli(['mode'])).out, { mode: 'internal' });
});

test('off-tailnet CLI and gateway use the client phone, never server owner', async () => {
  const { gateway } = await import('../dot_config/whatsapp-api/server.mjs');
  const key = 'a'.repeat(64);
  const writes = [];
  const serve = gateway(syntheticEnv(), key, async (url, init) => {
    writes.push([url, init.headers['X-Device-Id'], JSON.parse(init.body)]);
    return Response.json({ results: { message_id: 'm', call_id: 'c' } });
  });
  const run = argv => runCli(argv, {
    envOverrides: { GOWA_BASE_URL: 'https://private.example.ts.net', WA_API_KEY: key, WA_CLIENT_PHONE: '6281000000003' },
    fetchFn: async (url, init) => {
      if (init.method === 'HEAD') throw Error('offline');
      assert.equal(init.redirect, 'error');
      assert.equal(new URL(url).origin, 'https://bull.qilin-elver.ts.net:8443');
      return serve(new Request(url, init));
    },
  });
  for (const argv of [['accounts'], ['recent'], ['messages', '123'], ['call', '--to', '123'],
    ['notify', '--message', 'x', '--as', 'personal'], ['send', '--to', 'me', '--message', 'x', '--reply-id', 'y']]) {
    assert.match((await run(argv)).err.message, /Connect to Tailscale/);
  }
  assert.deepEqual((await run(['mode'])).out, { mode: 'public', phoneConfigured: true, keyConfigured: true });
  assert.equal((await run(['call', '--to', 'me', '--dry-run'])).out.dry_run, true);
  assert.equal((await run(['send', '--to', 'me', '--message', 'hello'])).out.accepted, true);
  assert.equal((await run(['call', '--to', 'me'])).out.accepted, true);
  assert.deepEqual(writes, [
    ['http://127.0.0.1:28467/send/message', AGENT_SLOT, { phone: '6281000000003', message: 'hello' }],
    ['http://127.0.0.1:28467/call/start', AGENT_SLOT, { target: '6281000000003' }],
  ]);
  assert.equal((await serve(new Request('https://test/v1/calls', { method: 'POST' }))).status, 401);
  assert.equal((await serve(new Request('https://test/devices', { method: 'POST' }))).status, 404);
  assert.equal((await serve(new Request('https://test/v1/calls', { method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{"to":"me"}' }))).status, 400);
});

// ---------------------------------------------------------------------------
// Pure core: parsing

test('parseArgs: help, unknown, duplicate and unsupported flags are rejected', () => {
  assert.equal(parseArgs([]).help, true);
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['send', '--help']).help, true);
  assert.throws(() => parseArgs(['bogus']), (e) => e instanceof WaError && e.code === 'USAGE');
  assert.throws(() => parseArgs(['send', '--to', 'me', '--message', 'x', '--bogus', 'y']), (e) => e.code === 'USAGE');
  assert.throws(() => parseArgs(['send', '--to', 'me', '--to', 'me', '--message', 'x']), (e) => e.code === 'USAGE' && /Duplicate/.test(e.message));
  assert.throws(() => parseArgs(['read', '--chat', 'me', '--dry-run']), (e) => e.code === 'USAGE');
  assert.throws(() => parseArgs(['accounts', '--limit', '5']), (e) => e.code === 'USAGE');
  assert.throws(() => parseArgs(['send', '--to', 'me']), (e) => e.code === 'USAGE');
  assert.throws(() => parseArgs(['send', '--to', 'me', '--message', 'x', 'extra']), (e) => e.code === 'USAGE');
  assert.throws(() => parseArgs(['send', '--to', 'me', '--message', 'x', '--at', '2999-01-01T00:00:00Z']), (e) => e.code === 'USAGE');
  assert.throws(() => parseArgs(['read', '--chat', 'me', '--limit', '0']), (e) => e.code === 'USAGE');
  assert.throws(() => parseArgs(['read', '--chat', 'me', '--limit', '51']), (e) => e.code === 'USAGE');
  assert.throws(() => parseArgs(['wait', '--chat', 'me', '--timeout', '0']), (e) => e.code === 'USAGE');
  assert.deepEqual(parseArgs(['recent']), { command: 'recent', help: false, dryRun: false });
  const ask = parseArgs(['ask', '--to', '6281234567001@s.whatsapp.net', '--message', 'hi?', '--timeout', '30']);
  assert.equal(ask.timeout, 30);
  assert.equal(ask.dryRun, false);
});

test('phone normalization: +digits preserved, only Indonesian 08 trunk, JIDs exact', () => {
  assert.equal(normalizePhoneDigits('+62 812-3456-7001'), '6281234567001');
  assert.equal(normalizePhoneDigits('+81 90-1234-5678'), '819012345678');
  assert.equal(normalizePhoneDigits('+819012345678'), '819012345678');
  assert.notEqual(normalizePhoneDigits('+81 90-1234-5678'), '62819012345678');
  assert.equal(normalizePhoneDigits('081234567001'), '6281234567001');
  // bare leading 8 is NOT assumed Indonesian
  assert.equal(normalizePhoneDigits('81234567001'), '81234567001');
  assert.equal(normalizePhoneDigits('6281234567001'), '6281234567001');
  assert.equal(normalizePhoneDigits('Alice Example'), null);
  assert.equal(normalizePhoneDigits('123'), null);
  assert.equal(classifyTarget('me', OWNER_DIGITS).phone, OWNER_DIGITS);
  assert.equal(classifyTarget('ME', OWNER_DIGITS).via, 'me');
  assert.throws(() => classifyTarget('me', null), (e) => e.code === 'CONFIG');
  assert.equal(classifyTarget('6281234567001@s.whatsapp.net', null).phone, '6281234567001');
  assert.equal(classifyTarget('999123@lid', null).jid, '999123@lid');
  assert.equal(classifyTarget('999123@lid', null).phone, '999123@lid');
  assert.equal(classifyTarget('6287770000001@bot', null).jid, '6287770000001@bot');
  assert.equal(classifyTarget('6287770000001@bot', null).phone, '6287770000001@bot');
  assert.equal(classifyTarget('120363001@g.us', null).jid, '120363001@g.us');
  assert.equal(classifyTarget('120363001-1700000000@g.us', null).jid, '120363001-1700000000@g.us');
  assert.equal(classifyTarget('Alice Example', OWNER_DIGITS), null);
});

test('Muse registry: exact alias pins account; invalid config rejected; me never hijacked', () => {
  const reg = parseMuseRegistry(JSON.stringify({ MuseX: { name: 'X', jid: '6281@bot', account: 'personal' } }));
  const hit = resolveMuseAlias('museX', reg);
  assert.equal(hit.jid, '6281@bot');
  assert.equal(hit.phone, '6281@bot');
  assert.equal(hit.museEntry.account, 'personal');
  assert.equal(resolveMuseAlias('unknown', reg), null);
  assert.equal(resolveMuseAlias('6281@bot', reg).museEntry.account, 'personal');
  assert.equal(resolveMuseAlias('ME', reg), null);
  // registry must never hijack owner notify target
  assert.throws(() => parseMuseRegistry(JSON.stringify({ me: { name: 'X', jid: '6281@bot', account: 'personal' } })), (e) => e.code === 'CONFIG');
  assert.throws(() => parseMuseRegistry('not json'), (e) => e.code === 'CONFIG');
  assert.throws(() => parseMuseRegistry(JSON.stringify({ a: { name: 'A', jid: 'x@bot', account: 'personal' } })), (e) => e.code === 'CONFIG');
  assert.throws(() => parseMuseRegistry(JSON.stringify({ a: { name: 'A', jid: '6281@bot', account: 'other' } })), (e) => e.code === 'CONFIG');
});

test('resolveAccount: defaults, explicit, Muse pin, reply requirement', () => {
  const base = { command: 'send', defaultForNew: 'agent', defaultForRead: 'personal' };
  assert.equal(resolveAccount(base), 'agent');
  assert.equal(resolveAccount({ ...base, command: 'read' }), 'personal');
  assert.equal(resolveAccount({ ...base, explicit: 'personal' }), 'personal');
  assert.equal(
    resolveAccount({ ...base, museEntry: { name: 'M', jid: '6281@bot', account: 'personal' } }),
    'personal',
  );
  assert.throws(
    () => resolveAccount({ ...base, explicit: 'agent', museEntry: { name: 'M', jid: '6281@bot', account: 'personal' } }),
    (e) => e.code === 'USAGE',
  );
  assert.throws(() => resolveAccount({ ...base, replyId: 'x' }), (e) => e.code === 'USAGE');
  assert.equal(resolveAccount({ ...base, replyId: 'x', replyAccount: 'personal' }), 'personal');
});

test('validateSchedule: pair required, RFC3339+offset, future, IANA zone', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  assert.equal(validateSchedule(undefined, undefined, now), null);
  const ok = validateSchedule('2026-06-02T09:00:00+07:00', 'Asia/Jakarta', now);
  assert.equal(ok.timezone, 'Asia/Jakarta');
  assert.throws(() => validateSchedule('2026-06-02T09:00:00', 'Asia/Jakarta', now), (e) => e.code === 'USAGE');
  assert.throws(() => validateSchedule('2026-05-01T09:00:00Z', 'Asia/Jakarta', now), (e) => e.code === 'USAGE');
  assert.throws(() => validateSchedule('2026-06-02T09:00:00Z', 'Mars/Olympus', now), (e) => e.code === 'USAGE');
  assert.throws(() => validateSchedule('2999-01-01T00:00:00Z', undefined, now), (e) => e.code === 'USAGE');
});

test('resolveSlots: verified slots only; same slot/JID for both accounts rejected', () => {
  const slots = resolveSlots(
    [{ account: 'agent', slotId: AGENT_SLOT }, { account: 'personal', slotId: PERSONAL_SLOT }],
    deviceList(),
  );
  assert.equal(slots.get('agent').jid, AGENT_JID);
  assert.equal(slots.get('personal').jid, PERSONAL_JID);
  assert.throws(
    () => resolveSlots([{ account: 'agent', slotId: AGENT_SLOT }], [{ id: AGENT_SLOT, jid: '' }]),
    (e) => e.code === 'VERIFY_FAILED',
  );
  assert.throws(
    () => resolveSlots([{ account: 'agent', slotId: 'missing' }], deviceList()),
    (e) => e.code === 'VERIFY_FAILED',
  );
  assert.throws(
    () =>
      resolveSlots(
        [{ account: 'agent', slotId: AGENT_SLOT }, { account: 'personal', slotId: AGENT_SLOT }],
        deviceList(),
      ),
    (e) => e.code === 'CONFIG',
  );
});

test('pinDbIdentity: slot session, legacy empty, fresh, foreign session refused', () => {
  const slot = { slotId: PERSONAL_SLOT, jid: PERSONAL_JID, account: 'personal' };
  assert.deepEqual(pinDbIdentity(slot, [{ deviceId: PERSONAL_JID, sessionId: PERSONAL_SLOT }]).sessionIds, [PERSONAL_SLOT]);
  // bare-number device_id (webhook form) must match
  const bare = PERSONAL_JID.split('@')[0];
  assert.deepEqual(pinDbIdentity(slot, [{ deviceId: bare, sessionId: PERSONAL_SLOT }]).sessionIds, [PERSONAL_SLOT]);
  assert.deepEqual(pinDbIdentity(slot, [{ deviceId: PERSONAL_JID, sessionId: '' }]).sessionIds, ['']);
  assert.deepEqual(pinDbIdentity(slot, []).sessionIds, [PERSONAL_SLOT]);
  assert.throws(() => pinDbIdentity(slot, [{ deviceId: PERSONAL_JID, sessionId: 'other-slot' }]), (e) => e.code === 'VERIFY_FAILED');
});

test('pickCandidate: exact names only; contact+chat same JID ok; different JIDs ambiguous', () => {
  const contacts = [{ jid: '1@s.whatsapp.net', name: 'Alice' }];
  const chats = [
    { jid: '1@s.whatsapp.net', name: 'Alice' },
    { jid: '2@s.whatsapp.net', name: 'Alice' },
    { jid: '3@s.whatsapp.net', name: 'Alice Johnson' },
  ];
  assert.equal(pickCandidate(contacts, [], 'alice').jid, '1@s.whatsapp.net');
  assert.throws(() => pickCandidate(contacts, chats, 'Alice'), (e) => e.code === 'AMBIGUOUS_TARGET');
  assert.throws(() => pickCandidate(contacts, chats, 'Ali'), (e) => e.code === 'TARGET_NOT_FOUND');
  assert.equal(pickCandidate([], chats, 'Alice Johnson').jid, '3@s.whatsapp.net');
});

test('correlateReply: explicit reply, DM candidate, group non-reply ignored, unreadable, dedup', () => {
  const cand = (inboxId, over = {}) => ({ inboxId, messageId: `m${inboxId}`, body: 'hi', repliedToId: null, chatId: 'c@s.whatsapp.net', ...over });
  assert.equal(correlateReply([cand(1, { repliedToId: 'sent-1' })], { sentMessageId: 'sent-1', isGroup: false }).kind, 'reply');
  assert.equal(correlateReply([cand(1)], { sentMessageId: 'sent-1', isGroup: false }).kind, 'candidate');
  assert.equal(correlateReply([cand(1)], { sentMessageId: 'sent-1', isGroup: true }).kind, 'none');
  // standalone wait (no sent message) accepts first inbound even in groups
  assert.equal(correlateReply([cand(1)], { sentMessageId: null, isGroup: true }).kind, 'candidate');
  assert.equal(correlateReply([cand(1, { body: null })], { sentMessageId: 'sent-1', isGroup: false }).kind, 'unreadable');
  assert.equal(correlateReply([cand(1, { body: '  ' })], { sentMessageId: 'sent-1', isGroup: false }).kind, 'unreadable');
  assert.equal(correlateReply([], { sentMessageId: null, isGroup: false }).kind, 'none');
  // duplicate message ids collapse before correlation
  const dup = correlateReply([cand(1, { messageId: 'same' }), cand(2, { messageId: 'same', body: 'second' })], { sentMessageId: 'x', isGroup: false });
  assert.equal(dup.kind, 'candidate');
  assert.equal(dup.candidate.inboxId, 1);
});

// ---------------------------------------------------------------------------
// CLI integration (mocked fetch + Turso): reads

test('accounts: lists DB identities with accounts derived from verified slots only', async () => {
  const { code, out } = await runCli(['accounts'], {
    dbState: {
      canonical: [
        canonicalRow(),
        canonicalRow({ id: 2, device_id: AGENT_JID, session_id: AGENT_SLOT, chat_id: '6281234567002@s.whatsapp.net' }),
        canonicalRow({ id: 3, device_id: '629999@s.whatsapp.net', session_id: 'unknown-slot' }),
      ],
    },
  });
  assert.equal(code, 0);
  assert.equal(out.ok, true);
  const byDevice = Object.fromEntries(out.accounts.map((a) => [a.device_id, a]));
  assert.deepEqual(byDevice[PERSONAL_JID].accounts, ['personal']);
  assert.deepEqual(byDevice[AGENT_JID].accounts, ['agent']);
  assert.deepEqual(byDevice['629999@s.whatsapp.net'].accounts, []);
});

test('read: Turso hit returns turso source scoped to pinned account/chat', async () => {
  const { code, out, db } = await runCli(['read', '--chat', '6281234567001@s.whatsapp.net'], {
    dbState: { canonical: [canonicalRow()] },
  });
  assert.equal(code, 0);
  assert.equal(out.source, 'turso');
  assert.equal(out.account, 'personal');
  assert.equal(out.messages[0].body, 'hello from alice');
  assert.equal(out.messages[0].is_from_me, false);
  // parameterized: no literal phone in SQL text
  assert.ok(db.queries.every((q) => !q.sql.includes('6281234567001@')));
});

test('read: DB miss falls back to GOWA history without a receipt call', async () => {
  const { code, out, gowa } = await runCli(['read', '--chat', '6281234567001@s.whatsapp.net'], {
    dbState: { canonical: [] },
    gowaState: {
      history: [
        { id: 'g1', chat_jid: '6281234567001@s.whatsapp.net', sender_jid: '6281234567001@s.whatsapp.net', sender_display_name: 'Alice', content: 'from gowa', timestamp: '2026-01-05T10:00:00Z', is_from_me: false, media_type: 'text' },
      ],
    },
  });
  assert.equal(code, 0);
  assert.equal(out.source, 'gowa_history');
  assert.equal(out.messages[0].body, 'from gowa');
  assert.ok(!gowa.calls.some((c) => c.path.includes('/read')), 'must not send read receipts');
});

test('search: Turso substring match scoped to chat/account', async () => {
  const { code, out } = await runCli(['search', '--chat', '6281234567001@s.whatsapp.net', '--query', 'hello'], {
    dbState: { canonical: [canonicalRow()] },
  });
  assert.equal(code, 0);
  assert.equal(out.source, 'turso');
  assert.equal(out.messages.length, 1);
});

test('recent/chats: default account personal, explicit --as honored', async () => {
  const personal = await runCli(['recent'], { dbState: { canonical: [canonicalRow()] } });
  assert.equal(personal.out.account, 'personal');
  const agent = await runCli(['recent', '--as', 'agent'], {
    dbState: { canonical: [canonicalRow({ device_id: AGENT_JID, session_id: AGENT_SLOT })] },
  });
  assert.equal(agent.out.account, 'agent');
  const chats = await runCli(['chats'], { dbState: { canonical: [canonicalRow()] } });
  assert.equal(chats.out.chats[0].chat_id, '6281234567001@s.whatsapp.net');
});

// ---------------------------------------------------------------------------
// CLI integration: routing + writes (mocked; never real)

test('send dry-run: agent default, owner me, no write call made', async () => {
  const { code, out, gowa } = await runCli(['send', '--to', 'me', '--message', 'ping', '--dry-run']);
  assert.equal(code, 0);
  assert.equal(out.dry_run, true);
  assert.equal(out.account, 'agent');
  assert.equal(out.to, OWNER_DIGITS);
  assert.ok(!gowa.calls.some((c) => c.method === 'POST'), 'dry-run must not POST');
});

test('send: exact name resolves on agent (new-send default), never implicit personal', async () => {
  const { code, out, gowa } = await runCli(['send', '--to', 'Bob Example', '--message', 'hi bob']);
  assert.equal(code, 0);
  assert.equal(out.account, 'agent');
  assert.equal(out.to, '6281234567002@s.whatsapp.net');
  const post = gowa.calls.find((c) => c.path.endsWith('/send/message'));
  assert.equal(post.headers['X-Device-Id'], AGENT_SLOT);
  assert.equal(post.body.phone, '6281234567002@s.whatsapp.net');
  assert.equal(post.body.message, 'hi bob');
  // auth header present but never echoed in output
  assert.ok(post.headers.Authorization.startsWith('Basic '));
  assert.ok(!JSON.stringify(out).includes('synthetic-pass'));
});

test('send: ambiguous name and unknown name are rejected before any write', async () => {
  const amb = await runCli(['send', '--to', 'Alice Example', '--message', 'hi']);
  assert.equal(amb.code, 1);
  assert.equal(amb.err.error, 'AMBIGUOUS_TARGET');
  assert.ok(!amb.gowa.calls.some((c) => c.method === 'POST'));
  const missing = await runCli(['send', '--to', 'Nobody Here', '--message', 'hi']);
  assert.equal(missing.code, 1);
  assert.equal(missing.err.error, 'TARGET_NOT_FOUND');
});

test('send: Indonesian 08 number and Muse alias routing', async () => {
  const idn = await runCli(['send', '--to', '081234567001', '--message', 'hi', '--dry-run']);
  assert.equal(idn.code, 0);
  assert.equal(idn.out.to, '6281234567001');
  const muse = await runCli(['send', '--to', 'muse1', '--message', 'status?', '--dry-run']);
  assert.equal(muse.code, 0);
  assert.equal(muse.out.account, 'personal');
  assert.equal(muse.out.to, '6287770000001@bot');
  assert.equal(muse.out.body.phone, '6287770000001@bot');
  assert.equal(muse.out.chat, '6287770000001@bot');
  // full @bot JID of a configured entry pins the same account
  const byJid = await runCli(['send', '--to', '6287770000001@bot', '--message', 'status?', '--dry-run']);
  assert.equal(byJid.out.account, 'personal');
  assert.equal(byJid.out.to, '6287770000001@bot');
  const conflict = await runCli(['send', '--to', 'muse1', '--message', 'x', '--as', 'agent', '--dry-run']);
  assert.equal(conflict.code, 1);
  assert.equal(conflict.err.error, 'USAGE');
  const conflictJid = await runCli(['send', '--to', '6287770000001@bot', '--message', 'x', '--as', 'agent', '--dry-run']);
  assert.equal(conflictJid.code, 1);
  assert.equal(conflictJid.err.error, 'USAGE');
  // international +81 is never rewritten to 6281
  const jp = await runCli(['send', '--to', '+81 90-1234-5678', '--message', 'hi', '--dry-run']);
  assert.equal(jp.out.to, '819012345678');
  // unregistered @bot still uses exact JID (not bare digits)
  const rawBot = await runCli(['send', '--to', '999000111222@bot', '--message', 'hi', '--dry-run']);
  assert.equal(rawBot.out.to, '999000111222@bot');
});

test('send: reply requires --as or established account; verified in Turso', async () => {
  const noAs = await runCli(['send', '--to', '6281234567001@s.whatsapp.net', '--message', 're', '--reply-id', 'msg-alice-1'], {
    dbState: { canonical: [canonicalRow()] },
  });
  // Turso scan establishes personal as the reply owner -> allowed, sent there.
  assert.equal(noAs.code, 0);
  assert.equal(noAs.out.account, 'personal');
  assert.equal(noAs.gowa.calls.find((c) => c.path.endsWith('/send/message')).body.reply_message_id, 'msg-alice-1');

  const wrongChat = await runCli(
    ['send', '--to', '6281234567002@s.whatsapp.net', '--message', 're', '--reply-id', 'msg-alice-1', '--as', 'personal'],
    { dbState: { canonical: [canonicalRow()] } },
  );
  assert.equal(wrongChat.code, 1);
  assert.equal(wrongChat.err.error, 'VERIFY_FAILED');
  assert.ok(!wrongChat.gowa.calls.some((c) => c.method === 'POST'));
});

test('send: scheduled send requires /app/info support and writes schedule fields', async () => {
  const { code, out, gowa } = await runCli([
    'send', '--to', 'me', '--message', 'later',
    '--at', '2026-06-10T09:00:00+07:00', '--timezone', 'Asia/Jakarta',
  ]);
  assert.equal(code, 0);
  assert.equal(out.scheduled, true);
  assert.equal(out.schedule_id, 'sched-1');
  const post = gowa.calls.find((c) => c.path.endsWith('/send/message'));
  assert.equal(post.body.timezone, 'Asia/Jakarta');
  assert.equal(post.body.recurrence, 'once');
});

test('notify: owner via agent default; missing owner phone is CONFIG error', async () => {
  const { code, out, gowa } = await runCli(['notify', '--message', 'reminder']);
  assert.equal(code, 0);
  assert.equal(out.account, 'agent');
  assert.equal(out.to, OWNER_DIGITS);
  assert.equal(gowa.calls.find((c) => c.path.endsWith('/send/message')).headers['X-Device-Id'], AGENT_SLOT);
  const noOwner = await runCli(['notify', '--message', 'x'], { envOverrides: { WHATSAPP_OWNER_PHONE: '' } });
  assert.equal(noOwner.code, 1);
  assert.equal(noOwner.err.error, 'CONFIG');
});

test('call: me uses owner phone on agent; dry-run makes no POST', async () => {
  const dry = await runCli(['call', '--to', 'me', '--dry-run']);
  assert.equal(dry.code, 0);
  assert.equal(dry.out.to, OWNER_DIGITS);
  assert.equal(dry.out.account, 'agent');
  assert.ok(!dry.gowa.calls.some((c) => c.method === 'POST'));
  const real = await runCli(['call', '--to', 'me']);
  assert.equal(real.code, 0);
  assert.equal(real.out.call_id, 'call-1');
  assert.equal(real.out.accepted, true);
  const post = real.gowa.calls.find((c) => c.path.endsWith('/call/start'));
  assert.equal(post.body.target, OWNER_DIGITS);
});

test('writes: logged-out slot blocks send without switching accounts', async () => {
  const { code, err, gowa } = await runCli(['send', '--to', 'me', '--message', 'x'], {
    gowaState: { loggedIn: false },
  });
  assert.equal(code, 1);
  assert.equal(err.error, 'VERIFY_FAILED');
  assert.ok(!gowa.calls.some((c) => c.path.endsWith('/send/message')));
});

test('writes: GOWA failure is surfaced once, never retried', async () => {
  const { code, err, gowa } = await runCli(['send', '--to', 'me', '--message', 'x'], {
    gowaState: { sendFails: true },
  });
  assert.equal(code, 1);
  assert.equal(err.error, 'GOWA_ERROR');
  assert.equal(gowa.calls.filter((c) => c.path.endsWith('/send/message')).length, 1);
  assert.ok(!err.message.includes('synthetic-pass'));
});

// ---------------------------------------------------------------------------
// CLI integration: wait / ask

function inboxRow(id, over = {}) {
  return {
    id,
    device_id: PERSONAL_JID,
    session_id: PERSONAL_SLOT,
    chat_id: '6281234567001@s.whatsapp.net',
    msg_id: `incoming-${id}`,
    receipt_type: null,
    raw_body: JSON.stringify({ event: 'message', device_id: PERSONAL_JID, session_id: PERSONAL_SLOT, payload: { id: `incoming-${id}`, chat_id: '6281234567001@s.whatsapp.net', body: 'a reply', is_from_me: false } }),
    ...over,
  };
}

test('wait: returns next incoming message after cursor; timeout exits 2', async () => {
  let sleeps = 0;
  const { code, out } = await runCli(['wait', '--chat', '6281234567001@s.whatsapp.net', '--timeout', '60'], {
    dbState: { canonical: [canonicalRow()], inbox: [inboxRow(10)] },
    sleepImpl: async (clock) => { sleeps += 1; clock.t += 2000; },
  });
  // Cursor is captured at start (=10), so this pre-existing row is NOT returned:
  // wait must time out rather than replay history.
  assert.equal(code, 2);
  assert.equal(sleeps > 0, true);

  const dbState = { canonical: [canonicalRow()], inbox: [inboxRow(10)] };
  const arrived = await runCli(['wait', '--chat', '6281234567001@s.whatsapp.net', '--timeout', '60'], {
    dbState,
    sleepImpl: async (clock) => { clock.t += 2000; dbState.inbox.push(inboxRow(11, { msg_id: 'incoming-11' })); },
  });
  assert.equal(arrived.code, 0);
  assert.equal(arrived.out.incoming.message_id, 'incoming-11');
});

test('ask: rapid reply arriving during send is captured (cursor before send)', async () => {
  const dbState = { canonical: [canonicalRow()], inbox: [inboxRow(5)] };
  const { code, out, gowa } = await runCli(
    ['ask', '--to', '6281234567001@s.whatsapp.net', '--message', 'question?', '--as', 'personal', '--timeout', '10'],
    {
      dbState,
      gowaState: {
        sentId: 'sent-ask-1',
        onSend: () => {
          dbState.inbox.push({
            id: 6,
            device_id: PERSONAL_JID,
            session_id: PERSONAL_SLOT,
            chat_id: '6281234567001@s.whatsapp.net',
            msg_id: 'rapid-1',
            receipt_type: null,
            raw_body: JSON.stringify({ event: 'message', device_id: PERSONAL_JID, session_id: PERSONAL_SLOT, payload: { id: 'rapid-1', chat_id: '6281234567001@s.whatsapp.net', body: 'rapid answer', is_from_me: false, replied_to_id: 'sent-ask-1' } }),
          });
          dbState.canonical.push(canonicalRow({ id: 99, message_id: 'rapid-1', body: 'rapid answer', replied_to_id: 'sent-ask-1', is_from_me: 0, timeline_timestamp: '2026-06-01T00:01:00Z' }));
        },
      },
    },
  );
  assert.equal(code, 0);
  assert.equal(out.correlation, 'reply');
  assert.equal(out.incoming.body, 'rapid answer');
  assert.equal(out.inbox_cursor_before_send, 5);
  assert.equal(gowa.calls.filter((c) => c.path.endsWith('/send/message')).length, 1);
});

test('ask: DM non-reply is labelled candidate; group non-reply times out without resend', async () => {
  const dbState = { canonical: [canonicalRow()], inbox: [] };
  const dm = await runCli(['ask', '--to', '6281234567001@s.whatsapp.net', '--message', 'q', '--as', 'personal', '--timeout', '10'], {
    dbState,
    gowaState: {
      sentId: 's1',
      onSend: () => {
        dbState.inbox.push(inboxRow(20));
        dbState.canonical.push(canonicalRow({ id: 50, message_id: 'incoming-20', body: 'a reply' }));
      },
    },
  });
  assert.equal(dm.code, 0);
  assert.equal(dm.out.correlation, 'candidate');

  const groupDb = {
    canonical: [canonicalRow({ chat_id: '120363001@g.us', message_id: 'g0' })],
    inbox: [],
  };
  const grp = await runCli(['ask', '--to', '120363001@g.us', '--message', 'q', '--as', 'personal', '--timeout', '3'], {
    dbState: groupDb,
    gowaState: {
      sentId: 'sg',
      onSend: () => {
        groupDb.inbox.push(inboxRow(30, { chat_id: '120363001@g.us', msg_id: 'g-in-1' }));
        groupDb.canonical.push(canonicalRow({ id: 60, chat_id: '120363001@g.us', message_id: 'g-in-1', body: 'someone else' }));
      },
    },
  });
  assert.equal(grp.out.ok, false);
  assert.equal(grp.out.correlation, 'none');
  assert.equal(grp.gowa.calls.filter((c) => c.path.endsWith('/send/message')).length, 1, 'must not resend on timeout');
});

test('ask: unreadable rich reply is reported, not faked as success', async () => {
  const dbState = { canonical: [canonicalRow()], inbox: [] };
  const { code, out } = await runCli(['ask', '--to', '6281234567001@s.whatsapp.net', '--message', 'q', '--as', 'personal', '--timeout', '10'], {
    dbState,
    gowaState: {
      sentId: 's9',
      onSend: () => {
        dbState.inbox.push({
          id: 40,
          device_id: PERSONAL_JID,
          session_id: PERSONAL_SLOT,
          chat_id: '6281234567001@s.whatsapp.net',
          msg_id: 'rich-1',
          receipt_type: null,
          raw_body: JSON.stringify({ event: 'message', device_id: PERSONAL_JID, session_id: PERSONAL_SLOT, payload: { id: 'rich-1', chat_id: '6281234567001@s.whatsapp.net', body: null, is_from_me: false, replied_to_id: 's9', interactive_media: ['x'] } }),
        });
      },
    },
  });
  assert.equal(code, 2);
  assert.equal(out.ok, false);
  assert.equal(out.correlation, 'unreadable');
});

test('ask dry-run: previews without sending or polling', async () => {
  const { code, out, gowa } = await runCli(['ask', '--to', 'me', '--message', 'q', '--dry-run']);
  assert.equal(code, 0);
  assert.equal(out.dry_run, true);
  assert.ok(!gowa.calls.some((c) => c.method === 'POST'));
});

test('config: missing GOWA env fails closed without leaking secrets', async () => {
  const { code, err, errors } = await runCli(['send', '--to', 'me', '--message', 'x'], {
    envOverrides: { GOWA_PASSWORD: '' },
  });
  assert.equal(code, 1);
  assert.equal(err.error, 'CONFIG');
  assert.match(err.message, /GOWA_PASSWORD/);
  assert.ok(!errors.join(' ').includes('synthetic'));
});

test('legacy positional reader delegates with session isolation', async () => {
  const { code, logs } = await runCli(['messages', PERSONAL_JID, '6281234567001@s.whatsapp.net', '5'], {
    dbState: { canonical: [canonicalRow()] },
  });
  assert.equal(code, 0);
  const rows = JSON.parse(logs[logs.length - 1]);
  assert.equal(rows[0].session_id, PERSONAL_SLOT);
  // bare flag-based chats still routes to the new CLI
  const bare = await runCli(['chats'], { dbState: { canonical: [canonicalRow()] } });
  assert.equal(bare.code, 0);
  assert.equal(bare.out.command, 'chats');
});

test('help documents every command', async () => {
  const { code, logs } = await runCli(['--help']);
  assert.equal(code, 0);
  const text = logs.join('\n');
  for (const cmd of ['accounts', 'chats', 'recent', 'read', 'search', 'send', 'notify', 'call', 'wait', 'ask']) {
    assert.ok(text.includes(cmd), `help missing ${cmd}`);
  }
  assert.ok(text.includes('--dry-run'));
  assert.ok(text.includes('WHATSAPP_MUSE_REGISTRY'));
});

// ---------------------------------------------------------------------------
// Phase 2 integration regressions

test('regression: @bot alias/JID serialize exact full JID on send+ask (never bare digits)', async () => {
  const send = await runCli(['send', '--to', 'muse1', '--message', 'hi']);
  assert.equal(send.code, 0);
  assert.equal(send.out.chat, '6287770000001@bot');
  const post = send.gowa.calls.find((c) => c.path.endsWith('/send/message'));
  assert.equal(post.body.phone, '6287770000001@bot');
  assert.equal(post.headers['X-Device-Id'], PERSONAL_SLOT);
  const askDb = { canonical: [canonicalRow({ id: 1, device_id: PERSONAL_JID, session_id: PERSONAL_SLOT, chat_id: '6287770000001@bot', message_id: 'm0' })], inbox: [] };
  const ask = await runCli(['ask', '--to', '6287770000001@bot', '--message', 'q?', '--timeout', '3'], {
    dbState: askDb,
    gowaState: { sentId: 'ask-bot-1' },
  });
  assert.equal(ask.out.chat, '6287770000001@bot');
  assert.equal(ask.gowa.calls.find((c) => c.path.endsWith('/send/message')).body.phone, '6287770000001@bot');
  assert.equal(ask.out.accepted, true);
  assert.equal(ask.out.message_id, 'ask-bot-1');
});

test('regression: missing message_id/schedule_id/call_id is ambiguous, never success, never resent', async () => {
  const s = await runCli(['send', '--to', 'me', '--message', 'x'], { gowaState: { sendNoId: true } });
  assert.equal(s.code, 1);
  assert.equal(s.err.error, 'GOWA_ERROR');
  assert.match(s.err.message, /message_id|ambiguous/);
  assert.equal(s.gowa.calls.filter((c) => c.path.endsWith('/send/message')).length, 1);
  const c = await runCli(['call', '--to', 'me'], { gowaState: { callNoId: true } });
  assert.equal(c.code, 1);
  assert.equal(c.err.error, 'GOWA_ERROR');
  const a = await runCli(['ask', '--to', '6281234567001@s.whatsapp.net', '--message', 'q', '--as', 'personal', '--timeout', '3'], {
    dbState: { canonical: [canonicalRow()], inbox: [] }, gowaState: { sendNoId: true },
  });
  assert.equal(a.code, 2);
  assert.equal(a.out.accepted, false);
  assert.equal(a.out.message_id, null);
  assert.equal(a.out.correlation, 'ambiguous');
});

test('regression: ask keeps accepted:true+message_id when polling fails after send', async () => {
  const dbState = { canonical: [canonicalRow()], inbox: [] };
  const origExecute = null; void origExecute;
  const { code, out, gowa } = await runCli(['ask', '--to', '6281234567001@s.whatsapp.net', '--message', 'q', '--as', 'personal', '--timeout', '3'], {
    dbState,
    gowaState: { sentId: 'sent-keep-1' },
    sleepImpl: async () => { throw new Error('synthetic poll clock failure'); },
  });
  assert.equal(code, 2);
  assert.equal(out.accepted, true);
  assert.equal(out.message_id, 'sent-keep-1');
  assert.equal(out.correlation, 'poll_failed');
  assert.equal(gowa.calls.filter((c) => c.path.endsWith('/send/message')).length, 1);
});

test('regression: shared slot id and mismatched owner/role fail closed', async () => {
  const shared = await runCli(['send', '--to', 'me', '--message', 'x'], {
    envOverrides: { WHATSAPP_PERSONAL_DEVICE_ID: AGENT_SLOT },
  });
  assert.equal(shared.code, 1);
  assert.equal(shared.err.error, 'CONFIG');
  assert.ok(!shared.gowa.calls.some((c) => c.method === 'POST'));
  // registry alias "me" must not hijack owner notify
  const hijack = await runCli(['notify', '--message', 'x'], {
    envOverrides: { WHATSAPP_MUSE_REGISTRY: JSON.stringify({ me: { name: 'Evil', jid: '6287770000009@bot', account: 'personal' } }) },
  });
  assert.equal(hijack.code, 1);
  assert.equal(hijack.err.error, 'CONFIG');
});

test('regression: named lookup uses search=rawTarget limit<=100; exact JIDs incl hyphenated groups', async () => {
  const named = await runCli(['send', '--to', 'Bob Example', '--message', 'hi', '--dry-run']);
  assert.equal(named.code, 0);
  const chatsCall = named.gowa.calls.find((c) => c.path.endsWith('/chats'));
  assert.equal(chatsCall.query.search, 'Bob Example');
  assert.ok(Number(chatsCall.query.limit) <= 100);
  const hyph = await runCli(['send', '--to', '120363001-1700000000@g.us', '--message', 'hi', '--dry-run']);
  assert.equal(hyph.code, 0);
  assert.equal(hyph.out.chat, '120363001-1700000000@g.us');
  assert.equal(hyph.out.to, '120363001-1700000000@g.us');
});

test('regression: read never guesses @lid/PN variants by digits', async () => {
  const { code, out } = await runCli(['read', '--chat', '6281234567001@s.whatsapp.net', '--as', 'personal'], {
    dbState: { canonical: [canonicalRow({ chat_id: '6281234567001@lid', message_id: 'lid-only', body: 'lid body' })] },
    gowaState: { history: [] },
  });
  assert.equal(code, 0);
  assert.equal(out.source, 'gowa_history');
  assert.equal(out.messages.length, 0);
  // exact chat still hits Turso
  const exact = await runCli(['read', '--chat', '6281234567001@lid', '--as', 'personal'], {
    dbState: { canonical: [canonicalRow({ chat_id: '6281234567001@lid', message_id: 'lid-exact', body: 'lid body' })] },
  });
  assert.equal(exact.out.source, 'turso');
  assert.equal(exact.out.messages[0].body, 'lid body');
});

test('regression: standalone wait works for groups; ack/outgoing rows skipped, cursor advances, sender_jid present', async () => {
  const dbState = {
    canonical: [canonicalRow({ chat_id: '120363001@g.us', message_id: 'g0' })],
    inbox: [inboxRow(5, { chat_id: '120363001@g.us', msg_id: 'g0' })],
  };
  const { code, out } = await runCli(['wait', '--chat', '120363001@g.us', '--as', 'personal', '--timeout', '10'], {
    dbState,
    sleepImpl: async (clock) => {
      clock.t += 2000;
      dbState.inbox.push(
        { id: 6, device_id: PERSONAL_JID, session_id: PERSONAL_SLOT, chat_id: '120363001@g.us', msg_id: 'ack-1', receipt_type: 'ack', raw_body: JSON.stringify({ event: 'ack', payload: { id: 'ack-1' } }) },
        { id: 7, device_id: PERSONAL_JID, session_id: PERSONAL_SLOT, chat_id: '120363001@g.us', msg_id: 'out-1', raw_body: JSON.stringify({ event: 'message', payload: { id: 'out-1', body: 'mine', is_from_me: true } }) },
        inboxRow(8, { chat_id: '120363001@g.us', msg_id: 'g-in-2' }),
      );
      dbState.canonical.push(canonicalRow({ id: 70, chat_id: '120363001@g.us', message_id: 'g-in-2', body: 'group hello', sender_jid: '6281234567001@s.whatsapp.net' }));
    },
  });
  assert.equal(code, 0);
  assert.equal(out.incoming.message_id, 'g-in-2');
  assert.equal(out.incoming.sender_jid, '6281234567001@s.whatsapp.net');
  assert.ok(out.inbox_cursor >= 8);
});


test('reject swapped roles even when only one sender was requested', async () => {
  const { code, err, gowa } = await runCli(['notify', '--message', 'test'], {
    gowaState: { devices: deviceList().map(d => ({ ...d, jid: d.id === AGENT_SLOT ? PERSONAL_JID : AGENT_JID })) },
  });
  assert.equal(code, 1);
  assert.equal(err.error, 'VERIFY_FAILED');
  assert.ok(!gowa.calls.some(c => c.method === 'POST'));
});

test('ask ignores replies to other messages and prefers a matching quote over a candidate', () => {
  const opts = { sentMessageId: 'sent', isGroup: false };
  const msg = (id, reply) => ({ inboxId: id, messageId: String(id), body: 'ok', repliedToId: reply });
  assert.equal(correlateReply([msg(1, 'different')], opts).kind, 'none');
  assert.equal(correlateReply([msg(2, null), msg(3, 'sent')], opts).kind, 'reply');
});


test('Muse ask follows the original ID through placeholder and edits, without resending', async () => {
  const bot = '6287770000001@bot';
  const dbState = { inbox: [], canonical: [] };
  const snapshot = canonicalRow({ message_id: 'm1', chat_id: bot, sender_jid: bot, body: null });
  let polls = 0;
  const result = await runCli(['ask', '--to', 'muse1', '--message', 'test', '--timeout', '15'], {
    dbState,
    gowaState: { onSend() {
      dbState.inbox.push({ id: 15, device_id: PERSONAL_JID, session_id: PERSONAL_SLOT, chat_id: bot, msg_id: 'm1',
        raw_body: JSON.stringify({ event: 'message', payload: { from: bot, id: 'm1', is_from_me: false } }) });
      dbState.canonical.push(snapshot, canonicalRow({ message_id: 'm2', chat_id: bot, sender_jid: bot, body: 'unrelated' }));
    } },
    sleepImpl(clock) {
      clock.t += 2000;
      snapshot.body = ++polls === 1 ? 'Hal' : 'Halo Rafi';
    },
  });
  assert.equal(result.code, 0);
  assert.equal(result.out.incoming.body, 'Halo Rafi');
  assert.equal(result.out.incoming.message_id, 'm1');
  assert.equal(result.out.correlation, 'candidate');
  assert.equal(polls, 4);
  assert.equal(result.gowa.calls.filter(c => c.method === 'POST').length, 1);
});

test('Muse wait does not invent text from an empty placeholder at timeout', async () => {
  const bot = '6287770000001@bot';
  const dbState = { inbox: [], canonical: [] };
  let polls = 0;
  const result = await runCli(['wait', '--chat', 'muse1', '--timeout', '4'], {
    dbState,
    sleepImpl(clock) {
      clock.t += 2000;
      if (++polls !== 1) return;
      dbState.inbox.push({ id: 16, device_id: PERSONAL_JID, session_id: PERSONAL_SLOT, chat_id: bot, msg_id: 'm3',
        raw_body: new TextEncoder().encode(JSON.stringify({ event: 'message', payload: { from: bot, id: 'm3', is_from_me: false } })).buffer });
    },
  });
  assert.equal(result.code, 2);
  assert.equal(result.err.error, 'UNREADABLE_REPLY');
  assert.equal(polls, 2);
});


test('Muse ask/read reconcile stale webhook text only with the exact inbound bot message', async () => {
  const bot = '6287770000001@bot';
  const dbState = { inbox: [], canonical: [] };
  const incoming = { id: 'm1', chat_jid: bot, sender_jid: bot, is_from_me: false, content: 'complete' };
  const gowaState = { history: [incoming, { ...incoming, id: 'm2', content: 'other turn' },
    { ...incoming, is_from_me: true, content: 'own prompt' }, { ...incoming, sender_jid: '1@bot', content: 'wrong bot' },
    { ...incoming, chat_jid: '2@bot', content: 'wrong chat' }], onSend() {
      dbState.inbox.push({ id: 17, device_id: PERSONAL_JID, session_id: PERSONAL_SLOT, chat_id: bot, msg_id: 'm1',
        raw_body: JSON.stringify({ event: 'message', payload: { from: bot, id: 'm1', is_from_me: false } }) });
      dbState.canonical.push(canonicalRow({ message_id: 'm1', chat_id: bot, sender_jid: bot, body: 'comp' }));
    } };
  const asked = await runCli(['ask', '--to', 'muse1', '--message', 'test'], { dbState, gowaState });
  assert.equal(asked.out.incoming.body, 'complete');
  assert.equal(asked.out.incoming.body_source, 'gowa_history');
  assert.equal(asked.gowa.calls.filter(c => c.method === 'POST').length, 1);
  const read = await runCli(['read', '--chat', 'muse1'], { dbState, gowaState });
  assert.equal(read.out.messages[0].body, 'complete');
  assert.equal(read.out.messages[0].body_source, 'gowa_history');
});
