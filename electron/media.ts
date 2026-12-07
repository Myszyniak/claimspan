import { existsSync, promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import { ProcessExitError, runProcess, terminateTree, type ProcessOptions } from './process';
import path from 'node:path';
import mediaTargets from '../src/shared/mediaTargets.json';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import type { CacheReport, ClipRecord, JobEvent, MediaAudioStream, MediaVideoStream, PlaybackMode, SourceRecord, WaveformLevels } from '../src/shared/types';
import { normaliseSourceRecord, selectPlaybackSource, WAVEFORM_CACHE_VERSION } from '../src/lib/media';
import { atomicWrite, ensureDir, readJson, writeJson as documentWriteJson } from './storage';
import { documentTransaction } from './documents';
import { AsyncLocalStorage } from 'node:async_hooks';
import { startProjectJob, projectQueue, invalidateProject, assertProjectAlive, type ProjectJob, cancelOwnedJob } from './ownership';
import { safePath, portableName, validateProject, validateSegment, finite } from './validation';

const mediaJobs = new AsyncLocalStorage<{ job: ProjectJob; source?: SourceRecord }>();
async function checkProject(root: string) { assertProjectAlive(root); validateProject(await readJson(await safePath(root,path.join(root,'project.json')),null)); }
async function mediaCommit<T>(root: string, work:()=>Promise<T>): Promise<T> {
  const context=mediaJobs.getStore();
  const checked=async()=>{
    await checkProject(root);
    if(context?.source) {
      const current=await readJson<SourceRecord|null>(path.join(root,'media/source.json'),null);
      if(!current || current.path!==context.source.path || current.fingerprint!==context.source.fingerprint)throw new Error('Obsolete source media; operation cancelled.');
    }
    return work();
  };
  return context ? context.job.commit(()=>documentTransaction(root,checked)) : documentTransaction(root,checked);
}
function writeJson(file:string,value:unknown):Promise<void> {
  const context=mediaJobs.getStore();
  return context ? mediaCommit(context.job.projectPath,()=>documentWriteJson(file,value)) : documentWriteJson(file,value);
}
async function mediaJob<T>(root:string,source:SourceRecord|undefined,type:JobEvent['type'],sink:EventSink,work:(emit:EventSink)=>Promise<T>,segmentId?:string):Promise<T> {
  const job=startProjectJob(root,type,sink,segmentId);
  try { return await mediaJobs.run({job,source},async()=>{ await mediaCommit(root,async()=>undefined); return work(event=>job.emit(event)); }); }
  catch(error) { job.emit({type,status:job.controller.signal.aborted?'cancelled':'failed',message:type === 'proxy' ? proxyFailureMessage(error) : error instanceof Error?error.message:String(error)}); throw error; }
  finally { job.finish(); }
}


export type EventSink = (event: JobEvent) => void;
const running = new Map<string, ReturnType<typeof spawn>>();
const thumbnailJobs = new Map<string, Promise<SourceRecord>>();
const cacheOperations = new Map<string, Promise<unknown>>();

function controlledMediaTool(name: 'ffmpeg' | 'ffprobe'): string | null {
  const target=mediaTargets[(process.platform+'-'+process.arch) as keyof typeof mediaTargets];if(!target)return null;
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    resourcesPath ? path.join(resourcesPath, target.directory, target[name]) : '',
    path.resolve(__dirname, '..', target.directory, target[name]),
    path.resolve(__dirname, '..', '..', target.directory, target[name])
  ];
  return candidates.find((target) => target && existsSync(target)) ?? null;
}
export function ffmpegPath(): string | null { return controlledMediaTool('ffmpeg'); }
export function ffprobePath(): string | null { return controlledMediaTool('ffprobe'); }

const processControllers = new Map<string, AbortController>();
export function run(command: string, args: string[], options: ProcessOptions & { jobId?: string } = {}): Promise<{ stdout: string; stderr: string }> {
  const controller = new AbortController();
  const jobSignal = mediaJobs.getStore()?.job.controller.signal;
  const signal = AbortSignal.any([controller.signal, ...(options.signal ? [options.signal] : []), ...(jobSignal ? [jobSignal] : [])]);
  if (options.jobId) processControllers.set(options.jobId, controller);
  return runProcess(command, args, { ...options, timeoutMs: options.timeoutMs ?? (options.jobId ? 0 : 15_000), signal })
    .finally(() => { if (options.jobId && processControllers.get(options.jobId) === controller) processControllers.delete(options.jobId); });
}
export function cancelJob(id: string): boolean {
  if (cancelOwnedJob(id)) return true;
  const controller = processControllers.get(id); if (controller) { controller.abort(); return true; }
  const child = running.get(id); if (!child) return false; terminateTree(child); return true;
}

