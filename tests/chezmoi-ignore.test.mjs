import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('..', import.meta.url));
const binary = process.env.CHEZMOI_TEST_BINARY || 'chezmoi';
const available = spawnSync(binary, ['--version']).status === 0;
const resolvedBinary = path.isAbsolute(binary) ? binary : spawnSync('which', [binary], { encoding: 'utf8' }).stdout?.trim();

test('DSH home is managed only when the executable and ACP profile are present', { skip: !available }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chezmoi-dsh-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  const render = () => {
    const result = spawnSync(resolvedBinary, ['execute-template', '--source', source, '--override-data', JSON.stringify({ chezmoi: { homeDir: home } })], {
      input: fs.readFileSync(path.join(source, '.chezmoiignore')), encoding: 'utf8', env: { ...process.env, PATH: bin },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  assert.match(render(), /^\.dsh\/\*\*$/m);
  fs.writeFileSync(path.join(bin, 'dsh'), '#!/bin/sh\n', { mode: 0o755 });
  assert.match(render(), /^\.dsh\/\*\*$/m);
  const profile = path.join(home, '.dsh', 'profiles', 'acp');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'package.json'), '{}');
  assert.doesNotMatch(render(), /^\.dsh\/\*\*$/m);
  fs.unlinkSync(path.join(bin, 'dsh'));
  assert.match(render(), /^\.dsh\/\*\*$/m);
  assert.match(render(), /^m4$/m);
});
