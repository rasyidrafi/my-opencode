import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

for (const [app, other, pkg] of [
  ['openchamber', 'opencode', '@openchamber/web'],
  ['opencode', 'openchamber', '@opencode/cli'],
]) {
  test(`${app} uninstall stops its processes and removes only its installation and data`, {
    skip: process.platform !== 'linux',
  }, async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'app-uninstall-'));
    const put = (rel, text = '', mode = 0o644) => {
      const file = path.join(home, rel);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text, { mode });
      return file;
    };
    const children = [];
    try {
      const service = put(`xdg/systemd/user/${app}.service`);
      const ownData = put(`state/${app}/session.db`);
      const ownConfig = put(`xdg/${app}/config.json`);
      const otherData = put(`state/${other}/session.db`);
      const oldInstall = put(`data/mise/installs/node/old/lib/node_modules/${pkg}/package.json`);
      const otherInstall = put('data/mise/installs/node/old/lib/node_modules/unrelated/package.json');
      put('bin/systemctl', `#!/bin/sh
printf '%s\n' "$*" >> "$HOME/units.log"
case "$2:$3" in show:${app}.service) echo loaded ;; show:*) echo not-found ;; esac
`, 0o755);
      put('bin/npm', `#!/bin/sh
case "$1 $2" in
  'prefix -g') echo "$HOME/current" ;;
  'cache ls') printf '%s\n' 'registry/@openchamber/web' 'registry/@opencode/cli' 'registry/unrelated' ;;
  'cache clean') printf '%s\n' "$4" >> "$HOME/cache.log" ;;
  'uninstall --global') rm -rf -- "$4/lib/node_modules/$9" ;;
  *) exit 1 ;;
esac
`, 0o755);
      for (const [rel, args] of [[`node_modules/${pkg}/build/bin/cli.js`, ['serve', '--port=3100']], ['unrelated.js', []]]) {
        const script = put(rel, 'console.log("ready"); setInterval(() => {}, 1000);');
        const child = spawn(process.execPath, [script, ...args]);
        children.push(child);
        await once(child.stdout, 'data');
      }
      const exited = once(children[0], 'exit');
      const source = readFileSync(new URL('../dot_config/services/app-uninstall.sh', import.meta.url), 'utf8');
      const scan = 'for proc_dir in /proc/[0-9]*; do';
      assert.equal(source.split(scan).length, 2);
      const fixture = put('uninstall.sh', source.replace(scan, `for proc_dir in ${children.map(child => `/proc/${child.pid}`).join(' ')}; do`)
        .replace('"${TMPDIR:-/tmp}" /tmp', '"$HOME/tmp"'));
      const env = {
        HOME: home, PATH: `${home}/bin:/usr/bin:/bin`, XDG_CONFIG_HOME: `${home}/xdg`,
        XDG_DATA_HOME: `${home}/data`, XDG_STATE_HOME: `${home}/state`, XDG_RUNTIME_DIR: `${home}/run`,
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = spawnSync('bash', [fixture, app], { env, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
      }
      assert.deepEqual(await exited, [null, 'SIGTERM']);
      assert.equal(process.kill(children[1].pid, 0), true);
      for (const removed of [service, ownData, ownConfig, oldInstall]) assert.equal(existsSync(removed), false, removed);
      for (const kept of [otherData, otherInstall]) assert.equal(existsSync(kept), true, kept);
      assert.match(readFileSync(path.join(home, 'units.log'), 'utf8'), new RegExp(`--user stop ${app}\\.service`));
      assert.equal(readFileSync(path.join(home, 'cache.log'), 'utf8').trim(), `registry/${pkg}\nregistry/${pkg}`);
    } finally {
      for (const child of children) child.kill();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
