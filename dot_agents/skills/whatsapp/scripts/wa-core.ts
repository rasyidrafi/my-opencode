// Pure core for the unified WhatsApp CLI (wa.ts). No process.env reads, no network,
// no Turso SDK import — every guard is unit-testable with synthetic fixtures.
// wa.ts wires this core to the real environment, fetch, clock, and Turso client.

export type Account = 'agent' | 'personal';

export type WaErrorCode =
  | 'USAGE'
  | 'CONFIG'
  | 'AMBIGUOUS_TARGET'
  | 'TARGET_NOT_FOUND'
  | 'VERIFY_FAILED'
  | 'GOWA_ERROR'
  | 'DB_ERROR'
  | 'TIMEOUT'
  | 'UNREADABLE_REPLY'
  | 'INTERNAL';

export class WaError extends Error {
  readonly code: WaErrorCode;
  readonly exitCode: number;
  constructor(code: WaErrorCode, message: string, exitCode = 1) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
  }
}

export function fail(code: WaErrorCode, message: string, exitCode = 1): never {
  throw new WaError(code, message, exitCode);
}

const COMMANDS = ['accounts', 'chats', 'recent', 'read', 'search', 'send', 'notify', 'call', 'wait', 'ask'] as const;
export type Command = (typeof COMMANDS)[number];

export interface ParsedArgs {
  command: Command;
  help: boolean;
  asAccount?: Account;
  limit?: number;
  dryRun: boolean;
  chat?: string;
  query?: string;
  to?: string;
  message?: string;
  media?: { kind: 'image' | 'video' | 'audio' | 'file'; path: string; caption?: string };
  location?: { latitude: string; longitude: string };
  replyId?: string;
  at?: string;
  timezone?: string;
  timeout?: number;
}

export const MAX_LIMIT = 50;
export const DEFAULT_TIMEOUT_SECONDS = 60;
export const MAX_TIMEOUT_SECONDS = 600;
export const REQUEST_TIMEOUT_MS = 30_000;

export const COMMAND_SPECS: Record<
  Command,
  { flags: string[]; required: string[] }
> = {
  accounts: { flags: ['as'], required: [] },
  chats: { flags: ['as', 'limit'], required: [] },
  recent: { flags: ['as', 'limit'], required: [] },
  read: { flags: ['as', 'limit', 'chat'], required: ['chat'] },
  search: { flags: ['as', 'limit', 'chat', 'query'], required: ['chat', 'query'] },
  send: { flags: ['as', 'to', 'message', 'image', 'video', 'audio', 'file', 'caption', 'location', 'reply-id', 'at', 'timezone'], required: ['to'] },
  notify: { flags: ['as', 'message', 'at', 'timezone'], required: ['message'] },
  call: { flags: ['as', 'to'], required: ['to'] },
  wait: { flags: ['as', 'chat', 'timeout'], required: ['chat'] },
  ask: { flags: ['as', 'to', 'message', 'timeout'], required: ['to', 'message'] },
};

// Boolean flags take no value; every other accepted flag consumes the next argv token.
const BOOLEAN_FLAGS: Record<Command, string[]> = {
  accounts: [],
  chats: [],
  recent: [],
  read: [],
  search: [],
  send: ['dry-run'],
  notify: ['dry-run'],
  call: ['dry-run'],
  wait: [],
  ask: ['dry-run'],
};

const VALUE_FLAGS = new Set(['image', 'video', 'audio', 'file', 'caption', 'location', 'as', 'limit', 'chat', 'query', 'to', 'message', 'reply-id', 'at', 'timezone', 'timeout']);

// Flags that never carry a value but are accepted on every command. --dry-run is
// write-only (see COMMAND_SPECS): rejecting it on reads keeps usage honest instead
// of silently ignoring a user's intent.
const GLOBAL_BOOLEAN_FLAGS = new Set(['help', 'h']);

