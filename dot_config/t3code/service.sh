#!/bin/sh
# Load the same managed environment as an initialized shell on every start.
[ ! -r "$HOME/.config/shell/env.sh" ] || . "$HOME/.config/shell/env.sh"
[ ! -r "$HOME/.config/secrets/load.sh" ] || . "$HOME/.config/secrets/load.sh"
PATH="$HOME/.local/bin:${XDG_DATA_HOME:-$HOME/.local/share}/mise/shims:$PATH"
export PATH T3CODE_CHANNEL=stable
# Use the official release's built-in Connect and update configuration.
unset T3CODE_HOSTED_APP_URL T3CODE_RELAY_URL T3CODE_RELEASE_BASE_URL \
    T3CODE_CLERK_PUBLISHABLE_KEY T3CODE_CLERK_JWT_TEMPLATE T3CODE_CLERK_CLI_OAUTH_CLIENT_ID

# Legacy service overrides supplied only the launcher path.
launcher=$1
shift
if [ "$#" -eq 0 ]; then
    set -- __service-launcher
fi
exec "$launcher" "$@"
