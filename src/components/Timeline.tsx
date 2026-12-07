import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AudioLines, ChevronDown, ChevronRight, ChevronsDown, ChevronsUp, Film, GripVertical, Link2, MessageSquareText, Scissors, Volume2 } from 'lucide-react';
import type { Lane, ProjectRecord, ProjectTaxonomy, Segment, SegmentLink, SourceRecord, Transcript, WaveformLevels } from '../shared/types';
import { clampTimelineScroll, clampTimelineZoom, formatTime, rulerStep, timelineWheelZoom } from '../lib/time';
import { segmentDisplayLabel, timelineLaneDisplayName, wordSelectionRange } from '../lib/research';
import { DEFAULT_SEGMENT_COLOR, storedRelationColor } from '../lib/colors';
import { statusDefinition } from '../lib/taxonomy';

import { timeIndex, indexByLane, windowRange } from '../lib/indexes';
import { ExpandedTranscript } from './ExpandedTranscript';
import { EmojiPicker } from './EmojiPicker';
import { DEFAULT_LANE_COLOR, DEFAULT_LANE_EMOJI } from '../shared/laneAppearance';
import { contextLensRange } from '../lib/researchWorkspace';

const TIMELINE_ROW_HEIGHT = 28;
const COLLAPSED_TIMELINE_ROW_HEIGHT = 22;
const SOURCE_TIMELINE_HEIGHT = 30;
const TRANSCRIPT_TIMELINE_HEIGHT = 32;

export interface TimeSelection { start: number; end: number; text: string }

interface Props {
  project: ProjectRecord; taxonomy: ProjectTaxonomy; source: SourceRecord; transcript: Transcript | null; waveform: number[]; waveformLevels?: WaveformLevels; segments: Segment[]; links: SegmentLink[]; currentTime: number; selection: TimeSelection | null; selectedId?: string; expanded: boolean;
  transcriptionBusy: boolean; onStartTranscription: () => void; onDeleteTranscript: () => void;
  laneLabelWidth: number; mediaDockHeight: number; cornerPanel: ReactNode; mediaPanel: ReactNode; showLowerDock?: boolean; onResizeLaneLabels: (event: React.PointerEvent) => void; onResizeMediaDock: (event: React.PointerEvent) => void; onResetLaneLabels: () => void; onResetMediaDock: () => void;
  onSeek: (time: number) => void; onSelection: (selection: TimeSelection | null) => void; onCreateSegment: () => void; onSelectSegment: (id: string) => void; onSelectSource: () => void; onOpenCodex: (segment: Segment) => void; onMoveSegment: (id: string, laneId: string) => void; onLanes: (lanes: Lane[]) => void; onScroll: (left: number) => void; onZoom: (zoom: number) => void; onViewportWidth: (width: number) => void; onContext: (event: React.MouseEvent, segmentId?: string) => void; onTranscript: (transcript: Transcript) => void;
}