function parseBoundedInt(raw: string, flag: string, min: number, max: number): number {
  if (!/^\d+$/.test(raw)) fail('USAGE', `--${flag} must be an integer between ${min} and ${max}.`);
  const value = Number(raw);
  if (value < min || value > max) fail('USAGE', `--${flag} must be an integer between ${min} and ${max}.`);
  return value;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const [first, ...rest] = argv;
  if (first === undefined || first === '--help' || first === '-h' || first === 'help') {
    return { command: 'accounts', help: true, dryRun: false };
  }
  if (!(COMMANDS as readonly string[]).includes(first)) {
    fail('USAGE', `Unknown command: ${first}. Run with --help to see commands.`);
  }
  const command = first as Command;
  const spec = COMMAND_SPECS[command];
  const accepted = new Set([...spec.flags, ...BOOLEAN_FLAGS[command], ...GLOBAL_BOOLEAN_FLAGS]);

  const values = new Map<string, string>();
  const booleans = new Set<string>();
  let help = false;
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (!token.startsWith('--') && token !== '-h') {
      fail('USAGE', `Unexpected positional argument for ${command}: ${token}. Flags only.`);
    }
    const name = token === '-h' ? 'help' : token.slice(2);
    if (!/^[a-z][a-z-]*$/.test(name)) fail('USAGE', `Invalid flag: ${token}.`);
    if (!accepted.has(name)) {
      fail(
        'USAGE',
        `Unknown or unsupported flag --${name} for ${command}. Run "${command} --help" for valid flags.`,
      );
    }
    if (booleans.has(name) || values.has(name)) fail('USAGE', `Duplicate flag --${name} for ${command}.`);
    if (name === 'help' || BOOLEAN_FLAGS[command].includes(name)) {
      booleans.add(name);
      if (name === 'help') help = true;
      continue;
    }
    if (!VALUE_FLAGS.has(name)) fail('USAGE', `Flag --${name} takes no value.`);
    const value = rest[++i];
    if (value === undefined) fail('USAGE', `Flag --${name} requires a value.`);
    values.set(name, value);
  }
  if (help) return { command, help: true, dryRun: booleans.has('dry-run') };

  for (const required of spec.required) {
    if (!values.has(required)) fail('USAGE', `${command} requires --${required}. Run "${command} --help".`);
  }
  const asRaw = values.get('as');
  if (asRaw !== undefined && asRaw !== 'agent' && asRaw !== 'personal') {
    fail('USAGE', `--as must be "agent" or "personal", got: ${asRaw}.`);
  }

  const parsed: ParsedArgs = { command, help: false, dryRun: booleans.has('dry-run') };
  if (asRaw !== undefined) parsed.asAccount = asRaw as Account;
  if (values.has('limit')) parsed.limit = parseBoundedInt(values.get('limit')!, 'limit', 1, MAX_LIMIT);
  if (values.has('timeout')) {
    parsed.timeout = parseBoundedInt(values.get('timeout')!, 'timeout', 1, MAX_TIMEOUT_SECONDS);
  }
  if (values.has('chat')) parsed.chat = values.get('chat');
  if (values.has('query')) {
    if (values.get('query')!.trim() === '') fail('USAGE', 'search requires a non-empty --query.');
    parsed.query = values.get('query');
  }
  if (values.has('to')) {
    if (values.get('to')!.trim() === '') fail('USAGE', `${command} requires a non-empty --to.`);
    parsed.to = values.get('to');
  }
  if (values.has('message')) {
    if (values.get('message')!.trim() === '') fail('USAGE', `${command} requires a non-empty --message.`);
    parsed.message = values.get('message');
  }
  if (values.has('reply-id')) {
    if (values.get('reply-id')!.trim() === '') fail('USAGE', 'send requires a non-empty --reply-id.');
    parsed.replyId = values.get('reply-id');
  }
  if (values.has('at') || values.has('timezone')) {
    if (!values.has('at') || !values.has('timezone')) {
      fail('USAGE', 'Scheduled sends require both --at and --timezone together.');
    }
    parsed.at = values.get('at');
    parsed.timezone = values.get('timezone');
  }
  if (command === 'send') {
    const kinds = (['image', 'video', 'audio', 'file'] as const).filter(k => values.has(k));
    if (kinds.length + Number(values.has('message')) + Number(values.has('location')) !== 1) {
      fail('USAGE', 'Choose exactly one: --message, --image, --video, --audio, --file or --location.');
    }
    const kind = kinds[0];
    const caption = values.get('caption');
    if (caption !== undefined && (!kind || kind === 'audio' || caption.length > 1024)) {
      fail('USAGE', '--caption supports images, video and files only (max 1024 characters).');
    }
    if (kind) parsed.media = { kind, path: values.get(kind)!, caption };
    if (values.has('location')) {
      const coords = values.get('location')!.split(',').map(s => s.trim());
      if (coords.length !== 2 || !coords.every((v, i) => /^-?\d{1,3}(?:\.\d{1,15})?$/.test(v) && Math.abs(Number(v)) <= (i ? 180 : 90))) {
        fail('USAGE', 'Use --location LATITUDE,LONGITUDE with valid decimal coordinates.');
      }
      parsed.location = { latitude: coords[0], longitude: coords[1] };
    }
  }
  return parsed;
}

