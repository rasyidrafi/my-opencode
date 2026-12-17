import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Restrict the network-facing proxy to local and Tailscale address ranges.
export function setupProxy(env, execute) {
  const home = env.HOME;
  if (!home || !path.isAbsolute(home) || /[\r\n"\\]/.test(home)) throw new Error('HOME must be an absolute path without quotes or newlines');
  const directory = path.join(home, '.config', 'openchamber-proxy');
  const units = path.join(home, '.config', 'systemd', 'user');
  mkdirSync(directory, { recursive: true });
  mkdirSync(units, { recursive: true });
  for (const name of ['client', 'proxy', 'fastcgi', 'uwsgi', 'scgi']) mkdirSync(path.join(directory, name), { recursive: true });
  const config = `worker_processes 1;
pid "${directory}/nginx.pid";
error_log stderr;
events { worker_connections 1024; }
http {
  access_log off;
  client_body_temp_path "${directory}/client";
  proxy_temp_path "${directory}/proxy";
  fastcgi_temp_path "${directory}/fastcgi";
  uwsgi_temp_path "${directory}/uwsgi";
  scgi_temp_path "${directory}/scgi";
  map $http_upgrade $connection_upgrade { default upgrade; '' close; }
  server {
    listen 0.0.0.0:3000;
    listen [::]:3000;
    allow 127.0.0.0/8;
    allow 10.0.0.0/8;
    allow 172.16.0.0/12;
    allow 192.168.0.0/16;
    allow 100.64.0.0/10;
    allow ::1;
    allow fc00::/7;
    allow fe80::/10;
    deny all;
    location / {
      proxy_pass http://127.0.0.1:3563;
      proxy_http_version 1.1;
      proxy_set_header Host 127.0.0.1:3563;
      proxy_set_header X-Forwarded-Host $http_host;
      proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $connection_upgrade;
      proxy_buffering off;
      proxy_read_timeout 3600s;
    }
  }
}
`;
  const configPath = path.join(directory, 'nginx.conf');
  writeFileSync(configPath, config);
  const binary = execute('which', ['nginx'], { encoding: 'utf8', env: { ...env, PATH: `${env.PATH || ''}:/usr/sbin:/sbin` } });
  if (binary.error || binary.status !== 0 || !binary.stdout?.trim()) throw new Error('nginx is required for openchamber:setup; install it and retry.');
  const nginx = binary.stdout.trim();
  if (/[\r\n"\\]/.test(nginx)) throw new Error('Invalid nginx executable path');
  const check = execute(nginx, ['-t', '-p', directory, '-c', configPath], { stdio: 'inherit', env });
  if (check.error || check.status !== 0) throw new Error('OpenChamber nginx configuration check failed.');
  writeFileSync(path.join(units, 'openchamber-proxy.service'), `[Unit]\nDescription=OpenChamber network proxy\nAfter=network.target\n\n[Service]\nExecStart="${nginx}" -p "${directory}" -c "${configPath}" -g "daemon off;"\nRestart=on-failure\n\n[Install]\nWantedBy=default.target\n`);
  for (const args of [['--user', 'daemon-reload'], ['--user', 'enable', '--now', 'openchamber-proxy.service'], ['--user', 'restart', 'openchamber-proxy.service']]) {
    const result = execute('systemctl', args, { stdio: 'inherit', env });
    if (result.error || result.status !== 0) throw new Error('Could not start OpenChamber nginx proxy. Check port 3000 and the user service logs.');
  }
}
