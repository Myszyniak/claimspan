import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'src/shared/windowsTargets.json'), 'utf8'));
const media = JSON.parse(readFileSync(path.join(root, 'src/shared/mediaTargets.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const lockfile = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const failures = [];
const results = [];
function check(value, label) { results.push([Boolean(value), label]); if (!value) failures.push(label); }
function hasExpectedHash(file) {
  if (!existsSync(file)) return false;
  const manifestPath = path.join(path.dirname(file), 'SHA256SUMS');
  if (!existsSync(manifestPath)) return false;
  const expected = readFileSync(manifestPath, 'utf8').split(/\r?\n/)
    .map(line => line.trim().split(/\s+/))
    .find(([, name]) => name === path.basename(file))?.[0];
  return /^[a-f0-9]{64}$/i.test(expected ?? '') &&
    createHash('sha256').update(readFileSync(file)).digest('hex') === expected.toLowerCase();
}
function peX64(file) {
  const data = readFileSync(file);
  if (data.length < 0x40 || data.readUInt16LE(0) !== 0x5a4d) return false;
  const offset = data.readUInt32LE(0x3c);
  return offset + 26 <= data.length && data.readUInt32LE(offset) === 0x4550 &&
    data.readUInt16LE(offset + 4) === 0x8664 && data.readUInt16LE(offset + 24) === 0x20b;
}
function run(executable, args) {
  const result = spawnSync(executable, args, { encoding: 'utf8', windowsHide: true, shell: false });
  return result.status === 0 ? `${result.stdout}${result.stderr}` : '';
}

const target = manifest.targets['win32-x64'];
check(process.platform === 'win32' && process.arch === 'x64' &&
  !/^arm64$/i.test(process.env.PROCESSOR_ARCHITEW6432 ?? ''), 'native Windows x64 host');
check(manifest.applicationVersion === pkg.version, 'Windows and shared application versions match');
check(lockfile.version === pkg.version && lockfile.packages?.['']?.version === pkg.version, 'lockfile application version matches');
check(pkg.devDependencies.electron === lockfile.packages?.['node_modules/electron']?.version, 'Electron version is pinned in the lockfile');
check(manifest.minimumWindows.build === 19045, 'minimum Windows build is 19045');
for (const name of ['uv.exe', 'uvx.exe']) {
  const file = path.join(root, target.runtimeDirectory, name);
  check(existsSync(file) && peX64(file), `${name} is PE x86-64`);
  check(hasExpectedHash(file), `${name} hash matches`);
}
const lock = readFileSync(path.join(root, target.requirements), 'utf8');
check(['faster-whisper==1.2.1','ctranslate2==4.8.4','av==14.0.0','onnxruntime==1.22.1'].every(pin => lock.includes(pin)), 'Windows dependency lock pins the native runtime');
const cudaLock = readFileSync(path.join(root, target.cudaRequirements), 'utf8');
check(['nvidia-cublas-cu12==12.9.2.10','nvidia-cuda-nvrtc-cu12==12.9.86','nvidia-cudnn-cu12==9.27.0.42'].every(pin => cudaLock.includes(pin) && /--hash=sha256:/.test(cudaLock)), 'optional Windows CUDA lock pins and hashes official components');
for (const name of ['ffmpeg.exe', 'ffprobe.exe']) {
  const file = path.join(root, media['win32-x64'].directory, name);
  check(existsSync(file) && peX64(file), `${name} is PE x86-64`);
  check(hasExpectedHash(file), `${name} hash matches`);
}
const ffmpeg = path.join(root, media['win32-x64'].directory, 'ffmpeg.exe');
const ffprobe = path.join(root, media['win32-x64'].directory, 'ffprobe.exe');
if (existsSync(ffmpeg)) {
  const version = run(ffmpeg, ['-hide_banner', '-version']);
  const build = run(ffmpeg, ['-hide_banner', '-buildconf']);
  const license = run(ffmpeg, ['-hide_banner', '-L']);
  const encoders = run(ffmpeg, ['-hide_banner', '-encoders']);
  check(version.includes('ffmpeg version 9.0.2'), 'FFmpeg version 9.0.2 executes');
  check(run(ffprobe, ['-hide_banner', '-version']).includes('ffprobe version 9.0.2'), 'FFprobe version 9.0.2 executes');
  check(license.includes('GNU General Public License') && license.includes('version 2') && license.includes('any later version'), 'FFmpeg reports GPL 2-or-later');
  check(!/--enable-(nonfree|version3)/.test(build), 'FFmpeg has no nonfree/version3 configure switch');
  check(encoders.includes('libx264') && !/libx265|libfdk_aac/.test(encoders), 'FFmpeg contains required libx264 and no forbidden encoder');
  check(encoders.includes('libvpx') && encoders.includes('libopus') && /\baac\b/.test(encoders), 'FFmpeg contains expected media encoders');
}
process.env.CLAIMSPAN_BUILD_TARGET = 'win32-x64';
delete require.cache[require.resolve('../build/electron-builder.cjs')];
const config = require('../build/electron-builder.cjs');
check(config.extraMetadata?.version === pkg.version, 'packaged Windows application version matches');
check(config.directories.output === 'release/windows/' + pkg.version, 'Windows outputs use the platform release directory');
check(config.nsis.perMachine === false && config.nsis.allowElevation === false, 'NSIS defaults to non-elevated per-user install');
check(config.extraResources.some(item => item.from === target.runtimeDirectory), 'package includes controlled uv bootstrap');
check(config.extraResources.some(item => item.from === target.requirements), 'package includes Windows dependency lock');
check(config.extraResources.some(item => item.from === target.cudaRequirements), 'package includes optional CUDA component lock but no GPU payload');
for (const [ok, label] of results) console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
if (failures.length) {
  console.error(`Windows preflight has ${failures.length} blocker(s).`);
  process.exit(1);
}
console.log('Windows native preflight passed.');
