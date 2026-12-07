import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Crosshair, Scissors, Search, X } from 'lucide-react';
import type { Transcript } from '../shared/types';
import type { TimeSelection } from './Timeline';
import { wordSelectionRange } from '../lib/research';
import { idIndex, timeIndex, windowRange } from '../lib/indexes';
import { searchTranscript, type TranscriptSearchMatch } from '../lib/transcriptSearch';
import { usePointerGesture } from '../lib/usePointerGesture';

const BLOCK_SIZE = 100;

interface Props {
  transcript: Transcript;
  currentTime: number;
  selection: TimeSelection | null;
  onSeek: (time: number) => void;
  onSelection: (selection: TimeSelection | null) => void;
  onCreateSegment: () => void;
  onEdit: (id: string) => void;
}

export function ExpandedTranscript({ transcript, currentTime, selection, onSeek, onSelection, onCreateSegment, onEdit }: Props) {
  const shell = useRef<HTMLElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const markerCanvas = useRef<HTMLCanvasElement>(null);
  const anchor = useRef<string | null>(null);
  const pendingPointerSelection = useRef<TimeSelection>();
  const pointerGesture = usePointerGesture();
  const focusIndex = useRef<number>();
  const pendingScroll = useRef<{ owner: Window; id: number }>();
  const manualScroll = useRef(false);
  const [focusRevision, setFocusRevision] = useState(0);
  const [viewport, setViewport] = useState({ top: 0, height: 400, width: 1000 });
  const [measured, setMeasured] = useState<Record<number, number>>({});
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [activeResult, setActiveResult] = useState(0);
  const [selectionAction, setSelectionAction] = useState<{ x: number; y: number }>();
  const blocks = useMemo(() => Array.from({ length: Math.ceil(transcript.words.length / BLOCK_SIZE) }, (_, index) => transcript.words.slice(index * BLOCK_SIZE, (index + 1) * BLOCK_SIZE)), [transcript.words]);
  const matches = useMemo(() => searchTranscript(transcript.words, deferredQuery), [transcript.words, deferredQuery]);

  useEffect(() => { setMeasured({}); }, [transcript.words, viewport.width]);
  const offsets = useMemo(() => {
    const result = [0];
    for (let index = 0; index < blocks.length; index += 1) {
      const chars = blocks[index].reduce((sum, word) => sum + (word.correctedText ?? word.text).length + 1, 0);
      const estimate = Math.max(30, Math.ceil(chars * 8 / Math.max(200, Math.min(viewport.width - 44, 1080))) * 30);
      result.push(result.at(-1)! + (measured[index] ?? estimate));
    }
    return result;
  }, [blocks, measured, viewport.width]);
  const visible = windowRange(offsets, viewport.top, viewport.height);
  const currentWord = useMemo(() => timeIndex(transcript.words).range(currentTime, currentTime).find((word) => word.start <= currentTime && word.end > currentTime), [transcript.words, currentTime]);
  const matchFlags = useMemo(() => {
    const flags = new Uint8Array(transcript.words.length);
    matches.forEach((match, resultIndex) => {
      const value = resultIndex === activeResult ? 2 : 1;
      for (let wordIndex = match.startWord; wordIndex <= match.endWord; wordIndex += 1) flags[wordIndex] = Math.max(flags[wordIndex], value);
    });
    return flags;
  }, [transcript.words.length, matches, activeResult]);

  const scrollToMatch = (match: TranscriptSearchMatch | undefined) => {
    const element = root.current;
    if (!element || !match) return;
    const block = Math.floor(match.startWord / BLOCK_SIZE);
    const top = Math.max(0, (offsets[block] ?? 0) - Math.max(18, element.clientHeight * .3));
    element.scrollTo({ top, behavior: 'auto' });
    setViewport((value) => ({ ...value, top }));
  };

  const navigateResult = (direction: -1 | 1) => {
    if (!matches.length) return;
    const next = (activeResult + direction + matches.length) % matches.length;
    setActiveResult(next);
    scrollToMatch(matches[next]);
  };

  const closeFind = () => {
    setFindOpen(false);
    setQuery('');
    setActiveResult(0);
    root.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    const element = shell.current;
    if (!element) return;
    const openFind = () => {
      setFindOpen(true);
      // An already-open field can be focused immediately. A newly mounted
      // field is focused after commit below, without waiting for another
      // window's animation frame (which may be suspended while hidden).
      findInput.current?.focus({ preventScroll: true });
    };
    element.addEventListener('claimspan:open-find', openFind);
    return () => element.removeEventListener('claimspan:open-find', openFind);
  }, []);

  useLayoutEffect(() => {
    if (findOpen) findInput.current?.focus({ preventScroll: true });
  }, [findOpen]);

  useEffect(() => {
    setActiveResult(0);
    if (!matches.length) return;
    const owner = root.current?.ownerDocument.defaultView;
    if (!owner) return;
    const frame = owner.requestAnimationFrame(() => scrollToMatch(matches[0]));
    return () => owner.cancelAnimationFrame(frame);
  }, [deferredQuery, transcript.words]);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    // Native document adoption can reset scrollTop without a scroll event.
    // Keep the virtual range aligned with the real viewport when layout changes.
    const observer = new ResizeObserver(() => setViewport({ top: element.scrollTop, height: element.clientHeight, width: element.clientWidth }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const host = shell.current;
    const element = root.current;
    if (!host || !element) return;
    const scrollWithWheel = (event: WheelEvent) => {
      if (event.ctrlKey || !event.composedPath().includes(element) || Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;
      const maximum = Math.max(0, element.scrollHeight - element.clientHeight);
      if (!maximum) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 24 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? element.clientHeight : 1;
      const next = Math.max(0, Math.min(maximum, element.scrollTop + event.deltaY * unit));
      if (Math.abs(next - element.scrollTop) < .5) return;
      manualScroll.current = true;
      element.scrollTop = next;
      event.preventDefault();
      event.stopPropagation();
    };
    host.addEventListener('wheel', scrollWithWheel, { passive: false, capture: true });
    return () => host.removeEventListener('wheel', scrollWithWheel, true);
  }, []);

  useEffect(() => {
    if (!currentWord || manualScroll.current || anchor.current || focusIndex.current !== undefined || (findOpen && matches.length)) return;
    const index = idIndex(transcript.words).get(currentWord.id)!;
    const top = offsets[Math.floor(index / BLOCK_SIZE)];
    const element = root.current;
    if (element && (top < element.scrollTop || top > element.scrollTop + element.clientHeight)) element.scrollTop = top;
  }, [currentWord?.id, findOpen, matches.length]);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const updates: Record<number, number> = {};
      for (const entry of entries) updates[Number((entry.target as HTMLElement).dataset.block)] = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      setMeasured((old) => Object.entries(updates).some(([key, value]) => Math.abs((old[Number(key)] ?? 0) - value) > .5) ? { ...old, ...updates } : old);
    });
    element.querySelectorAll('[data-block]').forEach((block) => observer.observe(block));
    if (focusIndex.current !== undefined) {
      element.querySelector<HTMLButtonElement>(`[data-word-index="${focusIndex.current}"]`)?.focus({ preventScroll: true });
      focusIndex.current = undefined;
    }
    return () => observer.disconnect();
  }, [visible.start, visible.end, blocks, focusRevision]);

  function startSelection(event: React.PointerEvent, wordId: string) {
    if (event.button !== 0) return;
    const owner = event.currentTarget.ownerDocument.defaultView!;
    const updateEndpoint = (event: PointerEvent) => {
      const word = owner.document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-word-index]');
      if (!word || !root.current?.contains(word)) return;
      const index = Number(word.dataset.wordIndex);
      if (Number.isInteger(index) && transcript.words[index]) select(transcript.words[index].id);
    };
    const finish = (event: PointerEvent) => {
      // React enter/leave synthesis is not a reliable drag boundary after a
      // portal host has been adopted between native documents. Resolve release
      // in the owning document too, including coalesced rapid pointer movement.
      updateEndpoint(event);
      if (anchor.current && pendingPointerSelection.current && pendingPointerSelection.current.end - pendingPointerSelection.current.start > .001) {
        setSelectionAction({
          x: Math.max(8, Math.min(owner.innerWidth - 148, event.clientX + 10)),
          y: Math.max(8, Math.min(owner.innerHeight - 38, event.clientY + 10))
        });
      }
      anchor.current = null;
      pendingPointerSelection.current = undefined;
    };
    const cancel = () => { anchor.current = null; pendingPointerSelection.current = undefined; };
    pointerGesture(event, { move: updateEndpoint, finish, cancel });
    setSelectionAction(undefined); pendingPointerSelection.current = undefined;
    if (!event.shiftKey || !anchor.current) anchor.current = wordId;
    select(wordId);
  }

  useEffect(() => () => {
    const pending = pendingScroll.current;
    if (pending) pending.owner.cancelAnimationFrame(pending.id);
  }, []);

  useEffect(() => { if (!selection) setSelectionAction(undefined); }, [selection]);

  useEffect(() => {
    const canvas = markerCanvas.current;
    const scroller = root.current;
    if (!canvas || !scroller || !findOpen) return;
    const draw = () => {
      const cssWidth = 10;
      const cssHeight = Math.max(1, scroller.clientHeight);
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.ceil(cssWidth * ratio);
      canvas.height = Math.ceil(cssHeight * ratio);
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, cssWidth, cssHeight);
      const styles = getComputedStyle(document.documentElement);
      const normalColor = styles.getPropertyValue('--cs-search-match').trim() || styles.getPropertyValue('--cs-accent-highlight').trim();
      const activeColor = styles.getPropertyValue('--cs-search-current').trim() || styles.getPropertyValue('--cs-accent').trim();
      for (let index = 0; index < matches.length; index += 1) {
        const position = transcript.words.length <= 1 ? 0 : matches[index].startWord / (transcript.words.length - 1);
        const y = Math.min(cssHeight - 2, Math.max(0, position * (cssHeight - 2)));
        context.fillStyle = index === activeResult ? activeColor : normalColor;
        context.fillRect(index === activeResult ? 0 : 3, y, index === activeResult ? 10 : 7, index === activeResult ? 3 : 2);
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(scroller);
    window.addEventListener('resize', draw);
    return () => { observer.disconnect(); window.removeEventListener('resize', draw); };
  }, [findOpen, matches, activeResult, transcript.words.length]);

  const select = (id: string) => {
    if (!anchor.current) return;
    const range = wordSelectionRange(transcript.words, anchor.current, id);
    if (range) { pendingPointerSelection.current = range; onSelection(range); }
  };

  const markerClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (!matches.length) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const target = Math.max(0, Math.min(1, (event.clientY - bounds.top) / Math.max(1, bounds.height))) * Math.max(0, transcript.words.length - 1);
    let low = 0; let high = matches.length;
    while (low < high) { const middle = (low + high) >>> 1; if (matches[middle].startWord < target) low = middle + 1; else high = middle; }
    const candidates = [Math.max(0, low - 1), Math.min(matches.length - 1, low)];
    const next = candidates.reduce((best, value) => Math.abs(matches[value].startWord - target) < Math.abs(matches[best].startWord - target) ? value : best, candidates[0]);
    setActiveResult(next);
    scrollToMatch(matches[next]);
  };

  return <section ref={shell} className={`expanded-transcript-shell ${findOpen ? 'find-open' : ''}`} data-find-scope="transcript" aria-label="Transcript panel">
    {findOpen && <div className="transcript-find-bar" role="search">
      <Search size={13}/>
      <input ref={findInput} value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Find in transcript" placeholder="Find in transcript" onKeyDown={(event) => {
        if (event.key === 'Enter') { event.preventDefault(); navigateResult(event.shiftKey ? -1 : 1); }
        if (event.key === 'Escape') { event.preventDefault(); closeFind(); }
      }}/>
      <output aria-live="polite">{deferredQuery.trim() ? matches.length ? `${Math.min(activeResult + 1, matches.length)} of ${matches.length}` : '0 of 0' : '0 of 0'}</output>
      <button type="button" className="icon-button" aria-label="Previous transcript match" title="Previous match (Shift+Enter)" disabled={!matches.length} onClick={() => navigateResult(-1)}><ChevronUp size={13}/></button>
      <button type="button" className="icon-button" aria-label="Next transcript match" title="Next match (Enter)" disabled={!matches.length} onClick={() => navigateResult(1)}><ChevronDown size={13}/></button>
      <button type="button" className="icon-button" aria-label="Seek to transcript match" title="Seek playback to current match" disabled={!matches.length} onClick={() => onSeek(matches[activeResult]?.start ?? 0)}><Crosshair size={13}/></button>
      <button type="button" className="icon-button" aria-label="Close transcript search" title="Close (Escape)" onClick={closeFind}><X size={13}/></button>
    </div>}
    <div ref={root} className="expanded-text" aria-label="Transcript" tabIndex={0} onPointerDown={(event) => {
      if (event.button !== 0 || (event.target as Element).closest('button')) return;
      setSelectionAction(undefined); onSelection(null);
    }} onScroll={(event) => {
      const element = event.currentTarget;
      const owner = element.ownerDocument.defaultView;
      if (!owner) return;
      const pending = pendingScroll.current;
      if (pending?.owner === owner) return;
      if (pending) pending.owner.cancelAnimationFrame(pending.id);
      pendingScroll.current = { owner, id: owner.requestAnimationFrame(() => {
        pendingScroll.current = undefined;
        setViewport((old) => ({ ...old, top: element.scrollTop }));
      }) };
    }}><div className="expanded-text-copy">
      <div aria-hidden style={{ height: offsets[visible.start] ?? 0 }}/>
      {blocks.slice(visible.start, visible.end).map((words, local) => {
        const block = visible.start + local;
        return <div key={block} data-block={block}>{words.map((word, index) => {
          const global = block * BLOCK_SIZE + index;
          return <button data-word-index={global} key={word.id} className={[
            currentWord?.id === word.id ? 'current' : '',
            selection && word.end >= selection.start && word.start <= selection.end ? 'selected' : '',
            matchFlags[global] === 1 ? 'find-match' : '',
            matchFlags[global] === 2 ? 'find-current' : ''
          ].join(' ')}
          onPointerDown={(event) => startSelection(event, word.id)}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const target = event.key === 'Home' ? 0 : event.key === 'End' ? transcript.words.length - 1 : Math.max(0, Math.min(transcript.words.length - 1, global + (event.key === 'ArrowRight' ? 1 : -1)));
            if (event.shiftKey) { anchor.current ??= word.id; select(transcript.words[target].id); } else anchor.current = null;
            focusIndex.current = target; setFocusRevision((value) => value + 1);
            const top = offsets[Math.floor(target / BLOCK_SIZE)]; root.current!.scrollTop = top; setViewport((old) => ({ ...old, top }));
          }}
          onClick={() => { manualScroll.current = false; onSeek(word.start); }} onDoubleClick={() => { setSelectionAction(undefined); onEdit(word.id); }}>{word.correctedText ?? word.text}</button>;
        })}</div>;
      })}
      <div aria-hidden style={{ height: Math.max(0, (offsets.at(-1) ?? 0) - (offsets[visible.end] ?? 0)) }}/>
    </div></div>
    {findOpen && matches.length > 0 && <canvas ref={markerCanvas} className="transcript-find-markers" aria-label={`${matches.length} transcript search result positions`} onClick={markerClick}/>} 
    {selectionAction && selection && selection.end - selection.start > .001 && <button type="button" className="transcript-selection-action" style={{ left: selectionAction.x, top: selectionAction.y }} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); setSelectionAction(undefined); onCreateSegment(); }}><Scissors size={13}/> Create segment</button>}
  </section>;
}
