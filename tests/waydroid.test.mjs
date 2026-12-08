import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { androidInitialized, configureDesktopLaunchers } from '../dot_config/waydroid/setup.mjs';

test('Waydroid wraps XDG launchers and actions without replacing user overrides or rewriting on rerun', t => {
  const fixture = mkdtempSync(join(tmpdir(), 'waydroid-test-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const user = join(fixture, 'user');
  const system = join(fixture, 'system');
  const put = (root, name, content) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };

  const app = put(user, 'android.desktop', '[Desktop Entry]\nExec=waydroid app launch test.app\nName=My app\n');
  const vendorContent = '[Desktop Entry]\nTryExec=/usr/bin/waydroid\nExec="/usr/bin/waydroid" app install %f\n[Desktop Action stop]\nExec=waydroid session stop\n';
  const vendor = put(system, 'tools/install.desktop', vendorContent);
  const hidden = put(user, 'hidden.desktop', '[Desktop Entry]\nHidden=true\n');
  put(system, 'hidden.desktop', '[Desktop Entry]\nExec=waydroid\n');
  put(system, 'other.desktop', '[Desktop Entry]\nExec=waydroid-helper\n');

  configureDesktopLaunchers(user, [join(fixture, 'missing'), system]);
  const override = join(user, 'tools-install.desktop');
  assert.equal(readFileSync(override, 'utf8'), '[Desktop Entry]\nTryExec=/usr/local/bin/waydroid\nExec=/usr/local/bin/waydroid app install %f\n[Desktop Action stop]\nExec=/usr/local/bin/waydroid session stop\n');
  assert.equal(readFileSync(app, 'utf8'), '[Desktop Entry]\nExec=/usr/local/bin/waydroid app launch test.app\nName=My app\n');
  assert.equal(readFileSync(vendor, 'utf8'), vendorContent);
  assert.equal(readFileSync(hidden, 'utf8'), '[Desktop Entry]\nHidden=true\n');
  assert.throws(() => statSync(join(user, 'other.desktop')), { code: 'ENOENT' });

  const before = [override, app].map(path => statSync(path).ino);
  configureDesktopLaunchers(user, [system]);
  assert.deepEqual([override, app].map(path => statSync(path).ino), before);
});

test('Waydroid preserves an initialized Android image at a custom path and detects incomplete setup', t => {
  const workDir = mkdtempSync(join(tmpdir(), 'waydroid-image-test-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const images = join(workDir, 'custom images');
  mkdirSync(images);
  mkdirSync(join(workDir, 'rootfs'));
  mkdirSync(join(workDir, 'lxc/waydroid'), { recursive: true });
  writeFileSync(join(workDir, 'waydroid.cfg'), `[waydroid]
images_path = ${images}
[properties]
images_path = ignored
`);
  writeFileSync(join(workDir, 'lxc/waydroid/config'), 'lxc config');
  writeFileSync(join(images, 'system.img'), 'custom system');
  assert.equal(androidInitialized(workDir), false);
  writeFileSync(join(images, 'vendor.img'), '');
  assert.equal(androidInitialized(workDir), false);
  writeFileSync(join(images, 'vendor.img'), 'custom vendor');
  assert.equal(androidInitialized(workDir), true);
});
