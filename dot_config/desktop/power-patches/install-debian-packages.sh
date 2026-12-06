#!/bin/sh
set -eu

. /etc/os-release
if [ "$ID:${VERSION_ID:-}:$(dpkg --print-architecture)" != debian:13:amd64 ]; then
  exit 0
fi

xfce_version=4.20.0-1+opencode3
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

fetch xfce4-power-manager desktop-debian13-opencode3 xfce4-power-manager bacbd71f753f03fff679df4ccf240d0568dc3dcf68b8e29e389064836b064135
fetch xfce4-power-manager desktop-debian13-opencode3 xfce4-power-manager-data baa21f0b70faa4e299f116b34a21a8c805ea4a6281a242f742c615d0253791bb
fetch xfce4-power-manager desktop-debian13-opencode3 xfce4-power-manager-plugins f3ba89ae3079fb14db39f837f169b8ae7d1e96ecec924d0670f1069268130d61
fetch power-profiles-daemon desktop-debian13-opencode1 power-profiles-daemon 782418267d49e32fb99715cf476b3163e67cb2d6dc19d638495e35ab7679273f

sudo apt-get install -y --no-remove "$tmp"/*.deb
