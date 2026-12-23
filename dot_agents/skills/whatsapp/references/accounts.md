# Accounts, env, and selection

Two GOWA device slots back the accounts. Device IDs are **slots**, not people, phone numbers, or chat JIDs — never use one as a recipient.

| Env var | Meaning |
|---|---|
| `WHATSAPP_AGENT_DEVICE_ID` | Agent-account GOWA slot. Default for new external writes. |
| `WHATSAPP_PERSONAL_DEVICE_ID` | Personal-account GOWA slot. Default for reads; writes only when explicitly authorized. |
| `WHATSAPP_OWNER_PHONE` | Owner number, international digits without `+`. Target of `notify` and `call --to me`. |
| `WHATSAPP_MUSE_REGISTRY` | JSON object mapping alias → `{name, jid, account}`. Use `{}` if Muse chats are unused. |
| `GOWA_BASE_URL`, `GOWA_USERNAME`, `GOWA_PASSWORD` | GOWA REST connection (include any API base path in the URL). |
| `WHATSAPP_DB_URL`, `WHATSAPP_DB_AUTH_TOKEN` | Turso history database; the token is read-only. |

If a variable needed for the task is missing or empty, tell the user which one to configure and stop. Never guess a URL, device, or phone number, look for credentials elsewhere, or ask the user to paste secrets in chat.

## Selection rules

- New external write (`send`/`notify`/`call` to anyone): **agent** by default, including generic requests like "kirim ke Budi". Pass `--as agent` explicitly whenever the account matters.
- Read (`chats`/`recent`/`read`/`search`/`wait`): **personal** by default, unless the request or current conversation specifies another account. `accounts` lists both roles unless scoped with `--as`.
- Reply/quote: **the account the original message arrived on** — explicitly select that role (`--as personal` or `--as agent`) and use a `--reply-id` from the same chat. Never reply from the other account.
- Personal-account *writes* are on the owner's behalf: only when the user explicitly authorized personal for that action ("as me", `--as personal`). The personal read default never authorizes a personal send.
- `notify` and `call --to me` go from the agent account to `WHATSAPP_OWNER_PHONE`.
- **Never switch accounts on failure.** If the selected slot is unavailable or errors, stop and report. Do not silently fall back to the other account.

## Slot vs account identity

The history database records an observed account identity (`device_id` in the database) that is **not** a GOWA slot. Before reading, verify that the selected slot's account JID matches the database identity (use `accounts` output and, via REST, `GET /devices` plus `GET /app/status`). Do not infer the mapping from `WHATSAPP_OWNER_PHONE`, and do not merge identities across database sessions.

## Muse registry

For a Muse alias (e.g. Juliet), look up the **exact** alias in `WHATSAPP_MUSE_REGISTRY`: send to its configured `@bot` JID using its configured `account` (Juliet is configured on personal). If the alias is missing or ambiguous, ask — never guess a JID or substitute a phone number. See [Muse troubleshooting](muse.md).

## Ambiguity

If the recipient, chat, account, or time could match more than one target, ask one clarifying question before acting. Phone targets are country-code digits without `+` (or a full JID); Indonesian `08...` becomes `628...`. If the country code is unclear, ask.
