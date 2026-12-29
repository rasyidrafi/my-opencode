import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseMeminfo, parseSize, system, wizard } from '../dot_config/memory/setup.mjs';

const GiB = 1024n ** 3n;
const unit = 'app-t3code.slice';
const sshUnit = 'ssh.service';
const mem = 'MemTotal: 25165824 kB\nMemAvailable: 12582912 kB\nSwapTotal: 2097152 kB\nSwapFree: 1048576 kB\n';

function fixture(t, { container = 'none', override = false, inactive = false } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const configRoot = path.join(temp, 'systemd');
  const cgroupRoot = path.join(temp, 'cg');
  const meminfo = path.join(temp, 'meminfo');
  const parent = '/guest.slice';
  const cg = `${parent}/${unit}`;
  const sshCG = `/system.slice/${sshUnit}`;
  const dirs = { [unit]: cg, [sshUnit]: sshCG };
  const filename = (name) => path.join(configRoot, `${name}.d`, '80-my-opencode-memory.conf');
  const write = (filename, text) => {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, String(text));
  };
  const cgValue = (dir, key, value) => write(path.join(cgroupRoot, dir, `memory.${key}`), value);
  write(meminfo, mem);
  write(path.join(cgroupRoot, 'cgroup.controllers'), 'memory cpu');
  const base = { current: 2n * GiB, max: 14n * GiB, high: 6n * GiB, low: 0, min: 0 };
  for (const [key, value] of Object.entries(base)) {
    cgValue(cg, key, value);
    cgValue(parent, key, { max: 12n * GiB, current: 8n * GiB }[key] ?? value);
    cgValue(sshCG, key, { current: '8388608', max: 'max', high: 'max' }[key] ?? value);
  }
  const foreign = path.join(configRoot, `${unit}.d`, '50-local.conf');
  write(foreign, '[Slice]\nCPUWeight=20\n');
  const calls = [];
  let loaded = {};
  const command = (command, args) => {
    calls.push([command, ...args]);
    if (command === 'systemd-detect-virt') {
      if (container === 'none') throw Object.assign(new Error('none'), { status: 1, stdout: 'none\n' });
      return container;
    }
    const verb = args[0] === '--user' ? args[1] : args[0];
    switch (verb) {
      case 'list-units': return `app.slice loaded active\n${unit} loaded active\n${sshUnit} loaded active`;
      case 'daemon-reload':
        loaded = Object.fromEntries(Object.keys(dirs).map((name) => {
          const text = fs.existsSync(filename(name)) ? fs.readFileSync(filename(name), 'utf8') : '';
          const applied = {};
          for (const [field, key] of Object.entries({ MemoryMax: 'max', MemoryHigh: 'high', MemoryLow: 'low' })) {
            const match = new RegExp(`^${field}=(.*)$`, 'm').exec(text);
            const old = name === unit ? base[key] : key === 'low' ? 0 : 'max';
            const value = (override && field === 'MemoryMax' ? old : match?.[1] ?? old);
            applied[field] = value === 'max' ? 'infinity' : value;
            cgValue(dirs[name], key, value === 'infinity' ? 'max' : value);
          }
          return [name, { text, applied }];
        }));
        return '';
      case 'show': {
        const requested = args.at(-1);
        const name = requested === 'sshd.service' ? sshUnit : requested;
        const active = dirs[name] && !(inactive && name === sshUnit);
        const props = { Id: name, LoadState: dirs[name] ? 'loaded' : 'not-found', ActiveState: active ? 'active' : 'inactive', ControlGroup: active ? dirs[name] : '', Transient: 'no',
          DropInPaths: [name === unit ? foreign : '', loaded[name]?.text ? filename(name) : '', override ? `/run/systemd/system.control/${name}.d/50-MemoryMax.conf` : ''].filter(Boolean).join(' '),
          EffectiveMemoryMax: name === unit ? 12n * GiB : 'infinity',
          MemoryMax: name === unit ? base.max : 'infinity', MemoryHigh: name === unit ? base.high : 'infinity', MemoryLow: 0, MemoryMin: 0, ...loaded[name]?.applied };
        return Object.entries(props).map(([key, value]) => `${key}=${value}`).join('\n');
      }
      default: assert.fail(`unexpected systemctl operation: ${args}`);
    }
  };
  const output = [];
  const prompts = [];
  const invoke = (args, answers = [], env = {}) => wizard(args, {
    systemFor: (opts) => system(opts, { command, configRoot, cgroupRoot, meminfo }),
    out: (line) => output.push(line), ask: async (prompt) => {
      prompts.push(prompt);
      assert.ok(answers.length, `unexpected question: ${prompt}`);
      const answer = answers.shift();
      if (typeof answer === 'function') return answer();
      return answer;
    }, interactive: true, uid: 0, ...env,
  });
  return { invoke, filename, foreign, output, prompts, calls, cgValue: (key, value) => cgValue(cg, key, value) };
}

