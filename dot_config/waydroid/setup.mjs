import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, accessSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const launcher = '/usr/local/bin/waydroid';
const packageBinary = '/usr/bin/waydroid';
const containerService = 'waydroid-container.service';
const entryCommands = new Set(['waydroid', packageBinary, '/bin/waydroid', launcher, join(homedir(), '.local/bin/waydroid')]);
const marker = '# Managed by my-opencode waydroid:setup';
// Recognize the launcher that this machine used before the Mise task.
const legacyHash = '16285b69401df89176f0cb56557fb92c4988b93b6815f2503f71017889928971';

function run(command, args, capture = false) {
  const result = spawnSync(command, args, { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status ?? result.signal})`);
  return result.stdout;
}

function root(command, args) {
  run('sudo', [command, ...args]);
}

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function read(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function installPackages(packages, staging) {
  if (!packages.length) return;
  if (executable('/usr/bin/apt-get')) {
    root('apt-get', ['update']);
    if (packages.includes('waydroid') && !/^\s*Candidate: (?!\(none\))\S+/m.test(run('apt-cache', ['policy', 'waydroid'], true))) {
      const release = Object.fromEntries([...readFileSync('/etc/os-release', 'utf8').matchAll(/^([A-Z_]+)=["']?([\w.-]+)["']?$/gm)].map(([, key, value]) => [key, value]));
      const suite = release.UBUNTU_CODENAME ?? release.DEBIAN_CODENAME ?? release.VERSION_CODENAME;
      if (!suite || !['debian', 'ubuntu'].includes(release.ID) || read('/etc/apt/sources.list.d/waydroid.list') !== undefined) {
        throw new Error('Waydroid is unavailable in APT. Configure a Waydroid package repository for this distribution.');
      }
      if (!executable('/usr/bin/curl') || read('/etc/ssl/certs/ca-certificates.crt') === undefined) {
        root('apt-get', ['install', '-y', 'ca-certificates', 'curl']);
      }
      const key = join(staging, 'waydroid.gpg');
      const source = join(staging, 'waydroid.list');
      const keyring = '/usr/share/keyrings/waydroid.gpg';
      run('/usr/bin/curl', ['-fsSL', '--proto', '=https', '-o', key, 'https://repo.waydro.id/waydroid.gpg']);
      writeFileSync(source, `deb [signed-by=${keyring}] https://repo.waydro.id/ ${suite} main\n`);
      root('install', ['-m', '0644', key, keyring]);
      root('install', ['-m', '0644', source, '/etc/apt/sources.list.d/waydroid.list']);
      root('apt-get', ['update']);
    }
    root('apt-get', ['install', '-y', ...packages]);
  } else if (executable('/usr/bin/dnf')) {
    root('dnf', ['install', '-y', ...packages]);
  } else if (executable('/usr/bin/pacman')) {
    root('pacman', ['-S', '--needed', ...packages]);
  } else if (executable('/usr/bin/zypper')) {
    root('zypper', ['install', ...packages]);
  } else {
    throw new Error(`Install ${packages.join(' and ')} with your Linux package manager, then rerun the task.`);
  }
}

function* desktopFiles(directory) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* desktopFiles(path);
    else if (entry.name.endsWith('.desktop')) yield path;
  }
}

function wrapDesktop(content) {
  return content.replace(/^(Exec|TryExec)=("([^"\r\n]+)"|([^\s]+))/gm, (line, key, _, quoted, bare) =>
    entryCommands.has(quoted ?? bare) ? `${key}=${launcher}` : line);
}

