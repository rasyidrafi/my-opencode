import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeAtomic } from './managed-providers.mjs';
import { checkServiceHome, ownsCommunityLauncher, quote, shell } from './service.mjs';

const official = 't3code.service';
const patched = 't3code-patched.service';

export function activateUpstream({ config, base, wrapper, launcher, version, current, stateFile, state,
  ctl, cli, readCliVersion, downloadInstaller, runInstaller, configure, checkDatabase, timeout, capture }) {
  const dir = path.join(config, 'systemd/user');
  const officialFile = path.join(dir, official);
  const patchedFile = path.join(dir, patched);
  const dropIn = path.join(dir, `${official}.d/secrets-loader.conf`);
  if ([wrapper, launcher].some(file => /[\r\n]/.test(file))) throw new Error('Invalid path in T3 service configuration.');
  checkServiceHome(officialFile, base);
  checkServiceHome(patchedFile, base);
  const fingerprint = createHash('sha256').update(fs.readFileSync(wrapper)).digest('hex');
  const desired = `# Managed T3 Code service wrapper ${fingerprint}
[Service]
ExecStart=
ExecStart=/bin/sh ${quote(wrapper)} ${quote(launcher)} __service-launcher
`;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't3code-upstream-'));
  const rollback = [];
  const remember = file => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile() && !stat.isSymbolicLink()) throw new Error(`Refusing to replace ${file}`);
    const saved = path.join(temp, String(rollback.length));
    const copy = { verbatimSymlinks: true };
    if (stat) fs.cpSync(file, saved, copy);
    rollback.push(() => {
      fs.rmSync(file, { force: true });
      if (stat) fs.cpSync(saved, file, copy);
    });
  };
  const property = (unit, name) => ctl('show', unit, `--property=${name}`, '--value').trim();
  const running = unit => !['inactive', 'failed'].includes(property(unit, 'ActiveState'));
  let stoppedPatched = false;
  let stoppedOfficial = false;
  let disabledPatched = false;
  let officialAttempt = false;
  let officialRunning, officialEnabled;
  try {
    if (current !== version) {
      const installer = path.join(temp, 'install.sh');
      const community = ownsCommunityLauncher(launcher, base, current);
      // Switching to community removes the official unit, not its selected release.
      const release = path.join(base, 'runtime/versions', version);
      const cached = path.join(release, 't3');
      const stat = fs.lstatSync(cached, { throwIfNoEntry: false });
      const reuse = state?.activeVersion === version && stat?.isFile() && (stat.mode & 0o111) &&
        fs.existsSync(path.join(release, 'client/index.html')) &&
        (community || !fs.lstatSync(launcher, { throwIfNoEntry: false }));
      if (!reuse) downloadInstaller(installer);
      remember(launcher);
      // The official installer deliberately won't overwrite a foreign launcher.
      if (community) fs.unlinkSync(launcher);
      if (reuse) {
        fs.mkdirSync(path.dirname(launcher), { recursive: true });
        fs.writeFileSync(launcher, `#!/bin/sh\nexec ${shell(cached)} "$@"\n`, { flag: 'wx', mode: 0o755 });
      } else runInstaller(installer);
      if (!fs.existsSync(launcher) || readCliVersion() !== version) {
        throw new Error(`Official launcher did not select T3 Code ${version}.`);
      }
    }
    const recoverDatabase = checkDatabase(args => cli(args, { ...capture, timeout: 180_000 }));
    officialRunning = running(official);
    officialEnabled = property(official, 'UnitFileState') === 'enabled';
    if (running(patched)) {
      ctl('stop', patched);
      stoppedPatched = true;
    }
    if (property(patched, 'UnitFileState') === 'enabled') {
      ctl('disable', patched);
      disabledPatched = true;
    }
    if (recoverDatabase && officialRunning) {
      ctl('stop', official);
      stoppedOfficial = true;
    }
    rollback.push(configure());
    recoverDatabase?.();
    if (!fs.existsSync(dropIn) || fs.readFileSync(dropIn, 'utf8') !== desired) {
      remember(dropIn);
      writeAtomic(dropIn, desired);
      ctl('daemon-reload');
    }
    if (state?.activeVersion === version && fs.existsSync(officialFile) && property(official, 'LoadState') === 'loaded') {
      if (!officialEnabled) ctl('enable', official);
      officialAttempt = true;
      ctl('restart', official);
    } else {
      remember(officialFile);
      remember(stateFile);
      officialAttempt = true;
      cli(['service', 'install'], { timeout });
    }
    const service = JSON.parse(cli(['status', '--json'], capture))?.service;
    if (service?.otherBaseDir) throw new Error(`T3 service uses a different data directory: ${service.otherBaseDir}`);
    if (service?.supported !== true || service.installed !== true || service.installedVersion !== version ||
        property(official, 'ActiveState') !== 'active') {
      throw new Error(`Could not confirm T3 Code ${version}. Check systemctl --user status ${official}.`);
    }
  } catch (error) {
    // Stop the replacement before restoring the former owner of the shared T3 home.
    if (officialAttempt && property(official, 'LoadState') === 'loaded') {
      ctl('stop', official);
      if (!officialEnabled) ctl('disable', official);
    }
    for (const undo of rollback.reverse()) undo();
    ctl('daemon-reload');
    if ((officialAttempt || stoppedOfficial) && officialRunning) ctl('start', official);
    if (disabledPatched) ctl('enable', patched);
    if (stoppedPatched) ctl('start', patched);
    throw error;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }

  // Leave shared user data, release caches and unmanaged drop-ins alone.
  if (fs.lstatSync(patchedFile, { throwIfNoEntry: false })) {
    fs.rmSync(patchedFile);
    ctl('daemon-reload');
  }
}
