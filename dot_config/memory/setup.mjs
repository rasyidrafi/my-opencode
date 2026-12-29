import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { requireTaskPlatform } from '../my-opencode/platform.mjs';

const MiB = 1024n ** 2n;
const GiB = 1024n ** 3n;
const file = '80-my-opencode-memory.conf';
const marker = '# Managed by my-opencode memory wizard';
const fields = { MemoryMax: 'max', MemoryHigh: 'high', MemoryLow: 'low', MemoryMin: 'min' };
const sshUnits = ['ssh.service', 'sshd.service'];
const size = (value) => {
  if (value === null) return 'unlimited';
  if (value === undefined) return 'unavailable';
  if (value === 0n) return '0 B';
  const unit = value >= GiB ? GiB : MiB;
  return `${(Number(value) / Number(unit)).toFixed(2)} ${unit === GiB ? 'GiB' : 'MiB'} (${value} B)`;
};
const bytes = (raw) => ['max', 'infinity', '18446744073709551615'].includes(raw) ? null : /^\d+$/.test(raw) ? BigInt(raw) : undefined;
const limit = (values) => values.filter((value) => typeof value === 'bigint').reduce((a, b) => a === null || b < a ? b : a, null);
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export function parseSize(input, off) {
  if (off !== undefined && input.toLowerCase() === 'off') return off;
  const match = /^(\d{1,12})(?:\.(\d{1,6}))?\s*(MiB|GiB)$/i.exec(input);
  if (!match) throw new Error('Enter an explicit amount in MiB or GiB' + (off !== undefined ? ', or off.' : '.'));
  const [, whole, fraction = '', unit] = match;
  const mib = BigInt(whole + fraction) * (unit.toLowerCase() === 'gib' ? 1024n : 1n) / 10n ** BigInt(fraction.length);
  if (mib === 0n || mib * MiB >= 2n ** 63n) throw new Error('Amount must be at least 1 MiB and less than 8 EiB.');
  return mib * MiB;
}

export function parseMeminfo(text) {
  const data = Object.fromEntries([...text.matchAll(/^(\w+):\s+(\d+) kB$/gm)].map(([, key, value]) => [key, BigInt(value) * 1024n]));
  const { MemTotal: total, MemAvailable: available, SwapTotal: swap, SwapFree: swapFree } = data;
  if (!total || available === undefined || swap === undefined || swapFree === undefined || available > total || swapFree > swap) {
    throw new Error('Cannot read RAM and swap totals from /proc/meminfo.');
  }
  return { total, available, used: total - available, swap, swapFree, swapUsed: swap - swapFree };
}

function safeUnit(unit, ssh = false) {
  if (!unit || !/^(?:[\w.:@-]|\\x[\da-f]{2})+\.(slice|service)$/.test(unit) || unit.length > 255 || unit.startsWith('-') || /@\.service$/.test(unit)) return false;
  if (ssh) return sshUnits.includes(unit);
  if (unit.endsWith('.slice')) {
    return !/^(?:(?:system|user|machine|app|session|background)\.slice|user-\d+\.slice|system-.*\.slice)$/.test(unit);
  }
  return !/^(?:ssh|sshd)(?:[.@-]|$)|^(?:user@|user-runtime-dir@|dbus[.-]|init\.service$)|^systemd-(?!nspawn@[^@]+\.service$)/.test(unit);
}

function options(argv) {
  const [action, ...args] = argv;
  if (!['status', 'setup', 'rollback'].includes(action)) throw new Error('Choose status, setup, or rollback.');
  const opts = { action };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!['--user', '--ssh', '--apply', '--dry-run', '--unit'].includes(flag)) throw new Error(`Unknown option: ${flag}`);
    const key = flag.slice(2);
    if (opts[key] !== undefined) throw new Error(`Duplicate option: ${flag}`);
    opts[key] = key === 'unit' ? args[++i] : true;
  }
  if (args.includes('--unit') && !safeUnit(opts.unit, opts.ssh)) throw new Error('Specify a dedicated workload slice/service, or ssh.service/sshd.service with --ssh.');
  if ((opts.apply && opts['dry-run']) || (action === 'status' && (opts.apply || opts['dry-run'])) || (opts.ssh && opts.user)) {
    throw new Error('Incompatible options (SSH uses the system manager and is selected separately).');
  }
  if (action === 'rollback' && !opts.unit && !opts.ssh) throw new Error('Rollback requires --unit with the canonical unit name, or --ssh.');
  return opts;
}

