import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { setupProxy } from './openchamber-proxy.mjs';

test('proxy setup validates nginx configuration and can be repeated', t => {
  const found = spawnSync('which', ['nginx'], { encoding: 'utf8', env: { ...process.env, PATH: `${process.env.PATH}:/usr/sbin:/sbin` } });
  const home = mkdtempSync(path.join(os.tmpdir(), 'openchamber-proxy-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const calls = [];
  const execute = (cmd, args, options) => {
    calls.push([cmd, args]);
    if (cmd === 'systemctl') return { status: 0 };
    if (found.status !== 0) return cmd === 'which' ? { status: 0, stdout: '/usr/sbin/nginx\n' } : { status: 0 };
    return spawnSync(cmd, args, options);
  };
  const env = { ...process.env, HOME: home };
  setupProxy(env, execute);
  const config = readFileSync(path.join(home, '.config/openchamber-proxy/nginx.conf'), 'utf8');
  setupProxy(env, execute);
  assert.equal(readFileSync(path.join(home, '.config/openchamber-proxy/nginx.conf'), 'utf8'), config);
  assert.match(config, /listen 0\.0\.0\.0:3000/);
  assert.match(config, /listen \[::\]:3000/);
  assert.match(config, /allow 100\.64\.0\.0\/10/);
  assert.match(config, /deny all/);
  assert.match(config, /proxy_pass http:\/\/127\.0\.0\.1:3563/);
  assert.equal(calls.filter(([cmd, args]) => cmd === 'systemctl' && args.includes('enable')).length, 2);
});
