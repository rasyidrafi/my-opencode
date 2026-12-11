#!/bin/sh
set -eu

# Run on a Debian 13 builder. xfce4-power-manager is built from the fork
# submodule (Meson source with the debian/ packaging in the fork; install
# its Build-Depends, including debhelper with Meson support, and check out
# the wlr-protocols submodule). Both forks contain their Debian packaging.
patches=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(CDPATH='' cd -- "$patches/../../.." && pwd)
output=$(realpath -m "${1:?Provide an output directory for the binary packages}")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

# Keep in sync with debian/changelog in the xfce4-power-manager fork.
xfce_version=4.21.1-1+opencode7
daemon_version=0.30+git20261204-1+opencode1
fork="$repo/external/xfce4-power-manager"

if [ ! -f "$fork/protocols/wlr-protocols/unstable/wlr-output-power-management-unstable-v1.xml" ]; then
  git -C "$fork" submodule update --init protocols/wlr-protocols
fi

mkdir "$work/xfce4-power-manager-src"
cp -a "$fork/." "$work/xfce4-power-manager-src/"
rm -f "$work/xfce4-power-manager-src/.git" \
      "$work/xfce4-power-manager-src/protocols/wlr-protocols/.git"
(
  cd "$work/xfce4-power-manager-src"
  dpkg-buildpackage -b -us -uc
)

mkdir "$work/power-profiles-daemon-src"
cp -a "$repo/external/power-profiles-daemon/." "$work/power-profiles-daemon-src/"
rm -f "$work/power-profiles-daemon-src/.git"
(
  cd "$work/power-profiles-daemon-src"
  dpkg-buildpackage -b -us -uc
)

mkdir -p "$output"
arch=$(dpkg --print-architecture)
install -m 644 "$work/xfce4-power-manager_${xfce_version}_${arch}.deb" "$output/xfce4-power-manager.deb"
install -m 644 "$work/xfce4-power-manager-plugins_${xfce_version}_${arch}.deb" "$output/xfce4-power-manager-plugins.deb"
install -m 644 "$work/xfce4-power-manager-data_${xfce_version}_all.deb" "$output/xfce4-power-manager-data.deb"
install -m 644 "$work/power-profiles-daemon_${daemon_version}_${arch}.deb" "$output/power-profiles-daemon.deb"
