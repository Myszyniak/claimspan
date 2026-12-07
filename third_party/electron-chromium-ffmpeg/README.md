# Electron 45 Chromium FFmpeg corresponding source

This directory describes the separate `libffmpeg.so` shipped by Electron
45.1.0. It is not claimspan's controlled FFmpeg/ffprobe 9.0.2 tool build.

## Provenance

Electron tag `v45.1.0` resolves to commit
`45d20ec03000aac41e73b2abdb707936b4f98ed0` and pins Chromium
`156.0.8078.49`. The official Chromium tag resolves to commit
`29eb03535d5f2f4f899b95f22a92413ffde5284e`; its `DEPS` pins
`third_party/ffmpeg` to
`9db86ce5b5b454dfc96c435f9f0723012980c37f`. The exact source snapshot's
generated `chromium/config/Chromium/linux/x64/libavutil/ffversion.h` contains
`git-2026-08-25-e5441fe421`, the version string embedded in the distributed
library.

Gitiles regenerates transport gzip metadata on each request, so the recipe does
not treat the transport archive bytes as stable. It extracts the exact pinned
revision and creates a deterministic tar with normalized ordering, timestamps,
ownership, and numeric IDs. `SOURCE_INFO.json` and `SHA256SUMS` record the hash
of that normalized source tree archive.

The binary reports LGPL version 2.1 or later for libavcodec, libavformat, and
libavutil. The exact Chromium fork also records LGPL-2.1-or-later as the
combined license. It is a separate x86-64 shared object with SONAME
`libffmpeg.so` and `$ORIGIN` runpath.

## Contents of the release source archive

`npm run third-party:source` creates an
`electron-chromium-ffmpeg/` tree containing:

- the complete source tree at the pinned Chromium FFmpeg commit;
- its `BUILD.gn`, generated source list, Linux x64 configuration headers, and
  Chromium config-change record;
- the exact Chromium `DEPS` that establishes the revision;
- Electron 45.1.0's `DEPS`, FFmpeg/release GN arguments, verification script,
  and FFmpeg patch manifest;
- the LGPL-2.1 license and machine-readable `SOURCE_INFO.json`.

Chromium-specific changes are commits in the complete fork, not a loose patch
series. Electron's one FFmpeg patch is included; it changes only the macOS
install name and does not affect Linux. The distributed Electron release uses
`release.gn`, which imports `all.gn`: together they set
`is_component_build=false`, `is_component_ffmpeg=true`,
`is_official_build=true`, `ffmpeg_branding="Chrome"`, and
`proprietary_codecs=true`. The included `ffmpeg.gn` is Electron's separately
built Chromium/non-proprietary-codec alternative, not the library in the main
Electron archive. Chromium's GN label `proprietary_codecs` selects patented
media formats; it does not pass FFmpeg's `--enable-nonfree`. The distributed
binary itself reports LGPL-2.1-or-later.

To rebuild in the original toolchain, check out the exact Electron and Chromium
revisions above using Electron's documented build prerequisites, apply the
listed Electron patch queue, generate the `ffmpeg` output directory with
`electron/build/args/ffmpeg.gn`, and build the Chromium `ffmpeg` target.
The source archive contains all FFmpeg source and FFmpeg-specific configuration;
the general-purpose Chromium compiler/sysroot/GN/Ninja toolchain is obtained
from the exact Chromium/Electron revisions recorded above.

## Replacement

The Debian and tar packages leave `libffmpeg.so` as a normal separate file
beside the Electron executable. It is outside ASAR, is not signed or covered by
an application integrity manifest, and Electron loads it by name from its own
directory. A user may replace it with a modified ABI-compatible build. Debian
installs it root-owned like other system application files; ordinary filesystem
permissions require administrator access but add no claimspan-specific
restriction. The tar package is replaceable by its owner without elevation.

claimspan's Source-Available License applies only to claimspan's first-party
work. It does not restrict LGPL source, modification, redistribution,
reverse-engineering, or replacement rights for this library.
