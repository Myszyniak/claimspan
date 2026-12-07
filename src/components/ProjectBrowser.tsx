import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, ChevronUp, ExternalLink, File, FolderTree, Globe2, Link2, MessageSquareText, PanelRightClose, Search, Tag, X } from 'lucide-react';
import type { ProjectRecord, ProjectTaxonomy, ResearchWorkspace, Segment, SegmentLink } from '../shared/types';
import { storedRelationColor } from '../lib/colors';
import { buildProjectBrowserIndex, buildProjectBrowserSearchEntries, searchProjectBrowser, type ProjectBrowserConnection, type ProjectBrowserEvidence, type ProjectBrowserSearchEntry, type ProjectBrowserSegment, type ProjectBrowserTag } from '../lib/projectBrowser';
import { relationDefinition, statusDefinition } from '../lib/taxonomy';
import { formatTime } from '../lib/time';
import { segmentDisplayLabel } from '../lib/research';
import projectBrowserEmpty from '../../build/branding/claimspan-project-browser-empty.svg';

const PAGE_SIZE = 120;
type SectionId = 'segments' | 'tags' | 'relationships' | 'evidence';

interface ProjectBrowserProps {
  project: ProjectRecord;
  segments: Segment[];
  links: SegmentLink[];
  notes: Record<string, string>;
  taxonomy: ProjectTaxonomy;
  research: ResearchWorkspace;
  selectedId?: string;
  onNavigateSegment: (id: string) => void;
  onClearSelection: () => void;
  onNavigateResearch: (tab: 'matrix' | 'reports', id?: string) => void;
  onOpenEvidence: (value: string) => void;
  onClose: () => void;
}

function Section({ id, label, count, open, onToggle, children }: { id: SectionId; label: string; count: number; open: boolean; onToggle: (id: SectionId) => void; children: ReactNode }) {
  return <section className={`project-tree-section ${open ? 'open' : ''}`}>
    <button className="project-tree-heading" aria-expanded={open} onClick={() => onToggle(id)}>{open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}<span>{label} <small>({count.toLocaleString()})</small></span></button>
    {open && <div className="project-tree-children">{children}</div>}
  </section>;
}