export function Timeline(props: Props) {
  const scrollRef = useRef<HTMLDivElement>(null); const laneLabelsRef = useRef<HTMLDivElement>(null); const contentRef = useRef<HTMLDivElement>(null); const viewportCallback = useRef(props.onViewportWidth); const scrollCallback = useRef(props.onScroll); const scrollFrame = useRef<number>(); const pendingScroll = useRef(props.project.uiState.scrollLeft || 0); const pendingWheelScroll = useRef<number | null>(null); const wheelState = useRef({ zoom: 1, duration: 0, viewportWidth: 0, scrollLeft: props.project.uiState.scrollLeft || 0, onZoom: props.onZoom }); const wordAnchor = useRef<string | null>(null); const [viewportWidth, setViewportWidth] = useState(1100); const [scrollLeft, setScrollLeft] = useState(props.project.uiState.scrollLeft || 0); const [dragStart, setDragStart] = useState<number | null>(null); const [selectionAction, setSelectionAction] = useState<{ x: number; y: number } | null>(null);
  const zoom = clampTimelineZoom(props.project.uiState.zoom, props.source.duration, viewportWidth); const width = Math.max(1, props.source.duration * zoom); const rowHeight = TIMELINE_ROW_HEIGHT; const collapsedRowHeight = COLLAPSED_TIMELINE_ROW_HEIGHT; const rulerHeight = 30; const lanes = useMemo(()=>[...props.project.lanes].sort((a,b)=>a.order-b.order),[props.project.lanes]); const visibleStart = Math.max(0, (scrollLeft - 300) / zoom); const visibleEnd = Math.min(props.source.duration, (scrollLeft + viewportWidth + 300) / zoom);
  const byLane=useMemo(()=>indexByLane(props.segments),[props.segments]);
  const byId=useMemo(()=>new Map(props.segments.map(x=>[x.id,x])),[props.segments]);
  const selectedSegment = props.selectedId ? byId.get(props.selectedId) : undefined;
  const selectedLens = selectedSegment?.contextLens?.enabled && ((selectedSegment.contextLens.beforeSeconds ?? 0) > 0 || (selectedSegment.contextLens.afterSeconds ?? 0) > 0) ? contextLensRange(selectedSegment, props.source.duration) : undefined;
  const laneOffsets=useMemo(()=>{const offsets=[0];for(const lane of lanes)offsets.push(offsets.at(-1)!+(lane.collapsed?collapsedRowHeight:rowHeight));return offsets;},[lanes]);
  const laneCenters=useMemo(()=>new Map(lanes.map((lane,i)=>[lane.id,rulerHeight+(laneOffsets[i]+laneOffsets[i+1])/2])),[lanes,laneOffsets]);
  const [vertical,setVertical]=useState({top:0,height:800});
  const laneWindow=windowRange(laneOffsets,vertical.top,vertical.height);
  const visibleLanes=useMemo(()=>lanes.slice(laneWindow.start,laneWindow.end),[lanes,laneWindow.start,laneWindow.end]);
  const visibleSegments=useMemo(()=>new Map(visibleLanes.map(lane=>[lane.id,timeIndex(byLane.get(lane.id)??[]).range(visibleStart,visibleEnd)])),[visibleLanes,byLane,visibleStart,visibleEnd]);
  const visibleLinks=useMemo(()=>props.links.filter(link=>{const from=byId.get(link.from),to=byId.get(link.to);if(!from||!to)return false;const left=Math.min(from.start,to.start),right=Math.max(from.end,to.end),top=Math.min(laneCenters.get(from.laneId)??0,laneCenters.get(to.laneId)??0),bottom=Math.max(laneCenters.get(from.laneId)??0,laneCenters.get(to.laneId)??0);return right>=visibleStart&&left<=visibleEnd&&bottom>=vertical.top-300&&top<=vertical.top+vertical.height+300;}),[props.links,byId,laneCenters,visibleStart,visibleEnd,vertical]);
  wheelState.current = { zoom, duration: props.source.duration, viewportWidth, scrollLeft, onZoom: props.onZoom };
  viewportCallback.current = props.onViewportWidth;
  scrollCallback.current = props.onScroll;

  function scheduleScroll(left: number) {
    pendingScroll.current = left;
    if (scrollFrame.current !== undefined) return;
    scrollFrame.current = window.requestAnimationFrame(() => {
      scrollFrame.current = undefined;
      setScrollLeft(pendingScroll.current);
      scrollCallback.current(pendingScroll.current);
    });
  }

  useEffect(() => { const element = scrollRef.current; if (!element) return; const resized = (width: number) => { if (width <= 0) return; setViewportWidth(width); setVertical(old=>({...old,height:element.clientHeight})); viewportCallback.current(width); }; resized(element.clientWidth); const observer = new ResizeObserver(([entry]) => resized(entry.contentRect.width)); observer.observe(element); return () => observer.disconnect(); }, []);
  useEffect(() => {
    const scroller = scrollRef.current; if (!scroller) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      setSelectionAction(null);
      const current = wheelState.current;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? current.viewportWidth : 1;
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        const requested = clampTimelineScroll(current.scrollLeft + event.deltaX * unit, current.duration, current.zoom, current.viewportWidth);
        current.scrollLeft = requested;
        if (Math.abs(requested - scroller.scrollLeft) > .5) scroller.scrollLeft = requested;
        return;
      }
      const nextZoom = timelineWheelZoom(current.zoom, event.deltaY * unit, current.duration, current.viewportWidth);
      if (Math.abs(nextZoom - current.zoom) < .000001) return;
      const bounds = scroller.getBoundingClientRect();
      const pointerX = Math.max(0, Math.min(current.viewportWidth, event.clientX - bounds.left));
      const anchorTime = (current.scrollLeft + pointerX) / current.zoom;
      const nextScroll = clampTimelineScroll(anchorTime * nextZoom - pointerX, current.duration, nextZoom, current.viewportWidth);
      current.zoom = nextZoom; current.scrollLeft = nextScroll; pendingWheelScroll.current = nextScroll;
      current.onZoom(nextZoom);
    };
    scroller.addEventListener('wheel', handleWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', handleWheel);
  }, []);
  useEffect(() => {
    const labels = laneLabelsRef.current; if (!labels) return;
    const handleWheel = (event: WheelEvent) => {
      const scroller = scrollRef.current; if (!scroller || event.deltaY === 0) return;
      event.preventDefault(); event.stopPropagation();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scroller.clientHeight : 1;
      scroller.scrollTop += event.deltaY * unit;
    };
    labels.addEventListener('wheel', handleWheel, { passive: false });
    return () => labels.removeEventListener('wheel', handleWheel);
  }, []);
  useEffect(() => { const element = scrollRef.current; if (!element) return; const requested = clampTimelineScroll(props.project.uiState.scrollLeft, props.source.duration, zoom, viewportWidth); if (Math.abs(element.scrollLeft - requested) > 2) element.scrollLeft = requested; }, [props.project.uiState.scrollLeft, props.source.duration, viewportWidth]);
  useLayoutEffect(() => { const element = scrollRef.current; if (!element) return; const requested = pendingWheelScroll.current ?? element.scrollLeft; pendingWheelScroll.current = null; const bounded = clampTimelineScroll(requested, props.source.duration, zoom, viewportWidth); if (Math.abs(element.scrollLeft - bounded) > .5) element.scrollLeft = bounded; pendingScroll.current = bounded; setScrollLeft(bounded); if (Math.abs(props.project.uiState.scrollLeft - bounded) > .5) scrollCallback.current(bounded); if (Math.abs(props.project.uiState.zoom - zoom) > .0001) props.onZoom(zoom); }, [props.project.uiState.zoom, props.source.duration, viewportWidth, width, zoom]);
  useLayoutEffect(() => {
    const element = scrollRef.current; if (!element || !selectedSegment) return;
    const laneIndex = lanes.findIndex((lane) => lane.id === selectedSegment.laneId);
    const selectedLeft = selectedSegment.start * zoom; const selectedRight = selectedSegment.end * zoom;
    if (selectedLeft < element.scrollLeft || selectedRight > element.scrollLeft + element.clientWidth) {
      element.scrollLeft = clampTimelineScroll(((selectedSegment.start + selectedSegment.end) / 2) * zoom - element.clientWidth / 2, props.source.duration, zoom, element.clientWidth);
    }
    if (laneIndex >= 0) {
      const laneTop = rulerHeight + laneOffsets[laneIndex]; const laneBottom = rulerHeight + laneOffsets[laneIndex + 1];
      if (laneTop < element.scrollTop + rulerHeight || laneBottom > element.scrollTop + element.clientHeight) element.scrollTop = Math.max(0, laneTop + (laneBottom - laneTop) / 2 - element.clientHeight / 2);
    }
  }, [props.selectedId, selectedSegment, lanes, laneOffsets, props.source.duration, zoom]);
  useEffect(() => { const up = () => { setDragStart(null); wordAnchor.current = null; }; window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up); window.addEventListener('blur', up); return () => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); window.removeEventListener('blur', up); }; }, []);
  useEffect(() => { if (!props.selection) setSelectionAction(null); }, [props.selection]);
  useEffect(() => () => { if (scrollFrame.current !== undefined) window.cancelAnimationFrame(scrollFrame.current); }, []);
  function pointerTime(event: React.PointerEvent): number { const bounds = contentRef.current!.getBoundingClientRect(); return Math.max(0, Math.min(props.source.duration, (event.clientX - bounds.left) / zoom)); }
  function beginRange(event: React.PointerEvent) { if (event.button !== 0) return; event.preventDefault(); const start = pointerTime(event); setSelectionAction(null); setDragStart(start); props.onSelection({ start, end: start, text: '' }); (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); }
  function moveRange(event: React.PointerEvent) { if (dragStart === null) return; const value = pointerTime(event); props.onSelection({ start: Math.min(dragStart, value), end: Math.max(dragStart, value), text: '' }); }
  function endRange(event: React.PointerEvent) { if (dragStart === null) return; const value = pointerTime(event); if (Math.abs(value - dragStart) < .015) { props.onSeek(value); setSelectionAction(null); } else { setSelectionAction({ x: Math.max(8, Math.min(window.innerWidth - 146, event.clientX + 10)), y: Math.max(8, Math.min(window.innerHeight - 38, event.clientY + 10)) }); } setDragStart(null); }
  function selectWord(id: string) { if (!props.transcript || !wordAnchor.current) return; const range = wordSelectionRange(props.transcript.words, wordAnchor.current, id); if (range) props.onSelection(range); }
  function editWord(id: string) { if (!props.transcript) return; const word = props.transcript.words.find((item) => item.id === id); if (!word) return; const correctedText = prompt('Correct transcript word (timestamps are preserved):', word.correctedText ?? word.text); if (correctedText === null) return; props.onTranscript({ ...props.transcript, words: props.transcript.words.map((item) => item.id === id ? { ...item, correctedText: correctedText.trim() || undefined } : item) }); }
  function reorderLane(lane: Lane, direction: -1 | 1) { const index = lanes.findIndex((item) => item.id === lane.id); const otherIndex = index + direction; if (otherIndex < 0 || otherIndex >= lanes.length) return; const next = [...lanes]; [next[index], next[otherIndex]] = [next[otherIndex], next[index]]; props.onLanes(next.map((item, order) => ({ ...item, order }))); }
  function deleteLane(lane: Lane) { if (Boolean(byLane.get(lane.id)?.length)) return; props.onLanes(lanes.filter((item) => item.id !== lane.id).map((item, order) => ({ ...item, order }))); }
  function editableLaneName(lane: Lane): string { return timelineLaneDisplayName(lane, props.segments); }
  const visibleWords=useMemo(()=>props.transcript?timeIndex(props.transcript.words).range(visibleStart,visibleEnd):[],[props.transcript?.words,visibleStart,visibleEnd]); const visibleChunks=useMemo(()=>props.transcript?timeIndex(props.transcript.chunks).range(visibleStart,visibleEnd):[],[props.transcript?.chunks,visibleStart,visibleEnd]);
  const showTranscriptWords = zoom >= 13 && visibleWords.length <= Math.max(250, Math.ceil(viewportWidth / 4));
  const waveform = (zoom >= 15 ? props.waveformLevels?.detail : zoom >= 5 ? props.waveformLevels?.medium : props.waveformLevels?.overview) ?? props.waveform;
  const ticks = useMemo(() => { const step = rulerStep(zoom); const start = Math.floor(visibleStart / step) * step; const end = Math.min(visibleEnd, props.source.duration); const values: number[] = []; for (let value = start; value <= end + .0001 && values.length < 2000; value += step) values.push(Number(value.toFixed(4))); return { step, values }; }, [props.source.duration, visibleStart, visibleEnd, zoom]);
  const laneY = (laneId:string)=>laneCenters.get(laneId)??rulerHeight;


  const showLowerDock = props.showLowerDock !== false;
  return <div className={`timeline-frame ${showLowerDock ? 'with-media-dock' : 'standalone-timeline'} ${props.expanded ? 'expanded-transcript' : ''}`} style={{ '--lane-label-width': `${props.laneLabelWidth}px`, '--media-dock-height': `${showLowerDock ? props.mediaDockHeight : 0}px`, '--source-timeline-height': `${SOURCE_TIMELINE_HEIGHT}px`, '--transcript-timeline-height': `${TRANSCRIPT_TIMELINE_HEIGHT}px` } as CSSProperties}>
    <div className="timeline-corner-panel">{props.cornerPanel}</div>
    <div ref={laneLabelsRef} className="lane-labels" style={{ paddingTop: rulerHeight }}><div style={{transform:`translateY(${-vertical.top}px)`}}><div className="lane-label-stack" style={{height:laneOffsets.at(-1),position:'relative'}}>{visibleLanes.map((lane) => <div className={`lane-label ${lane.collapsed ? 'collapsed' : ''}`} style={{ '--lane-color': lane.color ?? DEFAULT_LANE_COLOR, height: lane.collapsed ? collapsedRowHeight : rowHeight,position:'absolute',left:0,right:0,top:(laneCenters.get(lane.id)??0)-rulerHeight-(lane.collapsed?collapsedRowHeight:rowHeight)/2 } as CSSProperties} key={lane.id}><button className="lane-collapse" onClick={() => props.onLanes(lanes.map((item) => item.id === lane.id ? { ...item, collapsed: !item.collapsed } : item))}>{lane.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}</button><GripVertical size={13} className="muted"/><EmojiPicker compact value={lane.emoji ?? DEFAULT_LANE_EMOJI} label={`Choose emoji for ${editableLaneName(lane)}`} onChange={(emoji) => props.onLanes(lanes.map((item) => item.id === lane.id ? { ...item, emoji } : item))}/><input className="lane-name-input" key={lane.id + ':' + editableLaneName(lane)} defaultValue={editableLaneName(lane)} aria-label="Rename timeline lane" title="Click to rename" onPointerDown={(event) => event.stopPropagation()} onFocus={(event) => event.currentTarget.select()} onBlur={(event) => { const name = event.currentTarget.value.replace(/\s+/g, ' ').trim(); if (!name) event.currentTarget.value = editableLaneName(lane); else if (name !== editableLaneName(lane)) props.onLanes(lanes.map((item) => item.id === lane.id ? { ...item, name } : item)); }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.currentTarget.value = editableLaneName(lane); event.currentTarget.blur(); } }}/><input className="lane-color-input" type="color" value={lane.color ?? DEFAULT_LANE_COLOR} aria-label={`Choose color for ${editableLaneName(lane)}`} title="Choose timeline color" onPointerDown={(event) => event.stopPropagation()} onChange={(event) => props.onLanes(lanes.map((item) => item.id === lane.id ? { ...item, color: event.currentTarget.value } : item))}/><div className="lane-tools"><button onClick={() => reorderLane(lane, -1)}><ChevronsUp size={12}/></button><button onClick={() => reorderLane(lane, 1)}><ChevronsDown size={12}/></button>{!Boolean(byLane.get(lane.id)?.length) && <button onClick={() => deleteLane(lane)}>×</button>}</div></div>)}</div><div className={`fixed-label source-label ${!props.selection && !props.selectedId ? 'selected-source' : ''}`} role="button" tabIndex={0} title="Select the complete Source Media" onClick={props.onSelectSource} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') props.onSelectSource(); }}><span>{props.source.mediaType === 'audio' ? <AudioLines size={14}/> : <Film size={14}/>} {props.source.mediaType === 'audio' ? 'SOURCE AUDIO' : 'SOURCE VIDEO + AUDIO'}</span></div><div className="fixed-label transcript-label"><span><MessageSquareText size={14}/> TRANSCRIPT</span>{props.transcript && <small>{props.transcript.words.length.toLocaleString()}</small>}<span className="transcript-actions"><button className={`transcript-glyph add ${props.transcript ? 'active' : ''}`} type="button" aria-label="Start local transcription" title={props.transcript ? 'Transcript added' : props.transcriptionBusy ? 'Preparing or transcribing' : 'Start local transcription'} aria-busy={props.transcriptionBusy} disabled={props.transcriptionBusy || Boolean(props.transcript)} onClick={props.onStartTranscription}>+</button><button className={`transcript-glyph remove ${props.transcript ? 'active' : ''}`} type="button" aria-label="Delete transcript" title={props.transcript ? 'Delete transcript' : 'No transcript to delete'} disabled={props.transcriptionBusy || !props.transcript} onClick={props.onDeleteTranscript}>−</button></span></div></div></div>
    <div ref={scrollRef} className="timeline-scroll" onScroll={(event) => {scheduleScroll(event.currentTarget.scrollLeft);const element=event.currentTarget;setVertical(old=>old.top===element.scrollTop&&old.height===element.clientHeight?old:{top:element.scrollTop,height:element.clientHeight});}}>
      <div ref={contentRef} className="timeline-content" style={{ width }} onContextMenu={(event) => props.onContext(event)}>
        <div className="ruler" style={{ height: rulerHeight }} onPointerDown={beginRange} onPointerMove={moveRange} onPointerUp={endRange}>{ticks.values.map((time) => <div className={`tick ${isMajor(time, ticks.step) ? 'major' : ''}`} key={time} style={{ left: time * zoom }}><i/><span>{formatRuler(time, ticks.step)}</span></div>)}</div>
        <div className="research-rows" style={{height:laneOffsets.at(-1),position:'relative'}}>{visibleLanes.map((lane) => <div key={lane.id} className={`research-row ${lane.collapsed ? 'collapsed' : ''}`} style={{ '--lane-color': lane.color ?? DEFAULT_LANE_COLOR, height: lane.collapsed ? collapsedRowHeight : rowHeight,position:'absolute',left:0,right:0,top:(laneCenters.get(lane.id)??0)-rulerHeight-(lane.collapsed?collapsedRowHeight:rowHeight)/2 } as CSSProperties} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { const segmentId = event.dataTransfer.getData('research-segment'); if (segmentId) props.onMoveSegment(segmentId, lane.id); }} onPointerDown={(event) => { if ((event.target as HTMLElement).closest('.segment')) return; beginRange(event); }} onPointerMove={moveRange} onPointerUp={endRange}>{!lane.collapsed && (visibleSegments.get(lane.id)??[]).map((segment) => <SegmentBlock key={segment.id} segment={segment} taxonomy={props.taxonomy} zoom={zoom} selected={props.selectedId === segment.id} onSelect={() => props.onSelectSegment(segment.id)} onOpenCodex={() => props.onOpenCodex(segment)} onContext={(event) => props.onContext(event, segment.id)} />)}</div>)}</div>
        <svg className="connections-overlay" width={width} height={rulerHeight + lanes.reduce((sum, lane) => sum + (lane.collapsed ? collapsedRowHeight : rowHeight), 0)}><defs>{visibleLinks.map((link) => { const color = storedRelationColor(link.type, link.color, link.customColor, props.taxonomy); const markerId = `arrow-${link.id.replace(/[^a-zA-Z0-9_-]/g, '')}`; return <marker key={markerId} id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill={color}/></marker>; })}</defs>{visibleLinks.map((link) => { const from = byId.get(link.from); const to = byId.get(link.to); if (!from || !to) return null; const x1 = ((from.start + from.end) / 2) * zoom; const x2 = ((to.start + to.end) / 2) * zoom; const y1 = laneY(from.laneId); const y2 = laneY(to.laneId); const active = props.selectedId === from.id || props.selectedId === to.id; const color = storedRelationColor(link.type, link.color, link.customColor, props.taxonomy); const markerId = `arrow-${link.id.replace(/[^a-zA-Z0-9_-]/g, '')}`; return <g key={link.id} className={active ? 'connection active' : 'connection'}><path style={{ stroke: color }} markerEnd={`url(#${markerId})`} d={`M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}`} /><circle style={{ fill: color }} cx={x1} cy={y1} r="2.5"/><circle style={{ fill: color }} cx={x2} cy={y2} r="2.5"/></g>; })}</svg>
        <div className={`source-row ${props.source.mediaType === 'audio' ? 'audio-timeline' : 'video-timeline'}`} onPointerDown={beginRange} onPointerMove={moveRange} onPointerUp={endRange}>{props.source.mediaType === 'audio' && <Waveform values={waveform} viewportWidth={viewportWidth} scrollLeft={scrollLeft} zoom={zoom} duration={props.source.duration} />}</div>
        <div className="transcript-row" onPointerDown={(event) => { if (!(event.target as HTMLElement).closest('.transcript-unit')) beginRange(event); }} onPointerMove={moveRange} onPointerUp={endRange}>{props.transcript ? (!showTranscriptWords ? visibleChunks.map((chunk) => <button key={chunk.id} className="transcript-unit chunk" style={{ left: chunk.start * zoom, width: Math.max(3, (chunk.end - chunk.start) * zoom) }} title={`${formatTime(chunk.start, true)} ${chunk.text}`} onClick={() => { props.onSelection({ start: chunk.start, end: chunk.end, text: chunk.text }); props.onSeek(chunk.start); }}>{zoom > 3 ? chunk.text : ''}</button>) : visibleWords.map((word) => { const active = props.currentTime >= word.start && props.currentTime < word.end; const inSelection = props.selection && word.end >= props.selection.start && word.start <= props.selection.end; return <button key={word.id} className={`transcript-unit word ${active ? 'current' : ''} ${inSelection ? 'selected' : ''}`} style={{ left: word.start * zoom, width: Math.max(10, (word.end - word.start) * zoom) }} onPointerDown={(event) => { if (event.button !== 0) return; event.stopPropagation(); wordAnchor.current = word.id; props.onSelection({ start: word.start, end: word.end, text: word.correctedText ?? word.text }); }} onPointerEnter={(event) => { if ((event.buttons & 1) === 1) selectWord(word.id); }} onClick={() => props.onSeek(word.start)} onDoubleClick={() => editWord(word.id)} title={`${formatTime(word.start, true)} · double-click to correct`}>{word.correctedText ?? word.text}</button>; })) : <div className="transcript-empty">Import subtitles or run local transcription to make words selectable</div>}</div>
        {selectedLens && <div className="context-lens-highlight" title="Context Lens" style={{ left: selectedLens.start * zoom, width: Math.max(1, (selectedLens.end - selectedLens.start) * zoom), top: rulerHeight, bottom: 0 }} />}
        {props.selection && <div className="range-highlight" style={{ left: props.selection.start * zoom, width: Math.max(1, (props.selection.end - props.selection.start) * zoom), top: rulerHeight, bottom: 0 }} />}
        <div className="playhead" style={{ left: props.currentTime * zoom }}><span/></div>
      </div>
    </div>
    {selectionAction && props.selection && props.selection.end - props.selection.start > .001 && <button className="timeline-selection-action" style={{ left: selectionAction.x, top: selectionAction.y }} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); setSelectionAction(null); props.onCreateSegment(); }}><Scissors size={13}/> Create segment</button>}
    <button className="panel-resizer column lane-label-resizer" aria-label="Resize timeline labels" title="Drag to resize · double-click to reset" style={{ left: props.laneLabelWidth - 4, bottom: showLowerDock ? props.mediaDockHeight : 0 }} onPointerDown={props.onResizeLaneLabels} onDoubleClick={props.onResetLaneLabels} />
    {showLowerDock && <><button className="panel-resizer row media-dock-resizer" aria-label="Resize media and transcript dock" title="Drag to resize · double-click to reset" style={{ bottom: props.mediaDockHeight - 4 }} onPointerDown={props.onResizeMediaDock} onDoubleClick={props.onResetMediaDock} />
      <div className={`timeline-lower-dock ${props.expanded && props.transcript ? 'with-transcript' : 'media-only'}`}>
        {props.mediaPanel}
        {props.expanded && props.transcript
          ? <ExpandedTranscript transcript={props.transcript} currentTime={props.currentTime} selection={props.selection} onSeek={props.onSeek} onSelection={props.onSelection} onCreateSegment={props.onCreateSegment} onEdit={editWord} />
          : <div className="timeline-lower-placeholder">Import or create a transcript to display it beside the video.</div>}
      </div></>}
  </div>;
}

