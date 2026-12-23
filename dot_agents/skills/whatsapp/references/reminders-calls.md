# Reminders, schedules, tasks, and calls

## Three kinds of "later" — do not confuse them

| Mechanism | Use for | How |
|---|---|---|
| **Static schedule** | Known message and time, e.g. “WA me at 8 to pay the bill”. | `send` or `notify` with `--at` and `--timezone`. Verify `scheduled_sends` via `GET /app/info`. Use [schedule controls](rest-api.md#schedule-sends) for recurrence. Never drop schedule fields to retry. |
| **Scheduled task** | Work at a future time, e.g. “Check the server tomorrow at 8, then WA me the result” or a future call. | Schedule the task with the host scheduler, not GOWA. Execute the check and `notify` or make the authorized call at run time. If no scheduler is available, say so. |
| **Event-triggered notification** | “WA me when deployment finishes” or “Tell me if they reply”. | Use a completion event or a bounded `wait` on the right account and chat. Check the condition before notifying. Do not claim monitoring continues after a timeout. |

CLI scheduling is a thin wrapper: `send --to TARGET --message TEXT --at <RFC3339> --timezone <IANA>` and `notify --message TEXT` with the same optional flags. Without `--at`, the send is immediate. Confirm time, timezone, and repeats before creating any schedule.

## Calls

Owner/current-user requests only; third-party calls need explicit authorization. Beta server-side endpoints: `POST /call/start` with `target` (phone or JID), optional `audio_file_path` and `record_path` (paths relative to GOWA server storage; recording only when requested/authorized). Acceptance means the call was **placed**, not answered — retain `results.call_id` and hang up with `POST /call/hangup` if needed. `call --to me` dials `WHATSAPP_OWNER_PHONE` from the agent account.

Do not retry an ambiguous call start. GOWA call logs cover incoming calls only; they cannot rule out an outgoing call. See [calls](rest-api.md#chats-message-actions-media-and-calls) for logs, reject, and answer.

## Acceptance ≠ delivery

- `send` success (`code: SUCCESS`) means GOWA **accepted** the request and returned a `message_id`. It is not proof WhatsApp delivered it, and not proof the recipient read it. Report acceptance honestly ("sent/accepted, message id …"), never "delivered" or "read" unless a receipt/ack proves it.
- A schedule creation returns `schedule_id`, not an immediate `message_id`.
- Throttling/rate limits (`429`): back off and report; do not hot-loop retries.
