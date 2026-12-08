import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const scheduleArgs = ['-n', '/usr/bin/systemd-run', '--collect', '--unit=openbot-setup-restart', '--on-active=5s', '--timer-property=AccuracySec=1us', '/usr/local/libexec/my-opencode-openbot-setup'];

export function setup({ execute = spawnSync, platform = process.platform } = {}) {
  if (platform !== 'linux') throw new Error('openbot:setup requires Linux and systemd.');
  const service = execute('/usr/bin/systemctl', ['show', 'openbot.service', '--property=LoadState', '--value'], { encoding: 'utf8' });
  if (service.error || service.status !== 0 || service.stdout?.trim() !== 'loaded') {
    throw new Error('OpenBot service is not installed or systemd is unavailable. Install OpenBot and retry.');
  }
  const result = execute('sudo', scheduleArgs, { stdio: 'inherit' });
  if (result.error || result.status !== 0) throw new Error('Could not schedule OpenBot restart. Passwordless sudo permission for the exact systemd-run command is required; check the output above.');
  console.log('OpenBot environment setup and restart scheduled in 5 seconds; reconnect after it restarts. Check journalctl -u openbot-setup-restart.service if it fails.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { setup(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
