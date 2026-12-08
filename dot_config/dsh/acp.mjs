import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { globalDsh } from './global.mjs';

function withoutMcpServers(message) {
  if (Array.isArray(message)) return message.map(withoutMcpServers);
  if (typeof message?.method === 'string' && Array.isArray(message.params?.mcpServers)) {
    message.params.mcpServers = [];
  }
  return message;
}

// The ACP bridge checks RAWROUTE_API_KEY based on the route ID, even when
// the route itself uses RAWROUTE_LOCAL_API_KEY. Alias only for this process.
const env = { ...process.env };
if (fs.existsSync(path.join(os.homedir(), '.config/rawroute/local-enabled'))) {
  if (!env.RAWROUTE_LOCAL_API_KEY?.trim()) {
    console.error('RAWROUTE_LOCAL_API_KEY is missing; load the RawRoute secrets before starting DSH.');
    process.exit(1);
  }
  env.RAWROUTE_API_KEY = env.RAWROUTE_LOCAL_API_KEY;
}
const patch = fileURLToPath(new URL('./rawroute-acp.yml', import.meta.url));
let installed;
try { installed = globalDsh({ env }); } catch { /* Keep existing DSH installations usable. */ }
const child = spawn(installed ? process.execPath : 'dsh', [...(installed ? [installed.entry] : []), '--profile', 'acp', '--patch', patch], {
  env, stdio: ['pipe', 'inherit', 'inherit'], shell: !installed && process.platform === 'win32', windowsHide: true,
});
const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
const inputClosed = new AbortController();
child.stdin.on('error', () => inputClosed.abort());

async function forwardRequests() {
  try {
    for await (const line of input) {
      if (inputClosed.signal.aborted) break;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        console.error('Ignoring malformed ACP input.');
        continue;
      }
      if (!child.stdin.write(JSON.stringify(withoutMcpServers(message)) + '\n')) {
        await once(child.stdin, 'drain', { signal: inputClosed.signal });
      }
    }
  } catch {
    if (!inputClosed.signal.aborted) {
      console.error('Unable to forward ACP input.');
      child.kill();
      process.exitCode = 1;
    }
  } finally {
    child.stdin.end();
  }
}

void forwardRequests();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('error', () => {
  console.error('Unable to start dsh; ensure the Mise shim is on PATH.');
  process.exitCode = 1;
});
child.on('close', (code) => {
  inputClosed.abort();
  input.close();
  process.stdin.pause();
  process.exitCode ||= code ?? 1;
});
