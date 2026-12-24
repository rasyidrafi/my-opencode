import { requireTaskPlatform } from '../my-opencode/platform.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const routerUnit = 'myt3-nginx.service';
export const routerConfig = '/etc/myt3-https/nginx.conf';
export const nineDriveConfig = '/etc/9drive-https/nginx.conf';
export const renewalHook = '/etc/letsencrypt/renewal-hooks/deploy/myt3-nginx';
export const duckdnsNames = [
  { domain: 'myt3.duckdns.org', short: 'myt3', upstream: 'http://127.0.0.1:3774' },
  { domain: '9driveku.duckdns.org', short: '9driveku', upstream: 'http://127.0.0.1:5173' },
];
export const tailscaleServePort = 8443;
export const loopbackTlsPort = 9443;

export function routerConfigs(tailscaleIp) {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(tailscaleIp)) {
    throw new Error(`Invalid Tailscale IPv4 address: ${tailscaleIp}`);
  }
  const mapEntries = duckdnsNames
    .map(({ domain }) => `        ${domain.padEnd(22)}127.0.0.1:${loopbackTlsPort};`)
    .join('\n');
  const myt3 = duckdnsNames[0];
  const nineDrive = duckdnsNames[1];
  const main = `load_module modules/ngx_stream_module.so;
user www-data;
worker_processes 2;
pid /run/myt3-nginx.pid;
error_log stderr warn;
events { worker_connections 2048; }

# SNI routing on the Tailscale IP:443.
# DuckDNS names terminate here; the Tailscale name and everything else
# pass through untouched to tailscaled (Tailscale Serve, --https=8443).
stream {
    map $ssl_preread_server_name $myt3_backend {
${mapEntries}
        default               ${tailscaleIp}:${tailscaleServePort};
    }
    server {
        listen ${tailscaleIp}:443;
        ssl_preread on;
        proxy_pass $myt3_backend;
        proxy_connect_timeout 5s;
        proxy_timeout 1h;
    }
}

http {
  access_log off;
  server_tokens off;
  map $http_upgrade $upgrade_connection { default upgrade; '' close; }
  server {
    listen ${tailscaleIp}:80;
    server_name ${myt3.domain};
    return 308 https://${myt3.domain}$request_uri;
  }
  server {
    listen 127.0.0.1:${loopbackTlsPort} ssl;
    server_name ${myt3.domain};
    if ($host != ${myt3.domain}) { return 421; }
    ssl_certificate /etc/letsencrypt/live/${myt3.domain}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${myt3.domain}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:myt3:10m;
    client_max_body_size 128m;
    location / {
      proxy_pass ${myt3.upstream};
      proxy_http_version 1.1;
      proxy_set_header Host $host;
      proxy_set_header X-Forwarded-Host $host;
      proxy_set_header X-Forwarded-Proto https;
      proxy_set_header X-Forwarded-For $remote_addr;
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $upgrade_connection;
      proxy_buffering off;
      proxy_request_buffering off;
      proxy_read_timeout 3600s;
      proxy_send_timeout 3600s;
    }
  }
  include ${nineDriveConfig};
}
`;
  const nine = `server {
    listen ${tailscaleIp}:80;
    server_name ${nineDrive.domain};
    return 308 https://${nineDrive.domain}$request_uri;
}

server {
    listen 127.0.0.1:${loopbackTlsPort} ssl;
    server_name ${nineDrive.domain};
    ssl_certificate /etc/letsencrypt/live/${nineDrive.domain}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${nineDrive.domain}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 5121m;

    location / {
        proxy_pass ${nineDrive.upstream};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
`;
  return { main, nine };
}

