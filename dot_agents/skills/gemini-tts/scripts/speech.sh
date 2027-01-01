#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

fail() { printf '%s\n' "$1" >&2; exit 1; }

key=${GEMINI_TTS_API_KEY:-}
[[ $key =~ [^[:space:]] ]] || fail 'GEMINI_TTS_API_KEY is not set. Run mise run secrets:setup and refresh the agent environment.'
[[ $key != *$'\r'* && $key != *$'\n'* ]] || fail 'GEMINI_TTS_API_KEY contains a line break.'
[[ $# == 1 || $# == 2 ]] || fail 'Usage: bash speech.sh OUTPUT.wav [MODEL] < request.json'
output=$1
model=${2-gemini-3.8-flash-lite-tts}
[[ $output == *.wav ]] || fail 'Choose a .wav output path.'
[[ $model =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]] || fail 'Provide a Gemini model ID, not a URL.'
[[ ! -e $output && ! -L $output ]] || fail 'Output already exists; choose a new path.'

work=$(mktemp -d -- "$(dirname -- "$output")/.gemini-tts.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT

# Keep text verbatim and accept the documented contents and speechConfig fields.
jq -ces '
  if length != 1 then error("Expected one request JSON object") else .[0] end
  | if (.contents | type) != "array" or (.contents | length) == 0
      or any(.contents[]; (.parts | type) != "array" or (.parts | length) == 0
        or any(.parts[]; (.text | type) != "string" or (.text | test("\\S") | not)))
    then error("Provide text in contents[].parts[]") else . end
  | (.generationConfig.speechConfig // {}) as $speech
  | if ($speech.voiceConfig != null and $speech.multiSpeakerVoiceConfig != null)
    then error("Use either voiceConfig or multiSpeakerVoiceConfig, not both") else . end
  | {contents, generationConfig: {responseModalities: ["AUDIO"], speechConfig: (
      $speech | if .voiceConfig == null and .multiSpeakerVoiceConfig == null
        then .voiceConfig = {voice: "Hali"} else . end
    )}}
' > "$work/request.json"

curl -q --fail --silent --show-error --max-time 180 \
  -H @<(printf 'x-goog-api-key: %s\n' "$key") \
  -H 'Content-Type: application/json' \
  --data-binary "@$work/request.json" --output "$work/response.json" \
  "https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent" \
  || fail 'Gemini speech request failed. Check the HTTP error, model/voice availability and usage before retrying.'

# The unary endpoint returns one complete WAV part for a successful generation.
jq -er '
  .candidates[0]
  | select(.finishReason == "STOP")
  | [.content.parts[]?.inlineData | select(.mimeType == "audio/wav") | .data]
  | select(length == 1) | .[0] | select(type == "string" and length > 0)
' "$work/response.json" | base64 --decode > "$work/speech.wav" \
  || fail 'Gemini did not return complete WAV audio. Check whether the request was blocked or reached an output limit.'
header=$(od -An -tx1 -N12 -- "$work/speech.wav")
[[ $header == ' 52 49 46 46 '* && $header == *' 57 41 56 45' ]] \
  || fail 'Gemini did not return a RIFF/WAVE file.'
ln -T -- "$work/speech.wav" "$output"
printf 'Saved %s (model: %s)\n' "$output" "$model"
