import { on, once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const url = 'https://mcp.executor.sh/mcp';
const capture = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

async function readEnvironment(endpoint) {
  const signal = AbortSignal.timeout(60_000);
  // The official unit can be active before the listener opens, then return 503 during startup.
  while (true) {
    try {
      const response = await fetch(endpoint, { redirect: 'error', signal }).catch(error => {
        if (error.cause?.code !== 'ECONNREFUSED') throw error;
        return null;
      });
      if (response?.ok) return await response.json();
      if (response) {
        const starting = response.status === 503 && (await response.json().catch(() => null))?.status === 'starting';
        if (!starting) {
          await response.body?.cancel().catch(() => {});
          throw new Error(`Could not read the local T3 Code environment (HTTP ${response.status}).`);
        }
      }
      await delay(250, undefined, { signal });
    } catch (error) {
      if (signal.aborted) throw new Error('The local T3 Code environment did not become ready within 60 seconds.');
      throw error;
    }
  }
}

async function request(socket, messages, id, tag, payload = {}) {
  socket.send(JSON.stringify({ _tag: 'Request', id, tag, payload, headers: [] }));
  // Keep the iterator open for the next request after finding this reply.
  for (let message = await messages.next(); !message.done; message = await messages.next()) {
    for (const frame of [JSON.parse(message.value[0].data)].flat()) {
      if (frame._tag !== 'Exit' || frame.requestId !== id) continue;
      if (frame.exit._tag === 'Success') return frame.exit.value;
      throw new Error(`T3 Code rejected ${tag}.`);
    }
  }
  throw new Error(`T3 Code disconnected during ${tag}.`);
}

export async function configureExecutorMcp({ cli, port }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local T3 Code port.');
  const endpoint = new URL(`http://127.0.0.1:${port}/.well-known/t3/environment`);
  const { orchestrationProtocolVersion } = await readEnvironment(endpoint);
  if (!Number.isInteger(orchestrationProtocolVersion)) throw new Error('Could not identify the T3 Code RPC protocol.');
  endpoint.protocol = 'ws:';
  endpoint.pathname = '/ws';
  endpoint.searchParams.set('orchestrationProtocol', orchestrationProtocolVersion);

  // Authenticate to the local T3 settings API as the service owner, without involving Executor OAuth.
  const { sessionId, token } = JSON.parse(cli(['auth', 'session', 'issue', '--json', '--ttl', '1m',
    '--label', 'my-opencode setup', '--scope', 'orchestration:read', '--scope', 'providers:manage'], capture));
  let socket;
  try {
    if (!sessionId || !token) throw new Error('T3 Code did not issue a local settings session.');
    const signal = AbortSignal.timeout(10_000);
    socket = new WebSocket(endpoint, { headers: { Authorization: `Bearer ${token}` } });
    const messages = on(socket, 'message', { signal, close: ['close', 'error'] });
    await once(socket, 'open', { signal });
    const { mcpServers } = await request(socket, messages, '1', 'server.getSettings');
    if (!mcpServers || typeof mcpServers !== 'object' || Array.isArray(mcpServers)) {
      throw new Error('T3 Code did not return an MCP server list.');
    }
    if (Object.hasOwn(mcpServers, 'executor') || Object.values(mcpServers).some(server => server.transport?.url === url)) {
      return false;
    }
    const saved = await request(socket, messages, '2', 'server.updateSettings', {
      patch: { mcpServers: { executor: { enabled: true, transport: { type: 'http', url, headers: [] } } } },
    });
    if (saved.mcpServers?.executor?.transport?.url !== url) throw new Error('T3 Code did not save the Executor MCP server.');
    return true;
  } finally {
    socket?.close();
    if (sessionId) {
      try { cli(['auth', 'session', 'revoke', sessionId], capture); }
      catch { console.warn('T3 Code: could not revoke the local settings session. It expires in one minute.'); }
    }
  }
}
