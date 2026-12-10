import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { older, plan, main } from './setup.mjs';

const row = (version, extra = {}) => ({ version, install_path: `/tools/demo/${version}`, installed: true, ...extra });
test('numeric comparison is conservative and does not mistake 1.10 for 1.1', () => {
  assert.equal(older('1.9', '1.10'), true);
  assert.equal(older('2.0', '1.10'), false);
  assert.equal(older('1.0', '1.0.0'), false);
  assert.equal(older('1.0-beta', '2.0'), false);
});
test('keep global pins, tracked project versions, newer versions and candidates for removed tools', () => {
  const result = plan(
    { demo: [row('1'), row('2'), row('3'), row('4')], orphan: [row('1')] },
    { demo: [row('3')] },
    { demo: [row('2'), row('3')] },
    { demo: [row('1')] },
  );
  assert.deepEqual(result.candidates.map(r => r.id), ['demo@1', 'orphan@1']);
  assert.equal(result.candidates[1].orphaned, true);
  assert.equal(result.candidates[1].prunable, false);
  assert.deepEqual(result.kept, ['demo@2']);
});
test('busy old versions remain candidates so skips can be reported', () => {
  const result = plan({ demo: [row('1'), row('2')] }, { demo: [row('2')] }, {}, {});
  assert.equal(result.candidates[0].prunable, false);
});
test('all versions of tools absent from every tracked config are cleanup candidates', () => {
  const result = plan(
    { current: [row('2')], retired: [row('1'), row('2')] },
    { current: [row('2')] },
    {},
    {},
  );
  assert.deepEqual(result.candidates.map(r => [r.id, r.orphaned, r.prunable]), [
    ['retired@1', true, false],
    ['retired@2', true, false],
  ]);
});
test('a tool referenced by any tracked config is not treated as orphaned', () => {
  const result = plan(
    { current: [row('2')], retired: [row('1')] },
    { current: [row('2')], retired: [row('2')] },
    { retired: [row('1')] },
    { retired: [row('1')] },
  );
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.kept, ['retired@1']);
});
test('CLI previews and removes a config-orphaned tool even when Mise does not mark it prunable', () => {
  for (const apply of [false, true]) {
    const old = row('1', { install_path: '/tools/retired/1' });
    const current = row('2', { install_path: '/tools/current/2' });
    const inventory = { current: [current], retired: [old] };
    const configured = { current: [current] };
    const removals = [];
    const execute = (command, args) => {
      if (command === '/usr/bin/python3') return '';
      if (command === 'sudo') return args.includes('-c') ? '[]' : '';
      assert.equal(command, 'mise');
      if (args[0] === 'uninstall') { removals.push(args[1]); return ''; }
      if (args.includes('--installed')) return JSON.stringify(inventory);
      if (args.includes('--global')) return JSON.stringify(configured);
      if (args.includes('--all-sources')) return JSON.stringify(configured);
      if (args.includes('--prunable')) return JSON.stringify({ current: [] });
      throw new Error(`Unexpected mise args: ${args.join(' ')}`);
    };
    main({ platform: 'linux', args: apply ? ['--apply'] : [], execute, canonical: value => value });
    assert.deepEqual(removals, apply ? ['retired@1'] : []);
  }
});
test('missing pins and malformed inventories fail closed', () => {
  assert.throws(() => plan({}, { demo: [row('2', { installed: false })] }, {}, {}));
  assert.throws(() => plan({}, {}, {}, {}));
  assert.throws(() => plan({ demo: [{}] }, {}, {}, {}));
});
test('Linux process scan detects a process using a candidate working directory', { skip: process.platform !== 'linux' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tools-cleanup-'));
  const child = spawn('/bin/sleep', ['30'], { cwd: dir });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  try {
    const scanner = fileURLToPath(new URL('./scan.py', import.meta.url));
    const code = `import runpy,json,sys; m=runpy.run_path(sys.argv[1]); print(json.dumps(m['scan'](json.loads(sys.argv[2]), sys.argv[3])))`;
    // Restrict fixture proc to this same-user process; no root or real-home writes.
    const proc = join(dir, 'proc');
    mkdirSync(proc);
    symlinkSync(`/proc/${child.pid}`, join(proc, String(child.pid)));
    const hits = JSON.parse(execFileSync('python3', ['-B', '-c', code, scanner, JSON.stringify([{ id: 'demo@1', path: dir }]), proc], { encoding: 'utf8' }));
    assert.ok(hits.some(h => h.pid === child.pid && h.kind === 'cwd'));
  } finally {
    child.kill();
    await new Promise(resolve => child.once('exit', resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Linux process scan survives an oversized argument and still matches its ancestor', { skip: process.platform !== 'linux' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tools-cleanup-arg-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  // Chrome passes its whole command line as one argument, longer than NAME_MAX.
  const child = spawn('python3', ['-c', 'import time; time.sleep(30)', `${dir}/${'x'.repeat(400)}/file`], { cwd: work });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  try {
    const scanner = fileURLToPath(new URL('./scan.py', import.meta.url));
    const code = `import runpy,json,sys; m=runpy.run_path(sys.argv[1]); print(json.dumps(m['scan'](json.loads(sys.argv[2]), sys.argv[3])))`;
    const proc = join(dir, 'proc');
    mkdirSync(proc);
    symlinkSync(`/proc/${child.pid}`, join(proc, String(child.pid)));
    const hits = JSON.parse(execFileSync('python3', ['-B', '-c', code, scanner, JSON.stringify([{ id: 'demo@1', path: dir }]), proc], { encoding: 'utf8' }));
    assert.ok(hits.some(h => h.pid === child.pid && h.kind === 'argument'));
  } finally {
    child.kill();
    await new Promise(resolve => child.once('exit', resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scanner skips permission-denied zombies but refuses inaccessible live processes', { skip: process.platform !== 'linux' }, () => {
  const scanner = fileURLToPath(new URL('./scan.py', import.meta.url));
  const code = `import runpy,sys,errno,io
from unittest.mock import patch
scan=runpy.run_path(sys.argv[1])['scan']
for state in ['Z', 'S']:
    with patch('os.listdir', return_value=['123']), patch('os.readlink', side_effect=PermissionError(errno.EACCES, 'denied')), patch('builtins.open', return_value=io.StringIO('State:\\t'+state+' (state)\\n')):
        try:
            assert scan([]) == []
            assert state == 'Z'
        except PermissionError:
            assert state == 'S'
`;
  execFileSync('python3', ['-B', '-c', code, scanner]);
});

test('scanner handles inaccessible paths on unrelated mounts and fails closed on candidate mounts', { skip: process.platform !== 'linux' }, () => {
  const scanner = fileURLToPath(new URL('./scan.py', import.meta.url));
  const code = `import runpy,sys,os,errno,tempfile
from unittest.mock import patch
from types import SimpleNamespace
scan=runpy.run_path(sys.argv[1])['scan']
with tempfile.TemporaryDirectory() as proc:
    base=os.path.join(proc,'123'); os.mkdir(base); os.mkdir(base+'/fd')
    open(base+'/cmdline','wb').write(b'/run/user/113/gvfs\\0')
    open(base+'/maps','w').close()
    open(base+'/status','w').write('State:\\tS (sleeping)\\n')
    open(base+'/mountinfo','w').write('1 0 8:1 / / rw - ext4 /dev/a rw\\n2 1 0:55 / /run/user/113/gvfs rw - fuse.gvfsd-fuse gvfs rw\\n')
    realstat=os.stat
    def fake(path,*args,**kwargs):
        if path == '/candidate': return SimpleNamespace(st_dev=os.makedev(8,1),st_ino=42)
        if path == base+'/root/run/user/113/gvfs': raise PermissionError(errno.EACCES,'denied')
        return realstat(path,*args,**kwargs)
    with patch('os.stat',side_effect=fake):
        assert scan([{'id':'old','path':'/candidate'}],proc) == []
    def same_device(path,*args,**kwargs):
        if path == '/candidate': return SimpleNamespace(st_dev=os.makedev(0,55),st_ino=42)
        return fake(path,*args,**kwargs)
    with patch('os.stat',side_effect=same_device):
        try: scan([{'id':'old','path':'/candidate'}],proc)
        except PermissionError: pass
        else: raise AssertionError('candidate filesystem must remain protected')
`;
  execFileSync('python3', ['-B', '-c', code, scanner]);
});

for (const mode of ['preview', 'busy', 'denied', 'interactive-auth', 'apply', 'uninstall-failure', 'not-prunable', 'config-changed', 'scan-denied']) {
  test(`CLI ${mode}: safe preflight before uninstall`, { skip: process.platform !== 'linux' }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'tools-cleanup-cli-'));
    try {
      const old = join(dir, '1'), other = join(dir, '2'), current = join(dir, '3');
      mkdirSync(old); mkdirSync(other); mkdirSync(current);
      const marker = join(dir, 'uninstalled');
      const inventory = { demo: [row('1', { install_path: old }), row('2', { install_path: other }), row('3', { install_path: current })] };
      const configured = { demo: [inventory.demo[2]] };
      const prunable = { demo: mode === 'not-prunable' ? [inventory.demo[1]] : inventory.demo.slice(0, 2) };
      writeFileSync(join(dir, 'mise'), `#!${process.execPath}
const fs=require('fs'), a=process.argv.slice(2), marker=${JSON.stringify(marker)};
if(a[0]==='uninstall') {
  fs.appendFileSync(marker,a[1]+'\\n');
  if(${JSON.stringify(mode)}==='uninstall-failure' && a[1]==='demo@1') process.exit(1);
} else {
  let result=a.includes('--installed')?${JSON.stringify(inventory)}:a.includes('--prunable')?${JSON.stringify(prunable)}:${JSON.stringify(configured)};
  const counter=${JSON.stringify(join(dir, 'calls'))};
  const calls=fs.existsSync(counter)?Number(fs.readFileSync(counter,'utf8')):0;
  fs.writeFileSync(counter,String(calls+1));
  if(${JSON.stringify(mode)}==='config-changed' && calls>=4 && a.includes('--all-sources')) result=${JSON.stringify(inventory)};
  console.log(JSON.stringify(result));
}

`, { mode: 0o700 });
      writeFileSync(join(dir, 'sudo'), `#!${process.execPath}
const fs=require('fs'), mode=${JSON.stringify(mode)};
if(process.argv[3]==='/usr/bin/true') {
  fs.writeFileSync(${JSON.stringify(join(dir, 'authenticated'))},'probed');
  process.exit(['denied','interactive-auth'].includes(mode)?1:0);
}
if(process.argv[2]==='-v') {
  fs.writeFileSync(${JSON.stringify(join(dir, 'authenticated'))},'prompted');
  process.exit(mode==='denied'?1:0);
}
if(mode==='scan-denied') process.exit(1);
const targets=JSON.parse(fs.readFileSync(0,'utf8'));
console.log(JSON.stringify(mode==='busy' && targets.some(r=>r.id==='demo@1')?[{id:'demo@1',pid:123,kind:'exe'}]:[]));
`, { mode: 0o700 });
      const script = fileURLToPath(new URL('./setup.mjs', import.meta.url));
      const run = () => execFileSync(process.execPath, [script, ...(mode === 'preview' ? [] : ['--apply'])], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8', stdio: 'pipe',
      });
      let output;
      if (['denied', 'scan-denied', 'uninstall-failure'].includes(mode)) {
        assert.throws(run, error => { output = error.stdout; return true; });
      } else output = run();
      assert.equal(existsSync(join(dir, 'authenticated')), true);
      assert.equal(readFileSync(join(dir, 'authenticated'), 'utf8'), ['denied', 'interactive-auth'].includes(mode) ? 'prompted' : 'probed');
      const attempted = existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n') : [];
      if (['preview', 'denied', 'scan-denied', 'config-changed'].includes(mode)) assert.deepEqual(attempted, []);
      else if (['busy', 'not-prunable'].includes(mode)) {
        assert.deepEqual(attempted, ['demo@2']);
        assert.match(output, /SKIP demo@1/);
      } else assert.deepEqual(attempted, ['demo@1', 'demo@2']);
      if (mode === 'preview') assert.match(output, /2 would remove/);
      if (mode === 'uninstall-failure') assert.match(output, /1 removed, 0 skipped, 1 failed/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
