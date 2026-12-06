#!/bin/sh
set -eu

. /etc/os-release
if [ "$ID:${VERSION_ID:-}:$(dpkg --print-architecture)" != debian:13:amd64 ]; then
  exit 0
fi

xfce_version=4.20.0-1+opencode6
daemon_version=0.30-1.1+opencode1
changed=no
check_version() {
  package=$1
  expected=$2
  installed=$(dpkg-query -W -f='${Version}' "$package" 2>/dev/null || :)
  if [ -n "$installed" ] && dpkg --compare-versions "$installed" gt "$expected"; then
    echo "Keeping newer $package $installed. Custom power packages were not installed."
    exit 0
  fi
  if [ "$installed" != "$expected" ] ||
     [ "$(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null || :)" != installed ]; then
    changed=yes
  fi
}

check_version xfce4-power-manager "$xfce_version"
check_version xfce4-power-manager-data "$xfce_version"
check_version xfce4-power-manager-plugins "$xfce_version"
check_version power-profiles-daemon "$daemon_version"
[ "$changed" = yes ] || exit 0

tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
chmod 755 "$tmp"

fetch() {
  repo=$1
  tag=$2
  package=$3
  hash=$4
  curl -fLsS --retry 3 \
    "https://github.com/rasyidrafi/$repo/releases/download/$tag/$package.deb" -o "$tmp/$package.deb"
  printf '%s  %s\n' "$hash" "$tmp/$package.deb" | sha256sum -c -
}

fetch xfce4-power-manager desktop-debian13-opencode6 xfce4-power-manager 538e36929d5c64604885ec7f9bf31ce95eb4e72095379f56e2c5f7a65fad664d
fetch xfce4-power-manager desktop-debian13-opencode6 xfce4-power-manager-data 8e036e3729199561850f036a0c09b625a02304bbe971a66eca3ef37a19c51866
fetch xfce4-power-manager desktop-debian13-opencode6 xfce4-power-manager-plugins e66abc9a68e40df302cb1a3f2e152e9afbed3e3ed68fe637d2280bde82734d54
fetch power-profiles-daemon desktop-debian13-opencode1 power-profiles-daemon 782418267d49e32fb99715cf476b3163e67cb2d6dc19d638495e35ab7679273f

sudo apt-get install -y --no-remove "$tmp"/*.deb
