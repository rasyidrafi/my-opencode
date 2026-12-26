import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test as portableTest } from 'node:test';

// The integration fixtures execute Linux XFCE and CRD helpers.
const test = process.platform === 'linux' ? portableTest : portableTest.skip;

const source = new URL('../dot_config/chrome-remote-desktop/', import.meta.url);
test('Mint panel preset contains the official status plugins in order', () => {
  const result = spawnSync('python3', ['-c', `
import sys, xml.etree.ElementTree as E
r = E.parse(sys.argv[1]).getroot()
panel = r.find("./property[@name='panels']/property[@name='panel-1']/property[@name='plugin-ids']")
plugins = r.find("./property[@name='plugins']")
names = {p.get('name')[7:]: p.get('value') for p in plugins}
assert [names[x.get('value')] for x in panel][-6:] == ['systray', 'notification-plugin', 'xapp-status-plugin', 'pulseaudio', 'power-manager-plugin', 'clock']
clock = plugins.find("./property[@name='plugin-13']")
assert plugins.find("./property[@value='systray']/property[@name='square-icons'][@type='bool']").get('value') == 'true'
assert clock.find("./property[@name='digital-layout']").get('value') == '1'
assert clock.find("./property[@name='digital-time-format']").get('value') == '%H:%M'
`, new URL('mint-preset/xfce4-panel.xml', source).pathname], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
test('CRD uninstall purges only its package and local host data, and is repeatable', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-uninstall-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, '.config/chrome-remote-desktop');
  fs.mkdirSync(path.join(config, 'paired-clients'), { recursive: true });
  for (const name of ['host#test.json', 'paired-clients/test.json', 'mint-assets.sh']) fs.writeFileSync(path.join(config, name), 'fixture');
  const session = path.join(root, '.chrome-remote-desktop-session');
  fs.writeFileSync(session, 'exec /etc/X11/Xsession /usr/bin/xfce4-session\n');
  for (const [name, body] of Object.entries({id: '[ "$1" = -u ] && echo 1000 || echo test', 'dpkg-query': '[ -f "$HOME/calls" ] || echo installed', systemctl: 'exit 1', sudo: 'echo "$*" >> "$HOME/calls"'})) {
    fs.writeFileSync(path.join(root, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  }
  const run = () => spawnSync('sh', [new URL('uninstall.sh', source).pathname], { env: { ...process.env, HOME: root, PATH: `${root}:${process.env.PATH}` } });
  assert.equal(run().status, 0);
  assert.ok(!fs.existsSync(session));
  assert.deepEqual(fs.readdirSync(config), ['mint-assets.sh']);
  fs.writeFileSync(session, 'custom');
  fs.writeFileSync(path.join(root, 'dpkg-query'), '#!/bin/sh\nexit 1\n');
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(session, 'utf8'), 'custom');
  assert.equal(fs.readFileSync(path.join(root, 'calls'), 'utf8'), 'dpkg --purge chrome-remote-desktop\n');
});
function titlebuttonFixtures(config) {
  for (const file of ['setup-titlebuttons.py', 'pwa-titlebuttons.css', 'panel-status-icons.css', 'setup-terminal-font.py', 'setup-terminal-helper.py', 'setup-whisker-shortcut.py']) {
    fs.copyFileSync(new URL(file, source), path.join(config, file));
  }
}

test('terminal font setup is idempotent, preserves other settings and backs up once', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-terminal-font-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rc = path.join(root, '.config/xfce4/terminal/terminalrc');
  fs.mkdirSync(path.dirname(rc), { recursive: true });
  const old = '[Configuration]\n# user comment\nFontName=Monospace 10\nColorBackground=#123456\n[Other]\nKeep=yes\n';
  fs.writeFileSync(rc, old);
  const run = () => spawnSync('python3', [new URL('setup-terminal-font.py', source).pathname], { env: { ...process.env, HOME: root, XDG_CONFIG_HOME: path.join(root, '.config'), DISPLAY: '', DBUS_SESSION_BUS_ADDRESS: '' }, encoding: 'utf8' });
  assert.equal(run().status, 0);
  const first = fs.readFileSync(rc, 'utf8');
  const mtime = fs.statSync(rc).mtimeMs;
  const alias = path.join(root, '.config/fontconfig/conf.d/10-crd-monospace.conf');
  const aliasTime = fs.statSync(alias).mtimeMs;
  assert.match(fs.readFileSync(alias, 'utf8'), /<family>monospace<\/family>/);
  assert.match(fs.readFileSync(alias, 'utf8'), /<prefer><family>Ubuntu Mono<\/family><\/prefer>/);
  assert.match(fs.readFileSync(alias, 'utf8'), /<family>sans-serif<\/family>/);
  assert.match(fs.readFileSync(alias, 'utf8'), /<prefer><family>Ubuntu<\/family><\/prefer>/);
  assert.match(first, /FontName=Ubuntu Mono 10/);
  assert.match(first, /FontUseSystem=FALSE\n\[Other\]/);
  assert.match(first, /# user comment/);
  assert.match(first, /ColorBackground=#123456/);
  assert.equal(run().status, 0);
  assert.equal(fs.statSync(rc).mtimeMs, mtime);
  assert.equal(fs.statSync(alias).mtimeMs, aliasTime);
  fs.writeFileSync(alias, '<fontconfig/>');
  assert.equal(run().status, 0);
  assert.match(fs.readFileSync(alias, 'utf8'), /Ubuntu Mono/);
  assert.equal(fs.readFileSync(path.join(root, '.local/state/crd-mint/terminalrc-before-font'), 'utf8'), old);
});

test('default terminal helper setup is idempotent, repairs the terminal choice and preserves other helpers', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-terminal-helper-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, '.config/xfce4/helpers.rc');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, '# user helpers\nWebBrowser=google-chrome\nTerminalEmulator=debian-x-terminal-emulator\nMailReader=thunderbird\n');
  const run = () => spawnSync('python3', [new URL('setup-terminal-helper.py', source).pathname], { env: { ...process.env, HOME: root }, encoding: 'utf8' });
  assert.equal(run().status, 0);
  const expected = '# user helpers\nWebBrowser=google-chrome\nTerminalEmulator=xfce4-terminal\nMailReader=thunderbird\n';
  assert.equal(fs.readFileSync(config, 'utf8'), expected);
  const mtime = fs.statSync(config).mtimeMs;
  assert.equal(run().status, 0);
  assert.equal(fs.statSync(config).mtimeMs, mtime);
  fs.writeFileSync(config, 'WebBrowser=google-chrome\nTerminalEmulator=zutty\nTerminalEmulator=debian-x-terminal-emulator\n');
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(config, 'utf8'), 'WebBrowser=google-chrome\nTerminalEmulator=xfce4-terminal\n');
});