function parseRate(rate: string | undefined): number { if (!rate) return 0; const values = rate.split('/').map(Number); const a = values[0] ?? 0; const b = values[1] ?? 1; return b ? a / b : 0; }
function numberOrUndefined(value: unknown): number | undefined { const number = Number(value); return Number.isFinite(number) ? number : undefined; }
function tags(stream: Record<string, unknown>): Record<string, string> { return (stream.tags as Record<string, string> | undefined) ?? {}; }
function disposition(stream: Record<string, unknown>): Record<string, number> { return (stream.disposition as Record<string, number> | undefined) ?? {}; }
function rotation(stream: Record<string, unknown>): number | undefined {
  const tagged = numberOrUndefined(tags(stream).rotate);
  if (tagged !== undefined) return tagged;
  const sideData = stream.side_data_list as Array<Record<string, unknown>> | undefined;
  return sideData?.map((entry) => numberOrUndefined(entry.rotation)).find((value) => value !== undefined);
}

export interface MediaProbe { format?: Record<string, unknown>; streams?: Array<Record<string, unknown>> }

export function sourceFromProbe(info: MediaProbe, base: Omit<SourceRecord, 'duration' | 'width' | 'height' | 'frameRate' | 'videoCodec' | 'audioCodec' | 'format' | 'waveformReady' | 'thumbnails' | 'subtitleStreams'>): SourceRecord {
  const streams = info.streams ?? [];
  const rawVideos = streams.filter((stream) => stream.codec_type === 'video' && disposition(stream).attached_pic !== 1);
  const rawAudio = streams.filter((stream) => stream.codec_type === 'audio');
  if (!rawVideos.length && !rawAudio.length) throw new Error('FFmpeg found no usable video or audio stream in this file.');
  const videos: MediaVideoStream[] = rawVideos.map((stream) => ({ index: Number(stream.index), codec: String(stream.codec_name ?? 'unknown'), width: Number(stream.width ?? 0), height: Number(stream.height ?? 0), frameRate: parseRate(String(stream.avg_frame_rate ?? stream.r_frame_rate ?? '0')), bitRate: numberOrUndefined(stream.bit_rate), duration: numberOrUndefined(stream.duration), timeBase: stream.time_base ? String(stream.time_base) : undefined, rotation: rotation(stream), language: tags(stream).language, title: tags(stream).title, isDefault: disposition(stream).default === 1 }));
  const audio: MediaAudioStream[] = rawAudio.map((stream) => ({ index: Number(stream.index), codec: String(stream.codec_name ?? 'unknown'), channels: Number(stream.channels ?? 0), sampleRate: Number(stream.sample_rate ?? 0), bitRate: numberOrUndefined(stream.bit_rate), duration: numberOrUndefined(stream.duration), language: tags(stream).language, title: tags(stream).title, isDefault: disposition(stream).default === 1 }));
  const primaryVideo = videos.find((stream) => stream.isDefault) ?? [...videos].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const primaryAudio = audio.find((stream) => stream.isDefault) ?? audio[0];
  const format = info.format ?? {};
  const duration = Number(format.duration ?? primaryVideo?.duration ?? primaryAudio?.duration ?? 0);
  const container = String(format.format_name ?? (path.extname(base.path).slice(1) || 'unknown'));
  return normaliseSourceRecord({
    ...base,
    duration: Number.isFinite(duration) ? duration : 0,
    mediaType: primaryVideo ? 'video' : 'audio', container, format: container,
    startTime: numberOrUndefined(format.start_time), timeBase: primaryVideo?.timeBase ?? (rawAudio.find((stream) => Number(stream.index) === primaryAudio?.index)?.time_base ? String(rawAudio.find((stream) => Number(stream.index) === primaryAudio?.index)?.time_base) : undefined), bitRate: numberOrUndefined(format.bit_rate),
    width: primaryVideo?.width ?? 0, height: primaryVideo?.height ?? 0, frameRate: primaryVideo?.frameRate ?? 0,
    videoCodec: primaryVideo?.codec ?? 'none', audioCodec: primaryAudio?.codec ?? 'none',
    videoStreams: videos, audioStreams: audio, primaryVideoStreamIndex: primaryVideo?.index, primaryAudioStreamIndex: primaryAudio?.index,
    language: primaryAudio?.language, waveformReady: false, thumbnails: [], thumbnailFrames: [], playbackMode: 'auto', playbackActive: 'original', playbackUrl: base.url,
    proxy: { path: '', url: '', status: 'missing' },
    subtitleStreams: streams.filter((stream) => stream.codec_type === 'subtitle').map((stream) => ({ index: Number(stream.index), language: tags(stream).language, title: tags(stream).title, codec: String(stream.codec_name ?? 'unknown') }))
  });
}

export async function fingerprintMedia(filePath: string): Promise<{ sizeBytes: number; fingerprint: string }> {
  const stat = await fs.stat(filePath);
  const sampleSize = Math.min(1024 * 1024, stat.size);
  const first = Buffer.alloc(sampleSize);
  const last = Buffer.alloc(sampleSize);
  const handle = await fs.open(filePath, 'r');
  try {
    await handle.read(first, 0, sampleSize, 0);
    await handle.read(last, 0, sampleSize, Math.max(0, stat.size - sampleSize));
  } finally { await handle.close(); }
  const fingerprint = createHash('sha256').update('claimspan-sampled-sha256-v1\0').update(String(stat.size)).update('\0').update(first).update(last).digest('hex');
  return { sizeBytes: stat.size, fingerprint };
}

