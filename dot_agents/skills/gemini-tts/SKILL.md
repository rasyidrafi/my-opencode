---
name: gemini-tts
description: Use when asked to turn text into spoken audio with Google Gemini, including narration, voice-overs, read-alouds, and acted dialogue. Not for transcription, music, or sound effects.
---

# Gemini text to speech

Use the [official Gemini Developer API](https://ai.google.dev/gemini-api/docs/generate-content/speech-generation) directly, with Bash, `curl`, and `jq`. Prefer **`gemini-3.8-flash-lite-tts`** and voice **`Hali`** when the user does not specify them. Honor explicit choices; do not silently switch models or voices.

## Before generating

- Check `[[ ${GEMINI_TTS_API_KEY:-} =~ [^[:space:]] ]]` in Bash without displaying the key. If missing, report `GEMINI_TTS_API_KEY` is not set, stop, and tell the user to sync the matching Bitwarden login with `mise run secrets:setup` and refresh the agent environment. Do not use other keys or providers.
- If the spoken language has not been specified or confirmed, ask which language to use and wait. Do not translate supplied text without permission. Gemini 3.8 detects the language from the transcript; send text in the confirmed language rather than relying on an API language setting to translate it.
- Read user-supplied scripts verbatim. Do not prepend transcript headings, speaker labels, stage directions, or a language instruction. If writing a new script, favor natural phrasing and punctuation for the intended audience.

## Generate a WAV

Resolve `scripts/speech.sh` relative to this skill directory. Give it a new `.wav` path and, optionally, a Gemini model ID. It reads one request object on stdin, calls `v1beta` `generateContent`, and saves the resulting WAV without overwriting an existing file.

```bash
jq -Rs '{contents: [{role: "user", parts: [{text: .}]}]}' < ./transcript.txt |
  bash /absolute/path/to/gemini-tts/scripts/speech.sh ./speech.wav
```

- Leave style unset for a natural read. For requested emotion, pace, intensity, or delivery, put a short direction in `speech_metadata.style` on the relevant part, e.g. `"warm and conversational, slightly slower"`. Use `<short pause>`, `<breath>`, or `<laugh>` only for brief events at their exact positions; keep these tags in English, even in other languages. Do not add effects or alter the transcript without reason.
- Read [REST payloads and expression](references/payloads.md) for explicit voice/style, two-speaker dialogue, and output options. For a long script or new voice/style, a short representative excerpt can help when the user asks to audition it. Split long reads at natural boundaries if needed and keep the same voice and concise style across parts.
- Report the output path, model, voice, and spoken language. If Gemini rejects or truncates the request, report the failure; don't retry blindly or present partial audio as complete.
