import { setTimeout as delay } from 'node:timers/promises';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

async function stopRelay() {
  requireTaskPlatform('playwriter:uninstall', ['linux', 'windows']);
  const port = Number(process.env.PLAYWRITER_PORT || 19988);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PLAYWRITER_PORT');
  const base = 'http://127.0.0.1:' + port;
  const headers = {};
  if (process.env.PLAYWRITER_TOKEN) headers.Authorization = 'Bearer ' + process.env.PLAYWRITER_TOKEN;
  const request = (route, options) => fetch(base + route, {
    headers, redirect: 'error', signal: AbortSignal.timeout(5000), ...options,
  });
  async function probe() {
    try {
      const response = await request('/version');
      if (!response.ok) throw new Error('Cannot identify the relay on port ' + port);
      const info = await response.json();
      if (!info.instanceId || !Number.isInteger(info.activeExecutes)) throw new Error('Unrecognized relay on port ' + port);
      return info;
    } catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') return null;
      throw error;
    }
  }
  const relay = await probe();
  if (!relay) return;
  const response = await request('/cli/drain', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ instanceId: relay.instanceId, timeoutMs: 30000 }),
  });
  if (response.status !== 202) throw new Error('Relay shutdown failed (HTTP ' + response.status + ')');
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    await delay(250);
    if (!(await probe())) return;
  }
  throw new Error('Timed out waiting for relay shutdown');
}

try {
  await stopRelay();
  console.log('Playwriter relay is stopped.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