portableTest('PWA spacing targets Chromium nodes in both headerbar variants without tall padding', () => {
  const css = fs.readFileSync(new URL('pwa-titlebuttons.css', source), 'utf8');
  assert.match(css, /headerbar\.titlebar\.chromium button\.titlebutton\.chromium\s*\{/);
  assert.match(css, /padding:\s*0;/);
  assert.match(css, /margin:\s*0;/);
  assert.match(css, /min-width:\s*1\.95em;/);
  assert.doesNotMatch(css, /headerbar\.default-decoration\.titlebar button/);
});

test('titlebutton setup preserves user CSS, backs up once, repairs and is idempotent', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-titlebuttons-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, '.config/chrome-remote-desktop');
  fs.mkdirSync(config, { recursive: true });
  titlebuttonFixtures(config);
  const css = path.join(root, '.config/gtk-3.0/gtk.css');
  fs.mkdirSync(path.dirname(css));
  fs.writeFileSync(css, '/* user styling */\n');
  const run = () => spawnSync('python3', [path.join(config, 'setup-titlebuttons.py')], { env: { ...process.env, HOME: root }, encoding: 'utf8' });
  assert.equal(run().status, 0);
  const first = fs.readFileSync(css, 'utf8');
  const modified = fs.statSync(css).mtimeMs;
  assert.match(first, /min-width: 1\.95em/);
  assert.match(first, /\.xfce4-panel button#xfce4-power-manager-plugin\s*\{\s*min-width: 2\.4em;\s*padding-left: 0;\s*padding-right: 0;\s*border-left-width: 0;\s*border-right-width: 0;/);
  assert.ok(first.startsWith('/* user styling */\n'));
  assert.equal(run().status, 0);
  assert.equal(fs.statSync(css).mtimeMs, modified);
  fs.writeFileSync(css, first.replace('1.95em', '1px').replace('min-width: 2.4em;', 'min-width: 0;') + '/* later user styling */\n');
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(css, 'utf8'), first + '/* later user styling */\n');
  assert.equal(fs.readFileSync(path.join(root, '.local/state/crd-mint/gtk.css-before-titlebuttons'), 'utf8'), '/* user styling */\n');
  fs.writeFileSync(css, first.replace('/* END crd-managed PWA titlebuttons */', ''));
  const malformed = fs.readFileSync(css, 'utf8');
  assert.notEqual(run().status, 0);
  assert.equal(fs.readFileSync(css, 'utf8'), malformed);
});

