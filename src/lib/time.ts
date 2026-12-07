export function clamp(value: number, min: number, max: number): number { return Math.min(max, Math.max(min, value)); }

export function formatTime(seconds: number, precise = false): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalMillis = Math.round(safe * 1000);
  const totalSeconds = Math.floor(totalMillis / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const whole = totalSeconds % 60;
  const millis = totalMillis % 1000;
  const ss = String(whole).padStart(2, '0');
  const prefix = hours > 0 ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}` : String(minutes).padStart(2, '0');
  return `${prefix}:${ss}${precise ? `.${String(millis).padStart(3, '0')}` : ''}`;
}

export function parseTime(value: string): number | null {
  const cleaned = value.trim();
  if (!cleaned) return null;
  if (/^\d+(\.\d+)?$/.test(cleaned)) return Number(cleaned);
  const parts = cleaned.split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !/^\d+(\.\d+)?$/.test(part))) return null;
  const values = parts.map(Number);
  if (values.some((part) => part < 0) || values.slice(1).some((part) => part >= 60)) return null;
  return parts.length === 3 ? values[0] * 3600 + values[1] * 60 + values[2] : values[0] * 60 + values[1];
}

export function secondsToX(seconds: number, pixelsPerSecond: number): number { return seconds * pixelsPerSecond; }
export function xToSeconds(x: number, pixelsPerSecond: number): number { return pixelsPerSecond <= 0 ? 0 : x / pixelsPerSecond; }

export function fitTimelineZoom(duration: number, viewportWidth: number): number {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(viewportWidth) || viewportWidth <= 0) return .15;
  return Math.max(.000001, viewportWidth / duration);
}

export function clampTimelineZoom(zoom: number, duration: number, viewportWidth: number): number {
  return clamp(Number.isFinite(zoom) ? zoom : .15, fitTimelineZoom(duration, viewportWidth), 900);
}

export function clampTimelineScroll(scrollLeft: number, duration: number, zoom: number, viewportWidth: number): number {
  const maxScroll = Math.max(0, duration * zoom - viewportWidth);
  return clamp(Number.isFinite(scrollLeft) ? scrollLeft : 0, 0, maxScroll);
}

export function timelineWheelZoom(zoom: number, deltaY: number, duration: number, viewportWidth: number): number {
  const current = clampTimelineZoom(zoom, duration, viewportWidth);
  if (!Number.isFinite(deltaY) || deltaY === 0) return current;
  const boundedDelta = clamp(deltaY, -240, 240);
  return clampTimelineZoom(current * Math.exp(-boundedDelta * .0025), duration, viewportWidth);
}

export function rulerStep(pixelsPerSecond: number): number {
  if (pixelsPerSecond >= 600) return 0.1;
  if (pixelsPerSecond >= 240) return 0.25;
  if (pixelsPerSecond >= 100) return 0.5;
  if (pixelsPerSecond >= 35) return 1;
  if (pixelsPerSecond >= 10) return 5;
  if (pixelsPerSecond >= 3) return 15;
  if(pixelsPerSecond >= 1.2)return 60;
  return [120,300,600,900,1800,3600,7200,14400,28800,86400].find(step=>step*pixelsPerSecond>=72) ?? Math.ceil(72/Math.max(.000001,pixelsPerSecond));
}

export function filenameTime(seconds: number): string { return formatTime(seconds, true).replace(/:/g, '-'); }
