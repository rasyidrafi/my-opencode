#!/usr/bin/env bun
// Unified WhatsApp CLI: Turso reads (canonical_messages), GOWA writes,
// webhook_inbox polling for wait/ask. Machine-readable JSON on stdout;
// structured JSON errors on stderr. Never retries a write automatically.
//
//   bun --install=auto wa.ts <command> ... --help
//
// All guards/routing live in wa-core.ts (pure, unit-tested). This file only
// wires env, fetch (no redirects, timeouts, Basic Auth), and the pinned
// Turso client into that core. No receipts are ever sent; reads never call
// POST /message/{id}/read.

import type { Account, Command, ParsedArgs, ResolvedTarget, SlotInfo } from './wa-core.ts';
import {
  assertLoggedIn,
  candidateDigits,
  classifyTarget,
  correlateReply,
  DEFAULT_TIMEOUT_SECONDS,
  fail,
  gowaErrorMessage,
  helpText,
  isAuthFailure,
  isGroupChat,
  normalizeDeviceId,
  normalizePhoneDigits,
  parseArgs,
  parseMuseRegistry,
  pickCandidate,
  pinDbIdentity,
  REQUEST_TIMEOUT_MS,
  resolveAccount,
  resolveMuseAlias,
  resolveSlots,
  validateSchedule,
  WaError,
} from './wa-core.ts';

export interface EnvDeps {
  env: Record<string, string | undefined>;
  fetchFn: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  /** Opens the read-only Turso client lazily (keeps --help offline). */
  openDb: () => Promise<TursoDb>;
}

export interface TursoDb {
  execute(query: { sql: string; args?: unknown[] }): Promise<{ rows: Record<string, unknown>[]; columns: string[] }>;
  close(): void;
}

export interface CmdResult {
  status: number;
  payload: Record<string, unknown>;
}

const POLL_INTERVAL_MS = 2_000;
const WRITE_COMMANDS: ReadonlySet<Command> = new Set(['send', 'notify', 'call', 'ask']);

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildAuthHeader(username: string, password: string): string {
  const raw = `${username}:${password}`;
  // Buffer is available under both Bun and Node; avoid btoa Buffer divergence.
  const encoded =
    typeof Buffer !== 'undefined' ? Buffer.from(raw, 'utf8').toString('base64') : btoa(raw);
  return `Basic ${encoded}`;
}

export function realEnvDeps(): EnvDeps {
  return {
    env: process.env,
    fetchFn: fetch,
    sleep: sleepDefault,
    now: () => new Date(),
    async openDb(): Promise<TursoDb> {
      const url = process.env.WHATSAPP_DB_URL;
      const authToken = process.env.WHATSAPP_DB_AUTH_TOKEN;
      if (!url || !authToken) {
        fail('CONFIG', 'WHATSAPP_DB_URL and WHATSAPP_DB_AUTH_TOKEN must be set for database reads.');
      }
      if (!url!.startsWith('turso://')) {
        fail('CONFIG', 'WHATSAPP_DB_URL must be a turso:// URL.');
      }
      // Pinned SDK, fetched into Bun's cache on first use (same pin as read-messages.ts).
      const mod = (await import('@tursodatabase/serverless@1.4.1/compat')) as {
        createClient: (args: { url: string; authToken: string }) => {
          execute: (q: { sql: string; args?: unknown[] }) => Promise<{ rows: unknown[][]; columns: string[] }>;
          close: () => void;
        };
      };
      const client = mod.createClient({ url: url!, authToken: authToken! });
      return {
        async execute(query) {
          const result = await client.execute(query);
          return {
            columns: result.columns,
            rows: result.rows.map((row) =>
              Object.fromEntries(result.columns.map((name, i) => [name, row[i]])),
            ),
          };
        },
        close: () => client.close(),
      };
    },
  };
}

interface Config {
  baseUrl: string;
  username: string;
  password: string;
  agentSlot: string;
  personalSlot: string;
  ownerDigits: string | null;
  registry: Map<string, import('./wa-core.ts').RegistryEntry>;
}

