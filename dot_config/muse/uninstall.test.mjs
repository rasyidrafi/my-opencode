import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { uninstall } from './uninstall.mjs';

test('removes Muse installation and data, preserves unrelated files, and is repeatable', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-uninstall-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const files = ['.local/bin/muse', '.local/bin/muse-bin-1.0', '.local/bin/.muse-version',
    '.local/bin/.muse-update.abc/file', '.config/muse/auth.json', '.local/share/muse/sessions/a',
    '.cache/muse/data', '.local/state/muse/data', '.muse/data', 'custom-config/muse/auth.json'];
  const scripts = ['setup', 'uninstall', 'settings'].map(name => `.config/muse/${name}.mjs`);
  for (const file of [...files, ...scripts, '.local/bin/unrelated', '.config/other/settings']) {
    const target = path.join(home, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'data');
  }
  const options = { env: { HOME: home, XDG_CONFIG_HOME: path.join(home, 'custom-config') }, platform: 'linux', log() {} };
  uninstall(options);
  uninstall(options);
  for (const script of scripts) assert.equal(fs.existsSync(path.join(home, script)), true, script);
  for (const file of files) assert.equal(fs.existsSync(path.join(home, file)), false, file);
  assert.equal(fs.existsSync(path.join(home, '.local/bin/unrelated')), true);
  assert.equal(fs.existsSync(path.join(home, '.config/other/settings')), true);
  assert.throws(() => uninstall({ ...options, platform: 'android' }), /not supported/);
});
