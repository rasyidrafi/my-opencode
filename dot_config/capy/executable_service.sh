#!/bin/bash
# Managed by chezmoi from dot_config/capy/executable_service.sh.
# systemd user units start with the manager's environment, not the one
# `mise run shell:setup` and `mise run secrets:setup` install, so the dock runs
# through this wrapper to inherit the managed PATH and secrets.
[ ! -r "$HOME/.config/shell/env.sh" ] || . "$HOME/.config/shell/env.sh"
exec "$HOME/.capy/bin/capy" dock "$@"
