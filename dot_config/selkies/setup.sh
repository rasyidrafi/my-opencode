#!/bin/sh
set -eu
dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
case "${TERMUX_VERSION:-}:${PREFIX:-}:$(uname -o 2>/dev/null)" in
  ?*:*:*|*:/data/data/com.termux/*:*|*:*:Android)
    exec sh "$dir/termux.sh" ;;
esac

. /etc/os-release
case "$ID:$VERSION_ID" in
  debian:12|debian:13) distro=debian$VERSION_CODENAME ;;
  ubuntu:24.04|ubuntu:26.04) distro=ubuntu$VERSION_ID ;;
  *) echo 'Requires Debian 12/13 or Ubuntu 24.04/26.04.' >&2; exit 1 ;;
esac
arch=$(dpkg --print-architecture)
case "$arch" in amd64|arm64) ;; *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; esac
guest=false
case "${1:-}" in
  '') systemctl --user show-environment >/dev/null ;;
  packages)
    [ "${container:-}" = proot-distro ] && [ "$(id -u)" -eq 0 ] || exit 1
    install -d -m 1777 /tmp/.X11-unix
    guest=true ;;
  *) exit 1 ;;
esac
if [ "$guest" = false ]; then
  if [ ! -f "$HOME/.local/state/crd-mint/preset-v1-complete" ] && systemctl --user is-active --quiet selkies-desktop.service; then
    echo 'Save your work, stop the existing desktop with systemctl --user stop selkies-desktop.service, then rerun setup to initialize the XFCE preset.' >&2
    exit 1
  fi
  sh "$dir/../desktop/setup.sh"
fi

  release=$(curl -fLsS --retry 3 https://api.github.com/repos/selkies-project/selkies/releases/latest)
  info=$(printf '%s' "$release" | python3 -c '
import json, re, sys
r = json.load(sys.stdin)
version, distro, arch = r["tag_name"], sys.argv[1], sys.argv[2]
if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)+", version): raise SystemExit("Invalid Selkies release version")
names = [f"selkies-{version}-{distro}-{arch}.deb", f"selkies-{version}-{arch}.deb"]
for name in names:
    for asset in r["assets"]:
        digest = asset.get("digest") or ""
        if asset["name"] == name and re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            print(version, name, digest[7:]); sys.exit(0)
raise SystemExit("No verified Selkies package for this platform")
' "$distro" "$arch")
  set -- $info
  version=$1 pkg=$2 checksum=$3
  installed=$(dpkg-query -W -f='${db:Status-Status}:${Version}' selkies 2>/dev/null || :)
if [ "$installed" != "installed:$version" ]; then
  if [ "$guest" = true ]; then
    tmp=/var/cache/selkies-desktop
    mkdir -p "$tmp"
  else
    tmp=$(mktemp -d)
    trap 'rm -f "$tmp/$pkg"; rmdir "$tmp"' EXIT
  fi
  verify_package() {
    printf '%s  %s\n' "$checksum" "$pkg" | (cd "$tmp" && sha256sum --check --strict -)
  }
  if ! verify_package >/dev/null 2>&1; then
    rm -f "$tmp/$pkg"
    curl -fLsS --retry 3 "https://github.com/selkies-project/selkies/releases/download/$version/$pkg" -o "$tmp/$pkg"
    verify_package
  fi
  if [ "$guest" = true ]; then
    apt-get update
    apt-get install -y --no-install-recommends "$tmp/$pkg"
  else
    sudo apt-get install -y --no-install-recommends "$tmp/$pkg"
  fi
fi

[ "$guest" = false ] || exit 0

units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
mkdir -p "$units"
if ! cmp -s "$dir/selkies-desktop.service" "$units/selkies-desktop.service"; then
  install -m 644 "$dir/selkies-desktop.service" "$units/selkies-desktop.service"
  systemctl --user daemon-reload
  systemctl --user try-restart selkies-desktop.service
fi
systemctl --user enable --now selkies-desktop.service
echo 'Selkies: http://127.0.0.1:8443 (localhost only, no login)'