function SegmentBlock({ segment, taxonomy, zoom, selected, onSelect, onOpenCodex, onContext }: { segment: Segment; taxonomy: ProjectTaxonomy; zoom: number; selected: boolean; onSelect: () => void; onOpenCodex: () => void; onContext: (event: React.MouseEvent) => void }) { const width = Math.max(24, (segment.end - segment.start) * zoom); const color = segment.color ?? DEFAULT_SEGMENT_COLOR; const status = statusDefinition(segment.status, taxonomy); const hasChat = Boolean(segment.codex.threadId || (segment.aiProvider && segment.aiProvider !== 'none')); return <button draggable className={`segment ${selected ? 'selected' : ''}`} style={{ left: segment.start * zoom, width, backgroundColor: color, borderColor: color, borderLeftColor: status.color }} title={`${segmentDisplayLabel(segment)} · internal ID ${segment.id}`} onDragStart={(event) => { event.dataTransfer.setData('research-segment', segment.id); event.dataTransfer.effectAllowed = 'move'; }} onClick={(event) => { event.stopPropagation(); onSelect(); }} onContextMenu={onContext}><span className="segment-status-emoji" title={status.label}>{status.emoji}</span><span className="segment-id">{segmentDisplayLabel(segment)}</span>{width > 85 && <span className="segment-title">{segment.title}</span>}<span className="segment-badges">{hasChat && <span className="codex-badge" title="Open Research Chat" onClick={(event) => { event.stopPropagation(); onOpenCodex(); }}><MessageSquareText size={11}/></span>} {segment.clips.length > 0 && <Scissors size={11}/>} </span></button>; }

