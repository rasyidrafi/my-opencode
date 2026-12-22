import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const source = fileURLToPath(new URL('..', import.meta.url));
const chezmoi = process.env.CHEZMOI_TEST_BINARY || 'chezmoi';
const available = spawnSync(chezmoi, ['--version']).status === 0;

test('Pi settings preserve local preferences and follow RawRoute mode', { skip: !available }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const target = path.join(home, '.pi');
  const settings = path.join(target, 'agent/settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, '{"theme":"dark","enabledModels":["other"]}');
  const auth = path.join(target, 'agent/auth.json');
  fs.writeFileSync(auth, '{}\n');
  const env = { HOME: home, PATH: process.env.PATH, PI_OFFLINE: '1' };
  const apply = () => execFileSync(chezmoi, ['--source', source, '--destination', home, 'apply', '--force', target], { env });
  apply();
  const first = fs.readFileSync(settings, 'utf8');
  assert.deepEqual(JSON.parse(first), {
    theme: 'dark', defaultProvider: 'rawroute', defaultModel: 'gpt-6.2-sol',
    defaultThinkingLevel: 'medium', enabledModels: ['rawroute/gpt-6.2-sol', 'rawroute/gpt-6.3-astra'],
  });
  apply();
  assert.equal(fs.readFileSync(settings, 'utf8'), first);
  assert.equal(fs.readFileSync(auth, 'utf8'), '{}\n');

  await t.test('Pi sends Sol and Astra with strict tools to the selected Responses endpoint', {
    skip: spawnSync('pi', ['--version'], { env, cwd: home }).status !== 0,
  }, async () => {
    const calls = [];
    const server = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { model, reasoning, input } = JSON.parse(body);
      const tools = input.filter(item => item.type === 'additional_tools').flatMap(item => item.tools);
      const effort = input.findLast(item => item.type === 'configuration_update')?.reasoning?.effort ?? reasoning?.effort;
      const strict = tools.filter(tool => tool.strict).map(tool => tool.name).sort();
      calls.push([req.url, req.headers.authorization, model, effort, strict]);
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
        ['gpt-6.2-sol', 'gpt-6.3-astra']);
      const model = mode === 'local' ? 'gpt-6.3-astra' : 'gpt-6.2-sol';
      const args = mode === 'local' ? ['--model', `rawroute/${model}`] : [];
      await assert.rejects(run(...args, '--no-session', '-p', 'test'), /end of test/);
      assert.deepEqual(calls.splice(0), [[`/${mode}/responses`, `Bearer ${mode}-key`, model, 'medium',
        ['bash', 'edit', 'read', 'write']]]);
    }
  });
});
