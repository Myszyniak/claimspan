#!/usr/bin/env bash
set -euo pipefail

export LC_ALL=C TZ=UTC
[[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* ]] || { printf '%s\n' 'This recipe requires native Windows MSYS2.' >&2; exit 1; }
[[ "${MSYSTEM:-}" == UCRT64 ]] || { printf '%s\n' 'Run this recipe in the MSYS2 UCRT64 environment.' >&2; exit 1; }
for tool in gcc make pkg-config curl tar xz sha256sum nasm objdump; do command -v "$tool" >/dev/null || { printf 'Missing build tool: %s\n' "$tool" >&2; exit 1; }; done

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
work="${CLAIMSPAN_FFMPEG_WORK_ROOT:-/c/claimspan-ffmpeg-win32-x64}"
downloads="${CLAIMSPAN_FFMPEG_DOWNLOAD_ROOT:-/c/claimspan-third-party}"
jobs="${CLAIMSPAN_BUILD_JOBS:-$(nproc 2>/dev/null || printf 2)}"
mkdir -p "$downloads"
rm -rf "$work"
mkdir -p "$work/source" "$work/prefix/bin" "$work/prefix/include" "$work/prefix/lib" "$work/output/bin"

download(){ local url="$1" name="$2" hash="$3"; [[ -f "$downloads/$name" ]] || curl --fail --location --proto '=https' --tlsv1.2 "$url" -o "$downloads/$name"; printf '%s  %s\n' "$hash" "$downloads/$name" | sha256sum --check --status || { printf 'Checksum mismatch: %s\n' "$name" >&2; exit 1; }; }
download 'https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz' 'ffmpeg-9.0.2.tar.xz' '8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e'
download 'https://github.com/webmproject/libvpx/archive/refs/tags/v1.17.0.tar.gz' 'libvpx-1.17.0.tar.gz' '1020f184046187baa2985dbde38e0691f49c44088bca7a1842b0236c6081dc0a'
download 'https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz' 'opus-1.6.1.tar.gz' '6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1'
download 'https://zlib.net/fossils/zlib-1.3.2.tar.gz' 'zlib-1.3.2.tar.gz' 'bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16'
download 'https://code.videolan.org/videolan/x264/-/archive/b35605ace3ddf7c1a5d67a2eb553f034aef41d55/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.bz2' 'x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.bz2' '6eeb82934e69fd51e043bd8c5b0d152839638d1ce7aa4eea65a3fedcf83ff224'
tar -xf "$downloads/ffmpeg-9.0.2.tar.xz" -C "$work/source"
tar -xf "$downloads/libvpx-1.17.0.tar.gz" -C "$work/source"
tar -xf "$downloads/opus-1.6.1.tar.gz" -C "$work/source"
tar -xf "$downloads/zlib-1.3.2.tar.gz" -C "$work/source"
tar -xf "$downloads/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.bz2" -C "$work/source"

(
  cd "$work/source/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55"
  ./configure --prefix="$work/prefix" --host=x86_64-w64-mingw32 --enable-static --disable-cli --disable-opencl
  make -j"$jobs"
  make install
)

(
  cd "$work/source/zlib-1.3.2"
  # FFmpeg is linked statically, so do not build zlib's DLL target. On Windows,
  # Defender or another scanner can briefly lock the new DLL while Makefile.gcc
  # tries to strip/replace it, making an otherwise deterministic build flaky.
  make -f win32/Makefile.gcc -j"$jobs" libz.a
  install -m0644 zlib.h zconf.h "$work/prefix/include/"
  install -m0644 libz.a "$work/prefix/lib/"
)
(
  cd "$work/source/opus-1.6.1"
  ./configure --host=x86_64-w64-mingw32 --prefix="$work/prefix" --disable-shared --enable-static --disable-doc --disable-extra-programs
  make -j"$jobs"
  make install
)
(
  cd "$work/source/libvpx-1.17.0"
  ./configure --prefix="$work/prefix" --target=x86_64-win64-gcc --disable-shared --enable-static \
    --disable-examples --disable-tools --disable-docs --disable-unit-tests --enable-vp8 --enable-vp9 --as=nasm
  make -j"$jobs"
  make install
)

