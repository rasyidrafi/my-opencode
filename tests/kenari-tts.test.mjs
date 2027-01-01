import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { generateSpeech } from '../dot_agents/skills/kenari-tts/scripts/speech.mjs';

function outputPath(t, name = 'speech.wav') {
  const dir = mkdtempSync(join(tmpdir(), 'kenari-tts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, name);
}

const env = { KENARI_TTS_API_KEY: 'test-key' };
const audio = new Uint8Array([1, 2, 3]);
const noRequest = () => assert.fail('must not contact Kenari');

test('missing key and unconfirmed language stop before reading text or contacting Kenari', async () => {
  const deps = { readInput: () => assert.fail('must not read text'), request: noRequest };
  await assert.rejects(generateSpeech(['--language', 'id'], { ...deps, env: {} }), /KENARI_TTS_API_KEY is not set/);
  await assert.rejects(generateSpeech([], { ...deps, env }), /Specify the spoken language/);
});

test('sends exact text and explicit language with the default Gemini model', async t => {
  const output = outputPath(t);
  const input = 'Halo, "teman".\nSelamat pagi!';
  const result = await generateSpeech(['--language', 'id', '--output', output], {
    env, readInput: () => input,
    request: async (url, options) => {
      assert.equal(url, 'https://kenari.id/v1/audio/speech');
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer test-key');
      assert.deepEqual(JSON.parse(options.body), {
        model: 'gemini-3-8-flash-lite-tts', input, language: 'id', response_format: 'wav',
      });
      return new Response(audio, { headers: { 'Content-Type': 'audio/wav' } });
    },
  });
  assert.deepEqual(result, { output, language: 'id', model: 'gemini-3-8-flash-lite-tts', failedLines: [] });
  assert.deepEqual(readFileSync(output), Buffer.from(audio));
  assert.equal(statSync(output).mode & 0o777, 0o600);
});

test('uses an explicit dialogue model and reports partial audio', async t => {
  const output = outputPath(t, 'speech.mp3');
  const input = [{ text: 'Good morning!', voice: 'Sarah' }, { text: 'Hi there.' }];
  const result = await generateSpeech(['--language', 'en', '--output', output, '--model', 'eleven-v4', '--dialogue'], {
    env, readInput: () => JSON.stringify(input),
    request: async (_url, options) => {
      assert.deepEqual(JSON.parse(options.body), { model: 'eleven-v4', input, language: 'en', response_format: 'mp3' });
      return new Response(audio, { headers: { 'content-type': 'audio/mpeg', 'x-kenari-failed-lines': '2' } });
    },
  });
  assert.deepEqual(result.failedLines, [2]);
  assert.deepEqual(readFileSync(output), Buffer.from(audio));
});

test('does not substitute a model for an incompatible format or overwrite an existing file', async t => {
  const output = outputPath(t);
  const deps = { env, request: noRequest };
  await assert.rejects(generateSpeech(['--language', 'en', '--output', `${output}.mp3`], deps), /requires WAV/);
  writeFileSync(output, 'keep');
  await assert.rejects(generateSpeech(['--language', 'en', '--output', output], deps), /already exists/);
  assert.equal(readFileSync(output, 'utf8'), 'keep');
});

test('does not write an API error or unexpected response as audio', async t => {
  const output = outputPath(t);
  const args = ['--language', 'en', '--output', output];
  const deps = { env, readInput: () => 'Hello.' };
  await assert.rejects(generateSpeech(args, {
    ...deps, request: async () => new Response('error details', { status: 402 }),
  }), /HTTP 402/);
  await assert.rejects(generateSpeech(args, {
    ...deps, request: async () => Response.json({ not: 'audio' }),
  }), /did not return audio/);
  assert.equal(existsSync(output), false);
});