async function availableCopiedMediaPath(projectPath: string, filename: string): Promise<string> {
  const mediaRoot = await safePath(projectPath, path.join(projectPath, 'media'));
  const preferred = portableName(filename);
  const extension = path.extname(preferred);
  const basename = path.basename(preferred, extension);
  for (let index = 1; index <= 10_000; index++) {
    const candidate = await safePath(projectPath, path.join(mediaRoot, index === 1 ? preferred : `${basename}-${index}${extension}`));
    if (!(await fs.lstat(candidate).catch(error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }))) return candidate;
  }
  throw new Error('No available project media filename could be allocated.');
}

export async function inspectMedia(filePath: string, kind: 'reference'|'copy', projectPath: string): Promise<SourceRecord> {
  return mediaJob(projectPath,undefined,'cache',()=>undefined,async()=>{
    const probe=ffprobePath(); if(!probe)throw new Error('Bundled ffprobe is unavailable.');
    let sourceStat;
    try { sourceStat = await fs.stat(filePath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Source Media file was not found. Locate the file and try again.');
      throw error;
    }
    if (!sourceStat.isFile()) throw new Error('Source Media must be a regular file.');
    let stagedPath='';
    try {
      if(kind==='copy') {
        await mediaCommit(projectPath,async()=>{
          const mediaRoot=await safePath(projectPath,path.join(projectPath,'media'));
          await ensureDir(mediaRoot);
          stagedPath=await safePath(projectPath,path.join(mediaRoot,`.claimspan-import-${randomUUID()}.partial`));
          const before=await fs.stat(filePath);
          await fs.copyFile(filePath,stagedPath,(await import('node:fs')).constants.COPYFILE_EXCL);
          const after=await fs.stat(filePath);
          if(before.size!==after.size || before.mtimeMs!==after.mtimeMs || before.ino!==after.ino)throw new Error('Source Media changed while it was being copied. Import it again.');
        });
      }
      const inspectedPath=stagedPath || filePath;
      const {stdout}=await run(probe,['-v','quiet','-print_format','json','-show_format','-show_streams',inspectedPath]);
      const identity=await fingerprintMedia(inspectedPath);
      return await mediaCommit(projectPath,async()=>{
        const mediaPath=kind==='copy' ? await availableCopiedMediaPath(projectPath,path.basename(filePath)) : filePath;
        if(stagedPath) { await fs.rename(stagedPath,mediaPath); stagedPath=''; }
        const source=sourceFromProbe(JSON.parse(stdout),{kind,originalPath:filePath,originalFilename:path.basename(filePath),path:mediaPath,url:pathToFileURL(mediaPath).href,exists:true,sizeBytes:identity.sizeBytes,fingerprint:identity.fingerprint,fingerprintStrategy:'sampled-sha256-v1'});
        await documentWriteJson(await safePath(projectPath,path.join(projectPath,'media/source.json')),source);
        invalidateProject(projectPath); // Cancel obsolete source work within the same commit lock.
        return source;
      });
    } finally { if(stagedPath) await fs.rm(stagedPath,{force:true}).catch(()=>undefined); }
  });
}
export const inspectVideo = inspectMedia;

export async function ensureCacheDirectories(projectPath: string): Promise<void> {
  await mediaCommit(projectPath,()=>Promise.all(['proxy', 'waveform', 'thumbnails', 'transcription', 'media-index', 'temp'].map((folder) => safePath(projectPath,path.join(projectPath,'cache',folder)).then(ensureDir))).then(()=>undefined));
}

async function updateSource(projectPath: string, patch: Partial<SourceRecord>): Promise<SourceRecord> {
  return mediaCommit(projectPath, async () => {
  const target = path.join(projectPath, 'media', 'source.json');
  const current = await readJson<SourceRecord | null>(target, null);
  if (!current) throw new Error('Source Media is not configured.');
  const next = normaliseSourceRecord({ ...current, ...patch });
  await writeJson(target, next);
  return next;
  });
}

function waveformBuckets(duration: number, frames: number): Record<keyof WaveformLevels, number> {
  return { overview: Math.min(frames, 12_000, Math.max(1_000, Math.ceil(duration * 4))), medium: Math.min(frames, 48_000, Math.max(4_000, Math.ceil(duration * 8))), detail: Math.min(frames, 192_000, Math.max(12_000, Math.ceil(duration * 20))) };
}

async function persistWaveform(projectPath: string, source: SourceRecord, levels: WaveformLevels): Promise<void> {
  await mediaCommit(projectPath, async () => {
    const target = path.join(projectPath, 'media', 'source.json');
    const current = await readJson<SourceRecord | null>(target, null);
    if (!current) throw new Error('Source Media is not configured.');
    const directory = path.join(projectPath, 'cache', 'waveform');
    await Promise.all([
      documentWriteJson(path.join(projectPath, 'cache', 'waveform.json'), levels.overview),
      ...(['overview', 'medium', 'detail'] as const).map(key => documentWriteJson(path.join(directory, `${key}.json`), levels[key])),
      documentWriteJson(path.join(directory, 'metadata.json'), { version: WAVEFORM_CACHE_VERSION, fingerprint: source.fingerprint, duration: source.duration, sizes: Object.fromEntries(Object.entries(levels).map(([key, values]) => [key, values.length])) }),
      documentWriteJson(target, { ...current, waveformReady: true })
    ]);
  });
}

export async function generateWaveform(projectPath: string, source: SourceRecord, sink: EventSink): Promise<void> { return mediaJob(projectPath,source,'waveform',sink,emit=>generateWaveformOwned(projectPath,source,emit)); }

async function generateWaveformOwned(projectPath: string, source: SourceRecord, sink: EventSink): Promise<void> {
  const ffmpeg = ffmpegPath(); if (!ffmpeg) throw new Error('FFmpeg unavailable');
  const id = `waveform-${Date.now()}`; sink({ id, type: 'waveform', status: 'started', progress: 0, message: 'Analyzing audio' });
    await ensureCacheDirectories(projectPath);
    if (source.audioCodec === 'none' || source.audioStreams?.length === 0) { await persistWaveform(projectPath, source, { overview: [], medium: [], detail: [] }); sink({ id, type: 'waveform', status: 'complete', progress: 1, message: 'Source has no audio stream' }); return; }
    // Measure peaks before reducing time resolution; downsampling audio itself
    // to a display rate low-pass filters away speech/music. Keep channels apart
    // until absolute magnitude to avoid cancelling antiphase stereo evidence.
    let channels = source.audioStreams?.find(stream => stream.index === source.primaryAudioStreamIndex)?.channels ?? source.audioStreams?.[0]?.channels;
    if (!channels) {
      const probe = ffprobePath(); if (!probe) throw new Error('ffprobe unavailable');
      const info = JSON.parse((await run(probe, ['-v', 'quiet', '-print_format', 'json', '-show_streams', source.path])).stdout) as MediaProbe;
      const stream = info.streams?.find(stream => source.primaryAudioStreamIndex === undefined ? stream.codec_type === 'audio' : stream.index === source.primaryAudioStreamIndex);
      channels = Number(stream?.channels);
    }
    if (!Number.isInteger(channels) || !channels || channels < 1 || channels > 64) throw new Error('Invalid audio channel count for waveform analysis.');
    const rate = 48_000; const expectedSamples = Math.max(1, Math.round(source.duration * rate)); const sizes = waveformBuckets(source.duration, expectedSamples);
    const levels: WaveformLevels = { overview: Array(sizes.overview).fill(0), medium: Array(sizes.medium).fill(0), detail: Array(sizes.detail).fill(0) };
    let sampleIndex = 0; let remainder: Buffer<ArrayBufferLike> = Buffer.alloc(0); let lastProgress = 0;
    const frameBytes = channels * 4;
    await run(ffmpeg, ['-v', 'error', '-i', source.path, '-map', `0:${source.primaryAudioStreamIndex ?? 'a:0'}`, '-vn', '-af', `aresample=${rate}:async=1:first_pts=0`, '-ar', String(rate), '-f', 'f32le', 'pipe:1'], {jobId:id,collectStdout:false,onBinary:(chunk:Buffer)=>{
        const buffer = remainder.length ? Buffer.concat([remainder, chunk]) : chunk; const usable = buffer.length - (buffer.length % frameBytes);
        for (let offset = 0; offset < usable; offset += frameBytes) {
          let peak = 0;
          for (let channel = 0; channel < channels!; channel++) { const sample = buffer.readFloatLE(offset + channel * 4); if (!Number.isFinite(sample)) throw new Error('Invalid decoded audio sample.'); peak = Math.max(peak, Math.min(1, Math.abs(sample))); }
          for (const key of ['overview', 'medium', 'detail'] as const) { const bucket = Math.min(levels[key].length - 1, Math.floor(sampleIndex * levels[key].length / expectedSamples)); if (peak > levels[key][bucket]) levels[key][bucket] = peak; }
          sampleIndex++;
        }
        remainder = buffer.subarray(usable);
        const progress = Math.min(.99, sampleIndex / expectedSamples); if (progress - lastProgress >= .02) { lastProgress = progress; sink({ id, type: 'waveform', status: 'progress', progress }); }
    }});

    for (const key of ['overview', 'medium', 'detail'] as const) levels[key] = levels[key].map((value) => Number(value.toFixed(4)));
    await persistWaveform(projectPath, source, levels);
    sink({ id, type: 'waveform', status: 'complete', progress: 1, message: 'Waveform ready' });
}

export async function generateThumbnails(projectPath: string, source: SourceRecord, sink: EventSink, range?: { start: number; end: number }): Promise<SourceRecord> { return mediaJob(projectPath,source,'thumbnail',sink,emit=>generateThumbnailsOwned(projectPath,source,emit,range)); }

async function generateThumbnailsOwned(projectPath: string, source: SourceRecord, sink: EventSink, range?: { start: number; end: number }): Promise<SourceRecord> {
  const previous = thumbnailJobs.get(projectPath);
  const cacheOperation = cacheOperations.get(projectPath);
  const job = (previous ?? Promise.resolve(source))
    .catch(() => source)
    .then(async () => {
      await cacheOperation?.catch(() => undefined);
      return generateThumbnailsUnlocked(projectPath, source, sink, range);
    });
  thumbnailJobs.set(projectPath, job);
  try { return await job; }
  finally { if (thumbnailJobs.get(projectPath) === job) thumbnailJobs.delete(projectPath); }
}

async function generateThumbnailsUnlocked(projectPath: string, source: SourceRecord, sink: EventSink, range?: { start: number; end: number }): Promise<SourceRecord> {
  const ffmpeg = ffmpegPath(); if (!ffmpeg || source.mediaType === 'audio') return source;
  await ensureCacheDirectories(projectPath);
  const id = `thumbnail-${Date.now()}`; sink({ id, type: 'thumbnail', status: 'started', progress: 0 });
  const frameMargin = Math.max(.05, 2 / Math.max(1, source.frameRate || 25));
  const lastDecodableTime = Math.max(0, source.duration - frameMargin);
  const start = Math.max(0, Math.min(lastDecodableTime, range?.start ?? 0)); const end = Math.max(start, Math.min(lastDecodableTime, range?.end ?? Math.min(lastDecodableTime, 60)));
  const span = Math.max(.001, end - start); const times = Array.from({ length: 6 }, (_, index) => Math.min(source.duration, start + span * index / 5));
  const saved = normaliseSourceRecord(await readJson<SourceRecord>(path.join(projectPath, 'media', 'source.json'), source));
  const frames = [...(saved.thumbnailFrames ?? [])]; const tolerance = Math.max(.25, span / 18);
  try {
    for (let index = 0; index < times.length; index++) {
      if (frames.some((frame) => Math.abs(frame.time - times[index]) <= tolerance)) { sink({ id, type: 'thumbnail', status: 'progress', progress: (index + 1) / times.length }); continue; }
      const target = path.join(projectPath, 'cache', 'thumbnails', `thumb-${String(Math.round(times[index] * 1000)).padStart(10, '0')}.jpg`);
      const partial = `${target}.${randomUUID()}.partial.jpg`;
      try {
        await run(ffmpeg, ['-y', '-ss', String(times[index]), '-i', source.path, '-map', `0:${source.primaryVideoStreamIndex ?? 'v:0'}`, '-frames:v', '1', '-vf', 'scale=240:-2', '-q:v', '4', partial]);
        if (!(await fs.stat(partial).then((stat) => stat.isFile() && stat.size > 0).catch(() => false))) {
          sink({ id, type: 'thumbnail', status: 'progress', progress: (index + 1) / times.length });
          continue;
        }
        await mediaCommit(projectPath,()=>fs.rename(partial,target));
      } finally {
        await fs.rm(partial, { force: true });
      }
      frames.push({ time: times[index], url: pathToFileURL(target).href }); sink({ id, type: 'thumbnail', status: 'progress', progress: (index + 1) / times.length });
    }
    frames.sort((a, b) => a.time - b.time); const next = await updateSource(projectPath, { thumbnails: frames.map((frame) => frame.url), thumbnailFrames: frames });
    sink({ id, type: 'thumbnail', status: 'complete', progress: 1, data: next }); return next;
  } catch (error) { sink({ id, type: 'thumbnail', status: 'failed', message: error instanceof Error ? error.message : String(error) }); return saved; }
}

export async function buildProxy(projectPath: string, sourceInput: SourceRecord, sink: EventSink): Promise<SourceRecord> { return mediaJob(projectPath,sourceInput,'proxy',sink,emit=>buildProxyOwned(projectPath,sourceInput,emit)); }

export const PROXY_PROFILE_VERSION = 2;

export function proxyFailureMessage(error: unknown): string {
  if (error instanceof ProcessExitError && error.signal) return 'Proxy generation was interrupted before completion. The original Source Media is unchanged; choose Build proxy to try again.';
  return error instanceof Error ? error.message : String(error);
}

async function buildProxyOwned(projectPath: string, sourceInput: SourceRecord, sink: EventSink): Promise<SourceRecord> {
  const ffmpeg = ffmpegPath(); if (!ffmpeg) throw new Error('FFmpeg unavailable');
  const source = normaliseSourceRecord(sourceInput); const id = `proxy-${Date.now()}`; await ensureCacheDirectories(projectPath);
  const previousProxy = source.proxy; const previousProxyHealthy = await usableProxy(projectPath, source);
  const output = path.join(projectPath, 'cache', 'proxy', `playback-v2-${randomUUID()}.mp4`); const partial = `${output}.partial.mp4`;
  const profile = { profileVersion: PROXY_PROFILE_VERSION, videoCodec: source.mediaType === 'audio' ? undefined : 'h264' as const, audioCodec: 'aac' as const, maxHeight: source.mediaType === 'audio' ? undefined : 480 };
  if (!previousProxyHealthy) await updateSource(projectPath, { proxy: { path: output, url: pathToFileURL(output).href, status: 'building', sourceFingerprint: source.fingerprint, ...profile } });
  sink({ id, type: 'proxy', status: 'started', progress: 0, message: 'Building optimized 480p H.264/AAC playback proxy' });
  try {
    const disk = await fs.statfs(path.dirname(output)); const available = Number(disk.bavail) * Number(disk.bsize); const estimated = Math.max(48 * 1024 * 1024, source.duration * (source.mediaType === 'audio' ? 16_000 : 180_000));
    if (available < estimated * 1.1) throw new Error(`Not enough free disk space for the playback proxy (approximately ${Math.ceil(estimated / 1024 / 1024)} MB required).`);
    let progressText = '';
    const common = ['-y', '-i', source.path, '-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn'];
    const videoFilter = `scale=w=min(854\\,iw):h=min(480\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2${source.frameRate > 30.001 ? ',fps=30' : ''}`;
    const args = source.mediaType === 'audio'
      ? [...common, '-map', `0:${source.primaryAudioStreamIndex ?? 'a:0'}`, '-vn', '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4']
      : [...common, '-map', `0:${source.primaryVideoStreamIndex ?? 'v:0'}`, '-map', `0:${source.primaryAudioStreamIndex ?? 'a:0'}?`, '-vf', videoFilter, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-profile:v', 'main', '-level:v', '3.1', '-pix_fmt', 'yuv420p', '-g', '120', '-keyint_min', '24', '-sc_threshold', '0', '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4'];
    await run(ffmpeg, [...args, '-progress', 'pipe:2', '-nostats', partial], { jobId: id, onStderr: (text) => { progressText = (progressText + text).slice(-8192); const matches = [...progressText.matchAll(/out_time_ms=(\d+)/g)]; const last = matches.at(-1); if (last && source.duration > 0) sink({ id, type: 'proxy', status: 'progress', progress: Math.min(.99, Number(last[1]) / 1_000_000 / source.duration) }); } });
    await mediaCommit(projectPath,()=>fs.rename(partial,output)); const stat = await fs.stat(output);
    const proxy = { path: output, url: pathToFileURL(output).href, status: 'ready' as const, createdAt: new Date().toISOString(), sourceFingerprint: source.fingerprint, sizeBytes: stat.size, ...profile };
    const active = selectPlaybackSource({ ...source, proxy }, source.playbackMode ?? 'auto', true); const next = await updateSource(projectPath, { proxy, playbackActive: active, playbackUrl: active === 'proxy' ? proxy.url : source.url });
    const obsolete = previousProxy?.path && previousProxy.path !== output ? await safePath(projectPath, previousProxy.path).catch(() => undefined) : undefined;
    if (obsolete && path.dirname(obsolete) === path.join(projectPath, 'cache', 'proxy')) await fs.rm(obsolete, { force: true }).catch(() => undefined);
    await fs.rm(path.join(projectPath, 'cache', 'proxy', 'playback.webm'), { force: true });
    sink({ id, type: 'proxy', status: 'complete', progress: 1, message: 'Playback proxy ready', data: next }); return next;
  } catch (error) {
    await fs.rm(partial, { force: true }).catch(() => undefined); const message = proxyFailureMessage(error);
    const fallbackProxy = previousProxyHealthy && previousProxy ? previousProxy : { path: output, url: pathToFileURL(output).href, status: 'failed' as const, sourceFingerprint: source.fingerprint, error: message, ...profile };
    const fallbackActive = previousProxyHealthy && source.playbackMode !== 'original' ? 'proxy' as const : 'original' as const;
    const next = await updateSource(projectPath, { proxy: fallbackProxy, playbackActive: fallbackActive, playbackUrl: fallbackActive === 'proxy' ? previousProxy!.url : source.url });
    sink({ id, type: 'proxy', status: 'failed', message, data: next }); throw error;
  }
}

const proxyChecks=new Map<string,boolean>();
export async function usableProxy(root:string,source:SourceRecord):Promise<boolean> {
  if(!source.proxy?.path || source.proxy.status!=='ready' || source.proxy.sourceFingerprint!==source.fingerprint || source.proxy.profileVersion!==PROXY_PROFILE_VERSION)return false;
  try {
    const target=await safePath(root,source.proxy.path),stat=await fs.stat(target);
    if(!stat.isFile() || stat.size<32 || source.proxy.sizeBytes!==undefined && stat.size!==source.proxy.sizeBytes)return false;
    const key=target+'|'+stat.size+'|'+stat.mtimeMs+'|'+stat.ctimeMs+'|'+source.fingerprint;
    if(proxyChecks.has(key))return proxyChecks.get(key)!;
    const probe=ffprobePath();if(!probe)return false;
    const result=await runProcess(probe,['-v','error','-show_format','-show_streams','-of','json',target],{timeoutMs:5000,maxOutputBytes:256*1024});
    const data=JSON.parse(result.stdout);const duration=Number(data.format?.duration); const streams = Array.isArray(data.streams) ? data.streams as Array<{codec_type?:string;codec_name?:string;height?:number;avg_frame_rate?:string}> : [];
    const video = streams.find((x)=>x.codec_type==='video'); const audio = streams.find((x)=>x.codec_type==='audio');
    const codecValid = source.mediaType === 'audio' ? !video && audio?.codec_name === 'aac' : video?.codec_name === 'h264' && Number(video.height) <= 480 && parseRate(video.avg_frame_rate) <= 30.01 && (!audio || audio.codec_name === 'aac');
    const valid=Number.isFinite(duration)&&duration>0&&Math.abs(duration-source.duration)<Math.max(1,source.duration*.01)&&codecValid;
    if(proxyChecks.size>=64)proxyChecks.delete(proxyChecks.keys().next().value!);proxyChecks.set(key,valid);return valid;
  }catch{return false;}
}
export async function reportPlaybackFailure(projectPath:string):Promise<SourceRecord> {
  return projectQueue(projectPath,async()=>{
    const source=await readJson<SourceRecord|null>(await safePath(projectPath,path.join(projectPath,'media/source.json')),null);
    if(!source)throw new Error('Source Media is not configured.');
    return updateSource(projectPath,{proxy:{...(source.proxy??{path:'',url:''}),status:'failed',error:'Playback failed. Rebuild the disposable proxy.'},playbackActive:'original',playbackUrl:source.url,playbackMode:'original'});
  });
}
export async function setPlaybackMode(projectPath:string,mode:PlaybackMode):Promise<SourceRecord> {
  return projectQueue(projectPath,async()=>{
    const saved=await readJson<SourceRecord|null>(await safePath(projectPath,path.join(projectPath,'media/source.json')),null);
    if(!saved)throw new Error('Source Media is not configured.');
    const source=normaliseSourceRecord(saved),healthy=await usableProxy(projectPath,source);
    const proxy=source.proxy?.status==='ready'&&!healthy?{...source.proxy,status:'failed' as const,error:'Proxy is missing, stale or damaged. Rebuild it.'}:source.proxy;
    const active=selectPlaybackSource({...source,proxy},mode,healthy);
    return updateSource(projectPath,{proxy,playbackMode:mode,playbackActive:active,playbackUrl:active==='proxy'?proxy?.url:source.url});
  });
}

async function directoryBytes(folder: string): Promise<number> { let total = 0; try { for (const entry of await fs.readdir(folder, { withFileTypes: true })) { const target = path.join(folder, entry.name); if (entry.isDirectory()) total += await directoryBytes(target); else if (entry.isFile()) total += (await fs.stat(target)).size; } } catch { /* missing cache is empty */ } return total; }

export async function cacheReport(projectPath: string): Promise<CacheReport> {
  await ensureCacheDirectories(projectPath); const root = path.join(projectPath, 'cache'); const source = await readJson<SourceRecord | null>(path.join(projectPath, 'media', 'source.json'), null);
  const [proxyBytes, waveformDirectoryBytes, legacyWaveformBytes, thumbnailBytes, transcriptionBytes, mediaIndexBytes, tempBytes] = await Promise.all([
    directoryBytes(path.join(root, 'proxy')), directoryBytes(path.join(root, 'waveform')), fs.stat(path.join(root, 'waveform.json')).then((stat) => stat.size).catch(() => 0),
    directoryBytes(path.join(root, 'thumbnails')), directoryBytes(path.join(root, 'transcription')), directoryBytes(path.join(root, 'media-index')), directoryBytes(path.join(root, 'temp'))
  ]);
  const waveformBytes = waveformDirectoryBytes + legacyWaveformBytes;
  return { totalBytes: proxyBytes + waveformBytes + thumbnailBytes + transcriptionBytes + mediaIndexBytes + tempBytes, proxyBytes, waveformBytes, thumbnailBytes, transcriptionBytes, mediaIndexBytes, tempBytes, proxyStatus: source?.proxy?.status ?? 'missing', cachePath: root };
}

export async function clearCache(projectPath:string):Promise<CacheReport> {
  return projectQueue(projectPath,async()=>{
    await checkProject(projectPath); invalidateProject(projectPath);
    const root=await safePath(projectPath,path.join(projectPath,'cache'));
    for(const folder of ['proxy','waveform','thumbnails','transcription','media-index','temp']) await fs.rm(await safePath(root,path.join(root,folder)),{recursive:true,force:true});
    await fs.rm(await safePath(root,path.join(root,'waveform.json')),{force:true});
    await ensureCacheDirectories(projectPath);
    const source=await readJson<SourceRecord|null>(path.join(projectPath,'media/source.json'),null);
    if(source)await updateSource(projectPath,{waveformReady:false,thumbnails:[],thumbnailFrames:[],proxy:{path:'',url:'',status:'missing'},playbackActive:'original',playbackUrl:source.url});
    return cacheReport(projectPath);
  });
}

export async function exportClip(input: { projectPath: string; sourcePath?: string; start: number; end: number; filename: string; quality: 'high' | 'balanced' | 'compact'; segmentId?: string }, sink: EventSink): Promise<ClipRecord> { return mediaJob(input.projectPath,undefined,'clip',sink,emit=>exportClipOwned(input,emit),input.segmentId); }

async function exportClipOwned(input: { projectPath: string; sourcePath?: string; start: number; end: number; filename: string; quality: 'high' | 'balanced' | 'compact'; segmentId?: string }, sink: EventSink): Promise<ClipRecord> {
  const ffmpeg = ffmpegPath(); if (!ffmpeg) throw new Error('FFmpeg unavailable');
  if (input.segmentId && !/^SEG-\d+$/.test(input.segmentId)) throw new Error('Invalid segment ID.');
  const source = await readJson<SourceRecord | null>(path.join(input.projectPath, 'media', 'source.json'), null); if (!source?.path || !(await fs.stat(source.path).catch(() => null))) throw new Error('The original Source Media is missing. Relink it before export.');
  const audioOnly = (source.mediaType ?? (source.width > 0 ? 'video' : 'audio')) === 'audio'; const requestedName = path.basename(input.filename); const filename = audioOnly ? `${path.basename(requestedName, path.extname(requestedName))}.m4a` : `${path.basename(requestedName, path.extname(requestedName))}.mp4`;
  if (!Number.isFinite(input.start) || !Number.isFinite(input.end) || input.start<0 || input.end<=input.start || input.end>source.duration+.01) throw new Error('Invalid clip range.');
  if (input.segmentId) validateSegment(await readJson(await safePath(input.projectPath,path.join(input.projectPath,'segments',input.segmentId,'segment.json')),null),input.segmentId);
  const id = `clip-${randomUUID()}`; const outputRoot = input.segmentId ? path.join(input.projectPath, 'segments', input.segmentId, 'clips') : path.join(input.projectPath, 'clips'); const output = await safePath(input.projectPath,path.join(outputRoot,portableName(filename,true))); const partial = `${output}.partial`; await mediaCommit(input.projectPath,()=>ensureDir(path.dirname(output)));
  const qscale = input.quality === 'high' ? '2' : input.quality === 'balanced' ? '4' : '8'; const duration = input.end - input.start;
  sink({ id, type: 'clip', status: 'started', progress: 0, segmentId: input.segmentId });
  let buffered = '';
  try {
    const encode = audioOnly ? ['-map', `0:${source.primaryAudioStreamIndex ?? 'a:0'}`, '-vn', '-c:a', 'aac', '-b:a', '192k', '-f', 'ipod'] : ['-map', `0:${source.primaryVideoStreamIndex ?? 'v:0'}`, '-map', `0:${source.primaryAudioStreamIndex ?? 'a:0'}?`, '-c:v', 'mpeg4', '-q:v', qscale, '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', '-f', 'mp4'];
    await run(ffmpeg, ['-y', '-ss', input.start.toFixed(6), '-i', source.path, '-t', duration.toFixed(6), ...encode, '-progress', 'pipe:2', '-nostats', partial], {
      jobId: id, onStderr: (text) => { buffered = (buffered + text).slice(-8192); const matches = [...buffered.matchAll(/out_time_ms=(\d+)/g)]; const last = matches.at(-1); if (last) sink({ id, type: 'clip', status: 'progress', progress: Math.min(1, Number(last[1]) / 1_000_000 / duration), segmentId: input.segmentId }); }
    });
    await mediaCommit(input.projectPath,()=>fs.rename(partial,output));
    const record: ClipRecord = { id: `clip-${Date.now()}`, path: output, filename: path.basename(output), createdAt: new Date().toISOString(), start: input.start, end: input.end };
    sink({ id, type: 'clip', status: 'complete', progress: 1, segmentId: input.segmentId, data: record }); return record;
  } catch (error) { sink({ id, type: 'clip', status: 'failed', message: error instanceof Error ? error.message : String(error), segmentId: input.segmentId }); throw error; } finally { await fs.rm(partial,{force:true}).catch(()=>undefined); }
}

export async function deleteClip(projectPath: string, clipPath: string): Promise<void> {
  return projectQueue(projectPath,async()=>{await checkProject(projectPath);
  const resolved = path.resolve(clipPath); const projectRoot = path.resolve(projectPath); const relative = path.relative(projectRoot, resolved); const parts = relative.split(path.sep); const globalClip = parts[0] === 'clips' && parts.length >= 2; const segmentClip = parts[0] === 'segments' && /^SEG-\d+$/.test(parts[1] ?? '') && parts[2] === 'clips' && parts.length >= 4; if (relative.startsWith('..') || path.isAbsolute(relative) || (!globalClip && !segmentClip)) throw new Error('Refusing to delete a file outside a project clip folder.');
  await safePath(projectPath,resolved); await ensureDir(await safePath(projectPath,path.join(projectPath,'.trash')));
  const trash = path.join(projectPath, '.trash', `${path.basename(clipPath)}-${Date.now()}-${randomUUID()}`); await fs.rename(resolved, trash);
  });
}

export async function writeSrt(projectPath: string, chunks: Array<{ text: string; start: number; end: number }>): Promise<void> {
  const stamp = (time: number) => {
    finite(time, 'subtitle timestamp');
    // Round once, before decomposition, so 59.9999 becomes 00:01:00,000.
    const total = Math.round(time * 1000);
    const h = Math.floor(total / 3_600_000), m = Math.floor(total / 60_000) % 60, s = Math.floor(total / 1000) % 60, ms = total % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  };
  for (const chunk of chunks) if (chunk.end < chunk.start) throw new Error('Subtitle end precedes its start.');
  await atomicWrite(path.join(projectPath, 'transcript', 'transcript.srt'), chunks.map((chunk, index) => `${index + 1}\n${stamp(chunk.start)} --> ${stamp(chunk.end)}\n${chunk.text}\n`).join('\n'));
}
