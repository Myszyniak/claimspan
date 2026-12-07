import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const appPackage = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const electronPath = require('electron');
const runtime = JSON.parse(execFileSync(electronPath, ['-p', 'JSON.stringify(process.versions)'], {
  encoding: 'utf8',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
}).trim());
const chromiumFfmpeg = JSON.parse(readFileSync(path.join(root, 'third_party', 'electron-chromium-ffmpeg', 'SOURCE_INFO.json'), 'utf8'));
const windowsManifest = JSON.parse(readFileSync(path.join(root, 'src', 'shared', 'windowsTargets.json'), 'utf8'));
const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const packages = [];
const missing = [];
const seen = new Set();

for (const [location, metadata] of Object.entries(lock.packages ?? {})) {
  if (!location.startsWith('node_modules/') || metadata.dev === true || !metadata.version) continue;
  const directory = path.join(root, location);
  if (!existsSync(directory)) continue;
  const packageJson = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
  const name = packageJson.name;
  if (!name) continue;
  const key = `${name}@${metadata.version}`;
  if (seen.has(key)) continue;
  const candidates = readdirSync(directory)
    .filter((name) => /^(licen[cs]e|copying|notice)(\..*)?$/i.test(name))
    .filter((name) => statSync(path.join(directory, name)).isFile())
    .sort();
  const readme = path.join(directory, 'README.md');
  const readmeContainsLicense = existsSync(readme) && /Permission is hereby granted, free of charge/.test(readFileSync(readme, 'utf8'));
  const licenseFile = candidates[0] ?? (readmeContainsLicense ? 'README.md' : undefined);
  if (!licenseFile) missing.push(key);
  packages.push({
    name,
    version: metadata.version,
    license: metadata.license ?? packageJson.license ?? 'UNDECLARED',
    directory,
    licenseFile,
    repository: packageJson.repository?.url ?? packageJson.repository ?? ''
  });
  seen.add(key);
}

packages.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
if (missing.length) throw new Error(`Missing production dependency license files: ${missing.join(', ')}`);

const licenseRoot = path.join(root, 'third_party', 'licenses');
const npmLicenseRoot = path.join(licenseRoot, 'npm');
mkdirSync(npmLicenseRoot, { recursive: true });
const bundle = packages.map((entry) => {
  const packageJson = JSON.parse(readFileSync(path.join(entry.directory, 'package.json'), 'utf8'));
  const author = typeof packageJson.author === 'string' ? packageJson.author : packageJson.author?.name ?? '';
  const source = readFileSync(path.join(entry.directory, entry.licenseFile), 'utf8').trim();
  return [`PACKAGE: ${entry.name}`, `VERSION: ${entry.version}`, `DECLARED LICENSE: ${entry.license}`, author ? `AUTHOR: ${author}` : '', entry.repository ? `SOURCE: ${entry.repository}` : '', `LICENSE FILE: ${entry.licenseFile}`, '', source, '', '-'.repeat(78)].filter((line) => line !== '').join('\n');
}).join('\n\n');
writeFileSync(path.join(npmLicenseRoot, 'THIRD_PARTY_NPM_LICENSES.txt'), `${bundle}\n`);

const copyNamedLicense = (packageName, target) => {
  const entry = packages.find((item) => item.name === packageName);
  if (!entry) throw new Error(`Expected production package is missing: ${packageName}`);
  copyFileSync(path.join(entry.directory, entry.licenseFile), path.join(licenseRoot, target));
};
copyNamedLicense('@fontsource-variable/jetbrains-mono', 'JetBrains-Mono-LICENSE.txt');
copyFileSync(path.join(root, 'third_party', 'fonts', 'd-din', 'OFL-1.1.txt'), path.join(licenseRoot, 'D-DIN-OFL-1.1.txt'));
copyNamedLicense('lucide-react', 'Lucide-LICENSE.txt');

