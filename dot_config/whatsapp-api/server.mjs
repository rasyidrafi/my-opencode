import { timingSafeEqual } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

export function gateway(env, key, request = fetch) {
  const { GOWA_USERNAME: user, GOWA_PASSWORD: password, WHATSAPP_AGENT_DEVICE_ID: device } = env;
  const keys = Array.isArray(key) ? key : [key];
  if (!user || !password || !device || !keys.length || keys.some(k => !/^[a-f0-9]{64}$/.test(k))) {
    throw new Error('Missing or invalid WhatsApp gateway settings');
  }
  const expected = keys.map(k => Buffer.from(`Bearer ${k}`));
  const headers = {
    Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
    'X-Device-Id': device, 'Content-Type': 'application/json',
  };
  const history = { call: [], send: [] };
  return async req => {
    const path = new URL(req.url).pathname;
    const call = path === '/v1/calls';
    if (req.method !== 'POST' || (!call && path !== '/v1/messages/send')) return new Response(null, { status: 404 });
    const auth = Buffer.from(req.headers.get('authorization') ?? '');
    if (!expected.some(token => auth.length === token.length && timingSafeEqual(auth, token))) return new Response(null, { status: 401 });
    if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return new Response(null, { status: 415 });
    const body = await req.json().catch(() => null);
    const phone = body?.to;
    if (typeof phone !== 'string' || !/^[1-9]\d{6,14}$/.test(phone) ||
        Object.keys(body).some(k => k !== 'to' && (call || k !== 'message')) ||
        (!call && (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 4096))) {
      return new Response(null, { status: 400 });
    }
    const times = call ? history.call : history.send;
    const now = Date.now();
    while (times[0] <= now - (call ? 3600000 : 60000)) times.shift();
    if (times.length >= (call ? 3 : 10)) return new Response(null, { status: 429 });
    times.push(now);
    try {
      const upstream = await request(`http://127.0.0.1:28467/${call ? 'call/start' : 'send/message'}`, {
        method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(15000),
        body: JSON.stringify(call ? { target: phone } : { phone, message: body.message }),
      });
      const data = await upstream.json();
      if (upstream.ok && data?.results?.[call ? 'call_id' : 'message_id']) return Response.json({ accepted: true });
    } catch { /* Never return GOWA errors or retry ambiguous writes. */ }
    return new Response(null, { status: 502 });
  };
}

if (import.meta.main) {
  const dir = `${process.env.HOME}/.config/whatsapp-api`;
  const keys = readdirSync(dir, { withFileTypes: true })
    .filter(file => file.isFile() && /^key(?:-[1-9]\d*)?$/.test(file.name))
    .map(file => readFileSync(`${dir}/${file.name}`, 'utf8').trim());
  Bun.serve({ hostname: '127.0.0.1', port: 28468, maxRequestBodySize: 32768,
    development: false, fetch: gateway(process.env, keys) });
}
