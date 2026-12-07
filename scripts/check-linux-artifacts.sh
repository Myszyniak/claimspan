#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
output="$(realpath "$1")"
version="$(node -p "require('$root/package.json').version")"
revision="${CLAIMSPAN_LINUX_PACKAGE_REVISION:-1}"
native="claimspan-$version-$revision"
portable="claimspan-$version-linux-x64-portable"
packages=("$native-amd64.deb" "$native.x86_64.rpm" "$native-x86_64.pkg.tar.zst" "$portable.tar.gz")
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

for package in "${packages[@]}"; do
  extracted="$stage/$package"
  mkdir "$extracted"
  case "$package" in
    *.deb) dpkg-deb -x "$output/$package" "$extracted" ;;
    *.rpm) rpm2cpio "$output/$package" | (cd "$extracted" && cpio -id --quiet --no-absolute-filenames) ;;
    *.pkg.tar.zst) tar --zstd -xf "$output/$package" -C "$extracted" ;;
    *.tar.gz) tar -xzf "$output/$package" -C "$extracted" ;;
  esac

  app="$extracted/opt/claimspan"
  if [[ "$package" == *.tar.gz ]]; then
    app="$extracted/$portable/app"
    [[ "$(stat -c '%a' "$extracted/$portable/claimspan")" == 755 ]]
    [[ -z "$(find "$extracted" -type f -perm /6000 -print -quit)" ]]
    [[ ! -e "$app/chrome-sandbox" ]]
  fi
  media="$app/resources/third_party/ffmpeg/linux-x64"
  runtime="$app/resources/third_party/runtime/linux-x64"
  cmp "$media/SHA256SUMS" "$root/third_party/ffmpeg/linux-x64/SHA256SUMS"
  (cd "$media" && sha256sum --check SHA256SUMS)
  (cd "$runtime" && sha256sum --check SHA256SUMS)
  test -s "$media/BUILD_INFO.txt"
  test -s "$runtime/BUILD_INFO.txt"
  test -s "$app/resources/THIRD_PARTY_NOTICES.md"
  test -s "$app/resources/LICENSE"
  (cd "$extracted" && node "$root/scripts/check-linux-abi.mjs" .) > "$output/$package.abi.json"
done

(cd "$output" && sha256sum "${packages[@]}" > SHA256SUMS)
