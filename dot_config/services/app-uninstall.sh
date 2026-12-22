#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

app=${1-}
case $app in
  openchamber) packages=('@openchamber/web'); tools=(npm-openchamber-web); units=(openchamber.service openchamber-proxy.service) ;;
  opencode) packages=('@opencode/cli' opencode-ai); tools=(npm-opencode-cli npm-opencode-ai opencode); units=(opencode.service opencode-session-vault.service) ;;
  *) echo 'Usage: app-uninstall.sh openchamber|opencode' >&2; exit 2 ;;
esac
[[ ${HOME-} == /* && $HOME != / && -d $HOME ]] || exit 2
config=${XDG_CONFIG_HOME:-$HOME/.config}
data=${XDG_DATA_HOME:-$HOME/.local/share}
state=${XDG_STATE_HOME:-$HOME/.local/state}
cache=${XDG_CACHE_HOME:-$HOME/.cache}
mise_data=${MISE_DATA_DIR:-$data/mise}
mise_state=${MISE_STATE_DIR:-$state/mise}
mise_cache=${MISE_CACHE_DIR:-$cache/mise}
for root in "$config" "$data" "$state" "$cache" "$mise_data" "$mise_state" "$mise_cache"; do
  [[ $root == /* && $root != / ]] || { echo 'Invalid XDG or Mise directory' >&2; exit 2; }
done

online=false
if systemctl --user show-environment >/dev/null 2>&1; then
  online=true
  if [[ $app == openchamber ]]; then
    transient=$(systemctl --user list-units --all --plain --no-legend 'openchamber-*.service' 'my-opencode-openchamber-setup-*.service')
    while read -r unit rest; do
      [[ $unit && $unit != openchamber-proxy.service ]] || continue
      if [[ $(systemctl --user show "$unit" --property=Transient --value) == yes ]]; then
        systemctl --user stop "$unit"
        systemctl --user reset-failed "$unit" 2>/dev/null || :
      fi
    done <<< "$transient"
  fi
fi
for unit in "${units[@]}"; do
  unit_files=("$config/systemd/user/$unit" "$HOME/.config/systemd/user/$unit")
  loaded=false
  if $online && [[ $(systemctl --user show "$unit" --property=LoadState --value) != not-found ]]; then
    systemctl --user stop "$unit"
    loaded=true
  fi
  if [[ -e ${unit_files[0]} || -L ${unit_files[0]} || -e ${unit_files[1]} || -L ${unit_files[1]} ]]; then
    systemctl --user --no-reload disable "$unit"
    rm -f -- "${unit_files[@]}"
  elif $loaded; then
    systemctl --user --no-reload disable "$unit"
  fi
  rm -rf -- "${unit_files[0]}.d" "${unit_files[1]}.d"
done
if $online; then systemctl --user daemon-reload; fi

is_app_process() {
  local pid=$1 exe
  local -a args
  [[ -O /proc/$pid && -r /proc/$pid/cmdline ]] || return 1
  exe=$(readlink "/proc/$pid/exe" 2>/dev/null) || return 1
  exe=${exe%' (deleted)'}
  if [[ $app == opencode ]]; then
    case ${exe##*/} in opencode|opencode.exe|opencode-pty|opencode-desktop) return 0 ;; esac
  else
    case ${exe##*/} in openchamber|openchamber.exe) return 0 ;; esac
  fi
  case ${exe##*/} in node|nodejs|bun) ;; *) return 1 ;; esac
  mapfile -d '' -t args 2>/dev/null < "/proc/$pid/cmdline" || return 1
  case "$app:${args[1]-}" in
    openchamber:*/node_modules/@openchamber/web/build/*|openchamber:*/openchamber/packages/web/build/*|opencode:*/node_modules/@opencode/cli/*|opencode:*/node_modules/opencode-ai/*) return 0 ;;
    *) return 1 ;;
  esac
}

pids=()
for proc_dir in /proc/[0-9]*; do
  pid=${proc_dir##*/}
  if is_app_process "$pid"; then
    kill -TERM "$pid" 2>/dev/null || ! is_app_process "$pid"
    pids+=("$pid")
  fi
done
for pid in "${pids[@]}"; do
  for ((attempt=0; attempt<50; attempt++)); do
    is_app_process "$pid" || break
    sleep 0.1
  done
  if is_app_process "$pid"; then
    echo "$app process $pid did not exit; not deleting its data." >&2
    exit 1
  fi
done

if command -v npm >/dev/null; then
  active_prefix=$(npm prefix -g)
  # Include old Mise Node versions, not just the currently selected Node.
  for prefix in "$active_prefix" "$mise_data"/installs/node/* "$HOME/.local"; do
    case $prefix in "$active_prefix") ;; *) [[ -d $prefix && ! -L $prefix ]] || continue ;; esac
    for package in "${packages[@]}"; do
      if [[ -e $prefix/lib/node_modules/$package || -L $prefix/lib/node_modules/$package ]]; then
        npm uninstall --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund -- "$package"
        if [[ $package == @*/* ]]; then
          rmdir -- "$prefix/lib/node_modules/${package%/*}" 2>/dev/null || :
        fi
      fi
    done
  done
  keys=$(npm cache ls)
  while IFS= read -r key; do
    case "$app:${key,,}" in
      openchamber:*'@openchamber/'*|openchamber:*'@openchamber%2f'*|openchamber:*'/openchamber-web.tgz'*|opencode:*'@opencode/'*|opencode:*'@opencode%2f'*|opencode:*'/opencode-ai'|opencode:*'/opencode-ai/'*|opencode:*'/opencode-linux-'*)
        npm cache clean --force "$key" ;;
    esac
  done <<< "$keys"
fi

for tool in "${tools[@]}"; do
  rm -rf -- "$mise_data/installs/$tool" "$mise_data/downloads/$tool" "$mise_state/incomplete-installs/$tool" "$mise_cache/$tool"
done
rm -rf -- "$config/$app" "$data/$app" "$state/$app" "$cache/$app" \
  "$HOME/.config/$app" "$HOME/.local/share/$app" "$HOME/.local/state/$app" "$HOME/.cache/$app" "$HOME/.$app"
rm -f -- "$HOME/.local/bin/$app" "$HOME/bin/$app" "$mise_data/shims/$app"
# Remove only app-owned artifacts from shared temporary and backup roots.
uid=$(id -u)
for temp in "${TMPDIR:-/tmp}" /tmp "${XDG_RUNTIME_DIR:-/run/user/$uid}"; do
  [[ $temp == /* && $temp != / ]] || continue
  if [[ $app == openchamber ]]; then
    temporary=("$temp"/openchamber-setup-?????? "$temp"/openchamber-babel-"$uid"-* "$temp/openchamber-verify-slots-$uid")
  else
    temporary=("$temp/opencode-pty-$uid")
  fi
  for artifact in "${temporary[@]}"; do
    if [[ -O $artifact ]]; then rm -rf -- "$artifact"; fi
  done
done
if [[ $app == openchamber ]]; then
  rm -rf -- "$config/openchamber-proxy" "$HOME/.config/openchamber-proxy" \
    "$cache/openchamber-agent" "$cache/openchamber-agent-tmp" \
    "$state"/my-opencode-backups/openchamber-*
else
  rm -rf -- "$state"/rawroute-backups/*/.config/opencode
  rm -f -- "$HOME/.config/my-opencode/opencode-providers.json" "$mise_data/shims/opencode2"
fi

if command -v "$app" >/dev/null; then
  echo "Another $app installation remains on PATH: $(command -v "$app")" >&2
  exit 1
fi
printf '%s\n' "$app packages, startup units and local application data removed."