export function system({ user }, { command = run, cgroupRoot = '/sys/fs/cgroup', meminfo = '/proc/meminfo', configRoot } = {}) {
  const read = (filename) => {
    try { return fs.readFileSync(filename, 'utf8').trim(); }
    catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  };
  const ctl = (...args) => command('systemctl', [...(user ? ['--user'] : []), ...args]);
  const group = (dir) => Object.fromEntries(['current', ...Object.values(fields)].map((key) => [key, bytes(read(path.join(dir, `memory.${key}`)))]));
  const get = (unit) => {
    const keys = ['Id', 'LoadState', 'ActiveState', 'ControlGroup', 'Transient', 'DropInPaths', 'EffectiveMemoryMax', ...Object.keys(fields)];
    const props = Object.fromEntries([...ctl('show', `--property=${keys.join(',')}`, '--', unit).matchAll(/^(\w+)=(.*)$/gm)]
      .map(([, key, value]) => [key, value]));
    const cg = props.ControlGroup;
    let live = {}, parents = [];
    if (cg?.startsWith('/') && cg !== '/' && path.posix.normalize(cg) === cg) {
      const dir = path.join(cgroupRoot, cg);
      live = group(dir);
      for (let parent = path.dirname(dir); ; parent = path.dirname(parent)) {
        parents.push({ name: parent === cgroupRoot ? '/' : '/' + path.relative(cgroupRoot, parent), ...group(parent) });
        if (parent === cgroupRoot) break;
      }
    }
    return { props, live, parents };
  };
  const xdg = process.env.XDG_CONFIG_HOME || '';
  const root = configRoot ?? (user ? path.join(path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), '.config'), 'systemd/user') : '/etc/systemd/system');
  return {
    get,
    context() {
      if (read(path.join(cgroupRoot, 'cgroup.controllers')) === undefined) {
        throw new Error('A unified cgroup v2 hierarchy is required at /sys/fs/cgroup.');
      }
      // Exit 1 with "none" is the normal result on a host (including a VM).
      let container;
      try { container = command('systemd-detect-virt', ['--container']); }
      catch (error) { if (error.status !== 1 || error.stdout?.trim() !== 'none') throw error; container = 'none'; }
      return { ram: parseMeminfo(fs.readFileSync(meminfo, 'utf8')), container, hostname: os.hostname() };
    },
    list() {
      return ctl('list-units', '--type=slice,service', '--state=active', '--no-pager', '--full', '--plain', '--no-legend').split('\n')
        .map((line) => line.trimStart().split(/\s+/, 1)[0]).filter((unit) => safeUnit(unit));
    },
    ssh() {
      const found = new Map(sshUnits.map(get).filter(({ props }) => sshUnits.includes(props.Id) && props.LoadState === 'loaded' && props.ActiveState === 'active')
        .map((target) => [target.props.Id, target]));
      if (found.size > 1) throw new Error('Both ssh.service and sshd.service are active and distinct; refusing to choose between them.');
      return found.values().next().value;
    },
    owned: (unit, ssh) => owned(root, unit, ssh),
    write: (record, text) => writeOwned(record, text),
    reload: () => ctl('daemon-reload'),
  };
}

function settings(unit, ssh, values) {
  const setting = (key) => `${key}=${values[key] === null ? 'infinity' : values[key]}\n`;
  return `${marker}\n[${unit.endsWith('.slice') ? 'Slice' : 'Service'}]\n` + (ssh ? setting('MemoryLow') : setting('MemoryMax') + setting('MemoryHigh'));
}

function owned(root, unit, ssh) {
  if (!safeUnit(unit, ssh)) throw new Error(`Refusing to manage ${unit}.`);
  const dir = path.join(root, `${unit}.d`);
  const filename = path.join(dir, file);
  const stat = (name) => fs.lstatSync(name, { throwIfNoEntry: false });
  const dirStat = stat(dir);
  if (dirStat && !dirStat.isDirectory()) throw new Error(`Not a real drop-in directory: ${dir}`);
  const fileStat = stat(filename);
  let text;
  if (fileStat) {
    if (!fileStat.isFile() || fileStat.nlink !== 1 || fileStat.size > 1024) throw new Error(`Refusing to change non-owned file: ${filename}`);
    text = fs.readFileSync(filename, 'utf8');
    const match = ssh ? /\nMemoryLow=([0-9]+)\n$/.exec(text) : /\nMemoryMax=([0-9]+)\nMemoryHigh=([0-9]+|infinity)\n$/.exec(text);
    const values = match && (ssh ? { MemoryLow: bytes(match[1]) } : { MemoryMax: bytes(match[1]), MemoryHigh: bytes(match[2]) });
    if (!values || text !== settings(unit, ssh, values)) throw new Error(`Refusing to change non-owned or manually edited file: ${filename}`);
  }
  return { root, dir, filename, unit, ssh, text };
}

