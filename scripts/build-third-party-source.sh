#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
download_root="${CLAIMSPAN_FFMPEG_DOWNLOAD_ROOT:-/tmp/claimspan-third-party}"
version="$(node -p "require('$repo_root/package.json').version")"
bundle_name="claimspan-third-party-source-$version"
output="$repo_root/release/$bundle_name.tar.xz"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

controlled="$stage/$bundle_name/claimspan-controlled-ffmpeg"
chromium_ffmpeg="$stage/$bundle_name/electron-chromium-ffmpeg"
font_sources="$stage/$bundle_name/fonts"
mkdir -p "$controlled/sources" "$chromium_ffmpeg/chromium-ffmpeg-source" "$chromium_ffmpeg/electron-build" "$chromium_ffmpeg/chromium" "$font_sources/d-din" "$font_sources/jetbrains-mono" "$repo_root/release" "$download_root"
CLAIMSPAN_FFMPEG_DOWNLOAD_ROOT="$download_root" bash "$repo_root/third_party/ffmpeg/build-linux-x64.sh" --download-only
while read -r checksum name; do
  [[ -n "${name:-}" ]] || continue
  if [[ ! -f "$download_root/$name" ]]; then
    printf 'Missing %s. Run npm run build:third-party first.\n' "$download_root/$name" >&2
    exit 1
  fi
  printf '%s  %s\n' "$checksum" "$download_root/$name" | sha256sum --check --status
  cp "$download_root/$name" "$controlled/sources/$name"
done < "$repo_root/third_party/ffmpeg/checksums/SHA256SUMS"

cp -R "$repo_root/third_party/ffmpeg/checksums" "$repo_root/third_party/ffmpeg/patches" "$controlled/"
cp "$repo_root/third_party/ffmpeg/README.md" "$repo_root/third_party/ffmpeg/VERSION" \
  "$repo_root/third_party/ffmpeg/WINDOWS_SOURCE_INFO.json" \
  "$repo_root/third_party/ffmpeg/build-linux-x64-container.sh" \
  "$repo_root/third_party/ffmpeg/build-linux-x64.sh" \
  "$repo_root/third_party/ffmpeg/build-windows-x64.sh" "$controlled/"
mkdir -p "$controlled/binaries-provenance/linux-x64" "$controlled/binaries-provenance/win32-x64"
cp "$repo_root/third_party/ffmpeg/linux-x64/BUILD_INFO.txt" \
  "$repo_root/third_party/ffmpeg/linux-x64/SHA256SUMS" \
  "$controlled/binaries-provenance/linux-x64/"
cp "$repo_root/third_party/ffmpeg/win32-x64/BUILD_INFO.txt" \
  "$repo_root/third_party/ffmpeg/win32-x64/SHA256SUMS" \
  "$controlled/binaries-provenance/win32-x64/"
chromium_archive="$download_root/chromium-ffmpeg-9db86ce5b5b454dfc96c435f9f0723012980c37f.normalized.tar"
electron_archive="$download_root/electron-45.1.0-45d20ec03000aac41e73b2abdb707936b4f98ed0.tar.gz"
chromium_deps="$download_root/chromium-156.0.8078.49-29eb03535d5f2f4f899b95f22a92413ffde5284e-DEPS"

fetch() {
  local target="$1" url="$2" checksum="$3"
  if [[ ! -f "$target" ]]; then
    curl --fail --location --retry 3 "$url" --output "$target.partial"
    mv "$target.partial" "$target"
  fi
  printf '%s  %s\n' "$checksum" "$target" | sha256sum --check --status
}

