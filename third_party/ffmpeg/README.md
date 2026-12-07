# Controlled FFmpeg build

claimspan uses architecture-specific executables from `linux-x64/` or
`win32-x64/`. Both are built from pinned official source archives. The builds
enable libx264, libvpx, libopus, and zlib. GPL is enabled solely for libx264;
version-3-only and nonfree configure switches remain prohibited. NASM is used only while compiling and is not
distributed in the application.

Run `npm run build:third-party` on a Linux x86-64 host with GCC, make,
pkg-config, curl, tar, xz/bzip2, and standard autotools. The script verifies every
download, rejects forbidden configure flags/encoders, installs only Linux x64
`ffmpeg` and `ffprobe`, records their hashes, and copies the applicable license
texts into `third_party/licenses`.

This is a repeatable recipe, not a claim of bit-for-bit reproducibility across
different compilers or C libraries. `BUILD_INFO.txt` records the exact build
configuration and hashes for the installed executables.

`build-windows-x64.sh` is the corresponding controlled Windows x64 recipe.
It uses the same pinned FFmpeg/x264/libvpx/libopus/zlib inputs and applies the
same nonfree/version3 and forbidden-encoder checks.
