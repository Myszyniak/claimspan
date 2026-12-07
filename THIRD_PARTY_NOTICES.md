# Third-party notices for claimspan source 0.6.31 / Windows 0.6.31

claimspan's original code and first-party assets are covered by the separate
claimspan Source-Available License in `LICENSE`. Nothing in that license
relicenses or restricts the third-party components listed here; each remains
governed exclusively by its own license.

## Application runtime

| Component | Version | License | Upstream source | Distributed notice/source |
| --- | ---: | --- | --- | --- |
| Electron | 45.1.0 | MIT; includes separately licensed Chromium and Node components | https://github.com/electron/electron | `LICENSE.electron.txt`, `LICENSES.chromium.html` |
| Chromium | 156.0.8078.49 | BSD-style and many component licenses | https://chromium.googlesource.com/chromium/src | `LICENSES.chromium.html` |
| Node.js | 24.22.1 | MIT and bundled dependency licenses | https://github.com/nodejs/node | `LICENSE.electron.txt`, `LICENSES.chromium.html` |
| V8 | 15.6.75.19-electron.0 | BSD-3-Clause and bundled dependency licenses | https://chromium.googlesource.com/v8/v8 | `LICENSES.chromium.html` |
| ICU | 78.2 | ICU License and third-party notices | https://github.com/unicode-org/icu | `LICENSES.chromium.html` |
| Chromium FFmpeg | git-2026-08-25-e5441fe421 / fork 9db86ce5b5b454dfc96c435f9f0723012980c37f | LGPL-2.1-or-later with permissive file licenses | https://chromium.googlesource.com/chromium/third_party/ffmpeg | `LICENSES.chromium.html`, `third_party/licenses/FFmpeg-COPYING.LGPLv2.1.txt`, source metadata and corresponding-source archive |
| FFmpeg / ffprobe | 9.0.2 | GPL-2.0-or-later (GPL enabled for libx264) | https://ffmpeg.org/releases/ | `third_party/licenses/FFmpeg-COPYING.GPLv2.txt`, `third_party/licenses/FFmpeg-LICENSE.md` |
| x264 | b35605ace3ddf7c1a5d67a2eb553f034aef41d55 | GPL-2.0-or-later | https://code.videolan.org/videolan/x264 | `third_party/licenses/x264-COPYING.txt` |
| libvpx | 1.17.0 | BSD-3-Clause, with patent grant | https://chromium.googlesource.com/webm/libvpx | `third_party/licenses/libvpx-LICENSE.txt`, `third_party/licenses/libvpx-PATENTS.txt` |
| libopus | 1.6.1 | BSD-3-Clause | https://opus-codec.org/ | `third_party/licenses/libopus-COPYING.txt` |
| zlib | 1.3.2 | Zlib | https://zlib.net/ | `third_party/licenses/zlib-LICENSE.txt` |
| uv | 0.13.5 | Apache-2.0 OR MIT | https://github.com/astral-sh/uv | `third_party/licenses/uv-LICENSE-APACHE.txt`, `third_party/licenses/uv-LICENSE-MIT.txt` |
| JetBrains Mono font | 5.3.0 package / upstream font | SIL Open Font License 1.1 | https://github.com/JetBrains/JetBrainsMono | `third_party/licenses/JetBrains-Mono-LICENSE.txt` |
| D-DIN font | 1.0 / commit e199c8441e758d6e492cd01ef52c3c67ba4bae26 | SIL Open Font License 1.1 | https://github.com/amcchord/datto-d-din | `third_party/licenses/D-DIN-OFL-1.1.txt`, `third_party/fonts/d-din/SOURCE_INFO.json` |
| Lucide icons | 0.468.0 | ISC | https://github.com/lucide-icons/lucide | `third_party/licenses/Lucide-LICENSE.txt` and npm license bundle |