function writeOwned(record, text) {
  if (owned(record.root, record.unit, record.ssh).text !== record.text) throw new Error('The drop-in changed during review; rerun the wizard.');
  if (text === undefined) return fs.unlinkSync(record.filename);
  fs.mkdirSync(record.dir, { recursive: true, mode: 0o755 });
  const temp = fs.mkdtempSync(path.join(record.dir, '.my-opencode-'));
  try {
    const pending = path.join(temp, file);
    fs.writeFileSync(pending, text, { mode: 0o644, flag: 'wx' });
    if (record.text === undefined) fs.linkSync(pending, record.filename); // Never overwrite an unexpected new file.
    else {
      if (owned(record.root, record.unit, record.ssh).text !== record.text) throw new Error('The drop-in changed during review; rerun the wizard.');
      fs.renameSync(pending, record.filename);
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

function effective(target, key) {
  if (target.live[key] === undefined) return undefined;
  return limit([target.live[key], ...target.parents.map((parent) => parent[key])]);
}

function describe(target, out) {
  const { props, live, parents } = target;
  out(`${props.Id} (${props.ActiveState}, cgroup ${props.ControlGroup || 'unavailable'}): current RAM ${size(live.current)}`);
  for (const [prop, key] of Object.entries(fields)) {
    out(`  ${prop}: systemd ${size(bytes(props[prop]))}; kernel ${size(live[key])}`);
  }
  out(`  Effective visible hard cap: ${size(effective(target, 'max'))}; lowest visible throttle: ${size(effective(target, 'high'))}`);
  const reported = bytes(props.EffectiveMemoryMax);
  if (reported !== undefined && reported !== effective(target, 'max')) out(`  Systemd-calculated effective maximum: ${size(reported)} (may include physical RAM).`);
  for (const parent of parents) {
    const headroom = typeof parent.max === 'bigint' && typeof parent.current === 'bigint' ? size(parent.max > parent.current ? parent.max - parent.current : 0n) : 'unavailable';
    out(`  Parent ${parent.name}: current ${size(parent.current)}, hard cap ${size(parent.max)}, throttle ${size(parent.high)}, low/min ${size(parent.low)} / ${size(parent.min)}, cap headroom ${headroom}`);
  }
  out(`  Loaded drop-ins: ${props.DropInPaths || 'none'}`);
}

function supported(target, ssh) {
  const { props, live } = target;
  if (!safeUnit(props.Id, ssh) || props.LoadState !== 'loaded' || props.ActiveState !== 'active' || props.Transient !== 'no') {
    throw new Error('Select an active, non-transient dedicated slice or service (SSH requires a supported persistent SSH service).');
  }
  if (typeof live.current !== 'bigint' || live.max === undefined || live[ssh ? 'low' : 'high'] === undefined) {
    throw new Error('Cannot verify the active unit’s memory controller and usage in the visible cgroup hierarchy.');
  }
}

export function validate(target, ram, values, ssh) {
  const { live, parents } = target;
  const cap = ssh ? values.MemoryLow : values.MemoryMax;
  const inherited = limit(parents.map((parent) => parent.max));
  if (cap >= ram.total) throw new Error('The proposed value must leave RAM outside the target; enter less than total visible RAM.');
  if (inherited !== null && cap > inherited) throw new Error(`The proposed value exceeds the visible inherited hard cap (${size(inherited)}).`);
  if (ssh) {
    if (typeof live.max === 'bigint' && cap > live.max) throw new Error('SSH protection must not exceed the SSH unit’s hard cap.');
    return parents.some((parent) => parent.name !== '/' && typeof parent.low === 'bigint' && parent.low < cap)
      ? ['Visible ancestors have less MemoryLow than requested. Effective protection depends on ancestor budgets and competing children.'] : [];
  }
  const high = values.MemoryHigh;
  if (high !== null && high > cap) throw new Error('The throttling threshold cannot exceed the hard cap.');
  if (cap <= live.current) throw new Error('The hard cap is at or below current target usage and could trigger OOM kills. Reduce the workload first or choose a higher cap.');
  const warnings = [];
  if (high !== null && high <= live.current) warnings.push('The throttle is at or below current target usage and can cause immediate reclaim and slowdowns.');
  if (high !== null && parents.some((parent) => typeof parent.high === 'bigint' && parent.high < high)) warnings.push('A visible parent throttles before the requested threshold.');
  if (parents.some((parent) => typeof parent.max === 'bigint' && typeof parent.current === 'bigint' && parent.current - live.current + cap >= parent.max)) {
    warnings.push('The target may not reach this hard cap: siblings currently share a visible parent’s budget.');
  }
  if (cap - live.current >= ram.available) warnings.push('The target’s potential growth meets or exceeds the machine’s currently available RAM. A cap is not a reservation.');
  return warnings;
}

const noSSH = 'No active ssh.service or sshd.service found in this system manager (socket-only or custom SSH units are not managed).';

function hasDropIn(props, filename) {
  // systemctl show uses shell-style double quotes for paths with spaces or escapes.
  const paths = props.DropInPaths?.match(/"(?:\\.|[^"\\])*"|[^\s]+/g) ?? [];
  return paths.some((value) => (value.startsWith('"') ? value.slice(1, -1).replace(/\\([\\"$`])/g, '$1') : value) === filename);
}

export async function wizard(argv, { systemFor = system, out = console.log, ask, interactive, uid = process.getuid?.() } = {}) {
  const opts = options(argv);
  const { action, ssh, user } = opts;
  const sys = systemFor(opts);
  const { ram, container, hostname } = sys.context();
  out(`${hostname}: ${container === 'none' ? 'host (not a detected container)' : `${container} guest/container`}; ${user ? 'current user' : 'system'} systemd manager`);
  out(`RAM from /proc/meminfo: total ${size(ram.total)}, used (total − available) ${size(ram.used)}, available ${size(ram.available)}`);
  out(`Swap: total ${size(ram.swap)}, used ${size(ram.swapUsed)}, free ${size(ram.swapFree)}`);
  if (container !== 'none') out('Guest /proc/meminfo may show host totals. Outer host cgroups and host SSH are not inspected here; run status on the host separately.');
  else out('This inspects host units only, not SSH or inner workload units in nspawn guests. Run status inside each guest separately.');

  if (action === 'status' && !opts.unit && !ssh) {
    if (user) out('SSH protection belongs to the system manager; omit --user or use memory:status --ssh there.');
    else {
      const target = sys.ssh();
      if (target) describe(target, out);
      else out(noSSH);
    }
    const candidates = sys.list().filter((unit) => unit.endsWith('.slice') || /^(t3code|systemd-nspawn@)/.test(unit));
    out(`Visible workload candidates (check membership before limiting): ${candidates.join(', ') || 'none'}`);
    out('Use --unit NAME for details on a dedicated workload; add --user for units owned by the current user manager.');
    return;
  }

  let unit = opts.unit;
  let target;
  if (!unit && ssh) {
    target = sys.ssh();
    if (!target && action === 'status') return out(noSSH);
    if (!target) throw new Error(`${noSSH} To remove an existing owned drop-in, use --ssh --unit with its canonical name.`);
    unit = target.props.Id;
  }
  if (!unit) {
    const listed = sys.list().filter((name) => name.endsWith('.slice') || /^(t3code|systemd-nspawn@)/.test(name));
    out('Choose the unit that contains the intended workload, not a broad system slice. A slice cap is shared by its descendants, not per agent.');
    listed.forEach((name, index) => out(`  ${index + 1}. ${name}`));
    const selected = await ask('Workload (number or explicit dedicated .slice/.service name): ');
    unit = /^\d+$/.test(selected) ? listed[Number(selected) - 1] : selected;
  }
  if (!safeUnit(unit, ssh)) throw new Error('Refusing this target. Use a dedicated workload slice or service; use --ssh for SSH.');

  let record;
  let values;
  let warnings = [];
  if (action === 'rollback') {
    record = sys.owned(unit, ssh);
    if (record.text === undefined) return out(`No owned drop-in to remove: ${record.filename}`);
    out(`${record.filename}: remove only this owned drop-in. Other settings will remain in place.\n${record.text.trimEnd()}`);
    out('Warning: removing this file may expose other (possibly stricter) limits or remove reclaim protection.');
  } else {
    target ??= sys.get(unit);
    if (target.props.LoadState !== 'loaded' || !safeUnit(target.props.Id, ssh)) throw new Error(`Unit is not loaded or resolves to an unsupported target: ${unit}.`);
    unit = target.props.Id;
    describe(target, out);
    if (action === 'status') return;
    supported(target, ssh);
    record = sys.owned(unit, ssh);
    if (ssh) {
      out('MemoryLow is best-effort reclaim protection for this SSH daemon, not reserved RAM or an OOM exemption. Parent budgets and login sessions matter.');
      values = { MemoryLow: parseSize(await ask('SSH MemoryLow (MiB/GiB or off): '), 0n) };
    } else {
      if (unit.startsWith('systemd-nspawn@')) out('This cap covers the whole nspawn guest, including guest SSH. Keep a separate host recovery path.');
      out('Sizing advice: compare peak target use with shared parent capacity; leave room for the OS, SSH and concurrent workloads. A lower throttle allows reclaim before the hard cap; the hard cap can kill processes.');
      out('Enter amounts in MiB or GiB (fractional amounts round down to whole MiB). No values are preselected.');
      values = {
        MemoryMax: parseSize(await ask('Hard cap (MiB/GiB): ')),
        MemoryHigh: parseSize(await ask('Throttling threshold (MiB/GiB or off): '), null),
      };
    }
    warnings = validate(target, ram, values, ssh);
    for (const warning of warnings) out(`Warning: ${warning}`);
    out(`${record.filename}: ${record.text === undefined ? 'create' : `replace owned settings:\n${record.text.trimEnd()}`}`);
    for (const [key, value] of Object.entries(values)) out(`  ${key}: ${size(bytes(target.props[key]))} → ${size(value)}`);
    if (target.props.DropInPaths) out('Other loaded drop-ins, including runtime set-property overrides, are left untouched and may take precedence.');
  }
  if (ssh) out('No SSH restart. Keep a recovery session open and test a fresh external SSH login under representative load; protection does not guarantee login.');
  if (!opts.apply) return out('Dry run only. Nothing changed. Rerun with --apply to review and confirm.');
  if (!interactive) throw new Error('--apply requires an interactive terminal.');
  if (!user && uid !== 0) throw new Error('System changes require root. Rerun the deployed Node script with sudo (see README), or use --user for a user-managed workload.');
  if (await ask(`Type ${action === 'rollback' ? 'rollback' : 'apply'} to confirm: `) !== (action === 'rollback' ? 'rollback' : 'apply')) return out('Cancelled. Nothing changed.');

  if (values) {
    const latest = sys.get(unit);
    supported(latest, ssh);
    if (latest.props.Id !== unit || latest.props.ControlGroup !== target.props.ControlGroup || latest.props.DropInPaths !== target.props.DropInPaths ||
        Object.keys(values).some((key) => latest.props[key] !== target.props[key] || latest.live[fields[key]] !== target.live[fields[key]])) {
      throw new Error('The active configuration changed during review. Rerun the wizard.');
    }
    if (validate(latest, sys.context().ram, values, ssh).some((warning) => !warnings.includes(warning))) throw new Error('Memory conditions changed during review. Rerun the wizard.');
  }
  sys.write(record, values ? settings(unit, ssh, values) : undefined);
  try {
    sys.reload();
    const after = sys.get(unit);
    if (values) {
      if (!hasDropIn(after.props, record.filename) ||
          Object.entries(values).some(([key, value]) => bytes(after.props[key]) !== value || after.live[fields[key]] !== value)) {
        throw new Error(`requested settings do not match the loaded drop-ins, systemd properties and kernel cgroup. Check overrides:\n${after.props.DropInPaths || '(none)'}`);
      }
      out('Persistent drop-in loaded; requested settings verified against systemd and the live cgroup.');
    } else {
      if (hasDropIn(after.props, record.filename)) throw new Error('the removed drop-in is still reported as loaded.');
      out('Owned drop-in removed; remaining settings are not changed by this tool.');
      if (after.props.ActiveState === 'active' && Object.keys(ssh ? { MemoryLow: true } : { MemoryMax: true, MemoryHigh: true })
        .some((key) => bytes(after.props[key]) !== after.live[fields[key]])) {
        throw new Error('the active cgroup differs from the remaining configured settings (for example, inherited defaults or live overrides).');
      }
    }
    if (after.props.LoadState === 'loaded') describe(after, out);
  } catch (error) {
    out(`Warning: the file was ${values ? 'written' : 'removed'}, but active settings could not be verified: ${error.message}`);
    out('Inspect memory:status and the remaining overrides. No service was restarted and no runtime override was written.');
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  let rl, iterator;
  const ask = async (prompt) => {
    if (!rl) {
      rl = createInterface({ input: process.stdin, output: process.stdout });
      iterator = rl[Symbol.asyncIterator]();
    }
    process.stdout.write(prompt);
    const answer = await iterator.next();
    if (answer.done) throw new Error('Input ended. Nothing changed.');
    return answer.value.trim();
  };
  try {
    requireTaskPlatform('memory tasks', ['linux']);
    process.exitCode = await wizard(process.argv.slice(2), { ask, interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY) });
  } catch (error) {
    console.error(`memory: ${error.message}`);
    process.exitCode = 1;
  } finally { rl?.close(); }
}