prepare_chromium_source() {
  local url="https://chromium.googlesource.com/chromium/third_party/ffmpeg/+archive/9db86ce5b5b454dfc96c435f9f0723012980c37f.tar.gz"
  local expected="0459748b595266792ea260fcd6f57cf7e50054b8d95acdc6167be477e5685207"
  if [[ ! -f "$chromium_archive" ]]; then
    local transport="$download_root/chromium-ffmpeg-upstream.tar.gz.partial"
    local extracted
    extracted="$(mktemp -d)"
    curl --fail --location --retry 3 "$url" --output "$transport"
    tar -xzf "$transport" -C "$extracted"
    tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner -C "$extracted" -cf "$chromium_archive.partial" .
    mv "$chromium_archive.partial" "$chromium_archive"
    rm -rf "$extracted"
    rm -f "$transport"
  fi
  printf '%s  %s\n' "$expected" "$chromium_archive" | sha256sum --check --status
}

prepare_chromium_source
fetch "$electron_archive" "https://github.com/electron/electron/archive/45d20ec03000aac41e73b2abdb707936b4f98ed0.tar.gz" "023fec7887359eeff6981ba34485b7849e0bb258f2e4f7e97474023cd6f8e54d"
if [[ ! -f "$chromium_deps" ]]; then
  curl --fail --location --retry 3 "https://chromium.googlesource.com/chromium/src/+/29eb03535d5f2f4f899b95f22a92413ffde5284e/DEPS?format=TEXT" | base64 --decode > "$chromium_deps.partial"
  mv "$chromium_deps.partial" "$chromium_deps"
fi
printf '%s  %s\n' "3535b3175635f9984c82a3f0c2a8e70f0ed2cfdb2a352f40446c9fddf2490703" "$chromium_deps" | sha256sum --check --status

tar -xf "$chromium_archive" -C "$chromium_ffmpeg/chromium-ffmpeg-source"
electron_extract="$stage/electron-source"
mkdir -p "$electron_extract"
tar -xzf "$electron_archive" -C "$electron_extract"
electron_root="$electron_extract/electron-45d20ec03000aac41e73b2abdb707936b4f98ed0"
mkdir -p "$chromium_ffmpeg/electron-build/build/args" "$chromium_ffmpeg/electron-build/patches/ffmpeg" "$chromium_ffmpeg/electron-build/script"
cp "$electron_root/DEPS" "$chromium_ffmpeg/electron-build/"
cp "$electron_root/build/args/all.gn" "$electron_root/build/args/ffmpeg.gn" "$electron_root/build/args/release.gn" "$chromium_ffmpeg/electron-build/build/args/"
cp "$electron_root/patches/ffmpeg/.patches" "$electron_root/patches/ffmpeg/link_with_loader_path.patch" "$chromium_ffmpeg/electron-build/patches/ffmpeg/"
cp "$electron_root/script/verify-ffmpeg.py" "$chromium_ffmpeg/electron-build/script/"
cp "$chromium_deps" "$chromium_ffmpeg/chromium/DEPS"
cp "$chromium_ffmpeg/chromium-ffmpeg-source/COPYING.LGPLv2.1" "$chromium_ffmpeg/LICENSE"
cp "$repo_root/third_party/electron-chromium-ffmpeg/README.md" "$repo_root/third_party/electron-chromium-ffmpeg/SOURCE_INFO.json" "$repo_root/third_party/electron-chromium-ffmpeg/SHA256SUMS" "$chromium_ffmpeg/"
cp "$repo_root/third_party/fonts/d-din/OFL-1.1.txt" "$repo_root/third_party/fonts/d-din/FONTLOG.txt" "$repo_root/third_party/fonts/d-din/SOURCE_INFO.json" "$repo_root/src/assets/fonts/D-DIN.woff2" "$repo_root/src/assets/fonts/D-DIN-Bold.woff2" "$font_sources/d-din/"
cp "$repo_root/node_modules/@fontsource-variable/jetbrains-mono/LICENSE" "$repo_root/node_modules/@fontsource-variable/jetbrains-mono/metadata.json" "$repo_root/node_modules/@fontsource-variable/jetbrains-mono/package.json" "$font_sources/jetbrains-mono/"

tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner -C "$stage" -cJf "$output" "$bundle_name"
sha256sum "$output"
