import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('capply forwards the current directory and arguments to chezmoi', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'capply test '));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const bin = path.join(temp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'chezmoi'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const script = path.resolve('dot_local/bin/executable_capply');
  const result = spawnSync('sh', [script, '--dry-run'], {
    cwd: temp, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trimEnd().split('\n'), ['apply', '--source', temp, '--force', '--dry-run']);
});