test('sizes are explicit and /proc/meminfo separates RAM and swap', () => {
  assert.equal(parseSize('1.5 GiB'), 3n * GiB / 2n);
  assert.equal(parseSize('1.9 MiB'), 1024n ** 2n);
  assert.equal(parseSize('off', null), null);
  for (const input of ['', 'off', '80%', '0 GiB', '-1 GiB', '1G', '999999999999 GiB']) assert.throws(() => parseSize(input));
  assert.deepEqual(parseMeminfo(mem), { total: 24n * GiB, available: 12n * GiB, used: 12n * GiB, swap: 2n * GiB, swapFree: GiB, swapUsed: GiB });
});

test('read-only status shows guest context, configured vs effective cap and parent capacity', async (t) => {
  const f = fixture(t, { container: 'systemd-nspawn' });
  await f.invoke(['status', '--user', '--unit', unit]);
  assert.match(f.output.join('\n'), /systemd-nspawn guest.*current user/);
  assert.match(f.output.join('\n'), /Outer host cgroups and host SSH are not inspected/);
  assert.match(f.output.join('\n'), /MemoryMax: systemd 14\.00 GiB.*kernel 14\.00 GiB/);
  assert.match(f.output.join('\n'), /Effective visible hard cap: 12\.00 GiB/);
  assert.match(f.output.join('\n'), /Parent \/guest\.slice: current 8\.00 GiB.*cap headroom 4\.00 GiB/);
  assert.ok(f.calls.some((call) => call[1] === '--user'));
  assert.ok(!fs.existsSync(f.filename(unit)));
});

test('dry-run selection and explicit apply confirmation never apply defaults', async (t) => {
  const f = fixture(t);
  await f.invoke(['setup', '--dry-run', '--user'], ['1', '8 GiB', 'off']);
  assert.match(f.output.join('\n'), /MemoryHigh: 6\.00 GiB.* → unlimited/);
  assert.match(f.output.join('\n'), /siblings currently share/);
  assert.match(f.output.join('\n'), /Dry run only/);
  await f.invoke(['setup', '--apply', '--user', '--unit', unit], ['5 GiB', '3 GiB', 'yes']);
  assert.match(f.output.at(-1), /Cancelled/);
  await assert.rejects(f.invoke(['setup', '--apply', '--user', '--unit', unit], ['5 GiB', 'off'], { interactive: false }), /interactive terminal/);
  assert.ok(!fs.existsSync(f.filename(unit)));
  assert.ok(!f.calls.flat().includes('daemon-reload'));
});

test('rejects broad targets, limits at current usage, and invalid parent or throttle values', async (t) => {
  const f = fixture(t);
  for (const broad of ['system.slice', 'user-1000.slice', 'ssh.service', 'agent.scope']) {
    await assert.rejects(f.invoke(['setup', '--unit', broad]), /dedicated workload/);
  }
  for (const [max, high, error] of [['2 GiB', 'off', /current target usage/], ['13 GiB', 'off', /inherited hard cap/], ['4 GiB', '5 GiB', /cannot exceed/]]) {
    await assert.rejects(f.invoke(['setup', '--unit', unit], [max, high]), error);
  }
  await assert.rejects(f.invoke(['setup', '--apply', '--unit', unit], ['5 GiB', 'off', () => { f.cgValue('current', 6n * GiB); return 'apply'; }]), /current target usage/);
  assert.ok(!fs.existsSync(f.filename(unit)));
});

