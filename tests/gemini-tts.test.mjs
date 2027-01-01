import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../dot_agents/skills/gemini-tts/scripts/speech.sh', import.meta.url));
const wav = Buffer.from('524946462600000057415645666d74201000000001000100c05d000080bb00000200100064617461020000000000', 'hex');
const available = ['bash', 'jq'].every(cmd => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0);

function fixture(t) {
  const work = mkdtempSync(join(tmpdir(), 'gemini-tts-test-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const output = join(work, 'speech.wav');
  const logged = join(work, 'request.json');
  const endpoint = join(work, 'endpoint');
  writeFileSync(join(work, 'curl'), `#!/bin/bash
set -eu
while (( $# )); do
  case "$1" in
    -H) if [[ $2 == @* ]]; then [[ $(<"\${2#@}") == 'x-goog-api-key: test-tts-key' ]]; fi; shift 2;;
    --data-binary) cp -- "\${2#@}" "$REQUEST_LOG"; shift 2;;
    --output) printf '%s' "$FAKE_RESPONSE" > "$2"; shift 2;;
    --max-time) shift 2;;
    https:*) printf '%s' "$1" > "$ENDPOINT_LOG"; shift;;
    *) shift;;
  esac
 done
`.replace("$REQUEST_LOG", logged).replace("$ENDPOINT_LOG", endpoint), { mode: 0o700 });
  const run = (payload, { model, key = 'test-tts-key', finish = 'STOP', audio = wav } = {}) =>
    spawnSync('bash', [script, output, ...(model ? [model] : [])], {
      input: JSON.stringify(payload), encoding: 'utf8', env: {
        ...process.env, PATH: `${work}:${process.env.PATH}`,
        GEMINI_TTS_API_KEY: key, GEMINI_API_KEY: 'must-not-use-this',
        REQUEST_LOG: logged, ENDPOINT_LOG: endpoint,
        FAKE_RESPONSE: JSON.stringify({ candidates: [{ finishReason: finish, content: {
          parts: [{ inlineData: { mimeType: 'audio/wav', data: audio.toString('base64') } }],
        } }] }),
      },
    });
  return { run, output, logged, endpoint };
}

const text = 'Selamat pagi, "teman".\n<short pause> Ayo.';
const contents = [{ role: 'user', parts: [{ text }] }];

test('calls the Gemini beta REST API with verbatim text and the default model and voice', { skip: !available }, t => {
  const { run, output, logged, endpoint } = fixture(t);
  const result = run({ contents });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(endpoint, 'utf8'), 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent');
  assert.deepEqual(JSON.parse(readFileSync(logged, 'utf8')), {
    contents, generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: 'Hali' } } },
  });
  assert.deepEqual(readFileSync(output), wav);
  const overwrite = run({ contents });
  assert.notEqual(overwrite.status, 0);
  assert.match(overwrite.stderr, /Output already exists/);
});

test('preserves explicit model, voice and per-part expression metadata', { skip: !available }, t => {
  const { run, logged, endpoint } = fixture(t);
  const utterances = [{ role: 'user', parts: [{ text, speech_metadata: { style: 'calm and measured' } }] }];
  const speechConfig = { voiceConfig: { voice: 'Kore' } };
  const result = run({ contents: utterances, generationConfig: { speechConfig } }, { model: 'gemini-3.8-flash-tts' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(endpoint, 'utf8'), /\/gemini-3\.8-flash-tts:generateContent$/);
  assert.deepEqual(JSON.parse(readFileSync(logged, 'utf8')), {
    contents: utterances, generationConfig: { responseModalities: ['AUDIO'], speechConfig },
  });
});

test('does not inject the single-speaker default into a two-speaker payload', { skip: !available }, t => {
  const { run, logged } = fixture(t);
  const turns = [{ role: 'user', parts: [
    { text: 'Hello.', speech_metadata: { speaker: 'A' } },
    { text: 'Good morning.', speech_metadata: { speaker: 'B', style: 'bright' } },
  ] }];
  const speechConfig = { multiSpeakerVoiceConfig: { speakerVoiceConfigs: [
    { speaker: 'A', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
    { speaker: 'B', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } },
  ] } };
  const result = run({ contents: turns, generationConfig: { speechConfig } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(logged, 'utf8')), {
    contents: turns, generationConfig: { responseModalities: ['AUDIO'], speechConfig },
  });
});

test('requires the dedicated key and rejects blank text without making a request', { skip: !available }, t => {
  const { run, logged, output } = fixture(t);
  const missing = run({ contents }, { key: '' });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /GEMINI_TTS_API_KEY is not set/);
  const blank = run({ contents: [{ parts: [{ text: '  ' }] }] });
  assert.notEqual(blank.status, 0);
  assert.match(blank.stderr, /Provide text/);
  assert.ok(!existsSync(logged));
  assert.ok(!existsSync(output));
});

test('refuses incomplete responses or data without a WAV header', { skip: !available }, t => {
  const { run, output } = fixture(t);
  const incomplete = run({ contents }, { finish: 'MAX_TOKENS' });
  assert.notEqual(incomplete.status, 0);
  assert.match(incomplete.stderr, /did not return complete WAV audio/);
  const notWav = run({ contents }, { audio: Buffer.from('not a WAV') });
  assert.notEqual(notWav.status, 0);
  assert.match(notWav.stderr, /did not return a RIFF\/WAVE file/);
  assert.ok(!existsSync(output));
});
