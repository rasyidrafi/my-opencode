#!/bin/sh
# Restart desktop audio and give ALSA time to close before reopening it.
set -eu

start_audio() {
  systemctl --user start pipewire.socket pipewire-pulse.socket pipewire.service pipewire-pulse.service wireplumber.service
}

trap start_audio EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
systemctl --user stop wireplumber.service pipewire-pulse.socket pipewire.socket pipewire-pulse.service pipewire.service
sleep 2
start_audio
trap - EXIT INT TERM

if [ -x "$HOME/.local/bin/inbook-audio-trace" ]; then
  "$HOME/.local/bin/inbook-audio-trace" mark 'audio restarted with restart-audio.sh' || :
fi
echo 'Desktop audio restarted.'
