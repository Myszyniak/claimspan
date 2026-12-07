import type { Lane, Segment, SegmentLink, TranscriptWord } from '../shared/types';
import { timeIndex, idIndex } from './indexes';
import { DEFAULT_SEGMENT_COLOR } from './colors';
import { DEFAULT_LANE_COLOR, DEFAULT_LANE_EMOJI } from '../shared/laneAppearance';

export function wordsInRange(words: TranscriptWord[], start: number, end: number): TranscriptWord[] {
  const [a, b] = start <= end ? [start, end] : [end, start];
  return timeIndex(words).range(a,b);
}

export function wordSelectionRange(words: TranscriptWord[], firstId: string, lastId: string): { start: number; end: number; text: string } | null {
  const firstIndex = idIndex(words).get(firstId) ?? -1;
  const lastIndex = idIndex(words).get(lastId) ?? -1;
  if (firstIndex < 0 || lastIndex < 0) return null;
  const [a, b] = firstIndex <= lastIndex ? [firstIndex, lastIndex] : [lastIndex, firstIndex];
  const selected = words.slice(a, b + 1);
  return { start: selected[0].start, end: selected[selected.length - 1].end, text: selected.map((word) => word.correctedText ?? word.text).join(' ') };
}

export function nextSegmentId(segments: Pick<Segment, 'id'>[]): string {
  const max = segments.reduce((value, segment) => Math.max(value, Number(segment.id.match(/SEG-(\d+)/)?.[1] ?? 0)), 0);
  return `SEG-${String(max + 1).padStart(4, '0')}`;
}

export function segmentDisplayLabel(segment: Pick<Segment, 'id' | 'label'>): string {
  return segment.label?.trim() || segment.id;
}

function automaticLaneSegment(lane: Lane, segments: readonly Segment[]): Segment | undefined {
  const laneSegments = segments.filter((segment) => segment.laneId === lane.id);
  if (laneSegments.length !== 1) return undefined;
  const segment = laneSegments[0];
  return lane.id.endsWith(`-${segment.id}`) || lane.name === `Research ${segment.id}` ? segment : undefined;
}

export function timelineLaneDisplayName(lane: Lane, segments: readonly Segment[]): string {
  const segment = automaticLaneSegment(lane, segments);
  return segment?.label?.trim() || lane.name;
}

export function renameTimelineLane(lanes: Lane[], segments: Segment[], laneId: string, name: string, now = new Date().toISOString()): { lanes: Lane[]; segments: Segment[] } {
  const clean = name.replace(/\s+/g, ' ').trim();
  const lane = lanes.find((item) => item.id === laneId);
  if (!lane || !clean) return { lanes, segments };
  const owner = automaticLaneSegment(lane, segments);
  return {
    lanes: lane.name === clean ? lanes : lanes.map((item) => item.id === laneId ? { ...item, name: clean } : item),
    segments: owner && owner.label?.trim() !== clean
      ? segments.map((segment) => segment.id === owner.id ? { ...segment, label: clean, updatedAt: now } : segment)
      : segments
  };
}

export function titleFromTranscript(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > 58 ? `${clean.slice(0, 55).trim()}…` : clean || 'Untitled research segment';
}

export function createSegment(input: { segments: Segment[]; reservedIds?: string[]; lanes: Lane[]; start: number; end: number; transcript: string; status?: Segment['status']; contextLens?: Segment['contextLens']; now?: string }): { segment: Segment; lane: Lane } {
  const id = nextSegmentId([...input.segments,...(input.reservedIds??[]).map(id=>({id}))]);
  const lane: Lane = { id: `lane-${Date.now()}-${id}`, name: `Research ${id}`, order: input.lanes.length, collapsed: false, emoji: DEFAULT_LANE_EMOJI, color: DEFAULT_LANE_COLOR };
  const now = input.now ?? new Date().toISOString();
  return {
    lane,
    segment: { id, title: titleFromTranscript(input.transcript), start: Math.min(input.start, input.end), end: Math.max(input.start, input.end), transcriptSnapshot: input.transcript, laneId: lane.id, createdAt: now, updatedAt: now, status: input.status ?? 'Unreviewed', color: DEFAULT_SEGMENT_COLOR, tags: [], sources: [], clips: [], contextLens: input.contextLens, codex: { cwd: '', status: 'disabled' } }
  };
}

export function moveSegmentToLane(segment: Segment, laneId: string): Segment { return { ...segment, laneId, updatedAt: new Date().toISOString() }; }

export function activeTimeRange(duration: number, selection: Pick<Segment, 'start' | 'end'> | null, selected: Pick<Segment, 'start' | 'end'> | null): { start: number; end: number } {
  const range = selection ?? selected;
  return range ? { start: range.start, end: range.end } : { start: 0, end: Math.max(0, duration) };
}

function isAutomaticSegmentLane(lane: Lane): boolean {
  return /-SEG-\d+$/.test(lane.id) || /^Research SEG-\d+$/.test(lane.name);
}

export function pruneUnusedSegmentLanes(lanes: Lane[], segments: Pick<Segment, 'laneId'>[]): Lane[] {
  const used = new Set(segments.map((segment) => segment.laneId));
  const kept = lanes.filter((lane) => used.has(lane.id) || !isAutomaticSegmentLane(lane));
  return kept.length === lanes.length ? lanes : kept.map((lane, order) => ({ ...lane, order }));
}

export function lanesAfterSegmentDeletion(lanes: Lane[], remainingSegments: Pick<Segment, 'laneId'>[], removed: Pick<Segment, 'id'>): Lane[] {
  const used = new Set(remainingSegments.map((segment) => segment.laneId));
  const kept = lanes.filter((lane) => used.has(lane.id) || !isAutomaticSegmentLane(lane) || (!lane.id.endsWith(`-${removed.id}`) && lane.name !== `Research ${removed.id}`));
  return kept.length === lanes.length ? lanes : kept.map((lane, order) => ({ ...lane, order }));
}

export function createLink(from: string, to: string, type: SegmentLink['type'], now = new Date().toISOString(), color?: string): SegmentLink {
  if (!from || !to || from === to) throw new Error('Links require two different segments');
  return { id: 'link-' + globalThis.crypto.randomUUID(), from, to, type, ...(color ? { color, customColor: true } : {}), createdAt: now };
}

/** Build relationship projections once, rather than filtering the whole graph per entity. */
export function linksBySegment(links: readonly SegmentLink[]): Map<string, SegmentLink[]> {
  const result = new Map<string, SegmentLink[]>();
  for (const link of links) for (const id of new Set([link.from, link.to])) {
    let group = result.get(id);
    if (!group) { group = []; result.set(id, group); }
    group.push(link);
  }
  return result;
}

export function serializeProject<T>(value: T): string { return `${JSON.stringify(value, null, 2)}\n`; }

export function clipFilename(segmentId: string | null, start: number, end: number, title: string): string {
  const stamp = (seconds: number) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.round((seconds - Math.floor(seconds)) * 1000);
    return `${hours > 0 ? `${String(hours).padStart(2, '0')}-` : ''}${String(minutes).padStart(2, '0')}-${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
  };
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 42) || 'selection';
  return `${segmentId ?? 'CLIP'}_${stamp(start)}_${stamp(end)}_${slug}.mp4`;
}

export function parseCodexThreadId(jsonl: string): string | null {
  for (const line of jsonl.split(/\r?\n/)) {
    try { const event = JSON.parse(line); if (event.type === 'thread.started' && typeof event.thread_id === 'string') return event.thread_id; } catch { /* ignore subprocess chatter */ }
  }
  return null;
}