export function routerUnitContents() {
  return `[Unit]
Description=T3 Code HTTPS reverse proxy on Tailscale
After=network-online.target tailscaled.service
Wants=network-online.target tailscaled.service
StartLimitIntervalSec=0
[Service]
Type=simple
ExecStartPre=/usr/sbin/nginx -t -c ${routerConfig}
ExecStart=/usr/sbin/nginx -c ${routerConfig} -g 'daemon off;'
ExecReload=/bin/kill -HUP $MAINPID
KillSignal=SIGQUIT
Restart=on-failure
RestartSec=10
[Install]
WantedBy=multi-user.target
`;
}

export function renewalHookContents() {
  return `#!/bin/sh
if [ "$RENEWED_LINEAGE" = /etc/letsencrypt/live/myt3.duckdns.org ]; then
  /usr/sbin/nginx -t -c ${routerConfig} && systemctl reload myt3-nginx.service
fi
`;
}

export function dnsHookContents(domain, short) {
  // The DuckDNS token itself is only read from the target machine's private
  // file at renewal time; it is never part of this generated script.
  const directory = domain === 'myt3.duckdns.org' ? '/etc/myt3-https' : '/etc/9drive-https';
  return `#!/usr/bin/python3
import os,sys,time,json,urllib.request,urllib.parse,pathlib
if os.environ['CERTBOT_DOMAIN'] != '${domain}': sys.exit('Unexpected domain')
value=os.environ['CERTBOT_VALIDATION']
params={'domains':'${short}','token':pathlib.Path('${directory}/duckdns.token').read_text().strip(),'txt':value}
if sys.argv[1]=='cleanup': params['clear']='true'
for attempt in range(4):
    try:
        with urllib.request.urlopen('https://www.duckdns.org/update?'+urllib.parse.urlencode(params),timeout=15) as r:
            if r.read().strip()==b'OK': break
    except OSError: pass
    time.sleep(3)
else: sys.exit('DuckDNS TXT update failed')
if sys.argv[1]=='cleanup':sys.exit(0)
for attempt in range(25):
    time.sleep(5)
    try:
        with urllib.request.urlopen('https://dns.google/resolve?name=_acme-challenge.${domain}&type=TXT',timeout=6) as r:
            if any(a['data'].strip('"')==value for a in json.load(r).get('Answer',[])): break
    except (OSError,ValueError): pass
else: sys.exit('DNS challenge did not propagate')
time.sleep(10)
`;
}

