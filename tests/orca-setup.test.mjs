import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setup } from '../dot_config/orca/setup.mjs';

test('installs the official package, wraps the localhost service and pairs only once', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-setup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const wrapper = path.join(home, '.config/orca/service.sh');
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  fs.copyFileSync(new URL('../dot_config/orca/service.sh', import.meta.url), wrapper);

  const name = 'orca-ide_1.4.297_amd64.deb';
  const checksum = 'a'.repeat(64);
  const tag = 'v1.4.297';
  const download = `https://github.com/stablyai/orca/releases/download/${tag}/${name}`;
  const calls = [];
  const options = {
    env: { HOME: home },
    platform: 'linux',
    architecture: 'x64',
    log: () => {},
    execute(command, args) {
      calls.push([command, ...args]);
      let stdout = '';
      if (args.at(-1).endsWith('/releases/latest')) {
        stdout = JSON.stringify({
          tag_name: tag, assets: [{ name, browser_download_url: download, digest: `sha256:${checksum}` }],
        });
      }
      if (command === 'sha256sum') stdout = `${checksum}  package\n`;
      if (command === 'dpkg-deb') {
        const binary = path.join(args.at(-1), 'opt/Orca/resources/bin/orca-ide');
        fs.mkdirSync(path.dirname(binary), { recursive: true });
        fs.writeFileSync(binary, '', { mode: 0o755 });
      }
      if (command === '/bin/sh') stdout = '{"browserUrl":"http://127.0.0.1:6768/"}\n';
      return { status: 0, stdout };
    },
  };

  await setup(options);
  const unit = path.join(home, '.config/systemd/user/orca-remote.service');
  const offer = path.join(home, '.local/state/orca/localhost-pairing.json');
  const contents = fs.readFileSync(unit, 'utf8');
  assert.ok(contents.includes(`ExecStart=/bin/sh "${wrapper}"`));
  assert.match(contents, /--no-pairing --port 6768 --bind 127\.0\.0\.1 --pairing-address 127\.0\.0\.1 --refuse-public/);
  assert.equal(fs.statSync(offer).mode & 0o777, 0o600);
  assert.deepEqual(calls.at(-1).slice(3), ['pair', '--environment', 'local', '--address', '127.0.0.1', '--json']);

  calls.length = 0;
  await setup(options);
  assert.deepEqual(calls.map(([command]) => command), ['systemctl', 'systemctl', 'systemctl', 'curl']);
  assert.deepEqual(calls[2], ['systemctl', '--user', 'restart', 'orca-remote.service']);
  assert.equal(fs.readFileSync(unit, 'utf8'), contents);
});

test('service wrapper loads the managed environment and preserves arguments', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-env-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const shellConfig = path.join(home, '.config/shell');
  fs.mkdirSync(shellConfig, { recursive: true });
  fs.writeFileSync(path.join(shellConfig, 'env.sh'), 'export ORCA_TERMINAL_MEMORY_MAX=2G\n');

  const wrapper = fileURLToPath(new URL('../dot_config/orca/service.sh', import.meta.url));
  const result = spawnSync('/bin/sh', [
    wrapper, '/bin/sh', '-c', 'printf "%s\\n" "$ORCA_TERMINAL_MEMORY_MAX" "$PATH" "$1"', 'orca', 'a b',
  ], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trimEnd().split('\n'), [
    '2G', `${home}/.local/bin:${home}/.local/share/mise/shims:/usr/bin:/bin`, 'a b',
  ]);
});