test('Whisker shortcut setup is idempotent and repairs the configured key', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-whisker-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const store = path.join(root, 'shortcut');
  const query = path.join(bin, 'xfconf-query');
  fs.writeFileSync(query, `#!/bin/sh
[ "$4" = /commands/custom/override ] && { echo true; exit 0; }
[ "$4" = /commands/custom/Super_L ] || exit 1
if [ -f "$HOME/shortcut" ] && [ "$#" -eq 4 ]; then cat "$HOME/shortcut"; exit 0; fi
value=''
previous=''
for arg do
  [ "$previous" = -s ] && value=$arg
  previous=$arg
done
[ -n "$value" ] || exit 1
printf '%s' "$value" > "$HOME/shortcut"
`, { mode: 0o755 });
  const run = () => spawnSync('python3', [new URL('setup-whisker-shortcut.py', source).pathname], {
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8',
  });
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(store, 'utf8'), 'xfce4-popup-whiskermenu');
  assert.match(run().stdout, /already opens/);
  fs.writeFileSync(store, 'other-command');
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(store, 'utf8'), 'xfce4-popup-whiskermenu');
});

test('Whisker shortcut setup falls back to persistent XFCE config without a session bus or xfconf-query', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-whisker-offline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const channel = path.join(root, '.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-keyboard-shortcuts.xml');
  fs.mkdirSync(path.dirname(channel), { recursive: true });
  fs.writeFileSync(channel, `<?xml version="1.0"?>\n<channel name="xfce4-keyboard-shortcuts" version="1.0"><property name="commands" type="empty"><property name="custom" type="empty"><property name="&lt;Primary&gt;&lt;Shift&gt;s" type="string" value="xfce4-screenshooter -r" /></property></property></channel>\n`);
  const run = () => spawnSync('/usr/bin/python3', [new URL('setup-whisker-shortcut.py', source).pathname], {
    env: { ...process.env, HOME: root, XDG_CONFIG_HOME: path.join(root, '.config'), PATH: bin, DBUS_SESSION_BUS_ADDRESS: '' }, encoding: 'utf8',
  });
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  let xml = fs.readFileSync(channel, 'utf8');
  assert.match(xml, /name="&lt;Primary&gt;&lt;Shift&gt;s" type="string" value="xfce4-screenshooter -r"/);
  assert.match(xml, /name="default" type="empty">\s*<property name="Super_L" type="string" value="xfce4-popup-whiskermenu"/);
  const mtime = fs.statSync(channel).mtimeMs;
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(channel).mtimeMs, mtime);
});

