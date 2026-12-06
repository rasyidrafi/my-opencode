#!/bin/sh
set -eu

# Run on a Debian 13 builder with deb-src and both packages' build dependencies.
patches=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
output=$(realpath -m "${1:?Provide an output directory for the binary packages}")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

build_package() (
  package=$1
  version=$2
  revision=$3
  mkdir "$work/$package"
  cd "$work/$package"
  apt-get source "$package=$version"
  cd "$package-${version%-*}"
  patch --batch --fuzz=0 -p1 < "$patches/$package.patch"
  DEBFULLNAME='my-opencode' DEBEMAIL='my-opencode@localhost' \
    dch --newversion "$version+opencode$revision" --distribution trixie 'Apply desktop power customizations.'
  dpkg-buildpackage -b -us -uc
)

build_package xfce4-power-manager 4.20.0-1 6
build_package power-profiles-daemon 0.30-1.1 1

mkdir -p "$output"
arch=$(dpkg --print-architecture)
for package in xfce4-power-manager xfce4-power-manager-plugins power-profiles-daemon; do
  case "$package" in
    power-profiles-daemon) source=$package version=0.30-1.1 revision=1 ;;
    *) source=xfce4-power-manager version=4.20.0-1 revision=6 ;;
  esac
  install -m 644 "$work/$source/${package}_${version}+opencode${revision}_${arch}.deb" "$output/$package.deb"
done
install -m 644 "$work/xfce4-power-manager/xfce4-power-manager-data_4.20.0-1+opencode6_all.deb" "$output/xfce4-power-manager-data.deb"
