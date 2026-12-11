#!/bin/sh
set -eu

. /etc/os-release
if [ "$ID:${VERSION_ID:-}:$(dpkg --print-architecture)" != debian:13:amd64 ]; then
  exit 0
fi

xfce_version=4.21.1-1+opencode7
daemon_version=0.30+git20261204-1+opencode1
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

fetch xfce4-power-manager desktop-debian13-main-8badbe4c xfce4-power-manager b554290d5c4f7734f15075d37f26c4052ce38e5bf0d4611f35f2e8dada6d4ed8
fetch xfce4-power-manager desktop-debian13-main-8badbe4c xfce4-power-manager-data bf216783293e54e88f7948280a1926e2913383fa31b3250efb46ef74e9f0aff2
fetch xfce4-power-manager desktop-debian13-main-8badbe4c xfce4-power-manager-plugins 8674977df7386ae110f970644a0018a05d50cbcc7a3226e616e4e033374a9f22
fetch power-profiles-daemon desktop-debian13-main-b1cdc39 power-profiles-daemon a67bea814a40d4f610cde1535efc1953109b67354c0b3843184d989f9e77d151

sudo apt-get install -y --no-remove "$tmp"/*.deb
