#!/bin/bash
# Managed by my-opencode waydroid:setup
set -u
real=/usr/bin/waydroid
# Only graphical launch operations need a compositor. Keep management commands native.
args=("$@")
while [[ ${#args[@]} -gt 0 ]]; do
    case "${args[0]}" in
        -v|--verbose|-q|--quiet|--details-to-stdout|--log=*) args=("${args[@]:1}") ;;
        -l|--log) [[ ${#args[@]} -gt 1 ]] || exec "$real" "$@"; args=("${args[@]:2}") ;;
        *) break ;;
    esac
done
case "${args[0]-}:${args[1]-}" in
  :|first-launch:*|show-full-ui:*|session:start|app:launch|app:intent|app:install|init:--client) ;;
  *) exec "$real" "$@" ;;
esac
if [[ -z ${DISPLAY-} || -n ${WAYLAND_DISPLAY-} || ${XDG_SESSION_TYPE-} == wayland || -z ${XDG_RUNTIME_DIR-} ]]; then
    exec "$real" "$@"
fi
socket=waydroid-weston
export WAYLAND_DISPLAY="$socket"
exec 9>"$XDG_RUNTIME_DIR/waydroid-weston-launcher.lock"
flock -x 9 || exit 1
if [[ ! -S "$XDG_RUNTIME_DIR/$socket" ]]; then
    (
        backend=x11-backend.so
        if [[ $(/usr/bin/weston --help) == *'Backend module, one of'* ]]; then
            backend=x11
        fi
        /usr/bin/weston --backend="$backend" --socket="$socket" --idle-time=0 --width=1024 --height=768 --log="$XDG_RUNTIME_DIR/waydroid-weston.log" &
        compositor=$!
        wait "$compositor"
        /usr/bin/waydroid session stop >/dev/null 2>&1 || true
    ) </dev/null >/dev/null 2>&1 9>&- &
    for ((i=0; i<100; i++)); do
        [[ -S "$XDG_RUNTIME_DIR/$socket" ]] && break
        sleep 0.1
    done
fi
if [[ ! -S "$XDG_RUNTIME_DIR/$socket" ]]; then
    echo "Could not start Weston. See $XDG_RUNTIME_DIR/waydroid-weston.log" >&2
    command -v xmessage >/dev/null && xmessage "Could not start Weston. See $XDG_RUNTIME_DIR/waydroid-weston.log" &
    exit 1
fi
flock -u 9
exec 9>&-
# APK installation does not start a session on its own.
if [[ ${args[0]-} == app && ${args[1]-} == install ]]; then
    "$real" session start </dev/null >"$XDG_RUNTIME_DIR/waydroid-session.log" 2>&1 &
    for ((i=0; i<120; i++)); do
        [[ $("$real" prop get sys.boot_completed 2>/dev/null) == 1 ]] && break
        sleep 1
    done
fi
exec "$real" "$@"
