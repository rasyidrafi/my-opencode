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
fetch xfce4-docklike-plugin 0.5.1+fork.c848b9a taskbar-debian13-c848b9a cfa35d5bf414769c33e8db2a0da1ce86d089426a5102e428b4392c1ad2d14e62
fetch xfce4-whiskermenu-plugin '2.10.0~dev+fork.efc332f' taskbar-debian13-efc332f 012702a6f437172de960b396d6de7e965e5a976944e47cfed6fc269b4b624925
fetch xfce4-screenshooter '1.11.1-1+remember1' desktop-debian13-25e7951b 2bcf4667f03c391ea51bf949c6939528ea9455d7c0856ced0c6cf916d7e25ff5
set -- "$tmp"/*.deb
[ -f "$1" ] || exit 0
chmod 755 "$tmp"
sudo apt-get install -y --no-remove "$@"
