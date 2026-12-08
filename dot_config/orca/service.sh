#!/bin/sh
# Load the same managed environment as an initialized shell on every start.
if [ -r "$HOME/.config/shell/env.sh" ]; then
    . "$HOME/.config/shell/env.sh"
elif [ -r "$HOME/.config/secrets/load.sh" ]; then
    . "$HOME/.config/secrets/load.sh"
fi
PATH="$HOME/.local/bin:${XDG_DATA_HOME:-$HOME/.local/share}/mise/shims:$PATH"
export PATH
exec "$@"
