# Gemini 3.8 TTS REST payloads

The helper posts JSON to `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`, with `GEMINI_TTS_API_KEY` as `x-goog-api-key`. It sends `contents` and `generationConfig.speechConfig`, sets `responseModalities` to `["AUDIO"]`, and expects unary WAV. Put the model in the helper's second positional argument, not the JSON. No SDK or Python is needed.

## Single voice with a style direction

Build the payload with `jq`; never interpolate scripts or user text into raw JSON or shell code. Set only the fields that the request needs.

```bash
jq -Rs --arg voice 'Hali' --arg style 'quiet, reassuring, and measured' '
  {contents: [{role: "user", parts: [{text: ., speech_metadata: {style: $style}}]}],
   generationConfig: {speechConfig: {voiceConfig: {voice: $voice}}}}
' < ./transcript.txt | bash /absolute/path/to/gemini-tts/scripts/speech.sh ./speech.wav
```

`voiceConfig.voice` accepts a prebuilt name or a supported voice ID for single-speaker synthesis. Check the [Voice Library](https://ai.google.dev/gemini-api/docs/generate-content/speech-generation#voice-library) when the user asks for a regional voice, particular vocal identity, or a custom voice. To control identity or accent, select a suitable voice instead of overloading `style`. Omit `style` when no expressive direction is needed.

## Two speakers

Use one part per turn. Every part must name a configured `speaker` in its metadata; speaker labels do not belong in the spoken `text`. `multiSpeakerVoiceConfig` replaces the single-speaker `voiceConfig`. Google documents up to two prebuilt voices per request; for more speakers or custom voices, generate turns separately. The names and voices below are examples, not defaults for dialogue.

```json
{
  "contents": [{
    "role": "user",
    "parts": [
      {"text": "Are we ready to go?", "speech_metadata": {"speaker": "Rina", "style": "curious"}},
      {"text": "Almost. <short pause> Okay, let's go.", "speech_metadata": {"speaker": "Sam", "style": "calm"}}
    ]
  }],
  "generationConfig": {"speechConfig": {"multiSpeakerVoiceConfig": {"speakerVoiceConfigs": [
    {"speaker": "Rina", "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": "Kore"}}},
    {"speaker": "Sam", "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": "Puck"}}}
  ]}}}
}
```

With a requested change in pace or emotion, give the relevant turn its own concise `style`. Use punctuation and ellipses for natural rhythm; reserve inline tags for intentional, point-in-time pauses or human vocalizations. Never copy long director notes into transcript text. When assembling separate WAVs, join decoded audio frames with an audio tool; do not concatenate WAV file bytes.

## Audio format and limits

- Unary `generateContent` returns a complete WAV by default. Streaming `streamGenerateContent` instead defaults to headerless PCM (24 kHz mono, 16-bit little-endian). Do not add a second WAV header to unary output, or save raw streamed PCM as a WAV without wrapping it.
- For a raw-audio integration, the [official audio-format guide](https://ai.google.dev/gemini-api/docs/generate-content/speech-generation#audio-output-formats) documents `generationConfig.responseFormat.audio` (`AUDIO_L16`, `AUDIO_MULAW`, `AUDIO_ALAW`, and `sampleRate`). The bundled helper is for WAV files only; transcode a complete WAV if the user requests a normal deliverable such as MP3.
- Consult the [Flash-Lite model page](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-lite-tts) for supported languages and limits; do not assume every voice is available for every model or key. See Google's [prompting guide](https://ai.google.dev/gemini-api/docs/generate-content/speech-generation#prompting-guide) for more expression examples.