The FFmpeg executables are claimspan-controlled, architecture-specific builds
from pinned official source archives. Linux x86-64 and native Windows x86-64
are built and verified. Their configuration enables GPL solely to provide the
required libx264 H.264 proxy encoder, while deliberately excluding
`--enable-version3`, `--enable-nonfree`, libx265, and libfdk-aac. The exact recipe and checksums live in
`third_party/ffmpeg`. The Linux and Electron source bundle is shipped as
`claimspan-third-party-source-0.6.31.tar.xz`; the native Windows
FFmpeg source bundle is shipped as
`claimspan-windows-0.6.31-third-party-source.zip`.

Electron's own `LICENSE.electron.txt` and generated Chromium license compendium
`LICENSES.chromium.html` are installed beside the application executable by
Electron Builder. Chromium's FFmpeg is the separate replaceable
`libffmpeg.so` used by Electron media playback; it is distinct from
claimspan's controlled CLI executables used for inspection, proxies, waveform
generation, and export. Its exact source and FFmpeg-specific build inputs are
in `claimspan-third-party-source-0.6.31.tar.xz`. The source
provenance is Electron 45d20ec03000aac41e73b2abdb707936b4f98ed0, Chromium
29eb03535d5f2f4f899b95f22a92413ffde5284e, and Chromium FFmpeg
9db86ce5b5b454dfc96c435f9f0723012980c37f; the distributed binary SHA-256 is
c5612a9edd7c6b9e9fd2b9eb883a19fa4600e3aaa5687326d22e646438f9a195. claimspan imposes no restriction on
rights granted for that library by the LGPL.

## Production npm packages (57 unique name/version pairs)

The complete license text and available attribution metadata for every package
in this table are consolidated in
`third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt`.

