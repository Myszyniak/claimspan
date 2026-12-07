import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { StorageService } = require('../dist-electron/electron/storage.js');
const { buildProxy, exportClip, ffmpegPath, ffprobePath, inspectMedia, run } = require('../dist-electron/electron/media.js');

const sourcePath = process.argv[2];
const reportPath = process.argv[3];
if (!sourcePath || !reportPath || !path.isAbsolute(sourcePath) || !path.isAbsolute(reportPath)) throw new Error('Usage: node scripts/proxy-benchmark.mjs <absolute-source> <absolute-report.json>');

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function probe(file) {
  const executable = ffprobePath();
  assert.ok(executable, 'Controlled ffprobe is unavailable.');
  return JSON.parse((await run(executable, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { timeoutMs: 0, maxOutputBytes: 4 * 1024 * 1024 })).stdout);
}

const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-proxy-benchmark-'));
const workspace = path.join(temporaryRoot, 'workspace');
const appData = path.join(temporaryRoot, 'app-data');
const events = [];
try {
  await fs.mkdir(workspace, { recursive: true });
  await fs.mkdir(appData, { recursive: true });
  const originalHashBefore = await sha256(sourcePath);
  const originalStat = await fs.stat(sourcePath);
  const storage = new StorageService(appData);
  await storage.initializeWorkspace(workspace);
  const project = await storage.createProject(workspace, 'Proxy benchmark', 'Disposable isolated benchmark project');
  const source = await inspectMedia(sourcePath, 'reference', project.path);
  const started = performance.now();
  const proxied = await buildProxy(project.path, source, (event) => events.push({ at: new Date().toISOString(), ...event }));
  const elapsedSeconds = (performance.now() - started) / 1000;
  assert.equal(proxied.proxy?.status, 'ready');
  assert.ok(proxied.proxy.path);
  const [originalProbe, proxyProbe] = await Promise.all([probe(sourcePath), probe(proxied.proxy.path)]);
  const video = proxyProbe.streams.find((stream) => stream.codec_type === 'video');
  const audio = proxyProbe.streams.find((stream) => stream.codec_type === 'audio');
  const proxyDuration = Number(proxyProbe.format.duration);
  const seekTimes = [0.5, proxyDuration / 2, Math.max(0.5, proxyDuration - 1.5)];
  const ffmpeg = ffmpegPath();
  assert.ok(ffmpeg, 'Controlled FFmpeg is unavailable.');
  const seekChecks = [];
  for (const time of seekTimes) {
    const seekStarted = performance.now();
    await run(ffmpeg, ['-v', 'error', '-ss', time.toFixed(6), '-i', proxied.proxy.path, '-frames:v', '1', '-f', 'null', '-'], { timeoutMs: 30_000, maxOutputBytes: 2 * 1024 * 1024 });
    seekChecks.push({ requestedSeconds: time, decodeMilliseconds: performance.now() - seekStarted, ok: true });
  }
  await run(ffmpeg, ['-v', 'error', '-ss', (proxyDuration / 2).toFixed(6), '-i', proxied.proxy.path, '-map', '0:a:0?', '-t', '2', '-f', 'null', '-'], { timeoutMs: 30_000, maxOutputBytes: 2 * 1024 * 1024 });
  const clip = await exportClip({ projectPath: project.path, start: 10, end: 20, filename: 'original-authority-check.mp4', quality: 'balanced' }, (event) => events.push({ at: new Date().toISOString(), ...event }));
  const clipProbe = await probe(clip.path);
  const originalVideo = originalProbe.streams.find((stream) => stream.codec_type === 'video');
  const clipVideo = clipProbe.streams.find((stream) => stream.codec_type === 'video');
  assert.equal(Number(clipVideo?.width), Number(originalVideo?.width), 'Clip export width must come from the original source.');
  assert.equal(Number(clipVideo?.height), Number(originalVideo?.height), 'Clip export height must come from the original source.');
  const originalHashAfter = await sha256(sourcePath);
  assert.equal(originalHashAfter, originalHashBefore, 'Original benchmark media changed.');
  const proxyStat = await fs.stat(proxied.proxy.path);
  const historical = { elapsedSeconds: 1844.005, sizeBytes: 725_068_053 };
  const report = {
    generatedAt: new Date().toISOString(),
    platform: { platform: process.platform, arch: process.arch, release: os.release(), cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, totalMemoryBytes: os.totalmem() },
    source: { path: sourcePath, sizeBytes: originalStat.size, sha256Before: originalHashBefore, sha256After: originalHashAfter, durationSeconds: source.duration, width: source.width, height: source.height, frameRate: source.frameRate, videoCodec: source.videoCodec, audioCodec: source.audioCodec },
    proxy: { path: proxied.proxy.path, profileVersion: proxied.proxy.profileVersion, sizeBytes: proxyStat.size, elapsedSeconds, averageEncodingSpeed: source.duration / elapsedSeconds, codec: video?.codec_name, audioCodec: audio?.codec_name, width: Number(video?.width), height: Number(video?.height), averageFrameRate: video?.avg_frame_rate, durationSeconds: proxyDuration, videoDurationSeconds: Number(video?.duration), audioDurationSeconds: Number(audio?.duration), audioVideoDurationDifferenceSeconds: Math.abs(Number(video?.duration) - Number(audio?.duration)), seekChecks },
    originalAuthority: { unchanged: originalHashAfter === originalHashBefore, exportedClipWidth: Number(clipVideo?.width), exportedClipHeight: Number(clipVideo?.height), originalWidth: Number(originalVideo?.width), originalHeight: Number(originalVideo?.height) },
    comparison: { historical, storageReductionPercent: (historical.sizeBytes - proxyStat.size) / historical.sizeBytes * 100, encodingTimeReductionPercent: (historical.elapsedSeconds - elapsedSeconds) / historical.elapsedSeconds * 100 },
    events: events.filter((event) => event.type === 'proxy' || event.type === 'clip')
  };
  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(JSON.stringify({ ok: true, reportPath, elapsedSeconds, proxyBytes: proxyStat.size }));
} finally {
  await fs.rm(temporaryRoot, { recursive: true, force: true });
}
