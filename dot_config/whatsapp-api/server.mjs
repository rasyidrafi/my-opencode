import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const MAX_REQUEST = 100_000_000;
const FILE_LIMITS = { image: 20_000_000, file: 50_000_000, video: MAX_REQUEST, audio: MAX_REQUEST };
const validPhone = value => typeof value === 'string' && /^[1-9]\d{6,14}$/.test(value);
const coordinate = (value, limit) => typeof value === 'string' && /^-?\d{1,3}(?:\.\d{1,15})?$/.test(value) && Math.abs(Number(value)) <= limit;

// Bind the credential, not its filename. Exclusive creation prevents two first
// requests from claiming different recipients. Never overwrite a damaged record.
export function fileBindings(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return (id, phone) => {
    const path = `${dir}/${id}`;
    try {
      writeFileSync(path, phone, { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return readFileSync(path, 'utf8') === phone;
    }
  };
}

function memoryBindings() {
  const numbers = new Map();
  return (id, phone) => {
    if (!numbers.has(id)) numbers.set(id, phone);
    return numbers.get(id) === phone;
  };
}

async function parseSend(req, kind) {
  const type = req.headers.get('content-type')?.split(';')[0].trim();
  if (['image', 'video', 'audio', 'file'].includes(kind)) {
    if (type !== 'multipart/form-data') return 415;
    const input = await req.formData();
    const phone = input.get('to');
    const file = input.get(kind);
    const caption = input.get('caption');
    if (!validPhone(phone) || !(file instanceof File) || !file.size ||
        !file.name || /[\\/\x00-\x1f]/.test(file.name) ||
        (caption !== null && (kind === 'audio' || typeof caption !== 'string' || caption.length > 1024)) ||
        [...input.keys()].length !== (caption === null ? 2 : 3)) return 400;
    if (file.size > FILE_LIMITS[kind]) return 413;
    // Rebuild instead of forwarding remote URLs, device IDs or arbitrary fields.
    const body = new FormData();
    body.set('phone', phone);
    // Measure multipart overhead without copying the upload. GOWA uses
    // "phone" rather than "to", so its request can be slightly larger.
    body.set(kind, new Blob([], { type: file.type }), file.name);
    if (caption !== null) body.set('caption', caption);
    const overhead = (await new Response(body).blob()).size;
    if (file.size + overhead > MAX_REQUEST) return 413;
    body.set(kind, file, file.name);
    return { phone, body };
  }
  if (type !== 'application/json') return 415;
  const input = await req.json();
  const phone = input?.to;
  if (!validPhone(phone)) return 400;
  const count = Object.keys(input).length;
  if (kind === 'call' && count === 1) return { phone, body: JSON.stringify({ target: phone }) };
  if (kind === 'location' && count === 3 && coordinate(input.latitude, 90) && coordinate(input.longitude, 180)) {
    return { phone, body: JSON.stringify({ phone, latitude: input.latitude, longitude: input.longitude }) };
  }
  if (kind === 'message' && count === 2 && typeof input.message === 'string' && input.message.trim() && input.message.length <= 4096) {
    return { phone, body: JSON.stringify({ phone, message: input.message }) };
  }
  return 400;
}

export function gateway(env, key, request = fetch, bind = memoryBindings()) {
  const { GOWA_USERNAME: user, GOWA_PASSWORD: password, WHATSAPP_AGENT_DEVICE_ID: device } = env;
  const keys = Array.isArray(key) ? key : [key];
  if (!user || !password || !device || !keys.length || keys.some(k => !/^[a-f0-9]{64}$/.test(k))) {
    throw new Error('Missing or invalid WhatsApp gateway settings');
  }
  const expected = keys.map(k => ({ token: Buffer.from(`Bearer ${k}`), id: createHash('sha256').update(k).digest('hex') }));
  const headers = {
    Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
    'X-Device-Id': device,
  };
  const history = { call: [], send: [] };
  return async req => {
    const path = new URL(req.url).pathname;
    const call = path === '/v1/calls';
    const kind = call ? 'call' : path === '/v1/messages/send' ? 'message' :
      /^\/v1\/messages\/(image|video|audio|file|location)$/.exec(path)?.[1];
    if (req.method !== 'POST' || !kind) return new Response(null, { status: 404 });
    const auth = Buffer.from(req.headers.get('authorization') ?? '');
    const credential = expected.find(({ token }) => auth.length === token.length && timingSafeEqual(auth, token));
    if (!credential) return new Response(null, { status: 401 });
    const parsed = await parseSend(req, kind).catch(() => 400);
    if (typeof parsed === 'number') return new Response(null, { status: parsed });
    const { phone, body } = parsed;
    const times = call ? history.call : history.send;
    const now = Date.now();
    while (times[0] <= now - (call ? 3600000 : 60000)) times.shift();
    if (times.length >= (call ? 3 : 10)) return new Response(null, { status: 429 });
    try {
      if (!bind(credential.id, phone)) return new Response(null, { status: 403 });
    } catch { return new Response(null, { status: 503 }); }
    times.push(now);
    try {
      const upstream = await request(`http://127.0.0.1:28467/${call ? 'call/start' : `send/${kind}`}`, {
        method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(body instanceof FormData ? 90000 : 15000),
        headers: typeof body === 'string' ? { ...headers, 'Content-Type': 'application/json' } : headers,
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
  Bun.serve({ hostname: '127.0.0.1', port: 28468, maxRequestBodySize: MAX_REQUEST, idleTimeout: 120,
    development: false, fetch: gateway(process.env, keys, fetch, fileBindings(`${dir}/bindings`)) });
}
