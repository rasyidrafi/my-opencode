#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -f "$tmp"/*.deb; rmdir "$tmp"' EXIT
fetch() {
  pkg=$1 version=$2 tag=$3 sha=$4
  if [ "$(dpkg-query -W -f='${db:Status-Status}:${Version}' "$pkg" 2>/dev/null || :)" = "installed:$version" ]; then return; fi
  file="$tmp/$pkg.deb"
  curl -fLsS --retry 3 "https://github.com/rasyidrafi/$pkg/releases/download/$tag/$pkg.deb" -o "$file"
  printf '%s  %s\n' "$sha" "$file" | sha256sum -c -
}
fetch xfce4-docklike-plugin 0.5.1+git20261205.fcb0bce+fork1 taskbar-debian13-fcb0bce 75c76ebb48c2b613a16f0a0c86ede0593d2231b31c9a0a36c56243cf59f72525
fetch xfce4-whiskermenu-plugin '2.10.0~dev+fork.efc332f' taskbar-debian13-efc332f 012702a6f437172de960b396d6de7e965e5a976944e47cfed6fc269b4b624925
fetch xfce4-screenshooter '1.11.4~dev+git20261211.13b3e4a+remember1' desktop-debian13-13b3e4a4 1da958d64471d0cbc89b442c9f364f48c1bac1f50ed59385493cf08ae2067caf
set -- "$tmp"/*.deb
[ -f "$1" ] || exit 0
chmod 755 "$tmp"
sudo apt-get install -y --no-remove "$@"
