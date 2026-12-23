# Real-time: wait and ask

There is no SSE or WebSocket stream in this CLI. Real-time observation is **bounded polling** against the `webhook_inbox` table (Turso). Use the [CLI wrapper](../SKILL.md#whatsapp) below.

## Cursor discipline

`ask` captures the latest inbox row ID **before** sending and checks only later events for the selected account, session and chat. Use it instead of separate `send` and `wait` commands: `wait` starts a fresh cursor and could miss a fast reply. Pin `--as` to the original account when waiting.

## `wait`

```bash
wa wait --chat TARGET [--timeout seconds]   # default 60s
```

Polls `webhook_inbox` for new incoming messages in that chat until one arrives or the timeout expires. A timeout with no new rows is a normal result, not an error — report "no reply within Ns", do not invent one.

## `ask`

```bash
wa ask --to TARGET --message TEXT [--timeout seconds]  # default 60s
```

Sends, then waits for the reply (cursor taken before send). Attribute the response to its sender; distinguish quoted replies from unquoted candidates.

## Candidate vs explicit reply

- Explicit incoming reply: `replied_to_id` matches your outgoing message ID. Check the sender too, especially in groups.
- An unquoted message after your send is at most a candidate. A quote of a different ID is not a match.
- If a candidate arrives that is unrelated, stale, or from the wrong sender, say so rather than presenting it as the answer.

## Interpreting results

`--timeout` accepts 1–600 seconds. Capture the exit status as well as JSON. Exit 2 on timeout or unreadable content is **not** a reason to retry the send. `ask` includes the outgoing `message_id` on stdout after acceptance; `wait` reports these conditions on stderr. If you need to inspect earlier messages, use `read` on the same account and chat.

## Failures

- Timeout: report no reply; do not resend automatically.
- Ambiguous send outcome (network error after accept?): check the chat/schedules/receipts before any retry — and see [no retries on ambiguous writes](../SKILL.md#safety).
- No SSE: if the user asks to "watch" a chat indefinitely, explain polling is bounded (`--timeout`) and offer repeated `wait` calls rather than an endless loop.
