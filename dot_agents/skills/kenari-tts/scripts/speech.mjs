import { lstatSync, readFileSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import { parseArgs } from 'node:util';

const defaultModel = 'gemini-3-8-flash-lite-tts';
const formats = {
  mp3: 'audio/mpeg', wav: 'audio/wav', pcm: 'audio/pcm',
  opus: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac',
};

function speechInput(source, dialogue) {
  if (!source.trim()) throw new Error('Provide the speech text on stdin.');
  if (!dialogue) return source;
  let lines;
  try { lines = JSON.parse(source); }
  catch { throw new Error('Dialogue must be a JSON array of speech lines.'); }
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 10 || lines.some(line =>
    !line || typeof line.text !== 'string' || !line.text.trim() ||
    (line.voice !== undefined && (typeof line.voice !== 'string' || !line.voice.trim())))) {
    throw new Error('Dialogue requires 1–10 lines, each with text and an optional voice.');
  }
  return lines.map(({ text, voice }) => ({ text, voice }));
}

export async function generateSpeech(args, {
  env = process.env,
  readInput = () => readFileSync(0, 'utf8'),
  request = fetch,
} = {}) {
  const key = env.KENARI_TTS_API_KEY?.trim();
  if (!key) throw new Error('KENARI_TTS_API_KEY is not set. Run mise run secrets:setup and refresh the agent environment.');

  const { values: options } = parseArgs({ args, options: {
    language: { type: 'string' }, output: { type: 'string' },
    model: { type: 'string', default: defaultModel }, voice: { type: 'string' },
    speed: { type: 'string' }, dialogue: { type: 'boolean' },
  } });
  const { language, output, model, voice, dialogue } = options;
  if (!language || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(language)) {
    throw new Error('Specify the spoken language with --language, for example id or en.');
  }
  if (!model.trim() || (voice !== undefined && !voice.trim())) throw new Error('Model and voice cannot be blank.');
  const ext = extname(output ?? '').slice(1).toLowerCase();
  const format = ext === 'ogg' ? 'opus' : ext;
  if (!Object.hasOwn(formats, format)) throw new Error('Specify --output with a supported audio extension.');
  if (model === defaultModel && format !== 'wav') throw new Error(`${defaultModel} requires WAV output.`);
  if (dialogue && (!model.startsWith('eleven-') || format !== 'mp3')) {
    throw new Error('Dialogue requires an ElevenLabs model and MP3 output.');
  }
  const speed = options.speed === undefined ? undefined : Number(options.speed);
  if (speed !== undefined && (!Number.isFinite(speed) || speed <= 0)) throw new Error('Speed must be a positive number.');
  if (lstatSync(output, { throwIfNoEntry: false })) throw new Error('Output already exists; choose a new path.');
  if (!statSync(dirname(output), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('The output directory does not exist.');
  }
  const input = speechInput(readInput(), dialogue);

  let response;
  try {
    response = await request('https://kenari.id/v1/audio/speech', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input, language, voice, response_format: format, speed }),
      redirect: 'error',
      signal: AbortSignal.timeout(180_000),
    });
  } catch {
    throw new Error('Could not complete the Kenari request. Check connectivity and usage before retrying.');
  }
  if (!response.ok) {
    throw new Error(`Kenari rejected the speech request (HTTP ${response.status}). See https://kenari.id/docs/audio-speech#error.`);
  }
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (type !== formats[format]) throw new Error('Kenari did not return audio in the requested format.');
  const audio = await response.bytes();
  if (!audio.length) throw new Error('Kenari returned an empty audio file.');
  await writeFile(output, audio, { flag: 'wx', mode: 0o600 });
  const failed = response.headers.get('x-kenari-failed-lines');
  return { output, language, model, failedLines: failed !== null ? failed.split(',').map(Number) : [] };
}

if (import.meta.main) {
  try {
    const result = await generateSpeech(process.argv.slice(2));
    console.log(JSON.stringify(result));
    if (result.failedLines.length) console.error('Partial audio: Kenari did not synthesize every dialogue line.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
