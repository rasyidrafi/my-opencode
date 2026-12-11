import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const setup = fs.readFileSync(new URL('../dot_config/desktop/setup.sh', import.meta.url), 'utf8');
const install = setup.slice(setup.indexOf('install_xapp_plugin() {'), setup.indexOf('\nconfigure_touchpad() {'));

test('XApp setup upgrades obsolete plugins, preserves newer versions, and prefers a fixed distribution package', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xapp-setup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const put = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  put('dpkg-query', 'case "$*" in *xapp-sn-watcher*) printf installed;; *Status-Status*) printf installed;; *) printf "%s" "$TEST_VERSION";; esac');
  put('apt-cache', 'if [ "$1" = policy ]; then printf "  Candidate: %s\\n" "$TEST_CANDIDATE"; fi');
  put('curl', 'printf "%s\\n" "$*" >> "$TEST_LOG"; while [ "$1" != -o ]; do shift; done; touch "$2"');
  put('sha256sum', 'exit 0');
  const script = `${install}\nas_root() { printf 'apt %s\\n' "$*" >> "$TEST_LOG"; }\ninstall_xapp_plugin\n`;
  const run = (version, candidate) => {
    const log = path.join(root, 'log');
    fs.writeFileSync(log, '');
    const result = spawnSync('sh', ['-c', script], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_LOG: log, TEST_VERSION: version, TEST_CANDIDATE: candidate }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return fs.readFileSync(log, 'utf8');
  };
  assert.equal(run('0.4.2', '(none)'), '');
  assert.match(run('0.3.6+wilma', '0.4.2'), /apt apt-get install .* xfce4-xapp-status-plugin/);
  if (process.platform === 'linux' && fs.readFileSync('/etc/os-release', 'utf8').includes('VERSION_ID="13"') && spawnSync('dpkg', ['--print-architecture'], { encoding: 'utf8' }).stdout.trim() === 'amd64') {
    assert.match(run('0.3.6+wilma', '(none)'), /xfce4-xapp-status-plugin_0\.4\.1\+xia_amd64\.deb/);
  }
});