export function helpText(command?: Command): string {
  const lines: string[] = [
    'WhatsApp CLI — machine-readable JSON on stdout; errors are JSON on stderr.',
    'Writes are never retried automatically. Use --dry-run to preview a write.',
    '',
    'Usage: wa.ts <command> [flags]   |   wa.ts <command> --help',
    '',
    'Commands:',
    '  accounts [--as agent|personal]',
    '  chats    [--as agent|personal] [--limit 1-50]  (default 50)',
    '  recent   [--as agent|personal] [--limit 1-50]  (default 5)',
    `  read     --chat TARGET [--as agent|personal] [--limit 1-50]  (default 5)`,
    '  search   --chat TARGET --query TEXT [--as agent|personal] [--limit 1-50]  (default 5)',
    '  send     --to TARGET --message TEXT [--as agent|personal] [--reply-id ID]',
    '             [--at RFC3339 --timezone IANA] [--dry-run]',
    '  send     --to me (--image PATH | --video PATH | --audio PATH | --file PATH | --location LAT,LON) [--caption TEXT] [--dry-run] (public)',
    '  notify   --message TEXT [--as agent|personal]',
    '             [--at RFC3339 --timezone IANA] [--dry-run]',
    '  call     --to TARGET [--as agent|personal] [--dry-run]',
    '  wait     --chat TARGET [--as agent|personal] [--timeout seconds]',
    '  ask      --to TARGET --message TEXT [--as agent|personal] [--timeout seconds] [--dry-run]',
    '',
    'TARGET is: me (owner), an exact contact/group/chat name, a full JID',
    '(628…@s.whatsapp.net, …@lid, …@g.us, …@bot), digits with country code,',
    'Indonesian 08…, or a Muse alias configured in WHATSAPP_MUSE_REGISTRY.',
    'Ambiguous names are rejected; nothing is guessed.',
    '',
    'Account defaults: new sends/notifications/calls use --as agent unless given;',
    'reads/wait default to personal. Muse aliases pin their configured account.',
    'Scheduled sends (--at + --timezone) are one-time and must be in the future.',
  ];
  if (command) {
    const spec = COMMAND_SPECS[command];
    lines.push(
      '',
      `${command}: requires ${spec.required.map((f) => '--' + f).join(' ') || '(none)'}; supports ${spec.flags.map((f) => '--' + f).join(' ')}${BOOLEAN_FLAGS[command].length ? ' --dry-run' : ''}.`,
    );
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Target resolution

export interface RegistryEntry {
  name: string;
  jid: string;
  account: Account;
}

export function parseMuseRegistry(raw: string | undefined): Map<string, RegistryEntry> {
  const registry = new Map<string, RegistryEntry>();
  if (raw === undefined || raw.trim() === '') return registry;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail('CONFIG', 'WHATSAPP_MUSE_REGISTRY must be a JSON object mapping aliases to {name, jid, account}.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('CONFIG', 'WHATSAPP_MUSE_REGISTRY must be a JSON object mapping aliases to {name, jid, account}.');
  }
  for (const [alias, entry] of Object.entries(parsed as Record<string, unknown>)) {
    if (alias.trim() === '') fail('CONFIG', 'WHATSAPP_MUSE_REGISTRY contains an empty alias.');
    if (alias.trim().toLowerCase() === 'me') {
      fail('CONFIG', 'WHATSAPP_MUSE_REGISTRY must not define alias "me": it is reserved for the owner target.');
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      fail('CONFIG', `WHATSAPP_MUSE_REGISTRY["${alias}"] must be {name, jid, account}.`);
    }
    const { name, jid, account } = entry as Record<string, unknown>;
    if (typeof name !== 'string' || name.trim() === '') {
      fail('CONFIG', `WHATSAPP_MUSE_REGISTRY["${alias}"].name must be a non-empty string.`);
    }
    if (typeof jid !== 'string' || !/^\d+@bot$/.test(jid.trim())) {
      fail('CONFIG', `WHATSAPP_MUSE_REGISTRY["${alias}"].jid must look like <digits>@bot.`);
    }
    if (account !== 'agent' && account !== 'personal') {
      fail('CONFIG', `WHATSAPP_MUSE_REGISTRY["${alias}"].account must be "agent" or "personal".`);
    }
    const normalizedAlias = alias.trim().toLowerCase();
    if (registry.has(normalizedAlias)) {
      fail('CONFIG', `WHATSAPP_MUSE_REGISTRY has a duplicate alias after normalization: ${alias}.`);
    }
    registry.set(normalizedAlias, { name: name.trim(), jid: jid.trim(), account });
  }
  return registry;
}

/**
 * Normalize a phone-number-like target to full country-code digits, or null.
 * Only Indonesian national format (08…) gets trunk conversion. An explicit
 * +country code is preserved verbatim (never rewritten to 62…), and a bare
 * leading 8 is NOT assumed to be Indonesian — it is left as-is.
 */
export function normalizePhoneDigits(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  let digits = trimmed.replace(/[\s().-]/g, '');
  const hadPlus = digits.startsWith('+');
  if (hadPlus) digits = digits.slice(1);
  if (!/^\d+$/.test(digits)) return null;
  if (!hadPlus && digits.startsWith('0')) {
    // Indonesian national format only: 08… -> 628…
    if (!digits.startsWith('08')) return null;
    digits = `62${digits.slice(1)}`;
  }
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

export interface ResolvedTarget {
  phone: string;
  /** Full JID when the target was a JID @bot/@lid/@g.us/@newsletter or a Muse alias. */
  jid?: string;
  /** Set only for Muse aliases: the entry pins the account. */
  museAlias?: string;
  museEntry?: RegistryEntry;
  via: 'me' | 'jid' | 'phone' | 'muse' | 'contact' | 'chat';
  /** Lowercased digits for JID/phone/chat comparisons. */
  digits: string;
}

export interface ContactCandidate {
  jid: string;
  name?: string;
}

export interface ChatCandidate {
  jid: string;
  name?: string;
}

/**
 * Resolve a raw TARGET without any network access:
 *  - "me" (case-insensitive) -> owner phone from env (ownerDigits supplied by caller)
 *  - exact Muse alias -> registry JID + pinned account
 *  - full JID (*@s.whatsapp.net|@lid|@g.us|@bot|@newsletter) -> as-is
 *  - phone-like (digits, +, Indonesian 08…) -> normalized digits
 *  - anything else -> null, meaning "look up by exact name in contacts/chats"
 */
export function classifyTarget(raw: string, ownerDigits: string | null): ResolvedTarget | null {
  const target = raw.trim();
  if (target === '') return null;
  const lowered = target.toLowerCase();
  if (lowered === 'me') {
    if (!ownerDigits) {
      fail('CONFIG', 'Target "me" requires WHATSAPP_OWNER_PHONE (international digits without +).');
    }
    return { phone: ownerDigits, digits: ownerDigits, via: 'me' };
  }
  const jidMatch = /^([\d-]+)@(s\.whatsapp\.net|lid|g\.us|bot|newsletter)$/.exec(lowered);
  if (jidMatch) {
    const digits = jidMatch[1]!.replace(/-/g, '');
    const server = jidMatch[2]!;
    if (server === 's.whatsapp.net') {
      return { phone: digits, jid: lowered, digits, via: 'jid' };
    }
    // @bot/@lid/@g.us/@newsletter (incl. legacy hyphenated group JIDs) must be
    // addressed by their exact full JID — never reduced to bare digits.
    return { phone: lowered, jid: lowered, digits, via: 'jid' };
  }
  const phoneDigits = normalizePhoneDigits(target);
  if (phoneDigits) return { phone: phoneDigits, digits: phoneDigits, via: 'phone' };
  return null;
}

export function resolveMuseAlias(
  raw: string,
  registry: Map<string, RegistryEntry>,
): ResolvedTarget | null {
  const alias = raw.trim().toLowerCase();
  // "me" is always the owner target; a registry entry must never hijack it.
  if (alias === 'me') return null;
  const entry = registry.get(alias);
  if (entry) {
    const digits = entry.jid.split('@')[0]!;
    // phone is the exact configured @bot JID — GOWA must never be sent bare digits.
    return { phone: entry.jid, jid: entry.jid, digits, via: 'muse', museAlias: alias, museEntry: entry };
  }
  // A full @bot JID that matches a configured entry pins that entry's account.
  for (const [entryAlias, candidate] of registry) {
    if (candidate.jid.toLowerCase() === alias) {
      const digits = candidate.jid.split('@')[0]!;
      return { phone: candidate.jid, jid: candidate.jid, digits, via: 'muse', museAlias: entryAlias, museEntry: candidate };
    }
  }
  return null;
}

/** Exact (case-insensitive, trimmed) name match. Never substring/prefix. */
export function exactNameMatch(candidates: ContactCandidate[], name: string): ContactCandidate[] {
  const wanted = name.trim().toLowerCase();
  return candidates.filter((c) => (c.name ?? '').trim().toLowerCase() === wanted);
}

export function candidateDigits(jid: string): string {
  return jid.split('@')[0] ?? '';
}

/**
 * Pick the single candidate for a named target. A name may match both a contact
 * and a chat (e.g. a saved contact with an open conversation) — that is fine when
 * both refer to the same JID. Different JIDs => ambiguous.
 */
export function pickCandidate(
  contacts: ContactCandidate[],
  chats: ChatCandidate[],
  rawName: string,
): { jid: string; via: 'contact' | 'chat' } {
  const contactHits = exactNameMatch(contacts, rawName);
  const chatHits = exactNameMatch(chats, rawName);
  const byJid = new Map<string, 'contact' | 'chat'>();
  for (const hit of contactHits) if (!byJid.has(hit.jid)) byJid.set(hit.jid, 'contact');
  for (const hit of chatHits) if (!byJid.has(hit.jid)) byJid.set(hit.jid, 'chat');
  if (byJid.size === 1) {
    const [jid, via] = [...byJid.entries()][0]!;
    return { jid, via };
  }
  if (byJid.size > 1) {
    fail(
      'AMBIGUOUS_TARGET',
      `Target "${rawName}" matches multiple chats/contacts (${[...byJid.keys()].join(', ')}). Use a full JID or phone number.`,
    );
  }
  fail('TARGET_NOT_FOUND', `No contact or chat exactly named "${rawName}" on the selected account.`);
}

/**
 * Account routing:
 *  - explicit --as always wins, except a Muse alias pins its configured account
 *    (a conflicting --as is an error, never a silent switch)
 *  - --reply-id without --as: the caller must already have established the
 *    original account (replyAccount) — we never guess which account a reply
 *    belongs to
 *  - otherwise the caller's defaultForNew (new sends) or defaultForRead applies
 */
export function resolveAccount(opts: {
  command: Command;
  explicit?: Account;
  replyId?: string;
  replyAccount?: Account | null;
  museEntry?: RegistryEntry;
  defaultForNew: Account;
  defaultForRead: Account;
}): Account {
  if (opts.museEntry) {
    if (opts.explicit && opts.explicit !== opts.museEntry.account) {
      fail(
        'USAGE',
        `Muse alias is configured for account "${opts.museEntry.account}"; --as ${opts.explicit} conflicts.`,
      );
    }
    return opts.museEntry.account;
  }
  if (opts.explicit) return opts.explicit;
  if (opts.replyId) {
    if (!opts.replyAccount) {
      fail(
        'USAGE',
        'Replies require an established original account: pass --as agent|personal explicitly (or resolve the reply first).',
      );
    }
    return opts.replyAccount;
  }
  return opts.command === 'send' || opts.command === 'notify' || opts.command === 'call' || opts.command === 'ask'
    ? opts.defaultForNew
    : opts.defaultForRead;
}

/** Validate the --at/--timezone pair for a scheduled send. */
export function validateSchedule(at: string | undefined, timezone: string | undefined, now: Date): { scheduledAt: string; timezone: string } | null {
  if (at === undefined && timezone === undefined) return null;
  if (at === undefined || timezone === undefined) {
    fail('USAGE', 'Scheduled sends require both --at and --timezone.');
  }
  const parsed = new Date(at);
  if (Number.isNaN(parsed.getTime()) || !/T/.test(at)) {
    fail('USAGE', `--at must be an RFC3339 timestamp with timezone, got: ${at}.`);
  }
  // Require an explicit offset/Z in the string, not a naive local time.
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(at)) {
    fail('USAGE', `--at must carry a timezone offset or Z, got: ${at}.`);
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    fail('USAGE', `--timezone is not a valid IANA zone: ${timezone}.`);
  }
  if (parsed.getTime() <= now.getTime()) fail('USAGE', `--at must be in the future, got: ${at}.`);
  return { scheduledAt: parsed.toISOString(), timezone };
}

// ---------------------------------------------------------------------------
// GOWA slot resolution

export interface SlotInfo {
  /** GOWA slot id (X-Device-Id). */
  slotId: string;
  /** Account JID from /devices (e.g. 628…@s.whatsapp.net); '' when unpaired. */
  jid: string;
  account: Account;
}

export interface DeviceListEntry {
  id?: unknown;
  jid?: unknown;
  phone_number?: unknown;
}

/**
 * Map env-configured slots ({account, slotId}) to verified /devices entries.
 * A slot is verified only when /devices contains its exact id AND its JID is
 * non-empty. Two accounts must never resolve to the same slot/JID.
 */
export function resolveSlots(
  configured: { account: Account; slotId: string }[],
  devices: DeviceListEntry[],
): Map<Account, SlotInfo> {
  const byId = new Map<string, DeviceListEntry>();
  for (const device of devices) {
    if (typeof device?.id === 'string' && device.id !== '') byId.set(device.id, device);
  }
  const resolved = new Map<Account, SlotInfo>();
  const usedSlots = new Map<string, Account>();
  const usedJids = new Map<string, Account>();
  for (const { account, slotId } of configured) {
    if (!slotId) fail('CONFIG', `Missing GOWA slot for account "${account}".`);
    const entry = byId.get(slotId);
    if (!entry) {
      fail('VERIFY_FAILED', `GOWA slot "${slotId}" for account "${account}" was not found in /devices.`);
    }
    const jid = typeof entry.jid === 'string' ? entry.jid.trim() : '';
    if (jid === '') {
      fail('VERIFY_FAILED', `GOWA slot "${slotId}" for account "${account}" has no JID (unpaired?).`);
    }
    if (usedSlots.has(slotId)) {
      fail('CONFIG', `Accounts "${usedSlots.get(slotId)}" and "${account}" resolve to the same GOWA slot "${slotId}".`);
    }
    if (usedJids.has(jid)) {
      fail('CONFIG', `Accounts "${usedJids.get(jid)}" and "${account}" resolve to the same account JID.`);
    }
    usedSlots.set(slotId, account);
    usedJids.set(jid, account);
    resolved.set(account, { slotId, jid, account });
  }
  return resolved;
}

export function assertLoggedIn(status: { is_connected?: unknown; is_logged_in?: unknown }, account: Account): void {
  if (status.is_logged_in !== true || status.is_connected !== true) {
    fail(
      'VERIFY_FAILED',
      `Account "${account}" is not logged in and connected (is_logged_in=${String(status.is_logged_in)}, is_connected=${String(status.is_connected)}). Refusing to write; not switching accounts.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Turso (canonical_messages) identity

/**
 * DB device_id is the account JID (handleTemporaryBan/webhook_forward: device_id
 * = Store.ID JID, session_id = slot). A (device_id, session_id) pair is pinned
 * per account: reading an account whose DB identity was never observed must
 * fail loudly instead of silently returning another account's history.
 */
/** Canonical DB device_id forms for an account JID (bare, JID, PN-JID). */
export function deviceIdVariants(jid: string): string[] {
  const trimmed = jid.trim();
  const bare = trimmed.split('@')[0] ?? '';
  const variants = [trimmed, bare, bare ? `${bare}@s.whatsapp.net` : ''];
  return [...new Set(variants.filter((v) => v !== ''))];
}

export function normalizeDeviceId(deviceId: string): string {
  const trimmed = deviceId.trim();
  if (trimmed === '' || trimmed.includes('@')) return trimmed;
  return /^\d+$/.test(trimmed) ? `${trimmed}@s.whatsapp.net` : trimmed;
}

export interface PinnedDbIdentity {
  deviceIds: string[];
  sessionIds: string[];
}

/**
 * Pin the (device_id, session_id) scope for an account from observed rows.
 *  - current slot session observed          -> [slotId] only
 *  - only legacy '' sessions observed       -> [''] only (never merged with
 *    the current slot session; once slot rows appear, pin flips to [slotId])
 *  - no rows yet (fresh account)            -> [slotId] (future webhook rows)
 *  - rows only under a different session(s) -> VERIFY_FAILED (never merge
 *    another slot's history into this account)
 * Other sessions present alongside the slot session are excluded by scope.
 */
export function pinDbIdentity(
  slot: SlotInfo,
  observed: { deviceId: string; sessionId: string }[],
): PinnedDbIdentity {
  const deviceIds = deviceIdVariants(slot.jid);
  const normalized = new Set(deviceIds.map(normalizeDeviceId));
  const sessions = [
    ...new Set(
      observed
        .filter((o) => o.deviceId !== '' && normalized.has(normalizeDeviceId(o.deviceId)))
        .map((o) => o.sessionId),
    ),
  ];
  if (sessions.includes(slot.slotId)) return { deviceIds, sessionIds: [slot.slotId] };
  if (sessions.length === 0) return { deviceIds, sessionIds: [slot.slotId] };
  if (sessions.length === 1 && sessions[0] === '') {
    return { deviceIds, sessionIds: [''] };
  }
  fail(
    'VERIFY_FAILED',
    `Database session_id(s) ${sessions.join(', ')} for account "${slot.account}" do not match GOWA slot "${slot.slotId}"; refusing to merge identities.`,
  );
}

// ---------------------------------------------------------------------------
// Reply correlation for ask/wait

export interface IncomingCandidate {
  inboxId: number;
  messageId: string | null;
  body: string | null;
  repliedToId: string | null;
  chatId: string;
  senderJid?: string | null;
  bodySource?: 'gowa_history' | 'turso';
}

export type Correlation =
  | { kind: 'reply'; candidate: IncomingCandidate }
  | { kind: 'candidate'; candidate: IncomingCandidate }
  | { kind: 'unreadable'; candidate: IncomingCandidate }
  | { kind: 'none' };

/**
 * Correlate polled incoming messages with our outgoing message:
 *  - explicit replied_to_id === sent id  -> reply (certain)
 *  - in a group after our send, a non-reply is never correlated (someone
 *    else may be talking); standalone wait (no sent message) accepts the
 *    first inbound message in any chat, including groups
 *  - in a DM, the first incoming message is a candidate (labelled, not certain)
 *  - null body / unsupported rich payload -> unreadable, never a fake success
 */
export function correlateReply(
  candidates: IncomingCandidate[],
  opts: { sentMessageId: string | null; isGroup: boolean },
): Correlation {
  const seen = new Set<string>();
  const ordered = [...candidates].sort((a, b) => a.inboxId - b.inboxId);
  let fallback: IncomingCandidate | undefined;
  for (const candidate of ordered) {
    const dedupKey = candidate.messageId ?? `inbox:${candidate.inboxId}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    // Empty body with no media markers is an unsupported/rich payload: report it
    // as unreadable instead of pretending we got a text answer.
    const unreadable = candidate.body === null || candidate.body.trim() === '';
    if (opts.sentMessageId && candidate.repliedToId === opts.sentMessageId) {
      if (unreadable) return { kind: 'unreadable', candidate };
      return { kind: 'reply', candidate };
    }
    if (opts.sentMessageId && (opts.isGroup || candidate.repliedToId)) continue;
    fallback ??= candidate;
  }
  if (!fallback) return { kind: 'none' };
  return fallback.body?.trim() ? { kind: 'candidate', candidate: fallback } : { kind: 'unreadable', candidate: fallback };
}

export function isGroupChat(chatJid: string): boolean {
  return chatJid.endsWith('@g.us');
}

// ---------------------------------------------------------------------------
// GOWA response handling

export interface GowaEnvelope {
  code?: unknown;
  message?: unknown;
  results?: unknown;
}

/** Safe, credential-free summary of a failed GOWA call. Never echoes secrets. */
export function gowaErrorMessage(status: number, bodyText: string, code: string): string {
  let serverMessage = '';
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    if (typeof parsed.message === 'string' && parsed.message.trim() !== '') serverMessage = parsed.message.trim();
    else if (typeof parsed.code === 'string' && parsed.code.trim() !== '') serverMessage = parsed.code.trim();
  } catch {
    serverMessage = '';
  }
  const detail = serverMessage ? `: ${serverMessage.slice(0, 200)}` : '';
  return `GOWA ${code} failed with HTTP ${status}${detail}`;
}

export function requireSuccess(envelope: GowaEnvelope, status: number, what: string): void {
  if (status < 200 || status >= 300 || envelope.code !== 'SUCCESS') {
    const code = typeof envelope.code === 'string' ? envelope.code : 'unknown';
    const message = typeof envelope.message === 'string' ? envelope.message : '';
    fail('GOWA_ERROR', `${what} failed (HTTP ${status}, code ${code})${message ? `: ${message.slice(0, 200)}` : ''}`);
  }
}

export function isAuthFailure(status: number, code: unknown): boolean {
  return status === 401 || status === 403 || code === 'UNAUTHORIZED';
}
