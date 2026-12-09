import { createClient } from '@tursodatabase/serverless@1.4.1/compat';

// device_id is the account identity recorded by the webhook, not a GOWA slot.
const [command, account, chat, rawLimit] = process.argv.slice(2);
const usage = 'Usage: read-messages.ts accounts | chats <account> | recent <account> [limit] | messages <account> <chat> [limit]';
const limitText = command === 'recent' ? chat : rawLimit;
const limit = limitText === undefined ? 5 : Number(limitText);
if (!['accounts', 'chats', 'recent', 'messages'].includes(command ?? '') ||
    (command !== 'accounts' && !account) || (command === 'messages' && !chat) ||
    !Number.isInteger(limit) || limit < 1 || limit > 50 ||
    (command === 'accounts' && account !== undefined) ||
    (command === 'chats' && chat !== undefined) ||
    (command === 'recent' && rawLimit !== undefined) || process.argv.length > 6) {
  console.error(usage);
  process.exit(1);
}
const url = process.env.WHATSAPP_DB_URL;
const authToken = process.env.WHATSAPP_DB_AUTH_TOKEN;
if (!url || !authToken) {
  console.error('Set WHATSAPP_DB_URL and WHATSAPP_DB_AUTH_TOKEN.');
  process.exit(1);
}
if (!url.startsWith('turso://')) {
  console.error('WHATSAPP_DB_URL must be a turso:// URL.');
  process.exit(1);
}

const fields = 'timeline_timestamp, is_from_me, sender_display_name, from_name, body, chat_id, session_id, message_id, replied_to_id, quoted_body';
const query = command === 'accounts'
  ? { sql: 'SELECT device_id, COUNT(*) AS message_count, MAX(timeline_timestamp) AS latest FROM canonical_messages GROUP BY device_id ORDER BY latest DESC LIMIT 50', args: [] }
  : command === 'chats'
    ? { sql: 'SELECT chat_id, session_id, COUNT(*) AS message_count, MAX(timeline_timestamp) AS latest FROM canonical_messages WHERE device_id = ? GROUP BY chat_id, session_id ORDER BY latest DESC LIMIT 50', args: [account!] }
    : { sql: `SELECT ${fields} FROM canonical_messages WHERE device_id = ?${command === 'messages' ? ' AND chat_id = ?' : ''} ORDER BY timeline_timestamp DESC, id DESC LIMIT ?`, args: command === 'messages' ? [account!, chat!, limit] : [account!, limit] };

const db = createClient({ url, authToken });
try {
  const result = await db.execute(query);
  console.log(JSON.stringify(result.rows.map(row => Object.fromEntries(result.columns.map((name, i) => [name, row[i]])))));
} catch {
  console.error('WhatsApp database query failed; check the read-only token, URL, network, and schema.');
  process.exitCode = 1;
} finally {
  db.close();
}
