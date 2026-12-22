#!/usr/bin/env bash
# Builds Cua's driver library (libcua_driver_sdk.{so,dylib} / cua_driver_sdk.dll) from source for this machine's
# system and architecture: the exact commit the npm package the app depends on was built from, the same Rust and the
# same cargo command, with the patches in patches/ applied in order. The result goes to <out>/<npm triple>/.
#
#   native/cua-driver/build.sh [out]           (default out: native/cua-driver/.build/out)
#
# EXTRA_PATCH_SCRIPT=<perl script> also runs that script on the source after the patches (the driver bench uses it to
# add timing). On Linux, run it inside debian:11 (see build-linux.sh): the library then needs glibc 2.31 at most,
# like the npm one.
set -euo pipefail

# @trycua/cua-driver 0.35.4: its npm provenance names the release assets of tag cua-driver-rs-v0.35.4, this commit
CUA_VERSION=0.35.4
CUA_COMMIT=d74a9cab3fb2e80ab7f0cef47025ec828586ea75
RUST_VERSION=1.97.1

here=$(cd "$(dirname "$0")" && pwd)
out=$(mkdir -p "${1:-$here/.build/out}" && cd "${1:-$here/.build/out}" && pwd)
src=$here/.build/cua

machine=$(uname -m)
# Git for Windows' shell runs as x64 on Windows on Arm too: there the arch is the one Node (and so the app) runs as
case "$(uname -s)" in MINGW* | MSYS*) [ "$(node -p process.arch 2>/dev/null)" = arm64 ] && machine=aarch64 ;; esac
case "$(uname -s)-$machine" in
  Linux-x86_64) triple=linux-x64-gnu; target=x86_64-unknown-linux-gnu; lib=libcua_driver_sdk.so ;;
  Linux-aarch64) triple=linux-arm64-gnu; target=aarch64-unknown-linux-gnu; lib=libcua_driver_sdk.so ;;
  Darwin-arm64) triple=darwin-arm64; target=aarch64-apple-darwin; lib=libcua_driver_sdk.dylib ;;
  Darwin-x86_64) triple=darwin-x64; target=x86_64-apple-darwin; lib=libcua_driver_sdk.dylib ;;
  MINGW*-x86_64 | MSYS*-x86_64) triple=win32-x64-msvc; target=x86_64-pc-windows-msvc; lib=cua_driver_sdk.dll ;;
  MINGW*-aarch64 | MSYS*-aarch64 | MINGW*-arm64 | MSYS*-arm64) triple=win32-arm64-msvc; target=aarch64-pc-windows-msvc; lib=cua_driver_sdk.dll ;;
  *) echo "cua-driver: no build for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac

# the source at that commit, only what the driver's cargo workspace reads
if [ "$(git -C "$src" rev-parse HEAD 2>/dev/null || true)" != "$CUA_COMMIT" ]; then
  rm -rf "$src"
  git init -q "$src"
  git -C "$src" remote add origin https://github.com/trycua/cua.git
  git -C "$src" fetch -q --depth 1 --filter=blob:none origin "$CUA_COMMIT"
fi
# (no leading slash: Git for Windows' shell would turn one into a Windows path)
git -C "$src" sparse-checkout set --no-cone 'libs/cua-driver/' 'libs/cua/' 'libs/images/sandbox-images.json'
git -C "$src" -c advice.detachedHead=false checkout -q --force "$CUA_COMMIT"
git -C "$src" clean -q -fdx -e target
shopt -s nullglob
for p in "$here"/patches/*.patch; do
  git -C "$src" apply --whitespace=nowarn "$p"
  echo "applied $(basename "$p")"
done
if [ -n "${EXTRA_PATCH_SCRIPT:-}" ]; then perl "$EXTRA_PATCH_SCRIPT" "$src/libs/cua-driver/rust"; fi
# cargo lists a package's files through git, which cannot read the ignore files of a partial clone for files it does
# not track: track the files the patches add
git -C "$src" add -A libs/cua-driver

command -v rustup >/dev/null || { curl -sSf https://sh.rustup.rs | sh -s -- -y -q --profile minimal --default-toolchain none; export PATH=$HOME/.cargo/bin:$PATH; }
rustup toolchain install "$RUST_VERSION" --profile minimal --target "$target" >/dev/null
# the packages Cua's release workflow builds together for this system: cargo unifies dependency features across them,
# so building the same set gives the library the same code
case "$triple" in
  linux-*) packages=(-p cua-driver -p cursor-theme-cli -p cua-driver-sdk --features cua-driver/portal-input) ;;
  win32-*) packages=(-p cua-driver -p cursor-theme-cli -p cua-driver-uia -p cua-driver-sdk) ;;
  darwin-*) packages=(-p cua-driver -p cursor-theme-cli -p cua-driver-sdk) ;;
esac
(cd "$src/libs/cua-driver/rust" && CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$here/.build/target} cargo "+$RUST_VERSION" build --locked --release "${packages[@]}" --target "$target")
mkdir -p "$out/$triple"
cp "${CARGO_TARGET_DIR:-$here/.build/target}/$target/release/$lib" "$out/$triple/$lib"
echo "cua-driver $CUA_VERSION ($CUA_COMMIT) for $triple: $out/$triple/$lib"