function More({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  if (shown >= total) return null;
  return <button className="project-browser-more" onClick={onMore}>Show {Math.min(PAGE_SIZE, total - shown).toLocaleString()} more <small>{(total - shown).toLocaleString()} remaining</small></button>;
}

export function ProjectBrowser({ project, segments, links, notes, taxonomy, research, selectedId, onNavigateSegment, onClearSelection, onNavigateResearch, onOpenEvidence, onClose }: ProjectBrowserProps) {
  const root = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [findOpen, setFindOpen] = useState(false);
  const [activeResult, setActiveResult] = useState(0);
  const [expanded, setExpanded] = useState<Record<SectionId, boolean>>({ segments: true, tags: false, relationships: false, evidence: false });
  const [expandedTags, setExpandedTags] = useState<Record<string, boolean>>({});
  const [limits, setLimits] = useState<Record<'segments' | 'relationships' | 'evidence', number>>({ segments: PAGE_SIZE, relationships: PAGE_SIZE, evidence: PAGE_SIZE });
  const index = useMemo(() => buildProjectBrowserIndex(segments, links, notes), [segments, links, notes]);
  const filtered = useMemo(() => ({ segments: index.segments, connections: index.connections, evidence: index.evidence, tags: index.tags }), [index]);
  const searchEntries = useMemo(() => buildProjectBrowserSearchEntries({ project, index, notes, taxonomy, research }), [project, index, notes, taxonomy, research]);
  const searchResults = useMemo(() => searchProjectBrowser(searchEntries, deferredQuery), [searchEntries, deferredQuery]);
  const searching = Boolean(deferredQuery.trim());
  const selected = selectedId ? index.segmentById.get(selectedId) : undefined;
  const selectedConnections = selectedId ? index.connectionsBySegment.get(selectedId) ?? [] : [];
  const laneNames = useMemo(() => new Map(project.lanes.map((lane) => [lane.id, lane.name])), [project.lanes]);
  const toggle = (id: SectionId) => setExpanded((value) => ({ ...value, [id]: !value[id] }));
  const grow = (key: keyof typeof limits) => setLimits((value) => ({ ...value, [key]: value[key] + PAGE_SIZE }));
  const visibleSegments = filtered.segments.slice(0, limits.segments);
  const visibleConnections = filtered.connections.slice(0, limits.relationships);
  const visibleEvidence = filtered.evidence.slice(0, limits.evidence);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const openFind = () => { setFindOpen(true); window.requestAnimationFrame(() => searchInput.current?.focus({ preventScroll: true })); };
    element.addEventListener('claimspan:open-find', openFind);
    return () => element.removeEventListener('claimspan:open-find', openFind);
  }, []);

  useEffect(() => { setActiveResult(0); }, [deferredQuery]);
  useEffect(() => {
    root.current?.querySelector<HTMLElement>(`[data-project-search-result="${activeResult}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [activeResult]);

  const navigateSearchResult = (result: ProjectBrowserSearchEntry | undefined) => {
    if (!result) return;
    if (result.destination.kind === 'segment') onNavigateSegment(result.destination.id);
    else if (result.destination.kind === 'case') onNavigateResearch('matrix', result.destination.id);
    else if (result.destination.kind === 'evidence') result.destination.value ? onOpenEvidence(result.destination.value) : onNavigateResearch('matrix', result.destination.id);
    else if (result.destination.kind === 'report') onNavigateResearch('reports', result.destination.id);
  };

  const moveSearchResult = (direction: -1 | 1) => {
    if (!searchResults.length) return;
    setActiveResult((value) => (value + direction + searchResults.length) % searchResults.length);
  };

  const closeFind = () => {
    setQuery(''); setFindOpen(false); setActiveResult(0); root.current?.focus({ preventScroll: true });
  };

  const segmentItem = (item: ProjectBrowserSegment) => {
    const segment = item.segment; const status = statusDefinition(segment.status, taxonomy); const lane = laneNames.get(segment.laneId) ?? 'Missing lane';
    return <button key={segment.id} className={`project-browser-segment ${selectedId === segment.id ? 'selected' : ''}`} onClick={() => onNavigateSegment(segment.id)} title={`${segmentDisplayLabel(segment)} · ${segment.title} · internal ID ${segment.id}`}>
      <span className="project-browser-segment-color" style={{ backgroundColor: segment.color }}/><span className="project-browser-status" title={status.label}>{status.emoji}</span>
      <span className="project-browser-item-copy"><strong>{segmentDisplayLabel(segment)} <span>{segment.title}</span></strong><small>{formatTime(segment.start, true)} · {lane}</small></span>
      <span className="project-browser-badges">{item.connectionCount > 0 && <i title={`${item.connectionCount} relationships`}><Link2 size={10}/>{item.connectionCount}</i>}{item.evidenceCount > 0 && <i title={`${item.evidenceCount} sources`}><File size={10}/>{item.evidenceCount}</i>}{item.hasNotes && <i title="Has research notes"><MessageSquareText size={10}/></i>}</span>
    </button>;
  };

  const tagItem = (item: ProjectBrowserTag) => {
    const open = Boolean(expandedTags[item.key]);
    return <div className={`project-browser-tag ${open ? 'open' : ''}`} key={item.key}>
      <button className="project-browser-tag-heading" aria-expanded={open} onClick={() => setExpandedTags((value) => ({ ...value, [item.key]: !value[item.key] }))}>
        {open ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}<Tag size={12}/><span><strong>{item.label}</strong><small>{item.segments.length.toLocaleString()} {item.segments.length === 1 ? 'segment' : 'segments'}</small></span>
      </button>
      {open && <div className="project-browser-tag-segments">{item.segments.map(segmentItem)}</div>}
    </div>;
  };

  const endpoint = (id: string, segment: Segment | undefined) => segment
    ? <button className="project-browser-endpoint" title={`${segment.title} · internal ID ${segment.id}`} onClick={() => onNavigateSegment(id)}>{segmentDisplayLabel(segment)}</button>
    : <span className="project-browser-endpoint missing" title="Referenced segment is missing"><AlertTriangle size={10}/>{id}</span>;

  const connectionItem = (item: ProjectBrowserConnection) => {
    const definition = relationDefinition(item.link.type, taxonomy); const color = storedRelationColor(item.link.type, item.link.color, item.link.customColor, taxonomy);
    return <div className={`project-browser-relationship ${item.missingIds.length ? 'broken' : ''}`} key={item.link.id}>
      <span className="project-browser-link-color" style={{ backgroundColor: color }}/>{endpoint(item.link.from, item.from)}<span className="project-browser-relation" style={{ color }} title={definition.label}>{definition.label}</span>{endpoint(item.link.to, item.to)}
    </div>;
  };

  const evidenceItem = (item: ProjectBrowserEvidence) => <div className="project-browser-evidence" key={item.key}>
    <button className="project-browser-evidence-main" onClick={() => onNavigateSegment(item.segment.id)} title={`Go to ${segmentDisplayLabel(item.segment)} · internal ID ${item.segment.id}`}>
      {item.source.kind === 'url' ? <Globe2 size={13}/> : <File size={13}/>}<span><strong>{item.source.label || 'Untitled source'}</strong><small>{segmentDisplayLabel(item.segment)} · {item.source.linked ? 'linked file' : item.source.kind}</small></span>
    </button><button className="project-browser-open" aria-label={`Open ${item.source.label}`} title="Open source" onClick={() => onOpenEvidence(item.source.value)}><ExternalLink size={12}/></button>
  </div>;

  return <aside ref={root} className="project-browser-panel" aria-label="Project Browser" data-find-scope="project-browser" tabIndex={-1}>
    <div className="project-browser-head"><div><FolderTree size={15}/><span><strong>Project Browser</strong></span></div><button className="icon-button" aria-label="Collapse Project Browser" title="Collapse Project Browser" onClick={onClose}><PanelRightClose size={16}/></button></div>
    <label className={`project-browser-search ${findOpen ? 'find-open' : ''}`}><Search size={13}/><input ref={searchInput} value={query} onFocus={() => setFindOpen(true)} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
      if (event.key === 'Enter') { event.preventDefault(); if (searching && searchResults.length) { if (event.shiftKey) moveSearchResult(-1); else navigateSearchResult(searchResults[activeResult]); } }
      if (event.key === 'ArrowDown') { event.preventDefault(); moveSearchResult(1); }
      if (event.key === 'ArrowUp') { event.preventDefault(); moveSearchResult(-1); }
      if (event.key === 'Escape') { event.preventDefault(); closeFind(); }
    }} placeholder="Find every project object…" aria-label="Search Project Browser"/>{findOpen && <output aria-live="polite">{searching && searchResults.length ? `${Math.min(activeResult + 1, searchResults.length)} of ${searchResults.length}` : '0 of 0'}</output>}{findOpen && <button type="button" aria-label="Previous Project Browser result" title="Previous result (Shift+Enter)" disabled={!searchResults.length} onClick={() => moveSearchResult(-1)}><ChevronUp size={12}/></button>}{findOpen && <button type="button" aria-label="Next Project Browser result" title="Next result (Enter)" disabled={!searchResults.length} onClick={() => moveSearchResult(1)}><ChevronDown size={12}/></button>}{(query || findOpen) && <button type="button" aria-label="Close Project Browser search" title="Close search" onClick={closeFind}><X size={12}/></button>}</label>
    <div className="project-browser-scroll" onPointerDown={(event) => { if (event.button === 0 && !(event.target as Element).closest('button,input,textarea,select,a,[contenteditable=true],[role=textbox]')) onClearSelection(); }}>
      {searching && <div className="project-browser-find-results" role="listbox" aria-label="Project Browser search results">
        {searchResults.map((result, resultIndex) => <button type="button" role="option" aria-selected={resultIndex === activeResult} data-project-search-result={resultIndex} className={resultIndex === activeResult ? 'active' : ''} key={result.id} onMouseEnter={() => setActiveResult(resultIndex)} onClick={() => navigateSearchResult(result)}><span>{result.section}</span><strong>{result.label}</strong><small>{result.detail}</small></button>)}
        {!searchResults.length && <p className="project-browser-empty">No matching project objects</p>}
      </div>}
      {!searching && <>
      {!searching && !index.segments.length && !index.connections.length && !index.evidence.length && <div className="project-browser-empty-art"><img src={projectBrowserEmpty} alt=""/><span>Research objects and their connections will appear here.</span></div>}
      {!searching && selected && <section className="project-browser-focus" aria-label={`Connections for ${segmentDisplayLabel(selected)}`}>
        <button className="project-browser-focus-title" onClick={() => onNavigateSegment(selected.id)} title={`Permanent internal ID: ${selected.id}`}><span>Selected</span><strong>{segmentDisplayLabel(selected)} · {selected.title}</strong></button>
        <div className="project-browser-focus-links">{selectedConnections.length ? selectedConnections.slice(0, 8).map((item) => { const otherId = item.link.from === selected.id ? item.link.to : item.link.from; const other = index.segmentById.get(otherId); const definition = relationDefinition(item.link.type, taxonomy); const color = storedRelationColor(item.link.type, item.link.color, item.link.customColor, taxonomy); return other ? <button key={item.link.id} onClick={() => onNavigateSegment(otherId)} title={`${definition.label}: ${other.title} · internal ID ${other.id}`}><i style={{ backgroundColor: color }}/><span>{definition.label}</span><strong>{segmentDisplayLabel(other)}</strong></button> : <span key={item.link.id} className="missing"><AlertTriangle size={10}/> Missing {otherId}</span>; }) : <small>No linked segments yet</small>}{selectedConnections.length > 8 && <small>+{selectedConnections.length - 8} more</small>}</div>
      </section>}
      <Section id="segments" label={searching ? 'Matching segments' : 'Segments'} count={filtered.segments.length} open={searching || expanded.segments} onToggle={toggle}>
        {visibleSegments.map(segmentItem)}{!filtered.segments.length && <p className="project-browser-empty">{searching ? 'No matching segments' : 'No segments yet'}</p>}<More shown={visibleSegments.length} total={filtered.segments.length} onMore={() => grow('segments')}/>
      </Section>
      <Section id="tags" label={searching ? 'Matching tags' : 'Tags'} count={filtered.tags.length} open={searching || expanded.tags} onToggle={toggle}>
        {filtered.tags.map(tagItem)}{!filtered.tags.length && <p className="project-browser-empty">{searching ? 'No matching tags' : 'No tags assigned yet'}</p>}
      </Section>
      <Section id="relationships" label={searching ? 'Matching relationships' : 'Relationships'} count={filtered.connections.length} open={searching || expanded.relationships} onToggle={toggle}>
        {visibleConnections.map(connectionItem)}{!filtered.connections.length && <p className="project-browser-empty">{searching ? 'No matching relationships' : 'No relationships yet'}</p>}<More shown={visibleConnections.length} total={filtered.connections.length} onMore={() => grow('relationships')}/>
      </Section>
      <Section id="evidence" label={searching ? 'Matching sources' : 'Sources'} count={filtered.evidence.length} open={searching || expanded.evidence} onToggle={toggle}>
        {visibleEvidence.map(evidenceItem)}{!filtered.evidence.length && <p className="project-browser-empty">{searching ? 'No matching sources' : 'No sources attached to segments yet'}</p>}<More shown={visibleEvidence.length} total={filtered.evidence.length} onMore={() => grow('evidence')}/>
      </Section>
      </>}
    </div>
  </aside>;
}
