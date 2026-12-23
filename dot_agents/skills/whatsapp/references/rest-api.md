# GOWA REST API reference

Reference baseline: **GOWA v9.11.0** ([OpenAPI spec](https://github.com/aldinokemal/go-whatsapp-web-multidevice/blob/v9.11.0/docs/openapi.yaml), [REST handlers](https://github.com/aldinokemal/go-whatsapp-web-multidevice/tree/v9.11.0/src/ui/rest)). The spec's internal version field lags the server version. The deployed instance reports **v9.12** (`GET /app/info`) with local patches; treat any v9.12-only or patch-only behavior as unverified until seen in a live response — check `/app/info` and the matching spec/handlers for the deployed version. This index covers the operations defined in the v9.11 spec; it is not a catalog of MCP, WebSocket, or dashboard endpoints.

Examples use `base`, `gowa`, `wa_rest`, and `path_part` from [SKILL.md](../SKILL.md). Use `gowa` for server/device administration and Chatwoot admin; use `wa_rest` for the other account operations. Tables give query names or JSON fields unless marked **multipart**. Percent-encode dynamic path segments, use `--get --data-urlencode` for GET filters, and use `--request DELETE --get --data-urlencode` for DELETE query parameters. Do not infer that GET is harmless: pairing, reconnect, logout, invite reset, and media download have side effects.

## Device pairing and administration

| Operation | Inputs and behavior |
| --- | --- |
| `GET /health` | Public, plain text at the server origin, outside the API base path. |
| `GET /app/info` | Server version, base path, upload limits, `scheduled_sends`, and `chatwoot_enabled`. |
| `GET /app/metrics` | Process, storage and aggregate connection metrics. No device header. |
| `GET /devices` | Registered slots and status. Use `results[].id` to choose a device; `null` is possible. |
| `POST /devices` | Add a slot with `{}` for an assigned ID, or `device_id`. Can also set the webhook fields below. |
| `GET /devices/{device_id}` | Show one registered slot. |
| `DELETE /devices/{device_id}` | Logs out, removes the slot, and clears associated data. Confirm which slot and that removal is intended. |
| `GET /devices/{device_id}/status` | Check `is_connected` and `is_logged_in`. |
| `GET /devices/{device_id}/login` | Start QR pairing; `results.qr_link`, `results.qr_duration` (seconds). |
| `POST /devices/{device_id}/login/code` | `phone` in the **query**, not in JSON; returns `results.pair_code`. |
| `POST /devices/{device_id}/logout` | Clears the WhatsApp session but keeps the slot. |
| `POST /devices/{device_id}/reconnect` | Reconnect an existing session. |

Prefer the dashboard for account-owner pairing. If explicitly asked to pair by API, choose or create the slot, then start **one** of the two flows. Have the account owner complete the flow on their phone under **Linked devices**, keep the QR/code private, and check the status afterward. Starting a pairing request is not proof that a device is logged in.

For QR pairing, have the user open **WhatsApp → Linked devices → Link a device** first. Download and display the actual `qr_link` PNG privately and use `qr_duration` for its lifetime. If expired, request a fresh QR for the same slot, not another `POST /devices`.

**Static URLs behind a proxy:** GOWA may return a different scheme or origin for `qr_link` or `file_url`. Never fetch an unexpected origin. For files returned by the trusted API, verify the path is under this instance's configured `<base-path>/statics/`, rejecting traversal, and fetch that path on the configured GOWA origin instead. `/statics` is served before Basic Auth in v9.11.0; don't forward API credentials or expose the URLs.

```bash
device=$(path_part "${sender_device:?Choose a device from GET /devices}")
# QR flow:
gowa "$base/devices/$device/login"
```

Or, for the pairing-code flow instead:

```bash
gowa --request POST --get --data-urlencode "phone=${PAIR_PHONE:?Provide the account phone}" \
  "$base/devices/$device/login/code"
```

After the owner completes the selected flow:

```bash
gowa "$base/devices/$device/status"
```

Older/alternate `/app` device routes:

| Operation | Inputs and behavior |
| --- | --- |
| `GET /app/devices` | Legacy device listing. Prefer `/devices`, which works before pairing and bypasses device middleware. |
| `GET /app/status` | Scoped to the selected device. |
| `GET /app/login` | Starts scoped QR pairing. |
| `GET /app/login-with-code` | Starts scoped pairing; query `phone`. |
| `GET /app/logout` | Logs out the selected slot. |
| `GET /app/reconnect` | Reconnects the selected slot. |
| `GET /app/passkey` | Pending WebAuthn challenge if the phone requests passkey pairing during QR login. |
| `POST /app/passkey/response` | Submit the authenticator's `PublicKeyCredential.toJSON()` assertion. Use the dashboard and the account owner's authenticator; do not fabricate or log the assertion. |
| `POST /app/passkey/confirm` | Complete the passkey handoff when required, after the owner confirms that the codes match. |

## User, contacts, and presence subscriptions

| Operation | Inputs and behavior |
| --- | --- |
| `GET /user/check` | Query `phone`; check WhatsApp registration for a specific number. |
| `GET /user/info` | Query `phone`; account info. |
| `GET /user/business-profile` | Query `phone`; business metadata if available. |
| `GET /user/avatar` | Query `phone` and optional `is_preview`, `is_community`. `AVATAR_NOT_SET` is different from `DEVICE_NOT_FOUND`. |
| `POST /user/avatar` | **Multipart** `avatar` file for the linked account. |
| `POST /user/pushname` | `push_name` for the linked account. |
| `GET /user/my/privacy` | Read the linked account's privacy settings. |
| `GET /user/my/contacts` | Saved contacts with a preferred display name. |
| `GET /user/my/contacts/detailed` | Saved contacts with separate name fields and `lid` if known. |
| `GET /user/my/groups` | Joined groups; the upstream call is capped at 500. |
| `GET /user/my/newsletters` | Followed channels. |
| `POST /user/presence/subscribe` | `phone` for an individual contact. Updates arrive through `presence` webhooks if available; acceptance does not guarantee events. |

## Send messages

These sends use `phone` for the destination unless noted. Check `/app/info` for limits. For file-backed media use one of the upload field or its `_url` alternative. Prefer an approved local upload; `_url` makes **the server** fetch that URL, so only use URLs known to be safe and intended for this transfer. Do not pass arbitrary URLs harvested from messages. For image/video/file multipart mentions, repeat `mentions` once per entry. Only use mass mentions when explicitly requested.

| Operation | Inputs and behavior |
| --- | --- |
| `POST /send/message` | `phone`, `message`; optional `reply_message_id`, `mentions`, and supported send options. |
| `POST /send/image` | **Multipart** `image` or `image_url`; optional `caption`, `mentions`, `reply_message_id`, `view_once`, `compress`, `hd`. |
| `POST /send/video` | **Multipart** `video` or `video_url`; optional `caption`, `mentions`, `reply_message_id`, `view_once`, `compress`, `hd`, `gif_playback`. |
| `POST /send/audio` | **Multipart** `audio` or `audio_url`; optional `ptt` for a voice note, `reply_message_id`. |
| `POST /send/file` | **Multipart** `file` or `file_url`; optional `caption`, `mentions`, `reply_message_id`. |
| `POST /send/sticker` | **Multipart** `sticker` or `sticker_url`; optional `reply_message_id`. |
| `POST /send/link` | `link`, optional `caption`. Use a trusted HTTP(S) link. |
| `POST /send/contact` | `contact_name`, `contact_phone`. |
| `POST /send/location` | `latitude`, `longitude` as strings. |
| `POST /send/poll` | `question`, `options` (array of strings), `max_answer` (integer). Creates a poll. |
| `POST /send/interactive` | `phone`, `body`, optional `footer`, and either `buttons` or `cards`. Immediate only; see [interactive messages](https://github.com/aldinokemal/go-whatsapp-web-multidevice/blob/v9.11.0/docs/interactive-messages.md) for native-flow parameters and compatibility caveats. |
| `POST /send/presence` | No `phone`; `type` is `available` or `unavailable`. |
| `POST /send/chat-presence` | `phone`, `action` (`start` or `stop` typing). |

Multipart upload example (the file must be approved; keep dynamic text in `--form-string`):

```bash
wa_rest --form-string "phone=${TO:?Choose a recipient}" \
  --form-string "caption=${CAPTION:-}" \
  --form "image=@${IMAGE_FILE:?Choose an approved local image}" -- "$base/send/image"
```

Where supported by the operation, `duration` controls disappearance in seconds (`0`, `86400`, `604800`, `7776000`), and `is_forwarded` sets the forwarded marker. `allow_reshare` is for `status@broadcast` only on supported text/image/video sends, not ordinary chats. A status post is a broadcast, not a direct message.

## Schedule sends

There is **no** `POST /send/schedules` creation endpoint. To schedule a supported send (text, standard media, contact, link, location, poll, or forward), add `scheduled_at` (future RFC3339) and `timezone` (IANA zone) to that endpoint's existing body or form fields. Without `scheduled_at`, the operation sends immediately. Do not drop schedule fields and retry if the deployed version does not support them. Presence and interactive sends cannot be scheduled.

```bash
gowa "$base/app/info" | jq -e '.results.scheduled_sends == true' >/dev/null || exit 1
jq -cn --arg phone "${TO:?Choose a recipient}" --arg text "${TEXT:?Provide message text}" \
  --arg time "${SEND_AT:?Set a future RFC3339 send time}" --arg zone "${TZ_NAME:?Set an IANA timezone}" \
  '{phone:$phone, message:$text, scheduled_at:$time, timezone:$zone, recurrence:"once"}' |
  wa_rest --header 'Content-Type: application/json' --data-binary @- "$base/send/message"
```

`recurrence` is `once` (default), `daily`, `weekly`, or `monthly`. Weekly requires `weekdays` (0=Sunday to 6=Saturday; repeat the form field in multipart), monthly requires `day_of_month` (1–31, clamped to the month's last day). `end_at` and `occurrence_limit` bound recurring schedules. The first run uses `scheduled_at`; recurrence rules apply to later runs. Confirm the time, time zone, and repeats before creating the schedule.

The creation response uses `results.schedule_id` and omits the immediate `message_id`. In the schedule list use `results.data[].id`; check `results.status` on the detail endpoint after pause, resume, or cancel. An overdue one-time schedule can send as soon as it resumes, so use a far-future time for authorized tests and verify `cancelled` before finishing.

| Operation | Inputs and behavior |
| --- | --- |
| `GET /send/schedules` | Query `status`, `search`, `message_type`, `limit`, `offset`. |
| `GET /send/schedules/{schedule_id}` | Check state, next run, and last error or message ID. |
| `POST /send/schedules/{schedule_id}/pause` | Suspend an active schedule. |
| `POST /send/schedules/{schedule_id}/resume` | Resume a paused schedule; an overdue one-time send can run immediately. |
| `POST /send/schedules/{schedule_id}/cancel` | Cancel future delivery and remove stored schedule media. |

## Chats, message actions, media, and calls

| Operation | Inputs and behavior |
| --- | --- |
| `GET /chats` | Query `limit`, `offset`, `search` (name), `has_media`, `archived`. Use `results.data[].jid` as the chat identifier. |
| `GET /chat/{chat_jid}/messages` | Query `limit`, `offset`, `search`, `start_time`, `end_time`, `media_only`, `is_from_me`. Times are ISO 8601. Stored rows in `results.data[]` use `id` and `content`, not `message_id` and `text`. With `media_only=true`, do not rely on `is_from_me=false` to exclude outgoing media. |
| `POST /chat/{chat_jid}/history` | Optional `count` (default 50, max 500). Requests older history from the phone asynchronously; requires an existing stored message as an anchor. Read `/messages` again after sync. |
| `POST /chat/{chat_jid}/pin` | JSON `pinned` boolean. |
| `POST /chat/{chat_jid}/archive` | JSON `archived` boolean. |
| `POST /chat/{chat_jid}/disappearing` | `timer_seconds`: `0`, `86400`, `604800`, or `7776000`. |
| `POST /message/{message_id}/reaction` | `phone` (the chat), `emoji`. |
| `POST /message/{message_id}/update` | `phone`, `message`; edit your own message within WhatsApp's edit window. Optional `link` or `media_type` (`image` or `document`) for a caption, not both. |
| `POST /message/{message_id}/read` | `phone`; sends a read receipt. Not necessary to fetch messages. |
| `POST /message/{message_id}/played` | `phone`; sends a played receipt for a stored incoming audio message. |
| `POST /message/{message_id}/star` | `phone`; star the message. |
| `POST /message/{message_id}/unstar` | `phone`; remove the star. |
| `POST /message/{message_id}/forward` | `phone` is the **destination**; source message must be in the selected device's storage. Optional `duration`, `force_reupload`, scheduling fields. Expired media may need the source phone online. |
| `POST /message/{message_id}/delete` | `phone`; delete for the linked account, not for everyone. |
| `POST /message/{message_id}/revoke` | `phone`; delete for everyone subject to WhatsApp permissions and limits. Group admin revocation of someone else's message also needs the original sender in local storage. |
| `GET /message/{message_id}/download` | Query `phone` is the source chat. Saves media server-side and returns JSON metadata, not the bytes. |
| `GET /call/logs` | Query `limit`, `offset`, `chat_jid`. Incoming calls recorded while connected; no outgoing calls or outcome/duration history. |
| `POST /call/reject` | JSON `caller_jid` (the webhook's `payload.from`) and `call_id` (its `payload.call_id`) from a current `call.offer`. Only works while ringing. |
| `POST /call/start` | Beta outgoing voice call. JSON `target` (phone or JID), optional `audio_file_path` (WAV/MP3) and `record_path` (WAV). Paths are relative to the GOWA server storage directory. Returns `results.call_id`; enable beta calls on the server. |
| `POST /call/hangup` | JSON `call_id`; ends the active beta call. |
| `POST /call/answer` | JSON `call_id`, optional `record_path` relative to server storage; accepts a ringing beta incoming call. Auto-reject configuration still applies. |

Use the stored message `id` as the path's `{message_id}` and the source chat JID as `phone`. For `results.file_url`, follow the [static URL checks above](#device-pairing-and-administration). Save to an explicitly approved location rather than using an untrusted filename from the response.

```bash
message=$(path_part "${MESSAGE_ID:?Choose a message ID}")
wa_rest --get --data-urlencode "phone=${CHAT_JID:?Choose the source chat}" \
  "$base/message/$message/download" | jq '.results | {filename, file_size, file_url}'
```

If the user wants a local copy, verify the returned URL first, then fetch it without forwarding the API credentials:

```bash
curl --disable --fail --silent --show-error --max-time 60 \
  --output "${OUTPUT_FILE:?Choose the output path}" -- "${VERIFIED_FILE_URL:?Verify results.file_url}"
```

## Groups

Use the full group JID from `/user/my/groups` or chat results, generally ending in `@g.us`. Group actions are subject to membership and admin privileges. Participant changes can report results per person; do not assume all changes succeeded just because the HTTP request did.

| Operation | Inputs and behavior |
| --- | --- |
| `GET /group/info` | Query `group_id`. |
| `POST /group` | `title`, `participants` (array). |
| `GET /group/participants` | Query `group_id`. |
| `GET /group/participants/export` | Query `group_id`; CSV, not JSON. Export private participant data only if requested. |
| `POST /group/participants` | `group_id`, `participants` array; add members. |
| `POST /group/participants/remove` | `group_id`, `participants` array; remove members. |
| `POST /group/participants/promote` | `group_id`, `participants` array; grant admin. |
| `POST /group/participants/demote` | `group_id`, `participants` array; remove admin. |
| `GET /group/info-from-link` | Query `link`; get metadata without joining. |
| `POST /group/join-with-link` | JSON `link`. |
| `GET /group/participant-requests` | Query `group_id`; pending join requests. |
| `POST /group/participant-requests/approve` | `group_id`, `participants` array of requested JIDs. |
| `POST /group/participant-requests/reject` | `group_id`, `participants` array of requested JIDs. |
| `POST /group/leave` | `group_id`. |
| `POST /group/photo` | **Multipart** `group_id`, `photo` file. |
| `POST /group/name` | `group_id`, `name`. |
| `POST /group/locked` | `group_id`, `locked` boolean; restrict group settings to admins. |
| `POST /group/announce` | `group_id`, `announce` boolean; restrict posting to admins. |
| `POST /group/topic` | `group_id`, `topic` (empty to clear). |
| `GET /group/invite-link` | Query `group_id`, optional `reset`. Omit `reset` for a lookup; `reset=true` invalidates the existing invite. Treat the link as private. |

## Newsletters (channels)

Use `newsletter_id` (channel JID, usually `@newsletter`) and channel post `server_id` where requested. A channel post's server ID is not an ordinary chat message ID.

| Operation | Inputs and behavior |
| --- | --- |
| `GET /newsletter/info` | Query exactly one of `newsletter_id` or `invite`. |
| `GET /newsletter/directory` | Query `search_text` to search by name, or `view` and `country_codes` to browse; optional `categories`, `limit`, `cursor`. Use `next_cursor` while `has_more` is true. |
| `GET /newsletter/messages` | Query `newsletter_id`, optional `count`, `before`. Reads recent posts directly from WhatsApp. |
| `GET /newsletter/message-updates` | Query `newsletter_id`, `after` (server ID), optional `count`, `since`; engagement counters, not message bodies. |
| `POST /newsletter/follow` | JSON `newsletter_id`. |
| `POST /newsletter/unfollow` | JSON `newsletter_id`. |
| `GET /newsletter/live-updates` | List this device's live subscriptions. |
| `POST /newsletter/live-updates` | JSON `newsletter_id`; deliver counter updates via `newsletter.message` webhooks. GOWA renews subscriptions until removed; they do not survive a restart. |
| `DELETE /newsletter/live-updates` | Query `newsletter_id`; stop renewing the subscription. |
| `GET /newsletter/messages/{server_id}/download` | Query `newsletter_id`; downloads to server storage and returns file metadata/URL. |

## Webhooks and Chatwoot

GOWA outgoing webhooks are separate from inbound Chatwoot webhooks. Configure only an authorized receiver and keep TLS verification enabled. Before processing, verify `X-Hub-Signature-256: sha256=<hex>` as HMAC-SHA256 over the **raw** body with the configured webhook signing key. Use constant-time comparison and handle duplicate events. See [webhook payloads and event names](https://github.com/aldinokemal/go-whatsapp-web-multidevice/blob/v9.11.0/docs/webhook-payload.md).

| Operation | Inputs and behavior |
| --- | --- |
| `GET /devices/{device_id}/webhook` | Get per-device configuration. May expose the signing secret; filter output before displaying it. |
| `PATCH /devices/{device_id}/webhook` | `webhook_url` required; empty clears the override. Other fields: `webhook_secret`, `webhook_events` (comma-separated), `webhook_insecure_skip_verify` (keep `false`). Omitted fields can reset values, so preserve intended settings. |

The per-device URL normally replaces the global webhook for that device. `WHATSAPP_WEBHOOK_DEVICE_MERGE_GLOBAL` changes it to an addition. Prefer a narrow event allowlist such as `message,message.ack` if only messages and receipts are needed.

Chatwoot requires `chatwoot_enabled: true` from `/app/info`. History sync transfers private messages to an external service; confirm destination, time range, media, and groups before starting. Inbound callback routes can send WhatsApp messages; configure Chatwoot to call them with its signed requests, not ad hoc probe payloads. Use the [Chatwoot integration guide](https://github.com/aldinokemal/go-whatsapp-web-multidevice/blob/v9.11.0/docs/chatwoot.md) for signature and routing details.

| Operation | Inputs and behavior |
| --- | --- |
| `POST /chatwoot/sync` | `device_id`, `days_limit`, `include_media`, `include_groups`; starts a background import. |
| `GET /chatwoot/sync/status` | Query `device_id`; check sync progress. |
| `GET /chatwoot/configs` | List per-device routing configuration with masked tokens. |
| `GET /devices/{device_id}/chatwoot/config` | Read per-device routing with masked token. |
| `PUT /devices/{device_id}/chatwoot/config` | `chatwoot_url`, `account_id`, `inbox_id`, `api_token` (required on create; blank preserves it on update), optional `webhook_secret`, `enabled`. Omit the secret to preserve it; empty clears it. Routing changes can return `409` when conversations are already linked. |
| `DELETE /devices/{device_id}/chatwoot/config` | Delete the config and stored message links; do not use as an automatic workaround for a `409`. |
| `POST /chatwoot/webhook` | Inbound callback from Chatwoot; outside Basic Auth; prefer timestamped `X-Chatwoot-Signature`/`X-Chatwoot-Timestamp`. |
| `POST /chatwoot/webhook/{device_id}` | Inbound callback pinned to a slot; same signature scheme, with that device's configured account/inbox and secret. |