test('a duplicate helper exits before touching panel settings', () => {
  const result = spawnSync('python3', ['-c', `
import fcntl, hashlib, os, runpy, tempfile
from pathlib import Path
from unittest.mock import patch
m = runpy.run_path(${JSON.stringify(new URL('panel-workarea.py', source).pathname)})
with tempfile.TemporaryDirectory() as root:
    display = ':20'
    key = hashlib.sha256(display.encode()).hexdigest()[:16]
    with (Path(root) / f'crd-panel-workarea-{key}.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with patch.dict(os.environ, DISPLAY=display, XDG_RUNTIME_DIR=root), patch.dict(m['main'].__globals__, query=lambda *a: (_ for _ in ()).throw(AssertionError('duplicate queried X11'))):
            m['main']()
            m['main']()
`], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('panel refresh republishes and restores the actual panel size, even on failure', () => {
  const result = spawnSync('python3', ['-c', `
import runpy
from unittest.mock import patch
m = runpy.run_path(${JSON.stringify(new URL('panel-workarea.py', source).pathname)})
refresh = m['refresh']
for failure in [False, True]:
    calls = []
    def run(args, **kwargs):
        calls.append(args)
        if failure and len(calls) == 1:
            raise RuntimeError('fixture')
    with patch.dict(refresh.__globals__, query=lambda *args: '/panels/panel-1/size' if args[-1] == '-l' else '48'), patch('subprocess.run', run), patch('time.sleep'):
        try:
            refresh()
        except RuntimeError:
            assert failure
    assert [c[-1] for c in calls] == ['49', '48'], calls
`], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('seeds an existing XFCE profile once, backs it up, and preserves later edits', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd & preset-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, '.config/chrome-remote-desktop');
  fs.mkdirSync(config, { recursive: true });
  fs.cpSync(new URL('mint-preset/', source), path.join(config, 'mint-preset'), { recursive: true });
  const xfce = path.join(root, '.config/xfce4');
  fs.mkdirSync(xfce, { recursive: true });
  fs.writeFileSync(path.join(xfce, 'existing-setting'), 'keep me');
  const run = () => spawnSync('python3', [new URL('seed-mint.py', source).pathname], { env: { ...process.env, HOME: root }, encoding: 'utf8' });
  const incomplete = run();
  assert.notEqual(incomplete.status, 0);
  assert.ok(!fs.existsSync(path.join(root, '.local/state/crd-mint/preset-v1-complete')));
  for (const name of ['.local/share/backgrounds/crd-mint/sele_ring.jpg', '.local/share/themes/Mint-Y-Dark-Aqua/gtk-3.0/gtk.css']) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'fixture');
  }
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(root, '.local/state/crd-mint/xfce4-before-mint/existing-setting'), 'utf8'), 'keep me');
  const panel = path.join(xfce, 'xfconf/xfce-perchannel-xml/xfce4-panel.xml');
  assert.match(fs.readFileSync(panel, 'utf8'), /Mint|whiskermenu/);
  assert.match(fs.readFileSync(panel, 'utf8'), /name="plugin-6" type="string" value="tasklist"/);
  const desktop = fs.readFileSync(path.join(xfce, 'xfconf/xfce-perchannel-xml/xfce4-desktop.xml'), 'utf8');
  assert.ok(desktop.includes('crd &amp; preset-'));
  assert.ok(!desktop.includes('MINT_WALLPAPER_PATH'));
  const shortcuts = path.join(xfce, 'xfconf/xfce-perchannel-xml/xfce4-keyboard-shortcuts.xml');
  assert.match(fs.readFileSync(shortcuts, 'utf8'), /name="default" type="empty">/);
  assert.match(fs.readFileSync(shortcuts, 'utf8'), /name="&lt;Primary&gt;&lt;Shift&gt;s" type="string" value="xfce4-screenshooter -r -c"/);
  assert.match(fs.readFileSync(shortcuts, 'utf8'), /name="Super_L" type="string" value="xfce4-popup-whiskermenu"/);
  fs.writeFileSync(shortcuts, 'user shortcut');
  fs.writeFileSync(panel, 'user customized');
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(panel, 'utf8'), 'user customized');
  assert.equal(fs.readFileSync(shortcuts, 'utf8'), 'user shortcut');
});

test('light theme is an opt-in for initial GTK and window manager settings', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-light-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, '.config/chrome-remote-desktop');
  fs.mkdirSync(config, { recursive: true });
  fs.cpSync(new URL('mint-preset/', source), path.join(config, 'mint-preset'), { recursive: true });
  for (const name of ['.local/share/backgrounds/crd-mint/sele_ring.jpg', '.local/share/themes/Mint-Y-Aqua/gtk-3.0/gtk.css']) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'fixture');
  }
  const run = variant => spawnSync('python3', [new URL('seed-mint.py', source).pathname], { env: { ...process.env, HOME: root, CRD_MINT_THEME: variant }, encoding: 'utf8' });
  assert.notEqual(run('invalid').status, 0);
  const result = run('light');
  assert.equal(result.status, 0, result.stderr);
  const channels = path.join(root, '.config/xfce4/xfconf/xfce-perchannel-xml');
  for (const file of ['xsettings.xml', 'xfwm4.xml']) {
    const xml = fs.readFileSync(path.join(channels, file), 'utf8');
    assert.match(xml, /value="Mint-Y-Aqua"/);
    assert.doesNotMatch(xml, /Mint-Y-Dark-Aqua/);
  }
  assert.equal(run('dark').status, 0);
  assert.match(fs.readFileSync(path.join(channels, 'xsettings.xml'), 'utf8'), /value="Mint-Y-Aqua"/);
});