export function configureDesktopLaunchers(userDir, systemDirs, flatten = true) {
  const desktopId = (dir, path) => {
    const name = relative(dir, path);
    return flatten ? name.replaceAll('/', '-') : name;
  };
  const write = (path, original, updated) => {
    if (original === updated) return;
    mkdirSync(dirname(path), { recursive: true });
    const temp = mkdtempSync(join(dirname(path), '.waydroid-'));
    try {
      const file = join(temp, 'launcher');
      writeFileSync(file, updated, { mode: original === undefined ? 0o644 : lstatSync(path).mode & 0o777 });
      renameSync(file, path);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  };

  const seen = new Set();
  for (const dir of [userDir, ...systemDirs]) {
    const local = dir === userDir;
    for (const path of desktopFiles(dir)) {
      const id = desktopId(dir, path);
      if (!local && seen.has(id)) continue;
      seen.add(id);
      const content = read(path);
      if (content === undefined) continue;
      const updated = wrapDesktop(content);
      if (updated !== content) write(local ? path : join(userDir, id), local ? content : undefined, updated);
    }
  }
}

function configureWrapper() {
  const source = fileURLToPath(new URL('./weston-launcher.sh', import.meta.url));
  const desired = readFileSync(source, 'utf8');
  const current = read(launcher);
  if (desired === current && executable(launcher)) return;
  if (current !== undefined && !current.split('\n').includes(marker) && createHash('sha256').update(current).digest('hex') !== legacyHash) {
    throw new Error(`A custom launcher already exists at ${launcher}. Move it aside and rerun the task.`);
  }
  root('install', ['-D', '-m', '0755', source, launcher]);
}

export function androidInitialized(workDir = '/var/lib/waydroid') {
  const config = read(join(workDir, 'waydroid.cfg'));
  const settings = config?.split(/(?=^\[)/m).find(section => /^\[waydroid\][ \t\r]*$/m.test(section));
  if (!settings) return false;
  const images = settings.match(/^images_path[ \t]*=[ \t]*(.+)$/m)?.[1].trim() || join(workDir, 'images');
  const stats = path => statSync(path, { throwIfNoEntry: false });
  return stats(join(workDir, 'rootfs'))?.isDirectory() === true
    && stats(join(workDir, 'lxc/waydroid/config'))?.isFile() === true
    && ['system.img', 'vendor.img'].every(name => {
      const image = stats(join(images, name));
      return image?.isBlockDevice() === true || (image?.isFile() === true && image.size > 0);
    });
}

function configureAndroid() {
  if (!androidInitialized()) {
    root(packageBinary, ['init', '--rom_type', 'lineage', '--system_type', 'VANILLA']);
    if (!androidInitialized()) throw new Error('Waydroid initialization did not produce a working image and container configuration. Check /var/lib/waydroid/waydroid.log.');
  }

  const systemctl = '/usr/bin/systemctl';
  const enabled = spawnSync(systemctl, ['is-enabled', '--quiet', containerService]);
  if (enabled.error) throw enabled.error;
  if (enabled.status !== 0) root(systemctl, ['enable', containerService]);
  // systemd also starts the unit if it was previously stopped.
  root(systemctl, ['restart', containerService]);
}

function setup() {
  requireTaskPlatform('waydroid:setup', ['linux']);
  if (process.getuid() === 0) throw new Error('Run waydroid:setup as the desktop user. It uses sudo for system changes.');
  const { env } = process;
  const x11 = env.XDG_SESSION_TYPE === 'x11' || (!env.XDG_SESSION_TYPE && env.DISPLAY && !env.WAYLAND_DISPLAY);
  const packages = [];
  if (!executable(packageBinary)) packages.push('waydroid');
  if (x11) {
    for (const [command, pkg] of [['weston', 'weston'], ['flock', 'util-linux']]) {
      if (!executable(`/usr/bin/${command}`)) packages.push(pkg);
    }
  }
  if (packages.length) {
    const staging = mkdtempSync(join(tmpdir(), 'waydroid-setup-'));
    try {
      installPackages(packages, staging);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  if (x11) {
    configureWrapper();
    configureDesktopLaunchers(
      join(env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'applications'),
      (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean).map(dir => join(dir, 'applications')),
    );
    configureDesktopLaunchers(
      join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'autostart'),
      (env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean).map(dir => join(dir, 'autostart')),
      false,
    );
    const desktop = executable('/usr/bin/xdg-user-dir')
      ? run('/usr/bin/xdg-user-dir', ['DESKTOP'], true).trim()
      : join(homedir(), 'Desktop');
    if (desktop && desktop !== homedir()) configureDesktopLaunchers(desktop, [], false);
  }
  configureAndroid();
  console.log('Waydroid is initialized and its container service is enabled and running.');
  if (x11) console.log('X11 launchers use Weston.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    setup();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
