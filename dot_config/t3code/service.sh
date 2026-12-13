#!/bin/sh
# Load the same managed environment as an initialized shell on every start.
[ ! -r "$HOME/.config/shell/env.sh" ] || . "$HOME/.config/shell/env.sh"
[ ! -r "$HOME/.config/secrets/load.sh" ] || . "$HOME/.config/secrets/load.sh"
PATH="$HOME/.local/bin:${XDG_DATA_HOME:-$HOME/.local/share}/mise/shims:$PATH"
export PATH T3CODE_CHANNEL=stable
. "${0%/*}/connect-env.sh" || exit 1

# Legacy service overrides supplied only the launcher path.
launcher=$1
shift
if [ "$#" -eq 0 ]; then
    set -- __service-launcher
fi
exec "$launcher" "$@"
