#!/bin/sh
# Load managed shell settings and current secrets for each gateway start.
[ ! -r "$HOME/.config/shell/env.sh" ] || . "$HOME/.config/shell/env.sh"
[ ! -r "$HOME/.config/secrets/load.sh" ] || . "$HOME/.config/secrets/load.sh"
exec "$@"
