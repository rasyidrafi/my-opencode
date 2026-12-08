import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const releaseUrl = 'https://api.github.com/repos/stablyai/orca/releases/latest';
const service = 'orca-remote.service';
const address = '127.0.0.1';
const port = '6768';

function atomicWrite(filename, contents, mode) {
  const directory = path.dirname(filename);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(directory, '.setup-'));
  try {
    const staged = path.join(temporary, 'file');
    fs.writeFileSync(staged, contents, { mode });
    fs.renameSync(staged, filename);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function install(run, prefix, architecture, launcher) {
  const arch = { x64: 'amd64', arm64: 'arm64' }[architecture];
  if (!arch) throw new Error('Orca packages are available for Linux x64 and arm64.');
  const curl = ['--fail', '--location', '--silent', '--show-error'];
  const release = JSON.parse(run('curl', [...curl, '--max-time', '30', releaseUrl], { stdio: 'pipe' }).stdout);
  const asset = release.assets.find(({ name }) => new RegExp(`^orca-ide_[0-9]+\\.[0-9]+\\.[0-9]+_${arch}\\.deb$`).test(name));
  if (!asset || asset.browser_download_url !== `https://github.com/stablyai/orca/releases/download/${release.tag_name}/${asset.name}`
      || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
    throw new Error('Could not identify a checksummed official Orca package.');
  }

  const opt = path.join(prefix, 'opt');
  fs.mkdirSync(opt, { recursive: true });
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  const staging = fs.mkdtempSync(path.join(opt, '.orca-'));
  const executable = 'opt/Orca/resources/bin/orca-ide';
  const destination = path.join(opt, asset.name.slice(0, -4));
  try {
    if (!fs.existsSync(destination)) {
      const archive = path.join(staging, asset.name);
      const extracted = path.join(staging, 'package');
      run('curl', [...curl, '--max-time', '600', '--output', archive, asset.browser_download_url]);
      const checksum = run('sha256sum', [archive], { stdio: 'pipe' }).stdout.split(/\s+/)[0];
      if (`sha256:${checksum}` !== asset.digest) throw new Error('Orca package checksum mismatch.');
      run('dpkg-deb', ['--extract', archive, extracted]);
      fs.accessSync(path.join(extracted, executable), fs.constants.X_OK);
      try {
        fs.renameSync(extracted, destination);
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      }
    }
    const binary = path.join(destination, executable);
    fs.accessSync(binary, fs.constants.X_OK);
    try {
      fs.symlinkSync(binary, launcher);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // An interrupted or removed install may leave a dangling symlink.
      if (!fs.existsSync(launcher) && fs.lstatSync(launcher).isSymbolicLink()) {
        const replacement = path.join(fs.mkdtempSync(path.join(path.dirname(launcher), '.orca-')), 'orca-ide');
        try {
          fs.symlinkSync(binary, replacement);
          fs.renameSync(replacement, launcher);
        } finally {
          fs.rmSync(path.dirname(replacement), { recursive: true, force: true });
        }
      }
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function systemdArgument(value) {
  if (/[\r\n]/.test(value)) throw new Error('Unsupported newline in systemd path.');
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    .replaceAll('%', '%%').replaceAll('$', '$$') + '"';
}

export async function setup({
  platform = process.platform, architecture = process.arch, env = process.env,
  execute = spawnSync, wait = delay, log = console.log,
} = {}) {
  requireTaskPlatform('orca:setup', ['linux'], platform, env);
  const home = env.HOME || os.homedir();
  const prefix = path.join(home, '.local');
  const launcher = path.join(prefix, 'bin', 'orca-ide');
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const wrapper = path.join(config, 'orca', 'service.sh');
  const unit = path.join(config, 'systemd', 'user', service);
  const offer = path.join(env.XDG_STATE_HOME || path.join(prefix, 'state'), 'orca', 'localhost-pairing.json');
  const run = (command, args, options = {}) => {
    const result = execute(command, args, { env, stdio: 'inherit', encoding: 'utf8', ...options });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${path.basename(command)} ${args[0]} failed (status ${result.status}).`);
    return result;
  };

  fs.accessSync(wrapper, fs.constants.R_OK);
  if (!fs.existsSync(launcher)) install(run, prefix, architecture, launcher);
  fs.accessSync(launcher, fs.constants.X_OK);

  // Reuse the service name from the previous manual setup.
  const contents = [
    '# Managed by mise run orca:setup',
    '[Unit]', 'Description=Orca Remote Server', '',
    '[Service]',
    `ExecStart=/bin/sh ${systemdArgument(wrapper)} ${systemdArgument(launcher)} serve --supervise --no-pairing --port ${port} --bind ${address} --pairing-address ${address} --refuse-public`,
    'Restart=on-failure', 'RestartSec=5s', '',
    '[Install]', 'WantedBy=default.target', '',
  ].join('\n');
  if (!fs.existsSync(unit) || fs.readFileSync(unit, 'utf8') !== contents) atomicWrite(unit, contents, 0o644);
  run('systemctl', ['--user', 'daemon-reload']);
  run('systemctl', ['--user', 'enable', service]);
  run('systemctl', ['--user', 'restart', service]);

  for (let attempt = 0; ; attempt++) {
    try {
      run('curl', ['--fail', '--silent', '--noproxy', '*', '--max-time', '1', '--output', '/dev/null', `http://${address}:${port}/`], { stdio: 'ignore' });
      break;
    } catch (error) {
      if (attempt === 29) throw new Error(`Orca did not become ready at http://${address}:${port}/. Check ${service} in the user journal.`, { cause: error });
      await wait(1000);
    }
  }

  if (!fs.existsSync(offer)) {
    const pairing = run('/bin/sh', [wrapper, launcher, 'pair', '--environment', 'local', '--address', address, '--json'], {
      stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000,
    });
    try {
      JSON.parse(pairing.stdout);
    } catch {
      throw new Error('Orca did not return valid pairing JSON.');
    }
    atomicWrite(offer, pairing.stdout, 0o600);
  }
  log(`Orca is ready at http://${address}:${port}/. Local pairing details are saved in ${offer}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await setup();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
