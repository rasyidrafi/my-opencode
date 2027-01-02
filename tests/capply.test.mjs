import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('capply follows the configured source and discovers a moved checkout independently of cwd', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'capply test '));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const bin = path.join(temp, 'bin');
  const home = path.join(temp, 'home');
  const mount = path.join(temp, 'mnt');
  for (const dir of [bin, home, mount]) fs.mkdirSync(dir);
  const checkout = dir => {
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    for (const name of ['.chezmoidata/mise.json', 'dot_codex/modify_config.toml', 'dot_local/bin/executable_capply']) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), '');
    }
  };
  const source = path.join(home, "user's $repo");
  checkout(source);
  fs.writeFileSync(path.join(bin, 'chezmoi'), `#!/bin/sh
if [ "$1" = source-path ]; then echo "$CONFIGURED"; exit; fi
pwd
printf '%s\\n' "$@"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'find'), `#!/bin/sh
exec /usr/bin/find "$@"
`, { mode: 0o755 });
  const script = path.join(bin, 'capply');
  fs.writeFileSync(script, fs.readFileSync('dot_local/bin/executable_capply', 'utf8').replaceAll('/mnt', '"$MOUNT"'));
  const run = (env = {}) => spawnSync('/bin/bash', [script, '--dry-run', 'two words'], {
    cwd: bin, encoding: 'utf8', env: { HOME: home, CONFIGURED: source, MOUNT: mount, PATH: `${bin}:/usr/bin`, ...env },
  });
  const check = (expected, env) => {
    const result = run(env);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trimEnd().split('\n'), [expected, 'apply', '--source', expected, '--force', '--dry-run', 'two words']);
  };
  check(source);
  const moved = path.join(home, 'dev/code/my-opencode');
  fs.mkdirSync(path.dirname(moved), { recursive: true });
  fs.renameSync(source, moved);
  check(moved);
  const mounted = path.join(mount, 'my-opencode');
  fs.renameSync(moved, mounted);
  check(mounted);
  checkout(moved);
  check(mounted, { CONFIGURED: mounted });
  assert.match(run().stderr, /multiple/);
  check(moved, { MY_OPENCODE_SOURCE: moved });
  const preferred = path.join(home, 'projects/my-opencode');
  const preferredMount = path.join(mount, 'projects/my-opencode');
  checkout(preferred);
  check(preferred);
  checkout(preferredMount);
  assert.match(run().stderr, /multiple/);
  fs.rmSync(preferred, { recursive: true });
  check(preferredMount);
  fs.rmSync(preferredMount, { recursive: true });
  fs.rmSync(home, { recursive: true });
  fs.mkdirSync(home);
  fs.rmSync(mounted, { recursive: true });
  fs.mkdirSync(moved, { recursive: true });
  const missing = run({ CONFIGURED: home });
  assert.notEqual(missing.status, 0);
  assert.equal(missing.stdout, '');
});
