#!/usr/bin/env bash
set -euo pipefail

export LC_ALL=C
export TZ=UTC

recipe_root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$recipe_root/../.." && pwd)"
work_root="${CLAIMSPAN_FFMPEG_WORK_ROOT:-/tmp/claimspan-ffmpeg-build}"
download_root="${CLAIMSPAN_FFMPEG_DOWNLOAD_ROOT:-/tmp/claimspan-third-party}"
jobs="${CLAIMSPAN_BUILD_JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || printf '2')}"

[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || {
  printf '%s\n' 'This recipe supports Linux x86-64 only.' >&2
  exit 1
}

for tool in curl sha256sum; do
  command -v "$tool" >/dev/null || { printf 'Missing build tool: %s\n' "$tool" >&2; exit 1; }
done

mkdir -p "$download_root" "$work_root"

download() {
  local url="$1" name="$2" expected="$3"
  if [[ ! -f "$download_root/$name" ]]; then
    if [[ -f "$recipe_root/sources/$name" ]]; then
      cp "$recipe_root/sources/$name" "$download_root/$name"
    else
      curl --fail --location --retry 3 --proto '=https' --tlsv1.2 "$url" --output "$download_root/$name"
    fi
  fi
  printf '%s  %s\n' "$expected" "$download_root/$name" | sha256sum --check --status || {
    printf 'Checksum mismatch: %s\n' "$name" >&2
    exit 1
  }
}

download 'https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz' 'ffmpeg-9.0.2.tar.xz' '8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e'
download 'https://github.com/webmproject/libvpx/archive/refs/tags/v1.17.0.tar.gz' 'libvpx-1.17.0.tar.gz' '1020f184046187baa2985dbde38e0691f49c44088bca7a1842b0236c6081dc0a'
download 'https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz' 'opus-1.6.1.tar.gz' '6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1'
download 'https://zlib.net/fossils/zlib-1.3.2.tar.gz' 'zlib-1.3.2.tar.gz' 'bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16'
download 'https://www.nasm.us/pub/nasm/releasebuilds/3.02/nasm-3.02.tar.xz' 'nasm-3.02.tar.xz' '87336eba53b4acfe917424ab5d500d2b0054d9f5148d35c2273ccf2cfb712f0d'
download 'https://code.videolan.org/videolan/x264/-/archive/b35605ace3ddf7c1a5d67a2eb553f034aef41d55/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.bz2' 'x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.bz2' '6eeb82934e69fd51e043bd8c5b0d152839638d1ce7aa4eea65a3fedcf83ff224'

if [[ "${1:-}" == --download-only ]]; then exit 0; fi
for tool in cc make pkg-config tar xz; do
  command -v "$tool" >/dev/null || { printf 'Missing build tool: %s\n' "$tool" >&2; exit 1; }
done

rm -rf "$work_root/source" "$work_root/prefix" "$work_root/output" "$work_root/tools"
mkdir -p "$work_root/source/libvpx-1.17.0" "$work_root/prefix" "$work_root/output" "$work_root/tools"
tar -xf "$download_root/ffmpeg-9.0.2.tar.xz" -C "$work_root/source"
tar -xf "$download_root/libvpx-1.17.0.tar.gz" --strip-components=1 -C "$work_root/source/libvpx-1.17.0"
tar -xf "$download_root/opus-1.6.1.tar.gz" -C "$work_root/source"
tar -xf "$download_root/zlib-1.3.2.tar.gz" -C "$work_root/source"
tar -xf "$download_root/nasm-3.02.tar.xz" -C "$work_root/source"
tar -xf "$download_root/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.bz2" -C "$work_root/source"

pushd "$work_root/source/nasm-3.02" >/dev/null
./configure --prefix="$work_root/tools"
make -j"$jobs"
make install
popd >/dev/null
export PATH="$work_root/tools/bin:$PATH"

pushd "$work_root/source/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55" >/dev/null
./configure --prefix="$work_root/prefix" --enable-static --disable-cli --disable-opencl --enable-pic
make -j"$jobs"
make install
popd >/dev/null

pushd "$work_root/source/zlib-1.3.2" >/dev/null
./configure --prefix="$work_root/prefix" --static
make -j"$jobs"
make install
popd >/dev/null

pushd "$work_root/source/libvpx-1.17.0" >/dev/null
./configure \
  --prefix="$work_root/prefix" \
  --target=x86_64-linux-gcc \
  --disable-shared \
  --enable-static \
  --disable-examples \
  --disable-tools \
  --disable-docs \
  --disable-unit-tests \
  --enable-vp8 \
  --enable-vp9 \
  --as=nasm
make -j"$jobs"
make install
popd >/dev/null

pushd "$work_root/source/opus-1.6.1" >/dev/null
./configure --prefix="$work_root/prefix" --disable-shared --enable-static --disable-doc --disable-extra-programs
make -j"$jobs"
make install
popd >/dev/null

export PKG_CONFIG_PATH="$work_root/prefix/lib/pkgconfig"
pushd "$work_root/source/ffmpeg-9.0.2" >/dev/null
./configure \
  --prefix="$work_root/output" \
  --bindir="$work_root/output/bin" \
  --enable-static \
  --disable-shared \
  --disable-autodetect \
  --enable-libvpx \
  --enable-libopus \
  --enable-gpl \
  --enable-libx264 \
  --enable-zlib \
  --disable-debug \
  --disable-doc \
  --disable-ffplay \
  --enable-pic \
  --pkg-config-flags=--static \
  --extra-cflags="-I$work_root/prefix/include" \
  --extra-ldflags="-L$work_root/prefix/lib" \
  --extra-libs='-lpthread -lm'
make -j"$jobs" ffmpeg ffprobe
mkdir -p "$work_root/output/bin"
install -m0755 ffmpeg ffprobe "$work_root/output/bin/"
popd >/dev/null

buildconf="$($work_root/output/bin/ffmpeg -hide_banner -buildconf 2>&1)"
license="$($work_root/output/bin/ffmpeg -hide_banner -L 2>&1)"
encoders="$($work_root/output/bin/ffmpeg -hide_banner -encoders 2>&1)"
grep -q 'GNU General Public License' <<<"$license"
grep -q 'version 2' <<<"$license"
grep -q 'any later version' <<<"$license"
if grep -Eq -- '--enable-(nonfree|version3)' <<<"$buildconf"; then
  printf '%s\n' 'Forbidden FFmpeg configure switch detected.' >&2
  exit 1
fi
if ! grep -q 'libx264' <<<"$encoders" || grep -Eq 'libx265|libfdk_aac' <<<"$encoders"; then
  printf '%s\n' 'Required x264 is missing or a forbidden encoder was detected.' >&2
  exit 1
fi

install -Dm0755 "$work_root/output/bin/ffmpeg" "$repo_root/third_party/ffmpeg/linux-x64/ffmpeg"
install -Dm0755 "$work_root/output/bin/ffprobe" "$repo_root/third_party/ffmpeg/linux-x64/ffprobe"
(
  cd "$repo_root/third_party/ffmpeg/linux-x64"
  sha256sum ffmpeg ffprobe > SHA256SUMS
)

mkdir -p "$repo_root/third_party/licenses"
install -m0644 "$work_root/source/ffmpeg-9.0.2/COPYING.LGPLv2.1" "$repo_root/third_party/licenses/FFmpeg-COPYING.LGPLv2.1.txt"
install -m0644 "$work_root/source/ffmpeg-9.0.2/COPYING.GPLv2" "$repo_root/third_party/licenses/FFmpeg-COPYING.GPLv2.txt"
install -m0644 "$work_root/source/ffmpeg-9.0.2/LICENSE.md" "$repo_root/third_party/licenses/FFmpeg-LICENSE.md"
install -m0644 "$work_root/source/libvpx-1.17.0/LICENSE" "$repo_root/third_party/licenses/libvpx-LICENSE.txt"
install -m0644 "$work_root/source/libvpx-1.17.0/PATENTS" "$repo_root/third_party/licenses/libvpx-PATENTS.txt"
install -m0644 "$work_root/source/opus-1.6.1/COPYING" "$repo_root/third_party/licenses/libopus-COPYING.txt"
install -m0644 "$work_root/source/zlib-1.3.2/LICENSE" "$repo_root/third_party/licenses/zlib-LICENSE.txt"
install -m0644 "$work_root/source/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55/COPYING" "$repo_root/third_party/licenses/x264-COPYING.txt"

{
  printf '%s\n' 'claimspan controlled media toolchain'
  printf '%s\n' 'Target: Linux x86-64'
  printf '%s\n' 'FFmpeg: 9.0.2 (GPL 2 or later; GPL enabled for libx264)'
  printf '%s\n' 'x264: b35605ace3ddf7c1a5d67a2eb553f034aef41d55 (GPL 2 or later)'
  printf '%s\n' 'libvpx: 1.17.0'
  printf '%s\n' 'libopus: 1.6.1'
  printf '%s\n' 'zlib: 1.3.2'
  printf '%s\n' 'NASM: 3.02 (build-time only; not distributed)'
  printf '\n%s\n' 'Configure output:'
  printf '%s\n' "$buildconf"
  printf '\n%s\n' 'Executable hashes:'
  cat "$repo_root/third_party/ffmpeg/linux-x64/SHA256SUMS"
} > "$repo_root/third_party/ffmpeg/linux-x64/BUILD_INFO.txt"

printf '%s\n' 'Controlled FFmpeg and ffprobe installed successfully.'