function Waveform({ values, viewportWidth, scrollLeft, zoom, duration }: { values: number[]; viewportWidth: number; scrollLeft: number; zoom: number; duration: number }) { const ref = useRef<HTMLCanvasElement>(null); const width = Math.max(1, Math.ceil(viewportWidth)); const waveformColor = getComputedStyle(document.documentElement).getPropertyValue('--cs-waveform').trim() || '#d7a66a'; useEffect(() => { const canvas = ref.current; if (!canvas) return; const ratio = window.devicePixelRatio || 1; const height = SOURCE_TIMELINE_HEIGHT; const center = height / 2; canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio); canvas.style.width = `${width}px`; canvas.style.height = `${height}px`; const context = canvas.getContext('2d')!; context.scale(ratio, ratio); context.clearRect(0, 0, width, height); context.fillStyle = waveformColor; if (!values.length || duration <= 0) { context.globalAlpha = .2; context.fillRect(0, center - 1, width, 2); return; } for (let x = 0; x < width; x++) { const startTime = Math.max(0, Math.min(duration, (scrollLeft + x) / zoom)); const endTime = Math.max(startTime, Math.min(duration, (scrollLeft + x + 1) / zoom)); const from = Math.min(values.length - 1, Math.floor(startTime / duration * values.length)); const to = Math.max(from + 1, Math.min(values.length, Math.ceil(endTime / duration * values.length))); let peak = 0; for (let index = from; index < to; index++) peak = Math.max(peak, values[index] ?? 0); const peakHeight = Math.max(1, peak * (center - 2)); context.globalAlpha = .68 + peak * .32; context.fillRect(x, center - peakHeight, 1, peakHeight * 2); } }, [duration, scrollLeft, values, waveformColor, width, zoom]); return <canvas className="waveform" ref={ref} style={{ left: scrollLeft, right: 'auto' }}/>; }

function isMajor(time: number, step: number): boolean { const major = step < 1 ? 1 : step < 10 ? step * 5 : step * 4; return Math.abs(time / major - Math.round(time / major)) < .001; }
function formatRuler(time: number, step: number): string { if (step < 1) return time < 60 ? `${time.toFixed(step === .1 ? 1 : 2)}s` : formatTime(time, step < .5); return formatTime(time, false).replace(/^00:/, ''); }