function run(command, args, options = {}) {
  const result = (options.execute ?? spawnSync)(command, args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 120_000,
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env: options.env ?? process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = options.capture ? `${result.stderr ?? ''}${result.stdout ?? ''}`.trim() : '';
    throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}.${detail ? ` ${detail}` : ''}`);
  }
  return result.stdout ?? '';
}

function sudoRun(args, options = {}) {
  const getuid = options.getuid ?? (() => process.getuid?.() ?? 1);
  // Follow the repository pattern: Mise runs as the intended user and only
  // individual privileged commands elevate. If already root, run directly.
  return getuid() === 0
    ? run(args[0], args.slice(1), options)
    : run('sudo', ['--', ...args], options);
}

function capture(command, args, options = {}) {
  return run(command, args, { ...options, capture: true });
}

function tailscaleIpv4(execute = spawnSync, env = process.env) {
  const output = capture('tailscale', ['ip', '-4'], { execute, env }).trim().split(/\s+/).filter(Boolean);
  const ip = output.find(value => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value));
  if (!ip) throw new Error('Could not determine this node Tailscale IPv4 address. Run `tailscale ip -4` first.');
  return ip;
}

function writeRootFile(file, contents, mode, options) {
  const temporary = path.join(options.stagingDirectory, path.basename(file));
  options.fsImpl.writeFileSync(temporary, contents, { mode: 0o600 });
  sudoRun(['install', '-m', mode.toString(8), temporary, file], options);
}

function requireFile(file, label, fsImpl = fs) {
  const exists = () => {
    if (fsImpl.existsSync(file)) return true;
    try { fsImpl.accessSync(file); return true; }
    catch (error) {
      // Sudo-owned /etc files may be opaque to the intended user; only a
      // definite absence fails closed.
      return error?.code === 'EACCES' || error?.code === 'EPERM';
    }
  };
  if (!exists()) {
    throw new Error(`${label} is missing: ${file}. Provision the certificate/token on this machine first; this task never creates or prints secrets.`);
  }
}

export function setupRouter({
  platform = process.platform,
  env = process.env,
  execute = spawnSync,
  log = console.log,
  getuid = () => process.getuid?.() ?? 1,
  fsImpl = fs,
  tmpdir = os.tmpdir(),
} = {}) {
  requireTaskPlatform('tailscale:router:setup', ['linux'], platform, env);
  const privileged = { execute, getuid };

  const ip = tailscaleIpv4(execute, env);
  const configs = routerConfigs(ip);

  // Certificates and DuckDNS tokens stay machine-local. This task only
  // verifies that the renewal inputs already exist; it never reads, creates,
  // copies, or prints a token or private key.
  for (const { domain } of duckdnsNames) {
    requireFile(`/etc/letsencrypt/live/${domain}/fullchain.pem`, `${domain} certificate`, fsImpl);
    requireFile(`/etc/letsencrypt/live/${domain}/privkey.pem`, `${domain} private key`, fsImpl);
  }
  requireFile('/etc/myt3-https/duckdns.token', 'myt3 DuckDNS token', fsImpl);
  requireFile('/etc/9drive-https/duckdns.token', '9driveku DuckDNS token', fsImpl);

  if (getuid() !== 0) run('sudo', ['-v'], { execute, env });
  const stagingDirectory = fsImpl.mkdtempSync(path.join(tmpdir, 'tailscale-router-'));
  const staged = { ...privileged, fsImpl, stagingDirectory };
  try {
    sudoRun(['apt-get', 'update'], { ...privileged, timeout: 300_000 });
    sudoRun(['apt-get', 'install', '-y', '--no-install-recommends', 'nginx', 'libnginx-mod-stream', 'certbot'], { ...privileged, timeout: 300_000 });

    sudoRun(['install', '-d', '-m', '700', '/etc/myt3-https', '/etc/9drive-https'], privileged);
    writeRootFile(routerConfig, configs.main, 0o600, staged);
    writeRootFile(nineDriveConfig, configs.nine, 0o600, staged);
    writeRootFile('/etc/systemd/system/myt3-nginx.service', routerUnitContents(), 0o644, staged);
    writeRootFile(renewalHook, renewalHookContents(), 0o755, staged);
    for (const { domain, short } of duckdnsNames) {
      const directory = domain === 'myt3.duckdns.org' ? '/etc/myt3-https' : '/etc/9drive-https';
      writeRootFile(`${directory}/dns-hook`, dnsHookContents(domain, short), 0o700, staged);
    }

    sudoRun(['/usr/sbin/nginx', '-t', '-c', routerConfig], privileged);
    sudoRun(['systemctl', 'daemon-reload'], privileged);
    sudoRun(['systemctl', 'enable', '--now', routerUnit], { ...privileged, timeout: 180_000 });
    sudoRun(['systemctl', 'restart', routerUnit], { ...privileged, timeout: 180_000 });
  } finally {
    fsImpl.rmSync(stagingDirectory, { recursive: true, force: true });
  }

  const serve = capture('tailscale', ['serve', 'status', '--json'], { execute, env });
  const parsed = JSON.parse(serve);
  const expected = parsed?.TCP?.[String(tailscaleServePort)]?.HTTPS === true;
  if (!expected) {
    throw new Error(`Router installed, but Tailscale Serve is not listening on ${tailscaleServePort}. Run \`mise run t3code:connect --tailscale\` after T3 service setup.`);
  }
  log(`Done: nginx SNI router active on ${ip}:443; DuckDNS names terminate locally and Tailscale Serve passes through on ${tailscaleServePort}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { setupRouter(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