| Package | Version | Declared license | Upstream source | Shipped license text |
| --- | ---: | --- | --- | --- |
| @fontsource-variable/jetbrains-mono | 5.3.0 | OFL-1.1 | git+https://github.com/fontsource/font-files.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| @isaacs/nonrecursive-glob-match | 1.1.0 | BlueOak-1.0.0 | See package metadata | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| abort-controller | 3.0.0 | MIT | git+https://github.com/mysticatea/abort-controller.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| archiver | 8.0.0 | MIT | https://github.com/archiverjs/node-archiver.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| async | 3.2.6 | MIT | https://github.com/caolan/async.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| b4a | 1.9.1 | Apache-2.0 | git+https://github.com/holepunchto/b4a.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| balanced-match | 4.0.4 | MIT | git://github.com/juliangruber/balanced-match.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| bare-buffer | 3.7.4 | Apache-2.0 | git+https://github.com/holepunchto/bare-buffer.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| bare-events | 2.10.3 | Apache-2.0 | git+https://github.com/holepunchto/bare-events.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| bare-fs | 4.8.8 | Apache-2.0 | git+https://github.com/holepunchto/bare-fs.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| bare-path | 3.1.3 | Apache-2.0 | git+https://github.com/holepunchto/bare-path.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| bare-stream | 2.13.4 | Apache-2.0 | git+https://github.com/holepunchto/bare-stream.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| bare-url | 2.7.0 | Apache-2.0 | git+https://github.com/holepunchto/bare-url.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| base64-js | 1.5.1 | MIT | git://github.com/beatgammit/base64-js.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| brace-expansion | 5.0.13 | MIT | git+https://github.com/juliangruber/brace-expansion.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| buffer | 6.0.3 | MIT | git://github.com/feross/buffer.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| buffer-crc32 | 0.2.13 | MIT | git://github.com/brianloveswords/buffer-crc32.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| buffer-crc32 | 1.0.0 | MIT | git://github.com/brianloveswords/buffer-crc32.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| compress-commons | 7.0.1 | MIT | https://github.com/archiverjs/node-compress-commons.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| core-util-is | 1.0.3 | MIT | git://github.com/isaacs/core-util-is | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| crc-32 | 1.2.2 | Apache-2.0 | git://github.com/SheetJS/js-crc32.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| crc32-stream | 7.0.1 | MIT | https://github.com/archiverjs/node-crc32-stream.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| event-target-shim | 5.0.1 | MIT | https://github.com/mysticatea/event-target-shim.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| events | 3.3.0 | MIT | git://github.com/Gozala/events.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| events-universal | 1.0.1 | Apache-2.0 | git+https://github.com/holepunchto/events-universal.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| fast-fifo | 1.3.2 | MIT | https://github.com/mafintosh/fast-fifo.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| fd-slicer | 1.1.0 | MIT | git://github.com/andrewrk/node-fd-slicer.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| ieee754 | 1.2.1 | BSD-3-Clause | git://github.com/feross/ieee754.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| inherits | 2.0.4 | ISC | git://github.com/isaacs/inherits | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| is-stream | 4.0.1 | MIT | sindresorhus/is-stream | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| isarray | 1.0.0 | MIT | git://github.com/juliangruber/isarray.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| js-tokens | 4.0.0 | MIT | lydell/js-tokens | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| lazystream | 1.0.1 | MIT | https://github.com/jpommerening/node-lazystream.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| loose-envify | 1.4.0 | MIT | git://github.com/zertosh/loose-envify.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| lucide-react | 0.468.0 | ISC | https://github.com/lucide-icons/lucide.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| minimatch | 11.0.10 | BlueOak-1.0.0 | git+ssh://git@github.com/isaacs/minimatch.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| normalize-path | 3.0.0 | MIT | jonschlinkert/normalize-path | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| pend | 1.2.0 | MIT | git://github.com/andrewrk/node-pend.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| process | 0.11.10 | MIT | git://github.com/shtylman/node-process.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| process-nextick-args | 2.0.1 | MIT | https://github.com/calvinmetcalf/process-nextick-args.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| react | 18.3.1 | MIT | https://github.com/facebook/react.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| react-dom | 18.3.1 | MIT | https://github.com/facebook/react.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| readable-stream | 2.3.8 | MIT | git://github.com/nodejs/readable-stream | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| readable-stream | 4.8.0 | MIT | https://github.com/nodejs/readable-stream | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| readdir-glob | 4.0.0 | Apache-2.0 | git://github.com/Yqnn/node-readdir-glob.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| safe-buffer | 5.1.2 | MIT | git://github.com/feross/safe-buffer.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| safe-buffer | 5.2.1 | MIT | git://github.com/feross/safe-buffer.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| scheduler | 0.23.2 | MIT | https://github.com/facebook/react.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| streamx | 2.28.1 | MIT | https://github.com/mafintosh/streamx.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| string_decoder | 1.1.1 | MIT | git://github.com/nodejs/string_decoder.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| string_decoder | 1.4.0 | MIT | https://github.com/nodejs/string_decoder.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| tar-stream | 3.3.0 | MIT | git+https://github.com/mafintosh/tar-stream.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| teex | 1.0.1 | MIT | https://github.com/mafintosh/teex.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| text-decoder | 1.2.7 | Apache-2.0 | git+https://github.com/holepunchto/text-decoder.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| util-deprecate | 1.0.2 | MIT | git://github.com/TooTallNate/util-deprecate.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| yauzl | 2.10.0 | MIT | https://github.com/thejoshwolfe/yauzl.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |
| zip-stream | 7.0.5 | MIT | https://github.com/archiverjs/node-zip-stream.git | `third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt` |

## Optional transcription runtime

The Python virtual environment, faster-whisper 1.2.1, CTranslate2
(4.9.2 on Linux and 4.8.4 on Windows),
architecture-specific binary wheels, optional official NVIDIA CUDA
12/cuBLAS/cuDNN 9 support packages, speech models, and downloaded
model/provider payloads are installed
into a user's project workspace only on explicit request. They are not included
in the claimspan application packages. Their own licenses apply when installed.

## Packaging scope

The source 0.6.31 release configuration provides Linux x86-64
DEB, RPM, pacman and portable tar.gz targets plus Windows
0.6.31 x64 NSIS and portable targets. Both platforms
include controlled native FFmpeg/ffprobe and uv executables plus CPU and
optional-CUDA hash locks. Python, model and NVIDIA payloads download separately.
The managed Python environment, wheels, models, cache, project media, and
AI-provider binaries remain post-install/rebuildable workspace data.