const rows = packages.map((entry) => `| ${entry.name.replaceAll('|', '\\|')} | ${entry.version} | ${String(entry.license).replaceAll('|', '\\|')} | ${String(entry.repository || 'See package metadata').replaceAll('|', '\\|')} | \`third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt\` |`).join('\n');
const notice = `# Third-party notices for claimspan source ${appPackage.version} / Windows ${windowsManifest.applicationVersion}

claimspan's original code and first-party assets are covered by the separate
claimspan Source-Available License in \`LICENSE\`. Nothing in that license
relicenses or restricts the third-party components listed here; each remains
governed exclusively by its own license.

## Application runtime

| Component | Version | License | Upstream source | Distributed notice/source |
| --- | ---: | --- | --- | --- |
| Electron | ${runtime.electron} | MIT; includes separately licensed Chromium and Node components | https://github.com/electron/electron | \`LICENSE.electron.txt\`, \`LICENSES.chromium.html\` |
| Chromium | ${runtime.chrome} | BSD-style and many component licenses | https://chromium.googlesource.com/chromium/src | \`LICENSES.chromium.html\` |
| Node.js | ${runtime.node} | MIT and bundled dependency licenses | https://github.com/nodejs/node | \`LICENSE.electron.txt\`, \`LICENSES.chromium.html\` |
| V8 | ${runtime.v8} | BSD-3-Clause and bundled dependency licenses | https://chromium.googlesource.com/v8/v8 | \`LICENSES.chromium.html\` |
| ICU | ${runtime.icu} | ICU License and third-party notices | https://github.com/unicode-org/icu | \`LICENSES.chromium.html\` |
| Chromium FFmpeg | ${chromiumFfmpeg.embeddedFfmpegVersion} / fork ${chromiumFfmpeg.chromiumFfmpegRevision} | LGPL-2.1-or-later with permissive file licenses | ${chromiumFfmpeg.sourceRepository} | \`LICENSES.chromium.html\`, \`third_party/licenses/FFmpeg-COPYING.LGPLv2.1.txt\`, source metadata and corresponding-source archive |
| FFmpeg / ffprobe | 9.0.2 | GPL-2.0-or-later (GPL enabled for libx264) | https://ffmpeg.org/releases/ | \`third_party/licenses/FFmpeg-COPYING.GPLv2.txt\`, \`third_party/licenses/FFmpeg-LICENSE.md\` |
| x264 | b35605ace3ddf7c1a5d67a2eb553f034aef41d55 | GPL-2.0-or-later | https://code.videolan.org/videolan/x264 | \`third_party/licenses/x264-COPYING.txt\` |
| libvpx | 1.17.0 | BSD-3-Clause, with patent grant | https://chromium.googlesource.com/webm/libvpx | \`third_party/licenses/libvpx-LICENSE.txt\`, \`third_party/licenses/libvpx-PATENTS.txt\` |
| libopus | 1.6.1 | BSD-3-Clause | https://opus-codec.org/ | \`third_party/licenses/libopus-COPYING.txt\` |
| zlib | 1.3.2 | Zlib | https://zlib.net/ | \`third_party/licenses/zlib-LICENSE.txt\` |
| uv | 0.13.5 | Apache-2.0 OR MIT | https://github.com/astral-sh/uv | \`third_party/licenses/uv-LICENSE-APACHE.txt\`, \`third_party/licenses/uv-LICENSE-MIT.txt\` |
| JetBrains Mono font | 5.3.0 package / upstream font | SIL Open Font License 1.1 | https://github.com/JetBrains/JetBrainsMono | \`third_party/licenses/JetBrains-Mono-LICENSE.txt\` |
| D-DIN font | 1.0 / commit e199c8441e758d6e492cd01ef52c3c67ba4bae26 | SIL Open Font License 1.1 | https://github.com/amcchord/datto-d-din | \`third_party/licenses/D-DIN-OFL-1.1.txt\`, \`third_party/fonts/d-din/SOURCE_INFO.json\` |
| Lucide icons | 0.468.0 | ISC | https://github.com/lucide-icons/lucide | \`third_party/licenses/Lucide-LICENSE.txt\` and npm license bundle |

The FFmpeg executables are claimspan-controlled, architecture-specific builds
from pinned official source archives. Linux x86-64 and native Windows x86-64
are built and verified. Their configuration enables GPL solely to provide the
required libx264 H.264 proxy encoder, while deliberately excluding
\`--enable-version3\`, \`--enable-nonfree\`, libx265, and libfdk-aac. The exact recipe and checksums live in
\`third_party/ffmpeg\`. The Linux and Electron source bundle is shipped as
\`claimspan-third-party-source-${appPackage.version}.tar.xz\`; the native Windows
FFmpeg source bundle is shipped as
\`claimspan-windows-${windowsManifest.applicationVersion}-third-party-source.zip\`.

Electron's own \`LICENSE.electron.txt\` and generated Chromium license compendium
\`LICENSES.chromium.html\` are installed beside the application executable by
Electron Builder. Chromium's FFmpeg is the separate replaceable
\`libffmpeg.so\` used by Electron media playback; it is distinct from
claimspan's controlled CLI executables used for inspection, proxies, waveform
generation, and export. Its exact source and FFmpeg-specific build inputs are
in \`claimspan-third-party-source-${appPackage.version}.tar.xz\`. The source
provenance is Electron ${chromiumFfmpeg.electronRevision}, Chromium
${chromiumFfmpeg.chromiumRevision}, and Chromium FFmpeg
${chromiumFfmpeg.chromiumFfmpegRevision}; the distributed binary SHA-256 is
${chromiumFfmpeg.distributedBinarySha256}. claimspan imposes no restriction on
rights granted for that library by the LGPL.

## Production npm packages (${packages.length} unique name/version pairs)

The complete license text and available attribution metadata for every package
in this table are consolidated in
\`third_party/licenses/npm/THIRD_PARTY_NPM_LICENSES.txt\`.

| Package | Version | Declared license | Upstream source | Shipped license text |
| --- | ---: | --- | --- | --- |
${rows}

## Optional transcription runtime

The Python virtual environment, faster-whisper 1.2.1, CTranslate2
(4.9.2 on Linux and 4.8.4 on Windows),
architecture-specific binary wheels, optional official NVIDIA CUDA
12/cuBLAS/cuDNN 9 support packages, speech models, and downloaded
model/provider payloads are installed
into a user's project workspace only on explicit request. They are not included
in the claimspan application packages. Their own licenses apply when installed.

## Packaging scope

The source ${appPackage.version} release configuration provides Linux x86-64
DEB, RPM, pacman and portable tar.gz targets plus Windows
${windowsManifest.applicationVersion} x64 NSIS and portable targets. Both platforms
include controlled native FFmpeg/ffprobe and uv executables plus CPU and
optional-CUDA hash locks. Python, model and NVIDIA payloads download separately.
The managed Python environment, wheels, models, cache, project media, and
AI-provider binaries remain post-install/rebuildable workspace data.
`;
writeFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), notice);
console.log(`Wrote notices for ${packages.length} unique production npm components.`);