test('Desktop setup enables fixes idempotently without unnecessary installation or restart', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-active-'));
  // Keep the desktop fixture offline; the Mint network applet is amd64-only.
  fs.writeFileSync(path.join(root, 'dpkg'), '#!/bin/sh\necho arm64\n', { mode: 0o755 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'loginctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const stub = path.join(root, 'systemctl');
  fs.writeFileSync(stub, '#!/bin/sh\n[ "$1" = is-active ] && exit 0\nexit 1\n', { mode: 0o755 });
  const config = path.join(root, '.config/chrome-remote-desktop');
  fs.mkdirSync(config, { recursive: true });
  fs.copyFileSync(new URL('crd-panel-workarea.desktop', source), path.join(config, 'crd-panel-workarea.desktop'));
  fs.writeFileSync(path.join(config, 'mint-assets.sh'), '#!/bin/sh\nexit 0\n');
  titlebuttonFixtures(config);
  const oldHelper = '[Desktop Entry]\nName=old managed PWA helper\n';
  fs.writeFileSync(path.join(config, 'crd-pwa-window-class.desktop'), oldHelper);
  fs.mkdirSync(path.join(root, '.config/autostart'), { recursive: true });
  fs.writeFileSync(path.join(root, '.config/autostart/crd-pwa-window-class.desktop'), oldHelper);
  fs.writeFileSync(path.join(root, 'dpkg-query'), '#!/bin/sh\nprintf installed\n', { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'timezone'), 'Asia/Jakarta\n');
  fs.writeFileSync(path.join(root, 'xfconf-query'), `#!/bin/sh
if [ "$2:$3" = xfce4-panel:-lv ]; then echo '/plugins/plugin-27 systray'; exit 0; fi
case "$4" in
  /plugins/plugin-27/square-icons) file="$HOME/tray-square" ;;
  /commands/default/Super_L) file="$HOME/shortcut" ;;
  '/commands/default/<Primary><Shift>s') file="$HOME/screenshot-shortcut" ;;
  *) exit 1 ;;
esac
if [ -f "$file" ] && [ "$#" -eq 4 ]; then cat "$file"; exit 0; fi
value=''
previous=''
for arg do
  [ "$previous" = -s ] && value=$arg
  previous=$arg
done
[ -n "$value" ] || exit 1
printf '%s' "$value" > "$file"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'timedatectl'), '#!/bin/sh\ncat "$HOME/timezone"\n', { mode: 0o755 });
  fs.mkdirSync(path.join(root, '.local/state/crd-mint'), { recursive: true });
  fs.writeFileSync(path.join(root, '.local/state/crd-mint/preset-v1-complete'), 'done');
  const run = () => spawnSync('sh', [new URL('../desktop/setup.sh', source).pathname], { env: { ...process.env, DISPLAY: '', DBUS_SESSION_BUS_ADDRESS: '', HOME: root, PATH: `${root}:${process.env.PATH}` }, encoding: 'utf8' });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /already initialized/);
  assert.equal(fs.readFileSync(path.join(root, 'tray-square'), 'utf8'), 'true');
  assert.match(result.stdout, /No connected display .* Skipping local login setup/);
  assert.ok(!fs.existsSync(path.join(root, '.config/autostart/crd-pwa-window-class.desktop')));
  assert.equal(fs.readFileSync(path.join(root, 'shortcut'), 'utf8'), 'xfce4-popup-whiskermenu');
  assert.equal(fs.readFileSync(path.join(root, 'screenshot-shortcut'), 'utf8'), 'xfce4-screenshooter -r -c');
  assert.equal(fs.readFileSync(path.join(root, '.config/xfce4/helpers.rc'), 'utf8'), 'TerminalEmulator=xfce4-terminal\n');
  const autostart = path.join(root, '.config/autostart/crd-panel-workarea.desktop');
  const before = fs.statSync(autostart).mtimeMs;
  assert.equal(run().status, 0);
  assert.equal(fs.statSync(autostart).mtimeMs, before);
  assert.equal(fs.readFileSync(autostart, 'utf8'), fs.readFileSync(new URL('crd-panel-workarea.desktop', source), 'utf8'));
  // Escaping \" and \$ inside the Exec argument is invalid for systemd's
  // xdg-autostart generator, which then drops the whole file.
  const autostartEntry = fs.readFileSync(autostart, 'utf8');
  assert.doesNotMatch(autostartEntry, /\\["$]/);
  assert.match(autostartEntry, /^Exec=sh -c "exec \/usr\/bin\/python3 \$HOME\/\.config\/chrome-remote-desktop\/panel-workarea\.py"$/m);
  assert.ok(!fs.existsSync(path.join(root, '.config/xfce4/xfconf')));
  assert.match(fs.readFileSync(path.join(root, '.config/xfce4/terminal/terminalrc'), 'utf8'), /FontName=Ubuntu Mono 10/);
  // A minimal machine missing the explicit font installs it once, even when
  // CRD is active; subsequent runs do not invoke apt again.
  fs.writeFileSync(path.join(root, 'dpkg-query'), '#!/bin/sh\ncase "$*" in *fonts-liberation|*fonts-noto-cjk) [ -f "$HOME/font-installed" ] && printf installed;; *) printf installed;; esac\n', { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'sudo'), '#!/bin/sh\n[ "$1" = -n ] && exit 0\nprintf "%s\\n" "$*" >> "$HOME/sudo-calls"\ncase "$*" in *install*) touch "$HOME/font-installed";; esac\n', { mode: 0o755 });
  assert.equal(run().status, 0);
  const calls = fs.readFileSync(path.join(root, 'sudo-calls'), 'utf8');
  assert.match(calls, /apt-get install -y --no-install-recommends --no-upgrade fonts-liberation fonts-noto-cjk/);
  assert.doesNotMatch(calls, /systemctl|restart/);
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'sudo-calls'), 'utf8'), calls);
  // Repair archive support on an active host, then skip apt on reruns.
  fs.writeFileSync(path.join(root, 'dpkg-query'), '#!/bin/sh\ncase "$*" in *thunar|*thunar-archive-plugin|*xarchiver|*7zip) [ -f "$HOME/archives-installed" ] && printf installed;; *) printf installed;; esac\n', { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'sudo'), '#!/bin/sh\n[ "$1" = -n ] && exit 0\nprintf "%s\\n" "$*" >> "$HOME/archive-calls"\ncase "$*" in *install*) touch "$HOME/archives-installed";; esac\n', { mode: 0o755 });
  assert.equal(run().status, 0);
  const archiveCalls = fs.readFileSync(path.join(root, 'archive-calls'), 'utf8');
  assert.equal(archiveCalls, 'apt-get update\napt-get install -y --no-install-recommends --no-upgrade thunar thunar-archive-plugin xarchiver 7zip\n');
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'archive-calls'), 'utf8'), archiveCalls);
  fs.writeFileSync(path.join(root, 'timezone'), 'Etc/UTC\n');
  fs.writeFileSync(path.join(root, 'sudo'), '#!/bin/sh\n[ "$1" = -n ] && exit 0\nprintf "%s\\n" "$*" >> "$HOME/timezone-calls"\n[ "$*" = "timedatectl set-timezone Asia/Jakarta" ] || exit 1\nprintf "Asia/Jakarta\\n" > "$HOME/timezone"\n', { mode: 0o755 });
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'timezone'), 'utf8'), 'Asia/Jakarta\n');
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'timezone-calls'), 'utf8'), 'timedatectl set-timezone Asia/Jakarta\n');
});

test('CRD setup starts and restarts registered hosts without changing custom session configuration', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-setup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, contents) => fs.writeFileSync(path.join(root, name), `#!/bin/sh\n${contents}\n`, { mode: 0o755 });
  put('id', '[ "$1" = -u ] && echo 1000 || echo test');
  put('dpkg', 'echo amd64');
  put('dpkg-query', 'printf installed:1.0');
  put('dpkg-deb', 'printf 1.0');
  put('curl', 'while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then shift; touch "$1"; break; fi; shift; done');
  put('systemctl', '[ -f "$HOME/started" ]');
  put('sudo', 'echo "$*" >> "$HOME/calls"; touch "$HOME/started"');
  const config = path.join(root, '.config/chrome-remote-desktop');
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, 'host#test.json'), '{}');
  const run = () => spawnSync('sh', [new URL('setup.sh', source).pathname], { env: { ...process.env, TERMUX_VERSION: '', PREFIX: '', HOME: root, PATH: `${root}:${process.env.PATH}` }, encoding: 'utf8' });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.readFileSync(path.join(root, 'calls'), 'utf8'), 'systemctl start chrome-remote-desktop@test.service\n');
  const session = path.join(root, '.chrome-remote-desktop-session');
  assert.equal(fs.readFileSync(session, 'utf8'), fs.readFileSync(new URL('session.sh', source), 'utf8'));
  fs.writeFileSync(session, 'custom session\n');
  const again = run();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /restarted/);
  assert.equal(fs.readFileSync(session, 'utf8'), 'custom session\n');
  assert.equal(fs.readFileSync(path.join(root, 'calls'), 'utf8'),
    'systemctl start chrome-remote-desktop@test.service\nsystemctl restart chrome-remote-desktop@test.service\n');
  assert.ok(!fs.existsSync(path.join(root, '.config/xfce4')));
});

