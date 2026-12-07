import type { ActivePlaybackSource, PlaybackMode, SourceRecord } from '../shared/types';

export const WAVEFORM_CACHE_VERSION = 2;

const BROWSER_VIDEO_CODECS = new Set(['h264', 'avc1', 'vp8', 'vp9', 'av1']);
const BROWSER_AUDIO_CODECS = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le']);
const BROWSER_CONTAINERS = new Set(['mov,mp4,m4a,3gp,3g2,mj2', 'matroska,webm', 'mp3', 'ogg', 'wav', 'flac']);

/** Normalises v1/v2 video records without discarding any legacy fields. */
export function normaliseSourceRecord(source: SourceRecord): SourceRecord {
  const mediaType = source.mediaType ?? ((source.videoCodec && source.videoCodec !== 'none' && source.width > 0) ? 'video' : 'audio');
  const playbackMode = source.playbackMode ?? 'auto';
  const proxyReady = source.proxy?.status === 'ready' && Boolean(source.proxy.path);
  const playbackActive = selectPlaybackSource({ ...source, mediaType, playbackMode }, playbackMode, proxyReady);
  const playbackUrl = playbackActive === 'proxy' ? (source.proxy?.url ?? source.url) : source.url;
  return {
    ...source,
    mediaType,
    container: source.container ?? source.format,
    playbackMode,
    playbackActive,
    playbackUrl,
    videoStreams: source.videoStreams ?? (mediaType === 'video' ? [{ index: 0, codec: source.videoCodec, width: source.width, height: source.height, frameRate: source.frameRate, isDefault: true }] : []),
    audioStreams: source.audioStreams ?? (source.audioCodec !== 'none' ? [{ index: mediaType === 'video' ? 1 : 0, codec: source.audioCodec, channels: 0, sampleRate: 0, isDefault: true }] : []),
    primaryVideoStreamIndex: mediaType === 'video' ? (source.primaryVideoStreamIndex ?? source.videoStreams?.[0]?.index ?? 0) : undefined,
    primaryAudioStreamIndex: source.audioCodec !== 'none' ? (source.primaryAudioStreamIndex ?? source.audioStreams?.[0]?.index ?? (mediaType === 'video' ? 1 : 0)) : undefined,
    thumbnailFrames: source.thumbnailFrames ?? source.thumbnails.map((url, index) => ({ time: source.thumbnails.length <= 1 ? 0 : source.duration * index / (source.thumbnails.length - 1), url }))
  };
}

/** Auto mode considers decoder/container complexity, never source length or file size alone. */
export function shouldUseProxy(source: SourceRecord): boolean {
  const media = normaliseSourceRecordWithoutSelection(source);
  if (media.mediaType === 'audio') return !BROWSER_AUDIO_CODECS.has(media.audioCodec.toLowerCase()) || !BROWSER_CONTAINERS.has((media.container ?? media.format).toLowerCase());
  const codec = media.videoCodec.toLowerCase();
  const container = (media.container ?? media.format).toLowerCase();
  const decodeHeavy = !BROWSER_VIDEO_CODECS.has(codec) || media.width > 1920 || media.height > 1200 || (media.bitRate ?? 0) > 25_000_000;
  return decodeHeavy || !BROWSER_CONTAINERS.has(container);
}

function normaliseSourceRecordWithoutSelection(source: SourceRecord): SourceRecord {
  return {
    ...source,
    mediaType: source.mediaType ?? ((source.videoCodec && source.videoCodec !== 'none' && source.width > 0) ? 'video' : 'audio'),
    container: source.container ?? source.format
  };
}

export function selectPlaybackSource(source: SourceRecord, mode: PlaybackMode, proxyReady = source.proxy?.status === 'ready'): ActivePlaybackSource {
  if (mode === 'original') return 'original';
  if (mode === 'proxy') return proxyReady ? 'proxy' : 'original';
  return proxyReady && shouldUseProxy(source) ? 'proxy' : 'original';
}

export function clipExtension(source: SourceRecord): 'mp4' | 'm4a' {
  return (source.mediaType ?? (source.width > 0 ? 'video' : 'audio')) === 'audio' ? 'm4a' : 'mp4';
}

export function sourceMediaLabel(source: SourceRecord | null): string {
  if (!source) return 'Source Media';
  return (source.mediaType ?? (source.width > 0 ? 'video' : 'audio')) === 'audio' ? 'Source Audio' : 'Source Video + Audio';
}
