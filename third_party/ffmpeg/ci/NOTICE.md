# FFmpeg binaries for CI

The branch packages and waveform tests use these FFmpeg 9.0.2 and ffprobe
archives. The CI setup verifies SHA-256 for the archive and each executable.
The Linux pair was built in the pinned Ubuntu 22.04 image and targets glibc
2.35. Its archive includes the toolchain details and the binary checksum file.

The executables are distributed under [GPL-2.0-or-later](../../licenses/FFmpeg-COPYING.GPLv2.txt).
The [third-party notices](../../../THIRD_PARTY_NOTICES.md) list their components
and licenses. The Linux native package artifact in GitHub Actions includes the
matching corresponding source archive with the inputs and build recipes.
The pinned x264 source archive under `../sources/` supplies the exact source
bytes when VideoLAN's download endpoint presents an automated-client challenge.
The Windows tools match the
[Windows v0.6.31 source archive](https://github.com/Myszyniak/claimspan/releases/download/v0.6.31/claimspan-windows-0.6.31-third-party-source.zip).