export PKG_CONFIG_PATH="$work/prefix/lib/pkgconfig"
(
  cd "$work/source/ffmpeg-9.0.2"
  ./configure --prefix="$work/output" --bindir="$work/output/bin" --target-os=mingw32 --arch=x86_64 \
    --cc=gcc --enable-static --disable-shared --disable-autodetect --enable-libvpx --enable-libopus --enable-libx264 --enable-gpl --enable-zlib \
    --disable-debug --disable-doc --disable-ffplay --enable-w32threads --pkg-config-flags=--static \
    --extra-cflags="-I$work/prefix/include" --extra-ldflags="-static -L$work/prefix/lib" --extra-libs='-lws2_32 -lm'
  make -j"$jobs" ffmpeg.exe ffprobe.exe
  install -m0755 ffmpeg.exe ffprobe.exe "$work/output/bin/"
)

ffmpeg="$work/output/bin/ffmpeg.exe"
buildconf="$("$ffmpeg" -hide_banner -buildconf 2>&1)"
license="$("$ffmpeg" -hide_banner -L 2>&1)"
encoders="$("$ffmpeg" -hide_banner -encoders 2>&1)"
grep -q 'ffmpeg version 9.0.2' <<<"$("$ffmpeg" -hide_banner -version 2>&1)"
grep -q 'GNU General Public License' <<<"$license"
grep -q 'version 2' <<<"$license"
grep -q 'any later version' <<<"$license"
! grep -Eq -- '--enable-(nonfree|version3)' <<<"$buildconf"
grep -q 'libx264' <<<"$encoders"
! grep -Eq 'libx265|libfdk_aac' <<<"$encoders"
grep -q 'libvpx' <<<"$encoders"
grep -q 'libopus' <<<"$encoders"
for binary in ffmpeg.exe ffprobe.exe; do
  objdump -f "$work/output/bin/$binary" | grep -q 'pei-x86-64'
done

output="$root/third_party/ffmpeg/win32-x64"
mkdir -p "$output"
install -m0755 "$work/output/bin/ffmpeg.exe" "$work/output/bin/ffprobe.exe" "$output/"
(
  cd "$output"
  printf '%s  ffmpeg.exe\n' "$(sha256sum ffmpeg.exe | awk '{print $1}')"
  printf '%s  ffprobe.exe\n' "$(sha256sum ffprobe.exe | awk '{print $1}')"
) > "$output/SHA256SUMS"
{
  printf 'claimspan controlled media toolchain\nTarget: Windows x86-64 (MSYS2 UCRT64/MinGW-w64)\nMinimum Windows: 10 22H2 (build 19045)\n'
  printf 'FFmpeg: 9.0.2 (GPL 2 or later; GPL enabled for libx264)\nx264: b35605ace3ddf7c1a5d67a2eb553f034aef41d55 (GPL 2 or later)\nlibvpx: 1.17.0\nlibopus: 1.6.1\nzlib: 1.3.2\n\nConfigure output:\n%s\n\n' "$buildconf"
  printf 'PE inventory:\n'
  objdump -f "$output/ffmpeg.exe"
  objdump -f "$output/ffprobe.exe"
  printf '\nRuntime imports:\n'
  objdump -p "$output/ffmpeg.exe" | grep 'DLL Name:' || true
  objdump -p "$output/ffprobe.exe" | grep 'DLL Name:' || true
  printf '\nHashes:\n'
  cat "$output/SHA256SUMS"
} > "$output/BUILD_INFO.txt"
sed -i 's/[[:space:]]*$//' "$output/BUILD_INFO.txt"
printf 'Built controlled FFmpeg for win32-x64.\n'
