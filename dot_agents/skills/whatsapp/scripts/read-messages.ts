// Legacy reader — superseded by wa.ts, which pins (device_id, session_id)
// per account. This shim keeps the old positional interface working with
// session isolation fixed (it previously mixed sessions under one
// device_id). New code should use wa.ts. See SKILL.md.
//
//   bun --install=auto read-messages.ts accounts
//   bun --install=auto read-messages.ts chats <account>
//   bun --install=auto read-messages.ts recent <account> [limit]
//   bun --install=auto read-messages.ts messages <account> <chat> [limit]
//
// device_id is the account identity recorded by the webhook, not a GOWA slot.
import { main, realEnvDeps } from './wa.ts';

process.exitCode = await main(process.argv.slice(2), realEnvDeps());
