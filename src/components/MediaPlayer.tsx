import type { MutableRefObject } from 'react';
import { AudioLines, Maximize2, Minimize2, Pause, Play, SkipBack, SkipForward, Volume2 } from 'lucide-react';
import type { SourceRecord } from '../shared/types';
import { clamp, formatTime } from '../lib/time';

const PLAYBACK_RATES = [.5, .75, 1, 1.25, 1.5, 2, 2.5, 3];

interface Props {
  source: SourceRecord;
  currentTime: number;
  playing: boolean;
  volume: number;
  rate: number;
  fullscreen: boolean;
  mediaRef: MutableRefObject<HTMLMediaElement | null>;
  onCurrentTime: (time: number) => void;
  onPlaying: (playing: boolean) => void;
  onSeek: (time: number) => void;
  onTogglePlayback: () => void;
  onVolume: (volume: number) => void;
  onRate: (rate: number) => void;
  onToggleFullscreen: () => void;
  onPlaybackFailure: () => void;
}

export function MediaPlayer({ source, currentTime, playing, volume, rate, fullscreen, mediaRef, onCurrentTime, onPlaying, onSeek, onTogglePlayback, onVolume, onRate, onToggleFullscreen, onPlaybackFailure }: Props) {
  const bindMedia = (node: HTMLMediaElement | null) => { mediaRef.current = node; };
  const alignPlayhead = () => { if (mediaRef.current) mediaRef.current.currentTime = currentTime; };

  return <section className={`player-strip docked-player ${source.mediaType === 'audio' ? 'audio-source' : ''}`} aria-label="Source media player">
    <div className={`video-frame ${fullscreen ? 'video-fullscreen-active' : ''}`}>
      {source.mediaType === 'audio'
        ? <><audio ref={bindMedia} src={source.playbackUrl ?? source.url} onLoadedMetadata={alignPlayhead} onError={onPlaybackFailure} onTimeUpdate={(event) => onCurrentTime(event.currentTarget.currentTime)} onPlay={() => onPlaying(true)} onPause={() => onPlaying(false)} /><div className="audio-source-hero"><AudioLines size={42}/><strong>{source.originalFilename}</strong><span>Audio-only Source Media · waveform navigation</span></div></>
        : <video ref={bindMedia} src={source.playbackUrl ?? source.url} onLoadedMetadata={alignPlayhead} onDoubleClick={onToggleFullscreen} onError={onPlaybackFailure} onTimeUpdate={(event) => onCurrentTime(event.currentTarget.currentTime)} onPlay={() => onPlaying(true)} onPause={() => onPlaying(false)} />}
      {source.mediaType !== 'audio' && <button type="button" className="video-fullscreen-button" aria-label="View video full screen" title="Full screen (F or double-click)" onClick={onToggleFullscreen}><Maximize2 size={18} /></button>}
      {source.mediaType !== 'audio' && <div className="video-fullscreen-controls"><input className="video-navigation" type="range" min="0" max={source.duration} step=".01" value={clamp(currentTime, 0, source.duration)} aria-label="Media position" onChange={(event) => onSeek(Number(event.target.value))} /><div className="video-fullscreen-controls-row"><button type="button" className="video-control-button" aria-label={playing ? 'Pause' : 'Play'} onClick={onTogglePlayback}>{playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}</button><span className="video-fullscreen-time">{formatTime(currentTime, true)} <small>/ {formatTime(source.duration, true)}</small></span><label className="video-fullscreen-speed"><span>Speed</span><select aria-label="Playback speed" value={rate} onChange={(event) => onRate(Number(event.target.value))}>{PLAYBACK_RATES.map((value) => <option key={value} value={value}>{value}×</option>)}</select></label><button type="button" className="video-control-button" aria-label="Exit full screen" title="Exit full screen (Esc)" onClick={onToggleFullscreen}><Minimize2 size={21} /></button></div></div>}
    </div>
    <div className="playback">
      <div className="playback-main"><button className="icon-button" aria-label="Skip back 5 seconds" title="Back 5 seconds" onClick={() => onSeek(currentTime - 5)}><SkipBack size={14} /></button><button className="play-button" aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause' : 'Play'} onClick={onTogglePlayback}>{playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}</button><button className="icon-button" aria-label="Skip forward 5 seconds" title="Forward 5 seconds" onClick={() => onSeek(currentTime + 5)}><SkipForward size={14} /></button><span className="time-readout">{formatTime(currentTime, true)} <small>/ {formatTime(source.duration, true)}</small></span></div>
      <div className="playback-secondary"><Volume2 size={13} /><input aria-label="Volume" type="range" min="0" max="1" step=".05" value={volume} onChange={(event) => onVolume(Number(event.target.value))} /><select aria-label="Playback speed" value={rate} onChange={(event) => onRate(Number(event.target.value))}>{PLAYBACK_RATES.map((value) => <option key={value} value={value}>{value}×</option>)}</select></div>
    </div>
  </section>;
}
