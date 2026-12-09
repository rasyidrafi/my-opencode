#!/bin/sh
# Load the managed shell and secret environment on every gateway start.
config_home=${XDG_CONFIG_HOME:-"$HOME/.config"}
if [ -r "$config_home/shell/env.sh" ]; then
    . "$config_home/shell/env.sh" || exit 1
fi
if [ -r "$config_home/secrets/load.sh" ]; then
    . "$config_home/secrets/load.sh" || exit 1
fi
PATH="$HOME/.local/bin:${XDG_DATA_HOME:-$HOME/.local/share}/mise/shims:$PATH"
export PATH
exec "$1" gateway run
