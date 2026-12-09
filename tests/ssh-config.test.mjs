import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repository = fileURLToPath(new URL('../', import.meta.url));
const chezmoi = process.env.CHEZMOI_TEST_BINARY || 'chezmoi';

function fixture(t, content, envOverrides = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-config-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const target = path.join(home, '.ssh/config');
  fs.mkdirSync(path.dirname(target));
  if (content !== undefined) fs.writeFileSync(target, content);
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'), XDG_CACHE_HOME: path.join(home, '.cache'), ...envOverrides };
  const apply = () => {
    const result = spawnSync(chezmoi, ['--source', repository, '--destination', home,
      '--config', path.join(home, 'chezmoi.toml'), '--persistent-state', path.join(home, 'state.boltdb'),
      '--no-tty', 'apply', '--force', target], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return fs.readFileSync(target, 'utf8');
  };
  const effective = host => {
    const result = spawnSync('ssh', ['-G', '-F', target, host], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return Object.fromEntries(result.stdout.trim().split(/\r?\n/).map(line => {
      const space = line.indexOf(' ');
      return [line.slice(0, space), line.slice(space + 1)];
    }));
  };
  return { apply, effective, target };
}

test('removes the managed fallback when Bitwarden is not on PATH', t => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-agent-path-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  let resolved = process.env.CHEZMOI_TEST_BINARY || spawnSync('which', ['chezmoi'], { encoding: 'utf8' }).stdout.trim();
  if (resolved.includes('/mise/shims/')) {
    resolved = path.join(spawnSync('mise', ['where', 'chezmoi'], { encoding: 'utf8' }).stdout.trim(), 'chezmoi');
  }
  fs.symlinkSync(resolved, path.join(bin, 'chezmoi'));
  const existing = '# >>> my-opencode SSH agent fallback >>>\nHost *\n    IdentityAgent ~/.bitwarden-ssh-agent.sock\n# <<< my-opencode SSH agent fallback <<<\n';
  const { apply } = fixture(t, existing, { PATH: bin });
  const result = apply();
  assert.ok(!result.includes('my-opencode SSH agent fallback'));
  assert.equal(apply(), result);
});

test('enables the fallback when the Linux Bitwarden desktop executable is present', { skip: process.platform !== 'linux' }, t => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-agent-bitwarden-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, 'bitwarden'), '#!/bin/sh\n', { mode: 0o755 });
  const { apply, effective } = fixture(t, undefined, { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  const first = apply();
  assert.ok(first.includes('# >>> my-opencode SSH agent fallback >>>'));
  for (const alias of ['soy', 'soy-wb', 'bull', 'halotec', 'ono']) {
    assert.equal(effective(alias).identityagent, path.join(os.homedir(), '.bitwarden-ssh-agent.sock'));
  }
  assert.notEqual(effective('personal').identityagent, path.join(os.homedir(), '.bitwarden-ssh-agent.sock'));
  assert.equal(effective('personal').pubkeyauthentication, 'true');
  assert.equal(apply(), first);
});

test('migrates ono to Tailscale and retains local identity options', t => {
  const existing = `# >>> my-opencode SSH aliases >>>
Host ono
    HostName ono.qilin-elver.ts.net
    User ono
    Port 50722
    IdentityFile ~/.ssh/ono.pub
    IdentitiesOnly yes
Host ono-public
    HostName 143.20.199.50
    User ono
    Port 50722
    IdentityFile ~/.ssh/ono.pub
    IdentitiesOnly yes
# <<< my-opencode SSH aliases <<<
Host ono
    IdentityFile /tmp/local-key
    IdentityAgent /tmp/local-agent.sock
`;
  const { apply, effective } = fixture(t, existing);
  const first = apply();
  assert.equal(apply(), first);
  const ono = effective('ono');
  assert.equal(ono.hostname, 'ono.qilin-elver.ts.net');
  assert.equal(ono.user, 'ono');
  assert.equal(ono.port, '22');
  assert.equal(ono.identitiesonly, 'yes');
  assert.equal(ono.identityagent, '/tmp/local-agent.sock');
  assert.match(first, /IdentityFile \/tmp\/local-key/);
  assert.equal((first.match(/IdentityFile ~\/\.ssh\/ono\.pub/g) || []).length, 1);
  assert.ok(!first.includes('Host ono-public'));
});

test('creates endpoints on a fresh home and is stable on reapply', t => {
  const { apply, effective } = fixture(t);
  const first = apply();
  assert.equal(apply(), first);
  for (const alias of ['soy', 'soy-wb', 'bull', 'halotec']) {
    const config = effective(alias);
    assert.equal(config.hostname, `${alias}.qilin-elver.ts.net`);
    assert.equal(config.user, alias);
    assert.equal(config.port, '22');
    if (first.includes('# >>> my-opencode SSH agent fallback >>>')) {
      assert.equal(config.identityagent, path.join(os.homedir(), '.bitwarden-ssh-agent.sock'));
    }
  }
  assert.equal(effective('halotec').pubkeyauthentication, 'true');
});

