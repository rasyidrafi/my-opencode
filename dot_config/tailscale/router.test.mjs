import test from 'node:test';
import assert from 'node:assert/strict';
import {
  duckdnsNames,
  routerConfigs,
  routerUnitContents,
  renewalHookContents,
  dnsHookContents,
  tailscaleServePort,
  loopbackTlsPort,
} from './router.mjs';

test('router sends DuckDNS SNI to loopback TLS and everything else to Tailscale Serve 8443', () => {
  const { main, nine } = routerConfigs('100.116.16.20');
  assert.match(main, /load_module modules\/ngx_stream_module\.so;/);
  assert.match(main, /map \$ssl_preread_server_name \$myt3_backend \{[\s\S]*myt3\.duckdns\.org\s+127\.0\.0\.1:9443;/);
  assert.match(main, /map \$ssl_preread_server_name \$myt3_backend \{[\s\S]*9driveku\.duckdns\.org\s+127\.0\.0\.1:9443;/);
  assert.match(main, /default\s+100\.116\.16\.20:8443;/);
  assert.match(main, /listen 100\.116\.16\.20:443;/);
  assert.match(main, /listen 127\.0\.0\.1:9443 ssl;/);
  assert.match(main, /proxy_pass http:\/\/127\.0\.0\.1:3774;/);
  assert.match(main, /include \/etc\/9drive-https\/nginx\.conf;/);
  assert.equal(main.match(/listen 100\.116\.16\.20:443/g)?.length, 1);
  assert.match(nine, /listen 127\.0\.0\.1:9443 ssl;/);
  assert.match(nine, /proxy_pass http:\/\/127\.0\.0\.1:5173;/);
  assert.doesNotMatch(nine, /listen 100\.116\.16\.20:443/);
  assert.equal(tailscaleServePort, 8443);
  assert.equal(loopbackTlsPort, 9443);
});

test('router rejects a non-IPv4 Tailscale address', () => {
  assert.throws(() => routerConfigs('soy-wb.qilin-elver.ts.net'), /Invalid Tailscale IPv4/);
  assert.throws(() => routerConfigs('100.116.16.20; rm -rf /'), /Invalid Tailscale IPv4/);
});

test('unit and renewal hook keep the maintained router path and reload behavior', () => {
  assert.match(routerUnitContents(), /ExecStartPre=\/usr\/sbin\/nginx -t -c \/etc\/myt3-https\/nginx\.conf/);
  assert.match(routerUnitContents(), /ExecStart=\/usr\/sbin\/nginx -c \/etc\/myt3-https\/nginx\.conf -g 'daemon off;'/);
  assert.match(renewalHookContents(), /RENEWED_LINEAGE.*myt3\.duckdns\.org/);
  assert.match(renewalHookContents(), /systemctl reload myt3-nginx\.service/);
});

test('DuckDNS hooks are domain-scoped and never embed a token value', () => {
  for (const { domain, short } of duckdnsNames) {
    const hook = dnsHookContents(domain, short);
    assert.match(hook, new RegExp(domain.replaceAll('.', '\\.')));
    assert.match(hook, /duckdns\.token/);
    assert.match(hook, /dns\.google\/resolve\?name=/);
    assert.doesNotMatch(hook, /token['"]?\s*[:=]\s*['"][A-Za-z0-9_-]{16,}['"]/);
  }
});

test('setupRouter runs as the intended user and elevates only individual commands', async () => {
  const { setupRouter } = await import('./router.mjs');
  const calls = [];
  const execute = (command, args) => {
    calls.push([command, ...args].join(' '));
    if (command === 'tailscale' && args[0] === 'ip') return { status: 0, stdout: '100.116.16.20\n', stderr: '' };
    if (command === 'tailscale' && args[0] === 'serve') return { status: 0, stdout: JSON.stringify({ TCP: { 8443: { HTTPS: true } } }), stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  const fsImpl = {
    existsSync: () => true,
    accessSync: () => {},
    mkdtempSync: prefix => `${prefix}test-`,
    writeFileSync: () => {},
    rmSync: () => {},
  };
  setupRouter({
    platform: 'linux',
    env: {},
    execute,
    fsImpl,
    tmpdir: '/tmp/',
    getuid: () => 1000,
    log: () => {},
  });
  assert.equal(calls[0], 'tailscale ip -4');
  assert.ok(calls.includes('sudo -v'));
  assert.ok(calls.some(call => call.includes('sudo -- apt-get update')));
  assert.ok(calls.some(call => call.includes('sudo -- /usr/sbin/nginx -t -c /etc/myt3-https/nginx.conf')));
  assert.ok(calls.some(call => call.includes('sudo -- systemctl restart myt3-nginx.service')));
  assert.ok(calls.some(call => call.includes('sudo -- install -m 600') && call.includes('/etc/myt3-https/nginx.conf')));
  assert.ok(!calls.some(call => call.startsWith('sudo mise')));
});