function readConfig(env: Record<string, string | undefined>): Config {
  const baseUrl = (env.GOWA_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const username = env.GOWA_USERNAME ?? '';
  const password = env.GOWA_PASSWORD ?? '';
  const missing = [
    ['GOWA_BASE_URL', baseUrl],
    ['GOWA_USERNAME', username],
    ['GOWA_PASSWORD', password],
  ]
    .filter(([, v]) => v === '')
    .map(([k]) => k);
  if (missing.length > 0) {
    fail('CONFIG', `Missing required environment variable(s): ${missing.join(', ')}.`);
  }
  let parsedBase: URL;
  try {
    parsedBase = new URL(baseUrl);
  } catch {
    fail('CONFIG', 'GOWA_BASE_URL is not a valid URL.');
  }
  if (parsedBase!.protocol !== 'http:' && parsedBase!.protocol !== 'https:') {
    fail('CONFIG', 'GOWA_BASE_URL must use http or https.');
  }
  const agentSlot = (env.WHATSAPP_AGENT_DEVICE_ID ?? '').trim();
  const personalSlot = (env.WHATSAPP_PERSONAL_DEVICE_ID ?? '').trim();
  if (agentSlot === '' && personalSlot === '') {
    fail(
      'CONFIG',
      'Set WHATSAPP_AGENT_DEVICE_ID and/or WHATSAPP_PERSONAL_DEVICE_ID to the GOWA device slots.',
    );
  }
  const ownerRaw = (env.WHATSAPP_OWNER_PHONE ?? '').trim();
  let ownerDigits: string | null = null;
  if (ownerRaw !== '') {
    ownerDigits = normalizePhoneDigits(ownerRaw);
    if (!ownerDigits) {
      fail('CONFIG', 'WHATSAPP_OWNER_PHONE must be international digits (optionally +…) or Indonesian 08… form.');
    }
  }
  const registry = parseMuseRegistry(env.WHATSAPP_MUSE_REGISTRY);
  return {
    baseUrl,
    username,
    password,
    agentSlot,
    personalSlot,
    ownerDigits,
    registry,
  };
}

// ---------------------------------------------------------------------------
// GOWA client

type GowaCall = {
  status: number;
  envelope: import('./wa-core.ts').GowaEnvelope;
  text: string;
};

class GowaClient {
  cfg: Config;
  fetchFn: typeof fetch;
  constructor(cfg: Config, fetchFn: typeof fetch) {
    this.cfg = cfg;
    this.fetchFn = fetchFn;
  }

  url(path: string): string {
    return `${this.cfg.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  }

  async request(
    method: string,
    path: string,
    opts: { slotId?: string; query?: Record<string, string>; body?: unknown; timeoutMs?: number } = {},
  ): Promise<GowaCall> {
    const url = new URL(this.url(path));
    if (opts.query) {
      for (const [key, value] of Object.entries(opts.query)) url.searchParams.set(key, value);
    }
    const headers: Record<string, string> = {
      Authorization: buildAuthHeader(this.cfg.username, this.cfg.password),
      Accept: 'application/json',
    };
    if (opts.slotId !== undefined) headers['X-Device-Id'] = opts.slotId;
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await this.fetchFn(url.toString(), {
        method,
        headers,
        body,
        redirect: 'error',
        signal: controller.signal,
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'AbortError') {
        fail('TIMEOUT', `GOWA ${method} ${path} timed out.`);
      }
      fail('GOWA_ERROR', `GOWA ${method} ${path} request failed (network).`);
    } finally {
      clearTimeout(timer);
    }
    const text = await response.text();
    let envelope: import('./wa-core.ts').GowaEnvelope = {};
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      envelope = { code: parsed.code, message: parsed.message, results: parsed.results };
    } catch {
      envelope = {};
    }
    return { status: response!.status, envelope, text };
  }

  async get(
    path: string,
    opts: { slotId?: string; query?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<GowaCall> {
    return this.request('GET', path, opts);
  }

  async post(
    path: string,
    body: unknown,
    opts: { slotId?: string } = {},
  ): Promise<GowaCall> {
    return this.request('POST', path, { ...opts, body });
  }
}

function gowaFail(call: GowaCall, what: string): never {
  if (isAuthFailure(call.status, call.envelope.code)) {
    fail('GOWA_ERROR', `${what} failed: authentication rejected (check GOWA_USERNAME/GOWA_PASSWORD).`);
  }
  fail('GOWA_ERROR', gowaErrorMessage(call.status, call.text, what));
}

function asResults<T>(call: GowaCall, what: string): T {
  if (call.status < 200 || call.status >= 300 || call.envelope.code !== 'SUCCESS') gowaFail(call, what);
  return call.envelope.results as T;
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

// ---------------------------------------------------------------------------
// Slot + target helpers

/** Shared-slot fail-closed check: both env slots pointing at one device
 * must never send as the wrong person. */
function assertNoSharedSlot(cfg: Config): void {
  if (cfg.agentSlot !== '' && cfg.personalSlot !== '' && cfg.agentSlot === cfg.personalSlot) {
    fail('CONFIG', `WHATSAPP_AGENT_DEVICE_ID and WHATSAPP_PERSONAL_DEVICE_ID resolve to the same GOWA slot "${cfg.agentSlot}"; refusing to send as the wrong person.`);
  }
}

async function loadSlots(gowa: GowaClient, cfg: Config, needed: Account[]): Promise<Map<Account, SlotInfo>> {
  assertNoSharedSlot(cfg);
  // Resolve ONLY the needed accounts: an unpaired/unconfigured other account
  // must not block a verified send on this one (and never silently switch).
  const configured: { account: Account; slotId: string }[] = [];
  for (const account of needed) {
    const slotId = account === 'agent' ? cfg.agentSlot : cfg.personalSlot;
    if (slotId !== '') configured.push({ account, slotId });
  }
  const list = configured;
  if (list.length === 0) return new Map();
  const call = await gowa.get('/devices');
  const devices = asResults<import('./wa-core.ts').DeviceListEntry[]>(call, 'GET /devices');
  if (!Array.isArray(devices)) fail('GOWA_ERROR', 'GET /devices returned an unexpected shape.');
  const slots = resolveSlots(list, devices);
  if (cfg.ownerDigits) {
    for (const { account, jid } of slots.values()) {
      const isOwner = jid.split(/[:@]/)[0] === cfg.ownerDigits;
      if (isOwner !== (account === 'personal')) {
        fail('VERIFY_FAILED', `The ${account} slot conflicts with WHATSAPP_OWNER_PHONE. Verify the account mapping.`);
      }
    }
  }
  return slots;
}

async function assertSlotLive(
  gowa: GowaClient,
  slot: SlotInfo,
): Promise<void> {
  const call = await gowa.get('/app/status', { slotId: slot.slotId });
  const status = asResults<{ is_connected?: unknown; is_logged_in?: unknown }>(call, 'GET /app/status');
  assertLoggedIn(status, slot.account);
}

async function fetchContacts(gowa: GowaClient, slotId: string): Promise<{ jid: string; name?: string }[]> {
  const call = await gowa.get('/user/my/contacts', { slotId });
  const results = asResults<{ data?: unknown }>(call, 'GET /user/my/contacts');
  const out: { jid: string; name?: string }[] = [];
  for (const row of asArray(results?.data)) {
    const jid = asString(row.jid);
    if (!jid) continue;
    const name = asString(row.name) ?? undefined;
    out.push(name ? { jid, name } : { jid });
  }
  return out;
}

async function fetchChats(gowa: GowaClient, slotId: string, search?: string, limit = 100, offset = 0): Promise<{ jid: string; name?: string }[]> {
  const query: Record<string, string> = { limit: String(Math.min(Math.max(limit, 1), 100)), offset: String(offset) };
  if (search !== undefined && search !== '') query.search = search;
  const call = await gowa.get('/chats', { slotId, query });
  const results = asResults<{ data?: unknown }>(call, 'GET /chats');
  const out: { jid: string; name?: string }[] = [];
  for (const row of asArray(results?.data)) {
    const jid = asString(row.jid);
    if (!jid) continue;
    const name = asString(row.name) ?? undefined;
    out.push(name ? { jid, name } : { jid });
  }
  return out;
}

/** Named-target chat lookup: exact raw target as search=, limit 100 per page
 * (GOWA /chats max is 100), safe pagination. Never guesses across variants. */
async function fetchChatsForName(gowa: GowaClient, slotId: string, rawName: string): Promise<{ jid: string; name?: string }[]> {
  const all: { jid: string; name?: string }[] = [];
  const PAGE = 100;
  for (let offset = 0; offset <= 500; offset += PAGE) {
    const page = await fetchChats(gowa, slotId, rawName, PAGE, offset);
    all.push(...page);
    if (page.length < PAGE) break;
  }
  return all;
}

interface TargetResolution {
  account: Account;
  slot: SlotInfo;
  phone: string;
  chatJid: string;
  target: ResolvedTarget;
}

/**
 * Resolve account + destination JID for --to/--chat.
 * Order: Muse alias (pins account) -> me/JID/phone (account by rules) ->
 * exact name lookup on the routed account only (never implicit personal use
 * for unknown contacts: if routing says agent, lookup happens on agent).
 */
async function resolveDestination(
  gowa: GowaClient,
  cfg: Config,
  args: ParsedArgs,
  rawTarget: string,
  opts: {
    command: Command;
    replyAccount?: Account | null;
    // For ask with a Muse alias, polling must use the pinned account.
    forceAccount?: Account;
  },
): Promise<TargetResolution> {
  const muse = resolveMuseAlias(rawTarget, cfg.registry);
  let classified: ResolvedTarget | null = null;
  if (!muse) classified = classifyTarget(rawTarget, cfg.ownerDigits);

  // Mismatched owner/role: a configured @bot JID/alias pinned to another
  // account must reject a conflicting --as/forceAccount, never reroute.
  if (muse && opts.forceAccount && opts.forceAccount !== muse.museEntry!.account) {
    fail('USAGE', `Muse alias is configured for account "${muse.museEntry!.account}"; account "${opts.forceAccount}" conflicts.`);
  }

  let account: Account;
  if (muse) {
    account = resolveAccount({
      command: opts.command,
      explicit: args.asAccount,
      replyId: args.replyId,
      replyAccount: opts.replyAccount,
      museEntry: muse.museEntry,
      defaultForNew: 'agent',
      defaultForRead: 'personal',
    });
  } else if (opts.forceAccount) {
    // forceAccount only for non-muse targets (ask polling reuses send account).
    if (args.asAccount && args.asAccount !== opts.forceAccount) {
      fail('USAGE', `--as ${args.asAccount} conflicts with the established account "${opts.forceAccount}".`);
    }
    account = opts.forceAccount;
  } else {
    account = resolveAccount({
      command: opts.command,
      explicit: args.asAccount,
      replyId: args.replyId,
      replyAccount: opts.replyAccount,
      defaultForNew: 'agent',
      defaultForRead: 'personal',
    });
  }

  const slots = await loadSlots(gowa, cfg, [account]);
  const slot = slots.get(account);
  if (!slot) fail('CONFIG', `No GOWA slot configured for account "${account}".`);

  if (muse) {
    return { account, slot: slot!, phone: muse.phone, chatJid: muse.jid!, target: muse };
  }
  if (classified) {
    const chatJid = classified.jid ?? `${classified.digits}@s.whatsapp.net`;
    return { account, slot: slot!, phone: classified.phone, chatJid, target: classified };
  }

  // Named target: exact match only, on the routed account. Both lists are
  // fetched so a contact/chat collision on the same JID resolves cleanly and
  // different JIDs are reported ambiguous.
  const [contacts, chats] = await Promise.all([fetchContacts(gowa, slot!.slotId), fetchChatsForName(gowa, slot!.slotId, rawTarget)]);
  const picked = pickCandidate(contacts, chats, rawTarget);
  const target: ResolvedTarget = {
    phone: picked.jid,
    jid: picked.jid,
    digits: candidateDigits(picked.jid),
    via: picked.via,
  };
  return { account, slot: slot!, phone: picked.jid, chatJid: picked.jid, target };
}

// ---------------------------------------------------------------------------
// Database helpers

const MESSAGE_FIELDS =
  'id, device_id, session_id, chat_id, message_id, chat_lid, message_timestamp, timeline_timestamp, is_from_me, sender_jid, sender_lid, sender_display_name, from_name, body, replied_to_id, quoted_body, replied_to_sender, replied_to_sender_lid';

function inPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

async function pinnedIdentity(
  db: TursoDb,
  slot: SlotInfo,
): Promise<import('./wa-core.ts').PinnedDbIdentity> {
  const variants = [slot.jid, slot.jid.split('@')[0] ?? '', `${slot.jid.split('@')[0] ?? ''}@s.whatsapp.net`].filter(
    (v, i, arr) => v !== '' && arr.indexOf(v) === i,
  );
  let observed: { deviceId: string; sessionId: string }[] = [];
  try {
    const result = await db.execute({
      sql: `SELECT DISTINCT device_id, session_id FROM (\n        SELECT device_id, session_id FROM canonical_messages WHERE device_id IN (${inPlaceholders(variants.length)})\n        UNION ALL SELECT device_id, session_id FROM webhook_inbox WHERE device_id IN (${inPlaceholders(variants.length)})\n      )`,
      args: [...variants, ...variants],
    });
    observed = result.rows.map((row) => ({
      deviceId: typeof row.device_id === 'string' ? row.device_id : '',
      sessionId: typeof row.session_id === 'string' ? row.session_id : '',
    }));
  } catch {
    fail('DB_ERROR', 'WhatsApp database query failed; check the read-only token, URL, network, and schema.');
  }
  return pinDbIdentity(slot, observed);
}

async function dbQuery(
  db: TursoDb,
  sql: string,
  args: unknown[],
): Promise<Record<string, unknown>[]> {
  try {
    const result = await db.execute({ sql, args });
    return result.rows;
  } catch {
    fail('DB_ERROR', 'WhatsApp database query failed; check the read-only token, URL, network, and schema.');
  }
}

function normalizeMessage(row: Record<string, unknown>): Record<string, unknown> {
  const isFromMeRaw = row.is_from_me;
  return {
    id: row.id ?? null,
    device_id: row.device_id ?? null,
    session_id: row.session_id ?? null,
    chat_id: row.chat_id ?? null,
    message_id: row.message_id ?? null,
    chat_lid: row.chat_lid ?? null,
    message_timestamp: row.message_timestamp ?? null,
    timeline_timestamp: row.timeline_timestamp ?? null,
    is_from_me: isFromMeRaw === null || isFromMeRaw === undefined ? null : Number(isFromMeRaw) === 1,
    sender_jid: row.sender_jid ?? null,
    sender_lid: row.sender_lid ?? null,
    sender_display_name: row.sender_display_name ?? null,
    from_name: row.from_name ?? null,
    body: row.body ?? null,
    replied_to_id: row.replied_to_id ?? null,
    quoted_body: row.quoted_body ?? null,
    replied_to_sender: row.replied_to_sender ?? null,
    replied_to_sender_lid: row.replied_to_sender_lid ?? null,
  };
}

// ---------------------------------------------------------------------------
// Command handlers

async function handleAccounts(deps: EnvDeps, args: ParsedArgs): Promise<CmdResult> {
  const cfg = readConfig(deps.env);
  const gowa = new GowaClient(cfg, deps.fetchFn);
  const wanted: Account[] = args.asAccount
    ? [args.asAccount]
    : (['agent', 'personal'] as Account[]).filter(
        (a) => (a === 'agent' ? cfg.agentSlot : cfg.personalSlot) !== '',
      );
  const slots = await loadSlots(gowa, cfg, wanted);
  const db = await deps.openDb();
  try {
    const derived = new Map<string, { owners: Set<Account>; sessions: Set<string> }>();
    for (const slot of slots.values()) {
      deriveAccountsFromSlots(slot, derived);
    }
    const rows = await dbQuery(
      db,
      'SELECT device_id, session_id, COUNT(*) AS message_count, MAX(timeline_timestamp) AS latest FROM canonical_messages GROUP BY device_id, session_id ORDER BY latest DESC LIMIT 100',
      [],
    );
    const accounts = rows.map((row) => normalizeAccountRow(row, derived));
    return { status: 0, payload: { ok: true, command: 'accounts', accounts } };
  } finally {
    db.close();
  }
}

function deriveAccountsFromSlots(
  slot: SlotInfo,
  derived: Map<string, { owners: Set<Account>; sessions: Set<string> }>,
): void {
  const keys = [slot.jid, slot.jid.split('@')[0] ?? '', `${slot.jid.split('@')[0] ?? ''}@s.whatsapp.net`].filter(
    (v) => v !== '',
  );
  for (const key of keys) {
    const entry = derived.get(key) ?? { owners: new Set<Account>(), sessions: new Set<string>() };
    entry.owners.add(slot.account);
    entry.sessions.add(slot.slotId);
    derived.set(key, entry);
  }
}

function normalizeAccountRow(
  row: Record<string, unknown>,
  derived: Map<string, { owners: Set<Account>; sessions: Set<string> }>,
): Record<string, unknown> {
  const deviceId = typeof row.device_id === 'string' ? row.device_id : '';
  const normalized = normalizeDeviceId(deviceId);
  const match =
    derived.get(deviceId) ?? derived.get(normalized) ?? derived.get(`${deviceId.split('@')[0] ?? ''}@s.whatsapp.net`);
  const owners = match ? [...match.owners] : [];
  return {
    device_id: deviceId || null,
    session_id: typeof row.session_id === 'string' ? row.session_id : null,
    // Derived from verified GOWA slots only; never guessed from the owner phone.
    accounts: owners,
    message_count: Number(row.message_count ?? 0),
    latest: typeof row.latest === 'string' ? row.latest : null,
  };
}

async function handleChats(deps: EnvDeps, args: ParsedArgs): Promise<CmdResult> {
  const cfg = readConfig(deps.env);
  const gowa = new GowaClient(cfg, deps.fetchFn);
  const account = resolveAccount({
    command: 'chats',
    explicit: args.asAccount,
    defaultForNew: 'agent',
    defaultForRead: 'personal',
  });
  const slots = await loadSlots(gowa, cfg, [account]);
  const slot = slots.get(account)!;
  const db = await deps.openDb();
  try {
    const identity = await pinnedIdentity(db, slot);
    const limit = args.limit ?? 50;
    const rows = await dbQuery(
      db,
      `SELECT chat_id, session_id, COUNT(*) AS message_count, MAX(timeline_timestamp) AS latest
       FROM canonical_messages
       WHERE device_id IN (${inPlaceholders(identity.deviceIds.length)}) AND session_id IN (${inPlaceholders(identity.sessionIds.length)})
       GROUP BY chat_id, session_id ORDER BY latest DESC LIMIT ?`,
      [...identity.deviceIds, ...identity.sessionIds, limit],
    );
    const chats = rows.map((row) => ({
      chat_id: typeof row.chat_id === 'string' ? row.chat_id : null,
      session_id: typeof row.session_id === 'string' ? row.session_id : null,
      message_count: Number(row.message_count ?? 0),
      latest: typeof row.latest === 'string' ? row.latest : null,
    }));
    return { status: 0, payload: { ok: true, command: 'chats', account, chats } };
  } finally {
    db.close();
  }
}

async function handleRecent(deps: EnvDeps, args: ParsedArgs): Promise<CmdResult> {
  const cfg = readConfig(deps.env);
  const gowa = new GowaClient(cfg, deps.fetchFn);
  const account = resolveAccount({
    command: 'recent',
    explicit: args.asAccount,
    defaultForNew: 'agent',
    defaultForRead: 'personal',
  });
  const slots = await loadSlots(gowa, cfg, [account]);
  const slot = slots.get(account)!;
  const db = await deps.openDb();
  try {
    const identity = await pinnedIdentity(db, slot);
    const limit = args.limit ?? 5;
    const rows = await dbQuery(
      db,
      `SELECT ${MESSAGE_FIELDS} FROM canonical_messages
       WHERE device_id IN (${inPlaceholders(identity.deviceIds.length)}) AND session_id IN (${inPlaceholders(identity.sessionIds.length)})
       ORDER BY timeline_timestamp DESC, id DESC LIMIT ?`,
      [...identity.deviceIds, ...identity.sessionIds, limit],
    );
    return {
      status: 0,
      payload: { ok: true, command: 'recent', account, messages: rows.map(normalizeMessage) },
    };
  } finally {
    db.close();
  }
}

async function resolveChatJidForRead(
  deps: EnvDeps,
  gowa: GowaClient,
  cfg: Config,
  args: ParsedArgs,
  rawChat: string,
): Promise<{ slot: SlotInfo; identity: import('./wa-core.ts').PinnedDbIdentity; chatJid: string; db: TursoDb }> {
  const dest = await resolveDestination(gowa, cfg, args, rawChat, { command: args.command });
  const db = await deps.openDb();
  const identity = await pinnedIdentity(db, dest.slot);
  return { slot: dest.slot, identity, chatJid: dest.chatJid, db };
}

// Exact chat only: never infer @lid/PN/group/@bot variants by matching digits.
// A proven mapping (canonical chat_lid equals the requested chat, or the
// stored chat_id equals an exact stored mapping) is out of scope here; reads
// use the exact resolved/displayed JID only.

async function handleRead(deps: EnvDeps, args: ParsedArgs): Promise<CmdResult> {
  const cfg = readConfig(deps.env);
  const gowa = new GowaClient(cfg, deps.fetchFn);
  const resolved = await resolveChatJidForRead(deps, gowa, cfg, args, args.chat!);
  const { db, identity, chatJid, slot } = resolved;
  try {
    const limit = args.limit ?? 5;
    const rows = await dbQuery(
      db,
      `SELECT ${MESSAGE_FIELDS} FROM canonical_messages
       WHERE device_id IN (${inPlaceholders(identity.deviceIds.length)}) AND session_id IN (${inPlaceholders(identity.sessionIds.length)})
         AND chat_id = ?
       ORDER BY timeline_timestamp DESC, id DESC LIMIT ?`,
      [...identity.deviceIds, ...identity.sessionIds, chatJid, limit],
    );
    if (rows.length > 0) {
      const messages = rows.map(normalizeMessage);
      const snapshots = await museSnapshots(gowa, slot.slotId, chatJid, Math.max(5, limit));
      for (const row of messages) {
        if (row.is_from_me !== false || row.sender_jid !== chatJid || typeof row.message_id !== 'string') continue;
        const body = snapshots.get(row.message_id);
        if (body && body !== row.body) {
          row.body = body;
          row.body_source = 'gowa_history';
        }
      }
      return {
        status: 0,
        payload: { ok: true, command: 'read', account: slot.account, chat: chatJid, source: 'turso', messages },
      };
    }
    // DB miss: fall back to GOWA history (read-only; never sends a receipt).
    const fallback = await fetchGowaHistory(gowa, slot.slotId, chatJid, limit);
    return {
      status: 0,
      payload: {
        ok: true,
        command: 'read',
        account: slot.account,
        chat: chatJid,
        source: 'gowa_history',
        note: 'No canonical_messages rows for this chat; showing GOWA history.',
        messages: fallback,
      },
    };
  } finally {
    db.close();
  }
}

async function handleSearch(deps: EnvDeps, args: ParsedArgs): Promise<CmdResult> {
  const cfg = readConfig(deps.env);
  const gowa = new GowaClient(cfg, deps.fetchFn);
  const resolved = await resolveChatJidForRead(deps, gowa, cfg, args, args.chat!);
  const { db, identity, chatJid, slot } = resolved;
  try {
    const limit = args.limit ?? 5;
    const pattern = `%${args.query!.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await dbQuery(
      db,
      `SELECT ${MESSAGE_FIELDS} FROM canonical_messages
       WHERE device_id IN (${inPlaceholders(identity.deviceIds.length)}) AND session_id IN (${inPlaceholders(identity.sessionIds.length)})
         AND chat_id = ? AND body LIKE ? ESCAPE '\\'
       ORDER BY timeline_timestamp DESC, id DESC LIMIT ?`,
      [...identity.deviceIds, ...identity.sessionIds, chatJid, pattern, limit],
    );
    if (rows.length > 0) {
      return {
        status: 0,
        payload: {
          ok: true, command: 'search', account: slot.account, chat: chatJid, query: args.query, source: 'turso',
          messages: rows.map(normalizeMessage),
        },
      };
    }
    // Empty Turso result does not prove absence: search GOWA history too.
    const fallback = await fetchGowaHistory(gowa, slot.slotId, chatJid, limit, args.query);
    return {
      status: 0,
      payload: {
        ok: true, command: 'search', account: slot.account, chat: chatJid, query: args.query, source: 'gowa_history',
        note: 'No canonical_messages matches; showing GOWA history matches.',
        messages: fallback,
      },
    };
  } finally {
    db.close();
  }
}

function normalizeGowaMessage(row: Record<string, unknown>): Record<string, unknown> {
  let repliedToId: string | null = null;
  const contextMeta = asString(row.context_metadata);
  if (contextMeta) {
    try {
      const parsed = JSON.parse(contextMeta) as Record<string, unknown>;
      if (typeof parsed.replied_to_id === 'string') repliedToId = parsed.replied_to_id;
    } catch {
      repliedToId = null;
    }
  }
  return {
    id: asString(row.id),
    message_id: asString(row.id),
    chat_id: asString(row.chat_jid),
    sender_jid: asString(row.sender_jid),
    sender_display_name: asString(row.sender_display_name),
    body: typeof row.content === 'string' ? row.content : null,
    message_timestamp: asString(row.timestamp),
    timeline_timestamp: asString(row.timestamp),
    is_from_me: typeof row.is_from_me === 'boolean' ? row.is_from_me : null,
    media_type: asString(row.media_type),
    replied_to_id: repliedToId,
  };
}

async function fetchGowaHistory(
  gowa: GowaClient,
  slotId: string,
  chatJid: string,
  limit: number,
  search?: string,
  timeoutMs?: number,
): Promise<Record<string, unknown>[]> {
  const encoded = encodeURIComponent(chatJid);
  const query: Record<string, string> = { limit: String(limit) };
  if (search !== undefined) query.search = search;
  const call = await gowa.get(`/chat/${encoded}/messages`, { slotId, query, timeoutMs });
  const results = asResults<{ data?: unknown }>(call, 'GET /chat/{jid}/messages');
  return asArray(results?.data).map(normalizeGowaMessage);
}

// Muse edits can reach GOWA storage before (or without) their webhook.
// Never replace an answer with the most recent message of a different turn.
async function museSnapshots(gowa: GowaClient, slotId: string, chat: string, limit: number, timeoutMs = 3000) {
  const bodies = new Map<string, string>();
  if (!chat.endsWith('@bot')) return bodies;
  try {
    const history = await fetchGowaHistory(gowa, slotId, chat, limit, undefined, timeoutMs);
    for (const row of history) {
      if (row.chat_id !== chat || row.sender_jid !== chat || row.is_from_me !== false) continue;
      if (typeof row.message_id === 'string' && typeof row.body === 'string' && row.body.trim()) {
        bodies.set(row.message_id, row.body);
      }
    }
  } catch { /* Optional history lookup: keep the scoped webhook result. */ }
  return bodies;
}

async function verifyReplyInChat(
  db: TursoDb,
  identity: import('./wa-core.ts').PinnedDbIdentity,
  chatJid: string,
  replyId: string,
): Promise<boolean> {
  const rows = await dbQuery(
    db,
    `SELECT 1 AS found FROM canonical_messages
     WHERE device_id IN (${inPlaceholders(identity.deviceIds.length)}) AND session_id IN (${inPlaceholders(identity.sessionIds.length)})
       AND chat_id = ? AND message_id = ? LIMIT 1`,
    [...identity.deviceIds, ...identity.sessionIds, chatJid, replyId],
  );
  return rows.length > 0;
}

interface SendPlan {
  account: Account;
  slot: SlotInfo;
  phone: string;
  chatJid: string;
  body: Record<string, unknown>;
  schedule: { scheduledAt: string; timezone: string } | null;
  dryRun: boolean;
  replyAccount: Account | null;
}

async function planSend(
  deps: EnvDeps,
  cfg: Config,
  gowa: GowaClient,
  args: ParsedArgs,
  rawTarget: string,
  scheduleNow: Date,
): Promise<SendPlan> {
  const schedule = validateSchedule(args.at, args.timezone, scheduleNow);

  // Reply sends need an established account: without --as we must resolve the
  // reply owner from Turso across pinned identities instead of guessing.
  let replyAccount: Account | null = null;
  let dbForReply: TursoDb | null = null;
  if (args.replyId && !args.asAccount) {
    // Replies require an established original account: scan both verified
    // slots' pinned scopes for the original message instead of guessing.
    dbForReply = await deps.openDb();
    try {
      const slotsAll = await loadSlots(gowa, cfg, ['agent', 'personal']);
      const hits: Account[] = [];
      for (const slot of slotsAll.values()) {
        const identity = await pinnedIdentity(dbForReply, slot);
        // Message may live under a @lid/PN variant chat id; check any chat.
        const rows = await dbQuery(
          dbForReply,
          `SELECT chat_id FROM canonical_messages
           WHERE device_id IN (${inPlaceholders(identity.deviceIds.length)}) AND session_id IN (${inPlaceholders(identity.sessionIds.length)})
             AND message_id = ? LIMIT 5`,
          [...identity.deviceIds, ...identity.sessionIds, args.replyId],
        );
        if (rows.length > 0) hits.push(slot.account);
      }
      if (hits.length === 1) replyAccount = hits[0]!;
      else if (hits.length > 1) {
        fail('AMBIGUOUS_TARGET', `Reply id ${args.replyId} exists on multiple accounts; pass --as explicitly.`);
      }
    } finally {
      dbForReply.close();
      dbForReply = null;
    }
    if (!replyAccount) {
      fail(
        'VERIFY_FAILED',
        `Reply id ${args.replyId} was not found in Turso history for any configured account; pass --as explicitly if you are certain, or re-read the chat first.`,
      );
    }
  }

  const dest = await resolveDestination(gowa, cfg, args, rawTarget, {
    command: args.command,
    replyAccount,
  });

  // Verify the reply (if any) lives in the selected chat + account scope.
  let verifiedReply = false;
  if (args.replyId) {
    const db = await deps.openDb();
    try {
      const identity = await pinnedIdentity(db, dest.slot);
      verifiedReply = await verifyReplyInChat(db, identity, dest.chatJid, args.replyId);
      if (!verifiedReply) {
        // GOWA storage is the fallback proof (message must be in this device's storage).
        const hist = await fetchGowaHistory(gowa, dest.slot.slotId, dest.chatJid, 50);
        verifiedReply = hist.some((m) => (m.message_id as string | null) === args.replyId);
      }
    } finally {
      db.close();
    }
    if (!verifiedReply) {
      fail(
        'VERIFY_FAILED',
        `Reply id ${args.replyId} was not verified in chat ${dest.chatJid} on account "${dest.account}". Refusing to send.`,
      );
    }
  }

  const body: Record<string, unknown> = { phone: dest.phone, message: args.message! };
  if (args.replyId) body.reply_message_id = args.replyId;
  if (schedule) {
    body.scheduled_at = schedule.scheduledAt;
    body.timezone = schedule.timezone;
    body.recurrence = 'once';
  }
  return {
    account: dest.account,
    slot: dest.slot,
    phone: dest.phone,
    chatJid: dest.chatJid,
    body,
    schedule,
    dryRun: args.dryRun,
    replyAccount,
  };
}

async function assertScheduleSupported(gowa: GowaClient): Promise<void> {
  const call = await gowa.get('/app/info');
  const info = asResults<{ scheduled_sends?: unknown }>(call, 'GET /app/info');
  if (info?.scheduled_sends !== true) {
    fail('GOWA_ERROR', 'This GOWA deployment does not support scheduled sends (scheduled_sends is not true).');
  }
}

async function executeSend(gowa: GowaClient, plan: SendPlan): Promise<{ messageId: string | null; scheduleId: string | null; nextRunAt: string | null }> {
  if (plan.schedule) await assertScheduleSupported(gowa);
  await assertSlotLive(gowa, plan.slot);
  const call = await gowa.post('/send/message', plan.body, { slotId: plan.slot.slotId });
  const results = asResults<{
    message_id?: unknown;
    schedule_id?: unknown;
    next_run_at?: unknown;
    scheduled_at?: unknown;
  }>(call, 'POST /send/message');
  const messageId = asString(results?.message_id);
  const scheduleId = asString(results?.schedule_id);
  // A write without its identifying ID is ambiguous — never claim success.
  if (plan.schedule && !scheduleId) {
    fail('GOWA_ERROR', 'POST /send/message was accepted without a schedule_id; outcome is ambiguous — do not resend, check the chat/schedules first.');
  }
  if (!plan.schedule && !messageId) {
    fail('GOWA_ERROR', 'POST /send/message was accepted without a message_id; outcome is ambiguous — do not resend, check the chat first.');
  }
  return {
    messageId,
    scheduleId,
    nextRunAt: asString(results?.next_run_at) ?? asString(results?.scheduled_at),
  };
}

function sendPayload(
  command: Command,
  plan: SendPlan,
  outcome: { messageId: string | null; scheduleId: string | null; nextRunAt: string | null } | null,
): CmdResult {
  if (plan.dryRun) {
    return {
      status: 0,
      payload: {
        ok: true,
        command,
        dry_run: true,
        account: plan.account,
        slot: plan.slot.slotId,
        to: plan.phone,
        chat: plan.chatJid,
        body: plan.body,
        scheduled: plan.schedule !== null,
      },
    };
  }
  const payload: Record<string, unknown> = {
    ok: true,
    command,
    account: plan.account,
    slot: plan.slot.slotId,
    to: plan.phone,
    chat: plan.chatJid,
  };
  if (plan.schedule) {
    payload.scheduled = true;
    payload.schedule_id = outcome?.scheduleId ?? null;
    payload.next_run_at = outcome?.nextRunAt ?? null;
    payload.scheduled_at = plan.schedule.scheduledAt;
    payload.timezone = plan.schedule.timezone;
  } else {
    payload.message_id = outcome?.messageId ?? null;
    payload.accepted = outcome !== null;
  }
  return { status: 0, payload };
}

async function handleSend(deps: EnvDeps, args: ParsedArgs): Promise<CmdResult> {
  const cfg = readConfig(deps.env);
  const gowa = new GowaClient(cfg, deps.fetchFn);
  const plan = await planSend(deps, cfg, gowa, args, args.to!, deps.now());
  if (plan.dryRun) {
    // Still verify the resolved slot exists (resolveDestination did), but
    // never touch /send/message or /app/status-gated writes.
    return sendPayload('send', plan, null);
  }
  const outcome = await executeSend(gowa, plan);
  return sendPayload('send', plan, outcome);
}

async function handleNotify(deps: EnvDeps, args: ParsedArgs): Promise<CmdResult> {
  const cfg = readConfig(deps.env);
  if (!cfg.ownerDigits) {
    fail('CONFIG', 'notify requires WHATSAPP_OWNER_PHONE (international digits without +).');
  }
  const gowa = new GowaClient(cfg, deps.fetchFn);
  const withSchedule: ParsedArgs = { ...args, to: 'me' };
  const plan = await planSend(deps, cfg, gowa, withSchedule, 'me', deps.now());
  if (plan.dryRun) return sendPayload('notify', plan, null);
  const outcome = await executeSend(gowa, plan);
  return sendPayload('notify', plan, outcome);
}

async function handleCall(deps: EnvDeps, args: ParsedArgs): Promise<CmdResult> {
  const cfg = readConfig(deps.env);
  const gowa = new GowaClient(cfg, deps.fetchFn);
  const dest = await resolveDestination(gowa, cfg, args, args.to!, { command: 'call' });
  const body: Record<string, unknown> = { target: dest.phone };
  if (args.dryRun) {
    return {
      status: 0,
      payload: {
        ok: true,
        command: 'call',
        dry_run: true,
        account: dest.account,
        slot: dest.slot.slotId,
        to: dest.phone,
        chat: dest.chatJid,
        body,
      },
    };
  }
  await assertSlotLive(gowa, dest.slot);
  const call = await gowa.post('/call/start', body, { slotId: dest.slot.slotId });
  const results = asResults<{ call_id?: unknown; target?: unknown }>(call, 'POST /call/start');
  const callId = asString(results?.call_id);
  if (!callId) {
    fail('GOWA_ERROR', 'POST /call/start was accepted without a call_id; outcome is ambiguous — do not retry, check the chat first.');
  }
  return {
    status: 0,
    payload: {
      ok: true,
      command: 'call',
      account: dest.account,
      slot: dest.slot.slotId,
      to: dest.phone,
      chat: dest.chatJid,
      call_id: callId,
      // Acceptance means the call was placed, not answered.
      accepted: true,
    },
  };
}

// ---------------------------------------------------------------------------
// Inbox polling (wait / ask)

async function maxInboxId(db: TursoDb, identity: import('./wa-core.ts').PinnedDbIdentity): Promise<number> {
  const rows = await dbQuery(
    db,
    `SELECT COALESCE(MAX(id), 0) AS max_id FROM webhook_inbox
     WHERE device_id IN (${inPlaceholders(identity.deviceIds.length)}) AND session_id IN (${inPlaceholders(identity.sessionIds.length)})`,
    [...identity.deviceIds, ...identity.sessionIds],
  );
  const value = Number(rows[0]?.max_id ?? 0);
  return Number.isFinite(value) ? Math.trunc(value) : 0;
}

interface InboxRow {
  inboxId: number;
  messageId: string | null;
  body: string | null;
  repliedToId: string | null;
  chatId: string;
  isFromMe: boolean | null;
  senderJid: string | null;
}

async function readProjection(
  db: TursoDb,
  identity: import('./wa-core.ts').PinnedDbIdentity,
  chatJid: string,
  messageId: string,
) {
  const rows = await dbQuery(
    db,
    `SELECT message_id, body, replied_to_id, is_from_me, sender_jid, chat_id FROM canonical_messages
     WHERE device_id IN (${inPlaceholders(identity.deviceIds.length)}) AND session_id IN (${inPlaceholders(identity.sessionIds.length)})
       AND chat_id = ? AND message_id = ? LIMIT 1`,
    [...identity.deviceIds, ...identity.sessionIds, chatJid, messageId],
  );
  return rows[0];
}

// Muse streams snapshots by editing the original message. Follow that ID only,
// never an edit of an older conversation turn. A quiet interval is not proof
// of finality; a later `read` can still see a newer revision.
async function settleMuse(
  deps: EnvDeps,
  gowa: GowaClient,
  slotId: string,
  db: TursoDb,
  identity: import('./wa-core.ts').PinnedDbIdentity,
  initial: import('./wa-core.ts').IncomingCandidate,
  sentMessageId: string | null,
  deadline: number,
) {
  const current = { ...initial };
  let stable = 0;
  while (initial.messageId && stable < 2) {
    const remaining = deadline - deps.now().getTime();
    if (remaining <= 0) break;
    await deps.sleep(Math.min(POLL_INTERVAL_MS, remaining));
    const [row, snapshots] = await Promise.all([
      readProjection(db, identity, initial.chatId, initial.messageId).catch(() => undefined),
      museSnapshots(gowa, slotId, initial.chatId, 10, Math.max(1, Math.min(3000, deadline - deps.now().getTime()))),
    ]);
    const apiBody = snapshots.get(initial.messageId);
    const dbBody = row?.sender_jid === initial.chatId && row.is_from_me != null && Number(row.is_from_me) === 0
      && typeof row.body === 'string' && row.body.trim() ? row.body : null;
    const body = apiBody ?? dbBody;
    if (!body) { stable = 0; continue; }
    stable = body === current.body ? stable + 1 : 0;
    current.body = body;
    current.bodySource = apiBody && apiBody !== dbBody ? 'gowa_history' : 'turso';
  }
  return correlateReply([current], { sentMessageId, isGroup: false });
}

async function pollInbox(
  db: TursoDb,
  identity: import('./wa-core.ts').PinnedDbIdentity,
  chatJid: string,
  cursor: number,
): Promise<{ rows: InboxRow[]; maxId: number; skippedOutgoing: number }> {
  const allRows = await dbQuery(
    db,
    `SELECT id, device_id, session_id, chat_id, msg_id, receipt_type, raw_body
     FROM webhook_inbox
     WHERE device_id IN (${inPlaceholders(identity.deviceIds.length)}) AND session_id IN (${inPlaceholders(identity.sessionIds.length)})
       AND chat_id = ? AND id > ? AND event = 'message'
     ORDER BY id ASC LIMIT 100`,
    [...identity.deviceIds, ...identity.sessionIds, chatJid, cursor],
  );
  let skippedOutgoing = 0;
  const out: InboxRow[] = [];
  let maxId = cursor;
  for (const row of allRows) {
    const inboxId = Number(row.id);
    if (!Number.isFinite(inboxId)) continue;
    if (inboxId > maxId) maxId = inboxId;
    const parsed = parseRawBody(row.raw_body);
    const event = typeof parsed?.event === 'string' ? parsed.event : null;
    // Message events only: receipts/acks/status never correlate.
    if (event !== null && event !== 'message') { skippedOutgoing += 1; continue; }
    const payload = parsed ? ((parsed.payload ?? {}) as Record<string, unknown>) : {};
    let canonical: Record<string, unknown> | undefined;
    if (typeof row.msg_id === 'string') {
      try { canonical = await readProjection(db, identity, chatJid, row.msg_id); }
      catch { /* Fall back to the already ingested webhook. */ }
    }
    if (canonical) {
      const isFromMe = canonical.is_from_me === null || canonical.is_from_me === undefined ? null : Number(canonical.is_from_me) === 1;
      if (isFromMe !== false) { skippedOutgoing += 1; continue; }
      out.push({
        inboxId,
        messageId: typeof canonical.message_id === 'string' ? canonical.message_id : null,
        body: typeof canonical.body === 'string' ? canonical.body : null,
        repliedToId: typeof canonical.replied_to_id === 'string' ? canonical.replied_to_id : null,
        chatId: typeof canonical.chat_id === 'string' ? canonical.chat_id : chatJid,
        isFromMe,
        senderJid: typeof canonical.sender_jid === 'string' ? canonical.sender_jid : null,
      });
      continue;
    }
    if (!parsed) { skippedOutgoing += 1; continue; }
    const isFromMe = typeof payload.is_from_me === 'boolean' ? payload.is_from_me : null;
    if (isFromMe !== false) { skippedOutgoing += 1; continue; }
    out.push({
      inboxId,
      messageId: typeof payload.id === 'string' ? payload.id : (typeof row.msg_id === 'string' ? row.msg_id : null),
      body: typeof payload.body === 'string' ? payload.body : null,
      repliedToId: typeof payload.replied_to_id === 'string' ? payload.replied_to_id : null,
      chatId: chatJid,
      isFromMe,
      senderJid: typeof payload.from === 'string' ? payload.from : (typeof payload.sender_jid === 'string' ? payload.sender_jid : null),
    });
  }
  return { rows: out, maxId, skippedOutgoing };
}

function parseRawBody(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  if (raw instanceof ArrayBuffer) return parseRawBody(new Uint8Array(raw));
  if (raw instanceof Uint8Array) {
    try {
      return JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return null;
}

async function waitForReply(
  deps: EnvDeps,
  gowa: GowaClient,
  slotId: string,
  db: TursoDb,
  identity: import('./wa-core.ts').PinnedDbIdentity,
  chatJid: string,
  cursor: number,
  sentMessageId: string | null,
  timeoutSeconds: number,
): Promise<CmdResult & { cursor: number; correlation: import('./wa-core.ts').Correlation }> {
  const deadline = deps.now().getTime() + timeoutSeconds * 1000;
  let currentCursor = cursor;
  for (;;) {
    const polled = await pollInbox(db, identity, chatJid, currentCursor);
    const rows = polled.rows;
    if (polled.maxId > currentCursor) currentCursor = polled.maxId;
    if (rows.length > 0) {
      const seen = new Set<string>();
      const deduped = rows.filter((r) => { const key = r.messageId ?? `inbox:${r.inboxId}`; if (seen.has(key)) return false; seen.add(key); return true; });
      const correlation = correlateReply(
        deduped.map((r) => ({
          inboxId: r.inboxId,
          messageId: r.messageId,
          body: r.body,
          repliedToId: r.repliedToId,
          chatId: r.chatId,
          senderJid: r.senderJid,
        })),
        { sentMessageId, isGroup: isGroupChat(chatJid) },
      );
      if (correlation.kind !== 'none') {
        const result = chatJid.endsWith('@bot')
          ? await settleMuse(deps, gowa, slotId, db, identity, correlation.candidate, sentMessageId, deadline)
          : correlation;
        return { status: 0, payload: {}, cursor: currentCursor, correlation: result };
      }
    }
    if (deps.now().getTime() >= deadline) {
      return { status: 0, payload: {}, cursor: currentCursor, correlation: { kind: 'none' } };
    }
    await deps.sleep(Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - deps.now().getTime())));
  }
}

function incomingPayload(correlation: import('./wa-core.ts').Correlation): Record<string, unknown> | null {
  if (correlation.kind === 'none') return null;
  const c = correlation.candidate;
  return {
    inbox_id: c.inboxId,
    message_id: c.messageId,
    body: c.body,
    body_source: c.bodySource,
    replied_to_id: c.repliedToId,
    chat_id: c.chatId,
    sender_jid: (c as { senderJid?: string | null }).senderJid ?? null,
  };
}

async function handleWait(deps: EnvDeps, args: ParsedArgs): Promise<CmdResult> {
  const cfg = readConfig(deps.env);
  const gowa = new GowaClient(cfg, deps.fetchFn);
  const dest = await resolveDestination(gowa, cfg, args, args.chat!, { command: 'wait' });
  const db = await deps.openDb();
  try {
    const identity = await pinnedIdentity(db, dest.slot);
    const cursor = await maxInboxId(db, identity);
    const timeout = args.timeout ?? DEFAULT_TIMEOUT_SECONDS;
    const result = await waitForReply(deps, gowa, dest.slot.slotId, db, identity, dest.chatJid, cursor, null, timeout);
    if (result.correlation.kind === 'none') {
      fail('TIMEOUT', `No incoming message in ${dest.chatJid} within ${timeout}s.`, 2);
    }
    if (result.correlation.kind === 'unreadable') {
      fail(
        'UNREADABLE_REPLY',
        'Incoming message has no readable text body (unsupported/rich payload).',
        2,
      );
    }
    return {
      status: 0,
      payload: {
        ok: true,
        command: 'wait',
        account: dest.account,
        chat: dest.chatJid,
        inbox_cursor: result.cursor,
        correlation: result.correlation.kind,
        incoming: incomingPayload(result.correlation),
      },
    };
  } finally {
    db.close();
  }
}

async function handleAsk(deps: EnvDeps, args: ParsedArgs): Promise<CmdResult> {
  const cfg = readConfig(deps.env);
  const gowa = new GowaClient(cfg, deps.fetchFn);
  const dest = await resolveDestination(gowa, cfg, args, args.to!, { command: 'ask' });
  if (args.dryRun) {
    return {
      status: 0,
      payload: {
        ok: true,
        command: 'ask',
        dry_run: true,
        account: dest.account,
        slot: dest.slot.slotId,
        to: dest.phone,
        chat: dest.chatJid,
        body: { phone: dest.phone, message: args.message! },
      },
    };
  }
  const db = await deps.openDb();
  let cursor: number;
  let identity: import('./wa-core.ts').PinnedDbIdentity;
  try {
    identity = await pinnedIdentity(db, dest.slot);
    // Cursor BEFORE send: captures only replies that arrive after we send,
    // including a rapid reply that lands while /send is in flight.
    cursor = await maxInboxId(db, identity);
  } catch (error) {
    db.close();
    throw error;
  }

  try {
    await assertSlotLive(gowa, dest.slot);
    const sendBody: Record<string, unknown> = { phone: dest.phone, message: args.message! };
    const call = await gowa.post('/send/message', sendBody, { slotId: dest.slot.slotId });
    const results = asResults<{ message_id?: unknown }>(call, 'POST /send/message (ask)');
    const sentMessageId = asString(results?.message_id);
    const timeout = args.timeout ?? DEFAULT_TIMEOUT_SECONDS;
    if (!sentMessageId) {
      // Ambiguous write: never claim success, never resend. Keep accepted:false.
      return {
        status: 2,
        payload: {
          command: 'ask', account: dest.account, slot: dest.slot.slotId, to: dest.phone, chat: dest.chatJid,
          message_id: null, accepted: false, ok: false, correlation: 'ambiguous',
          error: 'GOWA_ERROR',
          message: 'POST /send/message was accepted without a message_id; outcome is ambiguous — do not resend, check the chat first.',
          inbox_cursor_before_send: cursor!, inbox_cursor: cursor!,
        },
      };
    }
    let polled: Awaited<ReturnType<typeof waitForReply>>;
    try {
      polled = await waitForReply(deps, gowa, dest.slot.slotId, db, identity, dest.chatJid, cursor!, sentMessageId, timeout);
    } catch {
      // Polling failed after a confirmed send: keep accepted:true + message_id.
      return {
        status: 2,
        payload: {
          command: 'ask', account: dest.account, slot: dest.slot.slotId, to: dest.phone, chat: dest.chatJid,
          message_id: sentMessageId, accepted: true, ok: false, correlation: 'poll_failed',
          error: 'DB_ERROR', message: 'Message sent and accepted, but polling for a reply failed; do not resend.',
          inbox_cursor_before_send: cursor!, inbox_cursor: cursor!,
        },
      };
    }
    const base: Record<string, unknown> = {
      command: 'ask',
      account: dest.account,
      slot: dest.slot.slotId,
      to: dest.phone,
      chat: dest.chatJid,
      message_id: sentMessageId,
      accepted: sentMessageId !== null,
      inbox_cursor_before_send: cursor!,
      inbox_cursor: polled.cursor,
    };
    if (polled.correlation.kind === 'reply') {
      return {
        status: 0,
        payload: { ...base, ok: true, correlation: 'reply', incoming: incomingPayload(polled.correlation) },
      };
    }
    if (polled.correlation.kind === 'candidate') {
      return {
        status: 0,
        payload: {
          ...base,
          ok: true,
          correlation: 'candidate',
          warning: 'Incoming message did not explicitly reply to our message; treating as candidate only.',
          incoming: incomingPayload(polled.correlation),
        },
      };
    }
    if (polled.correlation.kind === 'unreadable') {
      const payload = { ...base, ok: false, correlation: 'unreadable', incoming: incomingPayload(polled.correlation) };
      return { status: 2, payload };
    }
    // Timeout: the message was sent (accepted) but no reply arrived. Never resend.
    return {
      status: 2,
      payload: { ...base, ok: false, correlation: 'none', error: 'TIMEOUT', message: `No reply within ${timeout}s; message was not resent.` },
    };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Entry

// Legacy read-messages.ts compatibility: `accounts`, and positional
// `chats|recent|messages <account> [chat] [limit]`. The legacy reader mixed
// sessions under one device_id; wa.ts pins (device_id, session_id) instead.
// Delegating here keeps old invocations working with isolation fixed.
export async function legacyReadMessages(argv: string[], deps: EnvDeps): Promise<number> {
  const [command, account, chat, rawLimit] = argv;
  const limitText = command === 'recent' ? chat : rawLimit;
  const limit = limitText === undefined ? 5 : Number(limitText);
  const valid =
    (command === 'accounts' && account === undefined) ||
    (command === 'chats' && account !== undefined && chat === undefined) ||
    (command === 'recent' && account !== undefined && rawLimit === undefined) ||
    (command === 'messages' && account !== undefined && chat !== undefined);
  if (!valid || !Number.isInteger(limit) || limit < 1 || limit > 50) {
    console.error(JSON.stringify({ ok: false, error: 'USAGE', message: 'Usage: read-messages.ts accounts | chats <account> | recent <account> [limit] | messages <account> <chat> [limit]' }));
    return 1;
  }
  try {
    const db = await deps.openDb();
    try {
      const fields = 'timeline_timestamp, is_from_me, sender_display_name, from_name, body, chat_id, session_id, message_id, replied_to_id, quoted_body';
      // Scoped legacy shim: never merge sessions. A legacy <account> device_id
      // is scoped to its *single* pinned session resolved from the DB (never
      // device_id-only reads that span sessions). Resolve via slots when GOWA
      // env is available; otherwise fail closed instead of cross-session reads.
      let sessionIds: string[] | null = null;
      if (command !== 'accounts') {
        try {
          const cfg = readConfig(deps.env);
          const gowa = new GowaClient(cfg, deps.fetchFn);
          const wanted: Account[] = ['agent', 'personal'].filter((a) => (a === 'agent' ? cfg.agentSlot : cfg.personalSlot) !== '');
          const slots = await loadSlots(gowa, cfg, wanted as Account[]);
          let matched: SlotInfo | null = null;
          for (const slot of slots.values()) {
            const variants = [slot.jid, slot.jid.split('@')[0] ?? '', `${slot.jid.split('@')[0] ?? ''}@s.whatsapp.net`];
            if (variants.includes(account!)) { matched = slot; break; }
          }
          if (!matched) {
            fail('VERIFY_FAILED', `Legacy account "${account}" does not match any verified GOWA slot JID; refusing cross-session read.`);
          }
          const identity = await pinnedIdentity(db, matched!);
          sessionIds = identity.sessionIds;
        } catch (e) {
          if (e instanceof WaError) throw e;
          fail('CONFIG', 'Legacy scoped reads require verified GOWA slots; refusing unscoped cross-session read.');
        }
      }
      const scoped = sessionIds;
      const query =
        command === 'accounts'
          ? { sql: 'SELECT device_id, session_id, COUNT(*) AS message_count, MAX(timeline_timestamp) AS latest FROM canonical_messages GROUP BY device_id, session_id ORDER BY latest DESC LIMIT 50', args: [] as unknown[] }
          : command === 'chats'
            ? { sql: `SELECT chat_id, session_id, COUNT(*) AS message_count, MAX(timeline_timestamp) AS latest FROM canonical_messages WHERE device_id = ? AND session_id IN (${inPlaceholders(scoped!.length)}) GROUP BY chat_id, session_id ORDER BY latest DESC LIMIT 50`, args: [account!, ...scoped!] as unknown[] }
            : {
                sql: `SELECT ${fields} FROM canonical_messages WHERE device_id = ? AND session_id IN (${inPlaceholders(scoped!.length)})${command === 'messages' ? ' AND chat_id = ?' : ''} ORDER BY timeline_timestamp DESC, id DESC LIMIT ?`,
                args: command === 'messages' ? [account!, ...scoped!, chat!, limit] as unknown[] : [account!, ...scoped!, limit] as unknown[],
              };
      const result = await db.execute(query);
      console.log(JSON.stringify(result.rows));
      return 0;
    } finally {
      db.close();
    }
  } catch (error) {
    return emitError(error);
  }
}

export const COMMAND_HANDLERS: Record<Command, (deps: EnvDeps, args: ParsedArgs) => Promise<CmdResult>> = {
  accounts: handleAccounts,
  chats: handleChats,
  recent: handleRecent,
  read: handleRead,
  search: handleSearch,
  send: handleSend,
  notify: handleNotify,
  call: handleCall,
  wait: handleWait,
  ask: handleAsk,
};

export function emitSuccess(result: CmdResult): void {
  console.log(JSON.stringify(result.payload));
}

export function emitError(error: unknown): number {
  if (error instanceof WaError) {
    console.error(JSON.stringify({ ok: false, error: error.code, message: error.message }));
    return error.exitCode;
  }
  console.error(JSON.stringify({ ok: false, error: 'INTERNAL', message: 'Unexpected internal error.' }));
  return 1;
}

const PUBLIC_ORIGIN = 'https://bull.qilin-elver.ts.net:8443';
const PRIVATE_REQUIRED = 'Private GOWA unavailable. Connect to Tailscale for this operation. Public mode only supports immediate agent messages, media, locations and voice calls to me.';

// Decide before any write. Never replay a failed private request through Funnel.
async function publicOnly(deps: EnvDeps): Promise<boolean> {
  const base = deps.env.GOWA_BASE_URL?.trim();
  if (!base) return true;
  if (!URL.canParse(base) || !new URL(base).hostname.endsWith('.ts.net')) return false;
  try {
    await deps.fetchFn(`${base.replace(/\/+$/, '')}/app/info`, {
      method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(3000),
    }); // Even a 401 proves the private endpoint is reachable.
    return false;
  } catch { return true; }
}

async function clientSettings({ env }: EnvDeps) {
  let saved: Record<string, string> = {};
  if (env.HOME && (!env.WA_API_KEY || !env.WA_CLIENT_PHONE)) {
    const { readFile } = await import('node:fs/promises');
    const { parseEnv } = await import('node:util');
    const file = await readFile(`${env.HOME}/.config/whatsapp-api/client.env`, 'utf8').catch(() => '');
    saved = parseEnv(file);
  }
  const key = (env.WA_API_KEY ?? saved.WA_API_KEY)?.trim();
  const phone = (env.WA_CLIENT_PHONE ?? saved.WA_CLIENT_PHONE)?.trim();
  return { key, to: phone && /^[1-9]\d{6,14}$/.test(phone) ? phone : undefined };
}

async function publicWrite(deps: EnvDeps, args: ParsedArgs): Promise<number> {
  const call = args.command === 'call';
  if ((!call && args.command !== 'send' && args.command !== 'notify') ||
      (args.command !== 'notify' && args.to !== 'me') || args.asAccount === 'personal' ||
      args.replyId || args.at || args.timezone) fail('CONFIG', PRIVATE_REQUIRED);
  const { key, to } = await clientSettings(deps);
  if (!to || !key) {
    fail('CONFIG', 'Public mode requires WA_CLIENT_PHONE (your own international digits, no +) and WA_API_KEY. Save both securely in your local environment before continuing.');
  }
  const route = call ? 'calls' : `messages/${args.media?.kind ?? (args.location ? 'location' : 'send')}`;
  const fields = call ? { to } : args.location ? { to, ...args.location } : { to, message: args.message };
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  let body: FormData | string;
  if (args.media) {
    const { kind, path, caption } = args.media;
    const { basename } = await import('node:path');
    const { stat, readFile } = await import('node:fs/promises');
    const info = await stat(path).catch(() => null);
    const maxMB = { image: 20, file: 50, video: 100, audio: 100 }[kind];
    if (!info?.isFile() || !info.size || info.size > maxMB * 1_000_000) {
      fail('USAGE', `Choose a non-empty local ${kind} up to ${maxMB} MB (100 MB total including multipart metadata).`);
    }
    const type = typeof Bun !== 'undefined' ? Bun.file(path).type : 'application/octet-stream';
    const name = basename(path);
    body = new FormData();
    // Preview the larger GOWA envelope, including filename, MIME and caption.
    body.set('phone', to);
    body.set(kind, new Blob([], { type }), name);
    if (caption !== undefined) body.set('caption', caption);
    const overhead = (await new Response(body).blob()).size;
    if (info.size + overhead > 100_000_000) {
      fail('USAGE', 'Request exceeds 100 MB including multipart metadata. Choose a smaller file.');
    }
    if (!args.dryRun) {
      const bytes = await readFile(path).catch(() => fail('CONFIG', 'Unable to read local file.'));
      if (bytes.length !== info.size) fail('CONFIG', 'File size changed during upload preparation.');
      body.delete('phone');
      body.set('to', to);
      body.set(kind, new Blob([bytes], { type }), name);
    }
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(fields);
  }
  const payload = { ok: true, command: args.command, account: 'agent', to: 'me', transport: 'public' };
  if (args.dryRun) {
    const preview = args.media ? { to: 'me', kind: args.media.kind } : { ...fields, to: 'me' };
    emitSuccess({ status: 0, payload: { ...payload, dry_run: true, body: preview } });
    return 0;
  }
  const response = await deps.fetchFn(`${PUBLIC_ORIGIN}/v1/${route}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(args.media ? 110000 : 20000), headers, body,
  }).catch(() => fail('GOWA_ERROR', 'Public API unreachable or timed out. Check delivery before retrying.'));
  if (response.status === 413) fail('USAGE', 'Upload too large: image 20 MB, document 50 MB, total request 100 MB including multipart metadata.');
  if (response.status === 403) fail('CONFIG', 'This API key is bound to a different number. Check WA_CLIENT_PHONE or contact the administrator.');
  if (!response.ok || (await response.json().catch(() => null))?.accepted !== true) {
    fail('GOWA_ERROR', `Public API HTTP ${response.status}. Delivery not confirmed; do not retry automatically.`);
  }
  emitSuccess({ status: 0, payload: { ...payload, accepted: true } });
  return 0;
}

export async function main(argv: string[], deps: EnvDeps = realEnvDeps()): Promise<number> {
  if (argv.length === 1 && argv[0] === 'mode') {
    const external = await publicOnly(deps);
    const client = external ? await clientSettings(deps) : null;
    console.log(JSON.stringify(client ? {
      mode: 'public', phoneConfigured: Boolean(client.to), keyConfigured: Boolean(client.key),
    } : { mode: 'internal' }));
    return 0;
  }
  // Legacy positional reader interface (read-messages.ts) delegates here.
  const legacyPositional =
    argv[1] !== undefined &&
    !argv[1].startsWith('-') &&
    (argv[0] === 'chats' || argv[0] === 'recent' || argv[0] === 'messages');
  if (legacyPositional) {
    if (await publicOnly(deps)) return emitError(new WaError('CONFIG', PRIVATE_REQUIRED));
    return legacyReadMessages(argv, deps);
  }
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    return emitError(error);
  }
  if (args.help) {
    const command = argv[0] && argv[0] !== '--help' && argv[0] !== '-h' && argv[0] !== 'help' ? (argv[0] as Command) : undefined;
    console.log(command && command in COMMAND_HANDLERS ? helpText(command) : helpText());
    return 0;
  }
  if (args.dryRun) {
    // Dry-run is only valid on writes; parseArgs already rejects it elsewhere.
    if (!WRITE_COMMANDS.has(args.command)) {
      return emitError(new WaError('USAGE', `--dry-run is only supported for send, notify, call, and ask.`));
    }
  }
  try {
    const external = await publicOnly(deps);
    if (deps.env.WA_EXPECT_MODE && deps.env.WA_EXPECT_MODE !== (external ? 'public' : 'internal')) {
      fail('CONFIG', 'WhatsApp mode changed. Run wa mode and confirm the intended recipient before continuing.');
    }
    if (external) return await publicWrite(deps, args);
    if (args.media || args.location) fail('USAGE', 'For internal media and location sends use the private GOWA REST reference.');
    if (args.command === 'ask' && args.dryRun) {
      // Preview without sending or polling.
      const cfg = readConfig(deps.env);
      const gowa = new GowaClient(cfg, deps.fetchFn);
      const dest = await resolveDestination(gowa, cfg, args, args.to!, { command: 'ask' });
      emitSuccess({
        status: 0,
        payload: {
          ok: true,
          command: 'ask',
          dry_run: true,
          account: dest.account,
          slot: dest.slot.slotId,
          to: dest.phone,
          chat: dest.chatJid,
          body: { phone: dest.phone, message: args.message! },
        },
      });
      return 0;
    }
    const handler = COMMAND_HANDLERS[args.command];
    const result = await handler(deps, args);
    emitSuccess(result);
    return result.status;
  } catch (error) {
    return emitError(error);
  }
}

const isMain = (() => {
  try {
    const entry = process.argv[1] ?? '';
    return entry.endsWith('wa.ts') || entry.endsWith('wa.js');
  } catch {
    return false;
  }
})();

if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.exitCode = 1;
    },
  );
}
