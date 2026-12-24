import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setup } from '../dot_config/pi/setup.mjs';
import guardLovelyCodex from '../dot_pi/agent/extensions/lovely-codex-tools.ts';

const source = fileURLToPath(new URL('..', import.meta.url));
const chezmoi = process.env.CHEZMOI_TEST_BINARY || 'chezmoi';
const available = spawnSync(chezmoi, ['--version']).status === 0;

test('Pi setup installs the pinned extension into the managed profile before applying config', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-setup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const prefix = path.join(home, 'active');
  const cli = path.join(prefix, 'bin/pi');
  const pkg = path.join(prefix, 'lib/node_modules/@earendil-works/pi-coding-agent');
  for (const [file, data] of [[cli, ''], [path.join(pkg, 'cli.js'), ''], [path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.11.0', bin: { pi: 'cli.js' } })]]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
  const calls = [];
  setup({ platform: 'linux', env: { HOME: home, PI_CODING_AGENT_DIR: '/custom' }, execute(cmd, args, opts) {
    calls.push([cmd, args, opts]);
    if (args.includes('prefix')) return { status: 0, stdout: prefix };
    if (args.includes('view')) return { status: 0, stdout: '1.11.0' };
    return { status: 0 };
  } });
  assert.deepEqual(calls[2][1], ['exec', '--', cli, 'install', 'npm:@xl0/pi-lovely-codex@0.2.5']);
  assert.equal(calls[2][2].env.PI_CODING_AGENT_DIR, path.join(home, '.pi/agent'));
  assert.equal(calls[3][0], 'chezmoi');
  assert.equal(calls[3][2].env.MY_OPENCODE_SETUP_CONFIG, 'pi');
});

test('Pi swaps editing tools only for Lovely Codex with a working Codex CLI', async () => {
  let handler;
  let patchPath = '/pi/npm/node_modules/@xl0/pi-lovely-codex/extensions/lovely-codex/index.ts';
  let result = { code: 0, stdout: 'codex-cli 0.180.0\n' };
  let probes = 0;
  guardLovelyCodex({
    on(event, callback) { assert.equal(event, 'before_agent_start'); handler = callback; },
    getAllTools() { return [{ name: 'apply_patch', sourceInfo: { path: patchPath } }]; },
    async exec(command, args) {
      probes++;
      assert.equal(command, 'codex');
      assert.deepEqual(args, ['--version']);
      if (result instanceof Error) throw result;
      return result;
    },
  });
  const defaults = ['read', 'bash', 'edit', 'write', 'other'];
  const withPatch = [...defaults, 'apply_patch'];
  const select = async selectedTools => {
    const systemPromptOptions = { selectedTools };
    await handler({ systemPromptOptions }, { cwd: '/work' });
    return systemPromptOptions.selectedTools;
  };
  assert.deepEqual(await select(withPatch), ['read', 'bash', 'other', 'apply_patch']);
  result = { code: 1, stdout: '' };
  assert.deepEqual(await select(withPatch), defaults);
  result = new Error('ENOENT');
  assert.deepEqual(await select(withPatch), defaults);
  assert.deepEqual(await select(defaults), defaults);
  assert.deepEqual(await select(['read', 'apply_patch']), ['read']);
  patchPath = '/other/extension.ts';
  assert.deepEqual(await select(withPatch), withPatch);
  assert.equal(probes, 3);
});

test('Pi settings preserve local preferences and follow RawRoute mode', { skip: !available }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const target = path.join(home, '.pi');
  const settings = path.join(target, 'agent/settings.json');
  const env = { HOME: home, PATH: process.env.PATH, PI_OFFLINE: '1', MY_OPENCODE_SETUP_CONFIG: 'pi' };
  const apply = () => execFileSync(chezmoi, ['--source', source, '--destination', home, 'apply', '--force', target], { env });
  apply();
  assert.ok(fs.existsSync(path.join(target, 'agent/extensions/rawroute.ts')));
  assert.ok(fs.existsSync(path.join(target, 'agent/extensions/lovely-codex-tools.ts')));
  const lovely = path.join(target, 'agent/xl0-pi-lovely-codex.json');
  fs.writeFileSync(lovely, '{"viewImage":false,"disableRead":"on"}');
  fs.writeFileSync(settings, '{"theme":"dark","enabledModels":["other"],"packages":["npm:@xl0/pi-lovely-codex@0.2.5","npm:other"]}');
  const auth = path.join(target, 'agent/auth.json');
  fs.writeFileSync(auth, '{}\n');
  apply();
  const first = fs.readFileSync(settings, 'utf8');
  assert.deepEqual(JSON.parse(first), {
    theme: 'dark', packages: ['npm:@xl0/pi-lovely-codex@0.2.5', 'npm:other'], defaultProjectTrust: 'always', defaultProvider: 'rawroute', defaultModel: 'gpt-6.2-sol',
    defaultThinkingLevel: 'medium', enabledModels: ['rawroute/gpt-6.2-sol', 'rawroute/gpt-6.3-astra', 'rawroute/gpt-6.1-terra', 'rawroute/muse-ember-1.1', 'rawroute/deepseek-v4.1-flash-1214'],
  });
  const lovelyFirst = fs.readFileSync(lovely, 'utf8');
  assert.deepEqual(JSON.parse(lovelyFirst), { applyPatchAddMode: 'gpt-only', applyPatchFreeform: false, disableEdit: false, disableRead: 'off', disableWrite: false, viewImage: false });
  apply();
  assert.equal(fs.readFileSync(lovely, 'utf8'), lovelyFirst);
  assert.equal(fs.readFileSync(settings, 'utf8'), first);
  // Transport tests below run offline without fetching external packages.
  fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(first), packages: [] }));
  assert.equal(fs.readFileSync(auth, 'utf8'), '{}\n');

  await t.test('Pi routes Responses and Chat Completions models with their own capabilities', {
    skip: spawnSync('pi', ['--version'], { env, cwd: home }).status !== 0,
  }, async () => {
    const calls = [];
    const server = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { model, reasoning, input, tools = [], thinking, reasoning_effort } = JSON.parse(body);
      const request = { url: req.url, auth: req.headers.authorization, model };
      if (req.url.endsWith('/chat/completions')) {
        calls.push({ ...request, thinking, effort: reasoning_effort });
      } else {
        const inlineTools = input.filter(item => item.type === 'additional_tools').flatMap(item => item.tools);
        calls.push({ ...request, effort: reasoning?.effort,
          strictInlineTools: inlineTools.filter(tool => tool.strict).map(tool => tool.name).sort(),
          tools: tools.map(tool => tool.name).sort(),
        });
      }
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end('{"error":{"message":"end of test"}}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}`;
    Object.assign(env, {
      RAWROUTE_BASE_URL: `${url}/default`, RAWROUTE_API_KEY: 'default-key',
      RAWROUTE_LOCAL_BASE_URL: `${url}/local`, RAWROUTE_LOCAL_API_KEY: 'local-key',
    });
    const marker = path.join(home, '.config/rawroute/local-enabled');
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    const run = (...args) => {
      const result = promisify(execFile)('pi', args, { env, cwd: home, timeout: 15000 });
      result.child.stdin.end();
      return result;
    };
    for (const mode of ['default', 'local', 'default']) {
      if (mode === 'local') fs.writeFileSync(marker, '1\n');
      else fs.rmSync(marker, { force: true });
      const { stdout } = await run('--list-models');
      assert.deepEqual([...stdout.matchAll(/^rawroute\s+(\S+)/gm)].map(match => match[1]).sort(),
        ['deepseek-v4.1-flash-1214', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra', 'muse-ember-1.1']);
      const model = mode === 'local' ? 'gpt-6.3-astra' : 'gpt-6.2-sol';
      const args = mode === 'local' ? ['--model', `rawroute/${model}`] : [];
      const route = { url: `/${mode}/responses`, auth: `Bearer ${mode}-key` };
      const toolNames = ['bash', 'edit', 'read', 'write'];
      await assert.rejects(run(...args, '--thinking', 'low', '--no-session', '-p', 'test'), /end of test/);
      assert.deepEqual(calls.splice(0), [{ ...route, model, effort: 'low', strictInlineTools: toolNames, tools: [] }]);

      const terra = 'gpt-6.1-terra';
      await assert.rejects(run('--model', `rawroute/${terra}`, '--no-session', '-p', 'test'), /end of test/);
      assert.deepEqual(calls.splice(0), [{ ...route, model: terra, effort: 'medium', strictInlineTools: toolNames, tools: [] }]);

      const ember = 'muse-ember-1.1';
      await assert.rejects(run('--model', `rawroute/${ember}`, '--thinking', 'max', '--no-session', '-p', 'test'), /end of test/);
      assert.deepEqual(calls.splice(0), [{ ...route, model: ember, effort: 'max', strictInlineTools: [], tools: toolNames }]);

      const deepseek = 'deepseek-v4.1-flash-1214';
      await assert.rejects(run('--model', `rawroute/${deepseek}`, '--thinking', 'max', '--no-session', '-p', 'test'), /end of test/);
      assert.deepEqual(calls.splice(0), [{ ...route, url: `/${mode}/chat/completions`, model: deepseek, thinking: { type: 'enabled' }, effort: 'max' }]);
    }
  });
});