test('desktop setup installs only missing desktop packages', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-audio-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, contents) => fs.writeFileSync(path.join(root, name), `#!/bin/sh\n${contents}\n`, { mode: 0o755 });
  put('systemctl', '[ -f "$HOME/started" ]');
  put('timedatectl', 'printf "Asia/Jakarta\\n"');
  put('dpkg-query', 'case "$*" in *xfce4-screenshooter|*xfce4-screensaver|*pipewire|*wireplumber|*libasound2-plugins|*pulseaudio-utils|*power-profiles-daemon) exit 1;; *) printf installed;; esac');
  put('sudo', 'if [ "$1" = -n ]; then exit 0; fi\nprintf "%s\\n" "$*" >> "$HOME/sudo-calls"\nif [ "$1" = systemctl ]; then touch "$HOME/started"; fi');
  const config = path.join(root, '.config/chrome-remote-desktop');
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, 'host#test.json'), '{}');
  titlebuttonFixtures(config);
  fs.writeFileSync(path.join(root, 'xfconf-query'), `#!/bin/sh
if [ "$2:$3" = xfce4-panel:-lv ]; then exit 0; fi
if [ -f "$HOME/shortcut" ] && [ "$#" -eq 4 ]; then cat "$HOME/shortcut"; exit 0; fi
value=''
previous=''
for arg do
  [ "$previous" = -s ] && value=$arg
  previous=$arg
done
[ -n "$value" ] || exit 1
printf '%s' "$value" > "$HOME/shortcut"
`, { mode: 0o755 });
  fs.copyFileSync(new URL('crd-panel-workarea.desktop', source), path.join(config, 'crd-panel-workarea.desktop'));
  fs.writeFileSync(path.join(config, 'mint-assets.sh'), '#!/bin/sh\nexit 0\n');
  const state = path.join(root, '.local/state/crd-mint');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'preset-v1-complete'), 'done');
  // Standalone desktop setup works on ARM without touching CRD.
  put('dpkg', 'echo arm64');
  put('loginctl', 'exit 1');
  put('systemctl', `case "$*" in
    "is-active --quiet bluetooth.service") exit 0 ;;
    "--user is-active --quiet sockets.target") exit 1 ;;
  esac
  echo "unexpected service access" >> "$HOME/service-calls"; exit 1`);
  fs.rmSync(path.join(root, '.chrome-remote-desktop-session'), { force: true });
  const desktop = spawnSync('sh', [new URL('../desktop/setup.sh', source).pathname], { env: { ...process.env, DISPLAY: '', DBUS_SESSION_BUS_ADDRESS: '', HOME: root, PATH: `${root}:${process.env.PATH}` }, encoding: 'utf8' });
  assert.equal(desktop.status, 0, desktop.stderr);
  const desktopCalls = fs.readFileSync(path.join(root, 'sudo-calls'), 'utf8');
  assert.match(desktopCalls, /xfce4-screenshooter xfce4-screensaver pipewire wireplumber/);
  assert.match(desktopCalls, /apt-get install .* power-profiles-daemon/);
  assert.doesNotMatch(desktopCalls, /chrome-remote-desktop|systemctl/);
  assert.ok(!fs.existsSync(path.join(root, 'service-calls')));
  assert.ok(!fs.existsSync(path.join(root, '.chrome-remote-desktop-session')));
});
