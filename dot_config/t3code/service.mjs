import fs from 'node:fs';
import path from 'node:path';

const unit = 't3code-patched.service';
const original = 't3code.service';
const literal = value => '"' + value.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%') + '"';
export const quote = value => literal(value).replaceAll('$', () => '$$');
export const shell = value => "'" + value.replaceAll("'", "'\\''") + "'";
const launcherArgs = entry => ` ${shell(entry)} "$@"\n`;

export function ownsCommunityLauncher(launcher, base, version) {
  const stat = fs.lstatSync(launcher, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 4096 || !/^\d+\.\d+\.\d+-c\.\d+$/.test(version)) return false;
  const suffix = launcherArgs(path.join(base, 'runtime/community', version, 'bin.mjs'));
  const contents = fs.readFileSync(launcher, 'utf8');
  // A Mise Node upgrade can change process.execPath since we wrote this launcher.
  return contents.endsWith(suffix) && /^#!\/bin\/sh\nexec '(?:[^'\n]|'\\'')+'$/.test(contents.slice(0, -suffix.length));
}

export function checkServiceHome(file, base) {
  if (!fs.existsSync(file)) return;
  const declared = /^Environment="?T3CODE_HOME=(.+)$/m.exec(fs.readFileSync(file, 'utf8'))?.[1];
  if (declared && declared.replace(/"$/, '').replaceAll('%%', '%').replace(/\\([\\"])/g, '$1') !== base) {
    throw new Error(`T3 service uses a different data directory: ${file}`);
  }
}

export function activate({ config, base, wrapper, launcher, entry, ctl, ready, configure, recoverDatabase }) {
  const dir = path.join(config, 'systemd/user');
  const file = path.join(dir, unit);
  const old = path.join(dir, original);
  if ([base, launcher, wrapper, entry].some(value => /[\r\n]/.test(value)))
    throw new Error('Invalid path in T3 service configuration');
  checkServiceHome(old, base);
  const backup = [];
  const active = name => !['inactive', 'failed'].includes(ctl('show', name, '--property=ActiveState', '--value').trim());
  const wasActive = active(unit);
  const oldActive = active(original);
  const legacy = oldActive || fs.existsSync(old);
  const command = [wrapper, process.execPath, entry, 'serve', '--base-dir', base,
    '--lan', '--port', '3774', '--no-browser'];
  const contents = `[Unit]
Description=T3 Code community server

[Service]
WorkingDirectory=%h
Environment=NODE_ENV=production
Environment=${literal('T3CODE_HOME=' + base)}
Environment=T3_OPENAI_TRANSCRIPTION_MODEL=codex/codex-transcribe
EnvironmentFile=-${path.join(base, 'service.env').replaceAll('%', '%%')}
ExecStart=/bin/sh ${command.map(quote).join(' ')}
Restart=on-failure
RestartSec=5
StandardOutput=null

[Install]
WantedBy=default.target
`;
  function matches(target, data, mode) {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    return stat?.isFile() && (stat.mode & 0o777) === mode && stat.size === Buffer.byteLength(data) &&
      fs.readFileSync(target, 'utf8') === data;
  }
  const script = '#!/bin/sh\nexec ' + shell(process.execPath) + launcherArgs(entry);
  const unitChanged = !matches(file, contents, 0o600);
  const launcherChanged = !matches(launcher, script, 0o755);
  function replace(target, data, mode) {
    if (fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory())
      throw new Error('Refusing to replace directory: ' + target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = fs.mkdtempSync(path.join(path.dirname(target), '.t3-'));
    const saved = path.join(temp, 'previous');
    fs.writeFileSync(path.join(temp, 'next'), data, { mode });
    if (fs.lstatSync(target, { throwIfNoEntry: false })) fs.renameSync(target, saved);
    backup.push({ target, temp, saved });
    fs.renameSync(path.join(temp, 'next'), target);
  }
  const enabled = ctl('show', unit, '--property=UnitFileState', '--value').trim() === 'enabled';
  let restore;
  let started = false;
  try {
    if (oldActive) ctl('stop', original);
    if (wasActive && (unitChanged || launcherChanged || recoverDatabase)) ctl('stop', unit);
    restore = configure();
    recoverDatabase?.();
    if (unitChanged) replace(file, contents, 0o600);
    if (launcherChanged) replace(launcher, script, 0o755);
    if (unitChanged) ctl('daemon-reload');
    if (!enabled) ctl('enable', unit);
    started = true;
    ctl('restart', unit);
    ready();
  } catch (error) {
    if (started) ctl('stop', unit);
    if (started && !enabled) ctl('disable', unit);
    restore?.();
    for (const { target, saved } of backup.reverse()) {
      fs.rmSync(target, { force: true });
      if (fs.lstatSync(saved, { throwIfNoEntry: false })) fs.renameSync(saved, target);
      fs.rmdirSync(path.dirname(saved));
    }
    ctl('daemon-reload');
    if (wasActive) ctl('start', unit);
    if (oldActive && fs.existsSync(old)) ctl('start', original);
    throw error;
  }
  for (const { temp } of backup) fs.rmSync(temp, { recursive: true });
  if (legacy) {
    ctl('disable', original);
    fs.rmSync(old, { force: true });
    fs.rmSync(old + '.d/secrets-loader.conf', { force: true });
    ctl('daemon-reload');
  }
}