test('confirmed user apply is persistent, verifies live settings, and rollback keeps foreign drop-ins', async (t) => {
  const f = fixture(t);
  await f.invoke(['setup', '--apply', '--user', '--unit', unit], ['5 GiB', 'off', 'apply'], { uid: 1000 });
  assert.match(fs.readFileSync(f.filename(unit), 'utf8'), /\[Slice\]\nMemoryMax=5368709120\nMemoryHigh=infinity\n$/);
  assert.match(f.output.join('\n'), /requested settings verified/);
  await f.invoke(['rollback', '--user', '--unit', unit]);
  assert.ok(fs.existsSync(f.filename(unit)));
  await f.invoke(['rollback', '--apply', '--user', '--unit', unit], ['rollback']);
  assert.ok(!fs.existsSync(f.filename(unit)));
  assert.equal(fs.readFileSync(f.foreign, 'utf8'), '[Slice]\nCPUWeight=20\n');
  assert.equal(f.calls.filter((call) => call.includes('daemon-reload')).length, 2);
});

test('existing runtime override takes precedence and verification reports it', async (t) => {
  const f = fixture(t, { override: true });
  const code = await f.invoke(['setup', '--apply', '--unit', unit], ['5 GiB', 'off', 'apply']);
  assert.equal(code, 1);
  assert.match(f.output.join('\n'), /active settings could not be verified.*requested settings do not match/);
  assert.match(f.output.join('\n'), /\/run\/systemd\/system\.control/);
  assert.ok(fs.existsSync(f.filename(unit)));
});

test('requires root for system writes and refuses to replace or remove foreign content and symlinks', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.invoke(['setup', '--apply', '--unit', unit], ['5 GiB', 'off'], { uid: 1000 }), /require root/);
  fs.writeFileSync(f.filename(unit), '[Slice]\nMemoryMax=1G\n');
  await assert.rejects(f.invoke(['setup', '--apply', '--unit', unit]), /non-owned/);
  await assert.rejects(f.invoke(['rollback', '--apply', '--unit', unit]), /non-owned/);
  fs.unlinkSync(f.filename(unit));
  fs.symlinkSync(f.foreign, f.filename(unit));
  await assert.rejects(f.invoke(['rollback', '--apply', '--unit', unit]), /non-owned/);
  assert.ok(!f.calls.flat().includes('daemon-reload'));
});

test('SSH is opt-in, resolves aliases, touches only MemoryLow, and never restarts SSH', async (t) => {
  const f = fixture(t);
  await f.invoke(['status']);
  assert.match(f.output.join('\n'), /ssh\.service \(active/);
  await f.invoke(['setup', '--ssh', '--apply'], ['64 MiB', 'apply']);
  assert.match(fs.readFileSync(f.filename(sshUnit), 'utf8'), /\[Service\]\nMemoryLow=67108864\n$/);
  assert.match(f.output.join('\n'), /fresh external SSH login/);
  assert.ok(!fs.existsSync(f.filename(unit)));
  assert.ok(!f.calls.flat().some((arg) => ['restart', 'set-property'].includes(arg)));
});

test('no active SSH service is read-only; rollback can explicitly remove an inactive unit drop-in', async (t) => {
  const f = fixture(t, { inactive: true });
  await f.invoke(['status', '--ssh']);
  assert.match(f.output.at(-1), /No active ssh.service/);
  await assert.rejects(f.invoke(['setup', '--ssh']), /No active ssh.service/);
  fs.mkdirSync(path.dirname(f.filename(sshUnit)), { recursive: true });
  fs.writeFileSync(f.filename(sshUnit), '# Managed by my-opencode memory wizard\n[Service]\nMemoryLow=67108864\n');
  await f.invoke(['rollback', '--unit', sshUnit, '--ssh', '--apply'], ['rollback']);
  assert.ok(!fs.existsSync(f.filename(sshUnit)));
});
