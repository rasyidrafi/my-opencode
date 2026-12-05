import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { setupProxy } from './openchamber-proxy.mjs';

test('proxy setup validates nginx configuration and can be repeated', t => {
  const found = spawnSync('which', ['nginx'], { encoding: 'utf8', env: { ...process.env, PATH: `${process.env.PATH}:/usr/sbin:/sbin` } });
  if (found.status !== 0) return t.skip('nginx is not installed');
  const home = mkdtempSync(path.join(os.tmpdir(), 'openchamber-proxy-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const calls = [];
  const execute = (cmd, args, options) => {
    calls.push([cmd, args]);
    return cmd === 'systemctl' ? { status: 0 } : spawnSync(cmd, args, options);
  };
  const env = { ...process.env, HOME: home };
  setupProxy(env, execute);
  const config = readFileSync(path.join(home, '.config/openchamber-proxy/nginx.conf'), 'utf8');
  setupProxy(env, execute);
  assert.equal(readFileSync(path.join(home, '.config/openchamber-proxy/nginx.conf'), 'utf8'), config);
  assert.match(config, /listen 127\.0\.0\.1:3000/);
  assert.match(config, /proxy_pass http:\/\/127\.0\.0\.1:3563/);
  assert.equal(calls.filter(([cmd, args]) => cmd === 'systemctl' && args.includes('enable')).length, 2);
});