test('preserves local Halotec authentication while managing its endpoint', t => {
  const { apply, effective } = fixture(t, 'Host halotec\n    HostName old.example\n    User local-user\n    Port 2222\n    PubkeyAuthentication yes\n    PreferredAuthentications publickey\n    IdentityFile /tmp/local-key\n    IdentitiesOnly yes\n');
  const first = apply();
  assert.equal(apply(), first);
  const config = effective('halotec');
  assert.equal(config.hostname, 'halotec.qilin-elver.ts.net');
  assert.equal(config.user, 'halotec');
  assert.equal(config.port, '22');
  assert.equal(config.pubkeyauthentication, 'true');
  assert.equal(config.preferredauthentications, 'publickey');
  assert.equal(config.identityfile, '/tmp/local-key');
  assert.equal(config.identitiesonly, 'yes');
});

test('migrates old managed password defaults while preserving a key added inside the block', t => {
  const existing = `# >>> my-opencode SSH aliases >>>
Host halotec
    HostName halotec.qilin-elver.ts.net
    User halotec
    Port 22
    PubkeyAuthentication no
    PreferredAuthentications password
    IdentityFile /tmp/local-key
    IdentitiesOnly yes
# <<< my-opencode SSH aliases <<<
`;
  const { apply, effective } = fixture(t, existing);
  const first = apply();
  assert.equal(apply(), first);
  const config = effective('halotec');
  assert.equal(config.user, 'halotec');
  assert.equal(config.pubkeyauthentication, 'true');
  assert.notEqual(config.preferredauthentications, 'password');
  assert.equal(config.identityfile, '/tmp/local-key');
  assert.equal(config.identitiesonly, 'yes');
});

test('preserves explicitly configured local password authentication', t => {
  const { apply, effective } = fixture(t, 'Host halotec\n    PubkeyAuthentication no\n    PreferredAuthentications password\n');
  const first = apply();
  assert.equal(apply(), first);
  assert.equal(effective('halotec').pubkeyauthentication, 'false');
  assert.equal(effective('halotec').preferredauthentications, 'password');
});

test('removes the retired bull-wb endpoint on reapply', t => {
  const { apply, effective } = fixture(t, 'Host bull-wb\n    HostName bull.qilin-elver.ts.net\n    User bull-wb\n    Port 2222\n');
  const result = apply();
  assert.ok(!result.includes('Host bull-wb'));
  assert.equal(effective('bull-wb').hostname, 'bull-wb');
  assert.equal(apply(), result);
});

test('preserves shared Bitwarden socket, per-host options, Match and unrelated aliases', t => {
  const shared = '# Local Bitwarden agent\nHost soy soy-wb bull bull-wb\n    IdentityAgent /tmp/bitwarden.sock\n';
  const { apply, effective } = fixture(t, `ServerAliveInterval 19
Include config.d/docker-*.conf
Host *
    Port 9999
Host soy
    HostName old.example
    User old-user
    Port 2220
    IdentityFile /tmp/soy-key
${shared}
Host personal
    HostName personal.example
    User personal-user
Match originalhost personal
    Compression yes
`);
  const first = apply();
  assert.ok(first.includes(shared));
  assert.ok(!first.includes('old.example'));
  assert.equal(apply(), first);
  for (const alias of ['soy', 'soy-wb', 'bull', 'bull-wb']) {
    assert.equal(effective(alias).identityagent, '/tmp/bitwarden.sock');
    assert.equal(effective(alias).serveraliveinterval, '19');
  }
  assert.equal(effective('soy').identityfile, '/tmp/soy-key');
  assert.equal(effective('soy').port, '22');
  assert.equal(effective('soy-wb').port, '22');
  assert.equal(effective('personal').hostname, 'personal.example');
  assert.equal(effective('personal').user, 'personal-user');
  assert.equal(effective('personal').port, '9999');
  assert.equal(effective('personal').compression, 'yes');
});

test('preserves a socket inside a single alias with case-insensitive equals syntax', t => {
  const { apply, effective } = fixture(t, 'hOsT="soy"\n HOSTNAME=old.example\n USER=old\n PORT=99\n IdentityAgent /tmp/local.sock\n');
  const first = apply();
  assert.equal(apply(), first);
  assert.equal(effective('soy').hostname, 'soy.qilin-elver.ts.net');
  assert.equal(effective('soy').identityagent, '/tmp/local.sock');
});

test('retains local options added inside a previously generated block', t => {
  const { apply, effective, target } = fixture(t);
  fs.writeFileSync(target, apply().replace('Host soy\n', 'Host soy\n    IdentityAgent /tmp/added-later.sock\n'));
  const updated = apply();
  assert.equal(effective('soy').identityagent, '/tmp/added-later.sock');
  assert.equal(apply(), updated);
});
