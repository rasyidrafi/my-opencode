---
name: kenari-tts
description: Use when the user asks to generate spoken audio from text, such as narration, a voice-over, or a voiced dialogue. Uses Kenari text to speech, not transcription, music, or sound effects.
---

# Kenari text to speech

Generate a speech file with [Kenari Audio Speech](https://kenari.id/docs/audio-speech). Resolve `scripts/speech.mjs` relative to this skill directory and run it with Node.js.

## Before generating

1. Check whether `KENARI_TTS_API_KEY` is set without printing it: `[[ ${KENARI_TTS_API_KEY:-} =~ [^[:space:]] ]]` (Bash). If it is missing or blank, tell the user that `KENARI_TTS_API_KEY` is not set. Tell them to sync the matching Bitwarden login item with `mise run secrets:setup` and refresh the agent's environment. Stop; do not substitute another key or provider.
2. Require an explicitly specified or previously confirmed **spoken language**. If none was given, ask “What language should the speech be in?” and wait for the answer before drafting or generating audio. Do not infer it from the language of the conversation or source text, and do not use auto-detection. Pass the chosen language code with `--language` (for example, `id` for Indonesian or `en` for English). If supplied text is in a different language, clarify whether to translate it or read it as written; do not translate silently.
3. Use `gemini-3-8-flash-lite-tts` unless the user specifies another Kenari speech model. Do not silently change models to satisfy a voice, format, or dialogue request. The default model returns WAV; when no format is requested, use WAV with that model, or the selected model's default format. Leave the voice unset unless the user requests one.

## Generate the audio

Pass the exact script as UTF-8 on stdin. The output extension selects the format. Use a new output path; the helper does not overwrite files.

```sh
node /absolute/path/to/kenari-tts/scripts/speech.mjs --language id --output ./speech.wav < ./script.txt
```

- Optional flags: `--model MODEL`, `--voice VOICE`, `--speed NUMBER` (only on supported models). For another model or a requested voice, format, or speed, check the public model catalog first:
  ```sh
  curl -fsS https://kenari.id/v1/models |
    jq '.data[] | select(.endpoints | index("audio_speech")) | {id, voices, formats, speech_speed, max_input_chars}'
  ```
- For multiple voices in one request, ask the user to choose a compatible ElevenLabs model if none was specified. With that model, pass `--dialogue`, use `.mp3`, and supply a JSON array of 1–10 `{"text":"...","voice":"..."}` lines on stdin. `voice` is optional per line. Each line is billed separately, and `x-kenari-failed-lines` lists any missing lines by number. Report partial output as partial; do not regenerate successful lines automatically.
- Check the model's `max_input_chars` before sending long scripts. Split at natural boundaries only as needed and tell the user if they will receive multiple files. Kenari bills by text length; avoid blind retries after a timeout. Bracketed cues such as `[whispers]` are model-dependent. Do not prepend plain-text style directions: they may be spoken aloud.
- Report the saved file path, spoken language, and model. If the request fails, report the failure; do not claim that audio was generated.
