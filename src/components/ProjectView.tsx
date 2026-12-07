import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Archive, ArrowLeft, AudioLines, BookOpenText, ChevronDown, Download, FileSearch, FileText, FolderInput, Gauge, Maximize2, MessageSquareText, Network, Plus, Search, Settings, Video } from 'lucide-react';
import type { AIProviderId, EvidenceMatrixBundle, JobEvent, Lane, Preferences, ProjectBundle, ProjectExportEstimate, ProjectExportOptions, ProjectHistorySnapshot, ProjectPanelSizes, ProjectRecord, SearchResult, Segment, SegmentLink, Transcript } from '../shared/types';
import { checkpointHistory, emptyHistory, redoHistory, undoHistory, type HistoryState } from '../lib/history';
import { clipFilename, createLink, createSegment, moveSegmentToLane, renameTimelineLane, segmentDisplayLabel, wordsInRange } from '../lib/research';
import { DEFAULT_PANEL_SIZES, MIN_PLAYER_HEIGHT, MIN_PROJECT_BROWSER_WIDTH, MIN_TIMELINE_SURFACE_HEIGHT, MIN_TIMELINE_WIDTH, PROJECT_BROWSER_OVERLAY_BREAKPOINT, PROJECT_FIXED_ROWS_HEIGHT, maxProjectBrowserWidth, normalisePanelSizes, samePanelSizes, sourceMediaPreviewWidth } from '../lib/layout';
import { normaliseProjectTaxonomy } from '../lib/taxonomy';
import { clamp, fitTimelineZoom, formatTime } from '../lib/time';
import { message } from '../App';
import { SettingsPanel } from './SettingsPanel';
import { Timeline, type TimeSelection } from './Timeline';
import { Inspector } from './Inspector';
import { CodexPanel } from './CodexPanel';
import { ProjectContextDialog } from './ProjectContextDialog';
import { ProjectBrowser } from './ProjectBrowser';
import { MediaPlayer } from './MediaPlayer';
import { ResearchWorkspacePanel } from './ResearchWorkspacePanel';
import { ExpandedTranscript } from './ExpandedTranscript';
import { DockableWorkspace, type DockablePanelDefinition } from './DockableWorkspace';
import { AddToMatrixDialog, type MatrixAddMaterial } from './AddToMatrixDialog';
import { EvidenceMatrixLauncher } from './EvidenceMatrixLauncher';
import { EvidenceMatrixWorkspace } from './EvidenceMatrixWorkspace';
import { DEFAULT_LANE_COLOR, DEFAULT_LANE_EMOJI } from '../shared/laneAppearance';
import { sourceForTranscriptSelection } from '../lib/evidenceMatrix';

import { flushPendingEdits, scheduleDraft } from '../lib/drafts';

export function ProjectView({ initial, preferences, onPreferences, onBack, onSettings, settingsOpen, closeSettings }: { initial: ProjectBundle; preferences: Preferences; onPreferences: (value: Preferences) => void; onBack: () => void; onSettings: () => void; settingsOpen: boolean; closeSettings: () => void }) {
  const projectShell = useRef<HTMLDivElement>(null);
  const initialResearchChatOpen = initial.project.uiState.researchChatOpen ?? ((initial.project.ai?.provider ?? 'none') !== 'none');
  const [bundle, setBundle] = useState(initial); const [selection, setSelection] = useState<TimeSelection | null>(null); const [selectedId, setSelectedId] = useState(initial.project.uiState.selectedSegmentId); const [currentTime, setCurrentTime] = useState(initial.project.uiState.playhead || 0); const [playing, setPlaying] = useState(false); const [volume, setVolume] = useState(.9); const [rate, setRate] = useState(1); const [jobs, setJobs] = useState<JobEvent[]>([]); const [transcriptionStarting, setTranscriptionStarting] = useState(false); const [error, setError] = useState<string | null>(null); const [importCandidate, setImportCandidate] = useState<string | null>(null); const [searchOpen, setSearchOpen] = useState(false); const [context, setContext] = useState<{ x: number; y: number; segmentId?: string } | null>(null); const mediaRef = useRef<HTMLMediaElement | null>(null); const projectSaveTimer = useRef<number>(); const timelineScrollSaveTimer = useRef<number>(); const activeResizeCleanup = useRef<() => void>();
  const [codexPanelOpen, setCodexPanelOpen] = useState(initialResearchChatOpen);
  const [contextOpen, setContextOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [timelineViewportWidth, setTimelineViewportWidth] = useState(1100);
  const [videoFullscreen, setVideoFullscreen] = useState(false);
  const [projectBrowserOpen, setProjectBrowserOpen] = useState(true);
  const [reportGeneratorOpen, setReportGeneratorOpen] = useState<{ reportId?: string } | null>(null);
  const [matrixMaterial, setMatrixMaterial] = useState<MatrixAddMaterial | null>(null);
  const [matrixNotice, setMatrixNotice] = useState('');
  const [matrixLauncherOpen, setMatrixLauncherOpen] = useState(false);
  const [activeMatrix, setActiveMatrix] = useState<EvidenceMatrixBundle | null>(null);
  const [embeddedMatrix, setEmbeddedMatrix] = useState<EvidenceMatrixBundle | null>(null);
  const [matrixProjects, setMatrixProjects] = useState<ProjectRecord[]>([initial.project]);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [chatJobs, setChatJobs] = useState<Record<string, JobEvent>>({});
  const [layoutControlHost, setLayoutControlHost] = useState<HTMLDivElement | null>(null);
  const [panelSizes, setPanelSizes] = useState<ProjectPanelSizes>(() => normalisePanelSizes(initial.project.uiState.panelSizes, window.innerWidth, window.innerHeight, Boolean(initial.project.uiState.selectedSegmentId), Boolean(initial.project.uiState.selectedSegmentId) && initialResearchChatOpen, true));
  const panelSizesRef = useRef(panelSizes);
  const selected = bundle.segments.find((segment) => segment.id === selectedId) ?? null;
  const taxonomy = useMemo(() => normaliseProjectTaxonomy(preferences.taxonomy), [preferences.taxonomy]);
  const mediaPreviewWidth = sourceMediaPreviewWidth(panelSizes.playerHeight, bundle.source?.width, bundle.source?.height);
  const bundleRef = useRef(bundle);
  const selectedIdRef = useRef(selectedId);
  const historyRef = useRef<HistoryState<ProjectHistorySnapshot>>(emptyHistory());
  const historyBusyRef = useRef(false);
  const historyCoalesceRef = useRef<{ key?: string; at: number }>({ at: 0 });
  bundleRef.current = bundle;
  selectedIdRef.current = selectedId;

  useEffect(() => {
    if (!preferences.workspacePath) return;
    let active = true;
    void window.claimspanApi.listProjects(preferences.workspacePath).then((projects) => { if (active) setMatrixProjects(projects); }).catch((reason) => { if (active) setError(message(reason)); });
    return () => { active = false; };
  }, [preferences.workspacePath]);

  const captureHistory = useCallback((value: ProjectBundle = bundleRef.current): ProjectHistorySnapshot => structuredClone({
    project: { ...value.project, uiState: { ...value.project.uiState, selectedSegmentId: selectedIdRef.current } },
    segments: value.segments,
    notes: value.notes,
    links: value.links
  }), []);

  const checkpoint = useCallback((snapshot: ProjectHistorySnapshot, key?: string) => {
    const now = Date.now();
    const coalesce = Boolean(key && historyCoalesceRef.current.key === key && now - historyCoalesceRef.current.at < 1200);
    historyRef.current = coalesce ? { ...historyRef.current, future: [] } : checkpointHistory(historyRef.current, snapshot);
    historyCoalesceRef.current = { key, at: now };
  }, []);

  const restoreHistory = useCallback(async (direction: 'undo' | 'redo') => {
    if (historyBusyRef.current) return;
    try { await flushPendingEdits(); } catch(reason) {setError(message(reason));return;}
    const previousState = historyRef.current;
    const current = captureHistory();
    const step = direction === 'undo' ? undoHistory(previousState, current) : redoHistory(previousState, current);
    if (!step.target) return;
    historyBusyRef.current = true;
    historyRef.current = step.state;
    historyCoalesceRef.current = { at: 0 };
    window.clearTimeout(projectSaveTimer.current);
    window.clearTimeout(timelineScrollSaveTimer.current);
    try {
      const live = bundleRef.current;
      const target = structuredClone(step.target);
      target.project = {
        ...target.project,
        path: live.project.path,
        uiState: { ...live.project.uiState, selectedSegmentId: target.project.uiState.selectedSegmentId }
      };
      const restored = await window.claimspanApi.restoreProjectHistory(live.project.path, target);
      const nextSelectedId = restored.segments.some((segment) => segment.id === target.project.uiState.selectedSegmentId) ? target.project.uiState.selectedSegmentId : undefined;
      restored.project.uiState.selectedSegmentId = nextSelectedId;
      bundleRef.current = restored;
      selectedIdRef.current = nextSelectedId;
      setBundle(restored);
      setSelectedId(nextSelectedId);
      setSelection(null);
      setContext(null);
      setHistoryRevision((value) => value + 1);
    } catch (reason) {
      historyRef.current = previousState;
      setError(message(reason));
    } finally {
      historyBusyRef.current = false;
    }
  }, [captureHistory]);

  const reload = useCallback(async () => { try { await flushPendingEdits(); const before=bundleRef.current; const loaded = await window.claimspanApi.loadProject(bundle.project.path);const live=bundleRef.current;const merged={...live,source:loaded.source,waveform:loaded.waveform,waveformLevels:loaded.waveformLevels,warnings:loaded.warnings,transcript:live.transcript===before.transcript?loaded.transcript:live.transcript};bundleRef.current=merged;setBundle(merged); } catch (reason) { setError(message(reason)); } }, [bundle.project.path]);
  useEffect(() => window.claimspanApi.onJob((event) => {
    if (event.projectPath !== bundle.project.path) return;
    setJobs((all) => [event, ...all.filter((item) => item.id !== event.id && !(event.status === 'started' && item.type === event.type && item.segmentId === event.segmentId && item.status === 'failed'))].slice(0, 8));
    if (event.type === 'ai' && event.segmentId) {
      const segmentId = event.segmentId;
      setChatJobs((current) => ({ ...current, [segmentId]: event }));
      if (['complete', 'failed', 'cancelled'].includes(event.status)) window.setTimeout(() => setChatJobs((current) => {
        if (current[segmentId]?.id !== event.id) return current;
        const next = { ...current }; delete next[segmentId]; return next;
      }), 20_000);
    }
    if (event.type === 'transcription' && ['started', 'failed', 'cancelled', 'complete'].includes(event.status)) setTranscriptionStarting(false);
    if (event.status === 'complete' && ['waveform','proxy','thumbnail','transcription','cache'].includes(event.type)) void reload();
  }), [reload, bundle.project.path]);
  useEffect(() => window.claimspanApi.onFileMenuCommand((command) => {
    if (command === 'save-as') void saveProjectAs();
    if (command === 'export-project') setExportOpen(true);
    if (command === 'import-media') void chooseMedia();
    if (command === 'import-transcript') void importTranscript();
  }), [bundle.project.path]);

  const saveProject = useCallback((project: ProjectRecord) => {
    checkpoint(captureHistory(), 'project');
    const next = { ...bundleRef.current, project };
    bundleRef.current = next;
    setBundle(next);
    window.clearTimeout(projectSaveTimer.current);
    scheduleDraft({kind:'project',root:project.path,value:project});
  }, [captureHistory, checkpoint]);
  function setProjectProvider(provider: AIProviderId) {
    const current = bundleRef.current;
    saveProject({ ...current.project, ai: { ...(current.project.ai ?? { provider: 'none' }), provider } });
  }
  function updateUi(patch: Partial<ProjectRecord['uiState']>) {
    setBundle((current) => {
      const project = { ...current.project, uiState: { ...current.project.uiState, ...patch } };
      window.clearTimeout(projectSaveTimer.current);
      scheduleDraft({kind:'project',root:project.path,value:project});
      const next = { ...current, project };
      bundleRef.current = next;
      return next;
    });
  }
  function setResearchChatOpen(open: boolean) { setCodexPanelOpen(open); updateUi({ researchChatOpen: open }); }
  function timelineScrolled(scrollLeft: number) {
    window.clearTimeout(timelineScrollSaveTimer.current);
    updateUi({ scrollLeft });
  }
  panelSizesRef.current = panelSizes;

  useEffect(() => () => {
    window.clearTimeout(timelineScrollSaveTimer.current);
    activeResizeCleanup.current?.();
  }, []);

  useEffect(() => {
    return window.claimspanApi.onWindowFullscreenChange(setVideoFullscreen);
  }, []);

  useEffect(() => {
    const constrainLayout = () => {
      const next = normalisePanelSizes(panelSizesRef.current, window.innerWidth, window.innerHeight, Boolean(selected), Boolean(selected && codexPanelOpen), projectBrowserOpen);
      window.scrollTo(0, 0); document.documentElement.scrollLeft = 0; document.body.scrollLeft = 0;
      if (samePanelSizes(next, panelSizesRef.current)) return;
      panelSizesRef.current = next; setPanelSizes(next); updateUi({ panelSizes: next });
    };
    constrainLayout(); window.addEventListener('resize', constrainLayout); return () => window.removeEventListener('resize', constrainLayout);
  }, [Boolean(selected), codexPanelOpen, projectBrowserOpen]);

  function resizePanel(key: keyof ProjectPanelSizes, event: React.PointerEvent, direction: 1 | -1, min: number, max: number) {
    event.preventDefault(); event.stopPropagation();
    activeResizeCleanup.current?.();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const vertical = key === 'playerHeight' || key === 'transcriptHeight';
    const startCoordinate = vertical ? event.clientY : event.clientX;
    const startSize = panelSizesRef.current[key];
    document.body.classList.add(vertical ? 'resizing-row' : 'resizing-column');
    const move = (moveEvent: PointerEvent) => {
      const coordinate = vertical ? moveEvent.clientY : moveEvent.clientX;
      const size = clamp(startSize + (coordinate - startCoordinate) * direction, min, max);
      const requested = { ...panelSizesRef.current, [key]: Math.round(size) };
      const next = normalisePanelSizes(requested, window.innerWidth, window.innerHeight, Boolean(selected), Boolean(selected && codexPanelOpen), projectBrowserOpen);
      panelSizesRef.current = next; setPanelSizes(next);
    };
    let finished = false;
    const cleanup = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); window.removeEventListener('blur', end);
      document.body.classList.remove('resizing-row', 'resizing-column');
      if (activeResizeCleanup.current === cleanup) activeResizeCleanup.current = undefined;
    };
    const end = () => {
      if (finished) return; finished = true; cleanup();
      window.scrollTo(0, 0); document.documentElement.scrollLeft = 0; document.body.scrollLeft = 0;
      updateUi({ panelSizes: panelSizesRef.current });
    };
    activeResizeCleanup.current = cleanup;
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end, { once: true }); window.addEventListener('pointercancel', end, { once: true }); window.addEventListener('blur', end, { once: true });
  }

  function resetPanel(key: keyof ProjectPanelSizes) {
    const next = normalisePanelSizes({ ...panelSizesRef.current, [key]: DEFAULT_PANEL_SIZES[key] }, window.innerWidth, window.innerHeight, Boolean(selected), Boolean(selected && codexPanelOpen), projectBrowserOpen);
    panelSizesRef.current = next; setPanelSizes(next); updateUi({ panelSizes: next });
  }

  useEffect(() => {
    if (!activeMatrix && document.activeElement === document.body) projectShell.current?.focus({ preventScroll: true });
  }, [activeMatrix, selectedId]);

  function handleProjectKey(event: React.KeyboardEvent<HTMLDivElement>) {
      // React preserves the original target through portals, including adopted detached hosts.
      const target = event.target as HTMLElement;
      if (target?.closest('.matrix-workspace')) return;
      const key = event.key.toLowerCase();
      const modifier = event.ctrlKey || event.metaKey;
      const editing = Boolean(target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'));
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (modifier && key === 'f') {
        const directScope = target?.closest<HTMLElement>('[data-find-scope]');
        if (editing && !directScope) return;
        const ownerDocument = target.ownerDocument;
        const hoveredScope = [...ownerDocument.querySelectorAll<HTMLElement>('[data-find-scope]')].find((element) => element.matches(':hover'));
        const defaultScope = ownerDocument.querySelector<HTMLElement>('[data-find-scope="transcript"]') ?? ownerDocument.querySelector<HTMLElement>('[data-find-scope="project-browser"]');
        const scope = directScope ?? hoveredScope ?? defaultScope;
        event.preventDefault();
        if (scope) scope.dispatchEvent(new Event('claimspan:open-find'));
        else setSearchOpen(true);
        return;
      }
      if (editing) return;
      if (event.key === 'Escape') { if (videoFullscreen) { event.preventDefault(); void toggleVideoFullscreen(); } else if (reportGeneratorOpen) setReportGeneratorOpen(null); else { setSelection(null); setContext(null); } return; }
      if (settingsOpen || searchOpen || contextOpen || exportOpen || Boolean(reportGeneratorOpen) || Boolean(importCandidate) || Boolean(context) || historyBusyRef.current) return;
      if (modifier && key === 'z' && !event.shiftKey && historyRef.current.past.length) { event.preventDefault(); void restoreHistory('undo'); return; }
      if (modifier && ((key === 'z' && event.shiftKey) || key === 'y') && historyRef.current.future.length) { event.preventDefault(); void restoreHistory('redo'); return; }
      if (event.key === 'Delete' && selected && !event.repeat) {
        event.preventDefault();
        // Keep focus in the originating portal when its selected row disappears.
        const scope = target.closest<HTMLElement>('.dock-panel-body') ?? projectShell.current;
        if (scope) { scope.tabIndex = -1; scope.focus({ preventScroll: true }); }
        void deleteSegment(selected); return;
      }
      if (event.code === 'Space' || event.key.toLowerCase() === 'k') { event.preventDefault(); togglePlayback(); }
      else if (!modifier && event.key.toLowerCase() === 'f') { event.preventDefault(); void toggleVideoFullscreen(); }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); seek(currentTime - (event.altKey ? .1 : event.shiftKey ? 5 : 1)); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); seek(currentTime + (event.altKey ? .1 : event.shiftKey ? 5 : 1)); }
      else if (event.key.toLowerCase() === 'j') seek(currentTime - 5); else if (event.key.toLowerCase() === 'l') seek(currentTime + 5);
      else if (event.key === 'Home') seek(0); else if (event.key.toLowerCase() === 'i') setSelection((value) => ({ start: currentTime, end: Math.max(currentTime, value?.end ?? currentTime), text: '' }));
      else if (event.key.toLowerCase() === 'o') setSelection((value) => ({ start: Math.min(value?.start ?? currentTime, currentTime), end: currentTime, text: '' }));
      else if (event.key === 'Enter' && selection) void persistSelection();
  }

  function seek(value: number) { const time = clamp(value, 0, bundle.source?.duration ?? 0); setCurrentTime(time); if (mediaRef.current) mediaRef.current.currentTime = time; updateUi({ playhead: time }); }
  function closeProjectBrowserOverlay() { if (window.innerWidth < PROJECT_BROWSER_OVERLAY_BREAKPOINT) setProjectBrowserOpen(false); }
  function showWorkspacePanel(panelId: string) {
    window.dispatchEvent(new CustomEvent('claimspan:workspace-show-panel', { detail: { workspaceId: `project:${bundleRef.current.project.id}`, panelId } }));
  }
  function openResearchChat() {
    setResearchChatOpen(true);
    window.requestAnimationFrame(() => showWorkspacePanel('research-chat'));
  }
  function navigateToSegment(id: string) {
    const segment = bundleRef.current.segments.find((item) => item.id === id); if (!segment) return;
    setSelection(null); selectedIdRef.current = id; setSelectedId(id); setCurrentTime(segment.start);
    if (mediaRef.current) mediaRef.current.currentTime = segment.start;
    updateUi({ selectedSegmentId: id, playhead: segment.start });
    closeProjectBrowserOverlay();
  }
  function navigateToResearch(tab: 'matrix' | 'reports', reportId?: string) {
    if (tab === 'reports') setReportGeneratorOpen({ reportId });
    else setMatrixLauncherOpen(true);
    closeProjectBrowserOverlay();
  }
  function openMatrixWorkspace(value: EvidenceMatrixBundle) {
    setMatrixLauncherOpen(false);
    setEmbeddedMatrix((current) => current?.matrix.id === value.matrix.id ? value : null);
    setActiveMatrix(value);
    const workspacePath = preferences.workspacePath;
    if (workspacePath) void window.claimspanApi.listProjects(workspacePath).then(setMatrixProjects).catch((reason) => setError(message(reason)));
  }
  useEffect(() => window.claimspanApi.onNavigateSegment(navigateToSegment), [bundle.project.path]);
  function clearProjectSelection() { setSelection(null); selectedIdRef.current = undefined; setSelectedId(undefined); updateUi({ selectedSegmentId: undefined }); }
  function selectProjectSource() { clearProjectSelection(); }
  function playbackFailed() {
    if (bundle.source?.playbackActive === 'proxy') {
      void window.claimspanApi.reportPlaybackFailure(bundle.project.path).then(source=>setBundle(current=>({...current,source}))).catch(reason=>setError(message(reason)));
      setError('Playback proxy is unusable. Switched to original media; rebuild the proxy in Settings.');
    } else setError('Original media cannot be played. Research remains available; relink the source or build a proxy.');
  }
  function togglePlayback() { if (!mediaRef.current) return; if (mediaRef.current.paused) void mediaRef.current.play(); else mediaRef.current.pause(); }
  function changePlaybackRate(next: number) { setRate(next); if (mediaRef.current) mediaRef.current.playbackRate = next; }
  async function rebuildPlaybackProxy() {
    setError(null);
    try { await window.claimspanApi.rebuildProxy(bundle.project.path); }
    catch (reason) { setError(message(reason)); }
  }
  async function toggleVideoFullscreen() {
    if (bundle.source?.mediaType === 'audio') return;
    try {
      const enabled = await window.claimspanApi.setWindowFullscreen(!videoFullscreen);
      setVideoFullscreen(enabled);
    } catch (reason) {
      setError(message(reason));
    }
  }
  function syncSelection(next: TimeSelection | null) { if (!next) return clearProjectSelection(); if (selectedIdRef.current) { selectedIdRef.current = undefined; setSelectedId(undefined); updateUi({ selectedSegmentId: undefined }); } const matching = bundle.transcript ? wordsInRange(bundle.transcript.words, next.start, next.end) : []; setSelection({ ...next, text: next.text || matching.map((word) => word.correctedText ?? word.text).join(' ') }); }

  function addContextToMatrix(segment: Segment | null) {
    if (segment) {
      setMatrixMaterial({ kind: 'segment', title: segment.label?.trim() || segment.title || segment.id, text: segment.transcriptSnapshot, status: segment.status, tags: segment.tags, sourceLinks: segment.sources.map((item) => item.value), color: segment.color, contextLens: segment.contextLens, source: { projectId: bundle.project.id, kind: 'segment', entityId: segment.id, segmentId: segment.id, start: segment.start, end: segment.end, sourceLabel: bundle.project.name } });
      setContext(null); return;
    }
    if (!selection) return;
    const words = bundle.transcript ? wordsInRange(bundle.transcript.words, selection.start, selection.end) : [];
    setMatrixMaterial({ kind: 'quotation', title: 'Transcript quotation', text: selection.text, source: { projectId: bundle.project.id, kind: 'quotation', start: words[0]?.start ?? selection.start, end: words.at(-1)?.end ?? selection.end, wordIds: words.length ? words.map((word) => word.id) : undefined, sourceLabel: bundle.project.name } });
    setContext(null);
  }

  async function chooseMedia() { const filePath = await window.claimspanApi.pickMedia(); if (filePath) setImportCandidate(filePath); }
  async function importMedia(kind: 'reference' | 'copy') { if (!importCandidate) return; setError(null); try { const source = await window.claimspanApi.importMedia(bundle.project.path, importCandidate, kind); setBundle((value) => ({ ...value, source })); setImportCandidate(null); } catch (reason) { setError(message(reason)); } }
  async function onDrop(event: React.DragEvent) { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) setImportCandidate(window.claimspanApi.getPathForFile(file)); }
  async function importTranscript() { try { const transcript = await window.claimspanApi.importTranscript(bundle.project.path); if (transcript) setBundle((value) => ({ ...value, transcript })); } catch (reason) { setError(message(reason)); } }
  async function saveProjectAs() { try { await flushPendingEdits(); const target = await window.claimspanApi.saveProjectAs(bundle.project.path); if (target) await window.claimspanApi.reveal(target); } catch (reason) { setError(message(reason)); } }
  async function importEmbedded(index: number) { if (!bundle.source) return; try { const transcript = await window.claimspanApi.importEmbeddedSubtitle(bundle.project.path, bundle.source.path, index); setBundle((value) => ({ ...value, transcript })); } catch (reason) { setError(message(reason)); } }
  async function startTranscription() { if (!bundle.source || !preferences.workspacePath || transcriptionStarting || transcriptionActive) return; setError(null); setTranscriptionStarting(true); try { const ready = await window.claimspanApi.isTranscriptionReady(preferences.workspacePath); if (!ready) { const install = confirm('Local transcription needs a one-time managed runtime setup. Download and verify the architecture-specific runtime in this workspace now? This can take several minutes.'); if (!install) return; await window.claimspanApi.setupTranscription(preferences.workspacePath); } await window.claimspanApi.startTranscription({ workspacePath: preferences.workspacePath, projectPath: bundle.project.path, mediaPath: bundle.source.path, model: preferences.transcriptionModel, device: preferences.transcriptionDevice, duration: bundle.source.duration }); } catch (reason) { setError(message(reason)); } finally { setTranscriptionStarting(false); } }
  async function deleteTranscript() {
    if (!bundleRef.current.transcript || transcriptionStarting || transcriptionActive) return;
    if (!confirm('Delete this project transcript? Segments, notes, and research data will remain unchanged.')) return;
    setError(null);
    try {
      await flushPendingEdits();
      await window.claimspanApi.deleteTranscript(bundle.project.path);
      const next = { ...bundleRef.current, transcript: null };
      bundleRef.current = next;
      setBundle(next);
      setSelection(null);
    } catch (reason) {
      setError(message(reason));
    }
  }

  const creatingSegment=useRef(false);
  useEffect(()=>{const listener=(event:Event)=>setError((event as CustomEvent).detail);window.addEventListener('claimspan:save-error',listener);return()=>window.removeEventListener('claimspan:save-error',listener);},[]);
  async function persistSelection() {
    if(!selection || selection.end-selection.start<=.001 || creatingSegment.current)return;
    creatingSegment.current=true;
    try {
      const current=bundleRef.current,before=captureHistory();
      const capturedTranscript=current.transcript?wordsInRange(current.transcript.words,selection.start,selection.end).map(word=>word.correctedText??word.text).join(' '):selection.text;
      const created=createSegment({segments:current.segments,reservedIds:current.reservedSegmentIds,lanes:current.project.lanes,start:selection.start,end:selection.end,transcript:capturedTranscript,status:taxonomy.statuses[0].id,contextLens:{enabled:preferences.contextLensDefaultEnabled,beforeSeconds:preferences.contextLensDefaultBeforeSeconds,afterSeconds:preferences.contextLensDefaultAfterSeconds,includeLinkedSegments:true,includeSources:true}});
      created.segment.codex.cwd=current.project.path;created.segment.codex.status='disabled';created.segment.aiProvider=current.project.ai?.provider??'none';
      const project={...current.project,lanes:[...current.project.lanes,created.lane],uiState:{...current.project.uiState,selectedSegmentId:created.segment.id}};
      const segment=created.segment,next={...current,project,segments:[...current.segments,segment],notes:{...current.notes,[segment.id]:''}};
      scheduleDraft({kind:'segment',root:project.path,value:segment});scheduleDraft({kind:'project',root:project.path,value:project});
      await flushPendingEdits();
      checkpoint(before);bundleRef.current=next;setBundle(next);selectedIdRef.current=segment.id;setSelectedId(segment.id);setSelection(null);
      if (preferences.autoCreateResearchChat && created.segment.aiProvider !== 'none') openResearchChat();
    }catch(reason){setError(message(reason));}finally{creatingSegment.current=false;}
  }

  async function updateSegment(segment:Segment,notes?:string) {
    const current=bundleRef.current; const previous=current.segments.find(item=>item.id===segment.id); if(!previous)return;
    checkpoint(captureHistory(),`${notes===undefined?'segment':'notes'}:${segment.id}`);
    if(notes!==undefined) {
      const updated={...current,notes:{...current.notes,[segment.id]:notes}};bundleRef.current=updated;setBundle(updated);
      scheduleDraft({kind:'notes',root:current.project.path,id:segment.id,value:notes});return;
    }
    const timeChanged=previous.start!==segment.start||previous.end!==segment.end;
    const next=timeChanged&&current.transcript?{...segment,transcriptSnapshot:wordsInRange(current.transcript.words,segment.start,segment.end).map(word=>word.correctedText??word.text).join(' ')}:segment;
    const updated={...current,segments:current.segments.map(item=>item.id===segment.id?next:item)};
    bundleRef.current=updated;setBundle(updated);scheduleDraft({kind:'segment',root:current.project.path,value:next});
  }

  async function moveSegment(segmentId: string, laneId: string) { const segment = bundle.segments.find((item) => item.id === segmentId); if (!segment || segment.laneId === laneId) return; await updateSegment(moveSegmentToLane(segment, laneId)); }
  async function addLane() { const lane: Lane = { id: `lane-${Date.now()}`, name: `Research lane ${bundle.project.lanes.length + 1}`, order: bundle.project.lanes.length, collapsed: false, emoji: DEFAULT_LANE_EMOJI, color: DEFAULT_LANE_COLOR }; saveProject({ ...bundle.project, lanes: [...bundle.project.lanes, lane] }); }
  async function updateLanes(lanes: Lane[]) {
    const current = bundleRef.current;
    let segments = current.segments;
    for (const lane of lanes) {
      const previous = current.project.lanes.find((item) => item.id === lane.id);
      if (previous && previous.name !== lane.name) segments = renameTimelineLane(lanes, segments, lane.id, lane.name).segments;
    }
    if (segments === current.segments) return void saveProject({ ...current.project, lanes });
    checkpoint(captureHistory(), 'lane-name');
    const project = { ...current.project, lanes };
    const next = { ...current, project, segments };
    bundleRef.current = next; setBundle(next);
    scheduleDraft({ kind: 'project', root: project.path, value: project });
    segments.forEach((segment, index) => { if (segment !== current.segments[index]) scheduleDraft({ kind: 'segment', root: project.path, value: segment }); });
  }
  function persistLinks(links:SegmentLink[],key?:string) {const current=bundleRef.current;checkpoint(captureHistory(),key);const next={...current,links};bundleRef.current=next;setBundle(next);scheduleDraft({kind:'links',root:current.project.path,value:links});}
  async function linkSegments(from:string,to:string,type:SegmentLink['type'],color?:string) {persistLinks([...bundleRef.current.links,createLink(from,to,type,new Date().toISOString(),color)]);}
  async function updateLink(updated:SegmentLink) {persistLinks(bundleRef.current.links.map(link=>link.id===updated.id?updated:link),'link:'+updated.id);}
  async function removeLink(id:string) {persistLinks(bundleRef.current.links.filter(link=>link.id!==id));}
  async function deleteSegment(segment: Segment) {
    if (!confirm(`Move ${segmentDisplayLabel(segment)} (internal ID ${segment.id}), its complete folder, and its empty timeline lane to the project trash?`)) return;
    await flushPendingEdits();
    const before = captureHistory();
    const current = bundleRef.current;
    await window.claimspanApi.deleteSegment(current.project.path, segment.id);
    checkpoint(before);
    // Storage atomically commits folder, graph, lanes and historical tombstones.
    // Read that result instead of overwriting it with a pre-deletion renderer snapshot.
    const next = await window.claimspanApi.loadProject(current.project.path);
    bundleRef.current = next; setBundle(next);
    if (selectedIdRef.current === segment.id) { selectedIdRef.current = undefined; setSelectedId(undefined); setSelection(null); }
  }

  async function exportRange(segment: Segment | null = selected) { const range = segment ? { start: segment.start, end: segment.end, text: segment.title } : selection; if (!range || !bundle.source) return; const filename = clipFilename(segment?.id ?? null, range.start, range.end, range.text || 'selection'); try { const clip = await window.claimspanApi.exportClip({ projectPath: bundle.project.path, sourcePath: bundle.source.path, start: range.start, end: range.end, filename, quality: preferences.clipQuality, segmentId: segment?.id }); if(segment){const latest=bundleRef.current.segments.find(x=>x.id===segment.id);if(latest)await updateSegment({...latest,clips:[...latest.clips,clip]});} } catch (reason) { setError(message(reason)); } }
  async function attachToSegment(segment: Segment) { const attached = await window.claimspanApi.attachSource(bundle.project.path, segment.id, true); if (attached) { const latest=bundleRef.current.segments.find(x=>x.id===segment.id); if(latest) await updateSegment({ ...latest, sources: [...latest.sources, { id: `source-${Date.now()}`, label: attached.label, kind: 'file', value: attached.value }] }); } }
  async function duplicateSegment(segment: Segment) { const before = captureHistory(); const current = bundleRef.current; const created = createSegment({ segments: current.segments, reservedIds: current.reservedSegmentIds, lanes: current.project.lanes, start: segment.start, end: segment.end, transcript: segment.transcriptSnapshot, contextLens: segment.contextLens ? { ...segment.contextLens } : undefined }); created.segment.title = `${segment.title} (copy)`; created.segment.status = segment.status; created.segment.color = segment.color; created.segment.tags = [...segment.tags]; created.segment.codex = { cwd: current.project.path, status: 'disabled' }; const project = { ...current.project, lanes: [...current.project.lanes, created.lane] }; const saved = await window.claimspanApi.saveSegment(project.path, created.segment, current.notes[segment.id] ?? ''); await window.claimspanApi.saveProject(project); checkpoint(before); const next = { ...bundleRef.current, project, segments: [...bundleRef.current.segments, saved], notes: { ...bundleRef.current.notes, [saved.id]: bundleRef.current.notes[segment.id] ?? '' } }; bundleRef.current = next; setBundle(next); selectedIdRef.current = saved.id; setSelectedId(saved.id); }
  async function updateTranscript(transcript: Transcript) { setBundle((value) => ({ ...value, transcript })); scheduleDraft({kind:'transcript',root:bundle.project.path,value:transcript}); }
  function editTranscriptWord(id: string) {
    const transcript = bundleRef.current.transcript; if (!transcript) return;
    const word = transcript.words.find((item) => item.id === id); if (!word) return;
    const correctedText = prompt('Correct transcript word (timestamps are preserved):', word.correctedText ?? word.text);
    if (correctedText === null) return;
    void updateTranscript({ ...transcript, words: transcript.words.map((item) => item.id === id ? { ...item, correctedText: correctedText.trim() || undefined } : item) });
  }

  const projectJobs = jobs.filter((job) => job.type !== 'ai' && !['complete', 'failed', 'cancelled'].includes(job.status));
  const failedJob = jobs.find((job) => job.type !== 'ai' && job.status === 'failed');
  const transcriptionActive = projectJobs.some((job) => job.type === 'transcription');
  const proxyBuilding = projectJobs.some((job) => job.type === 'proxy') || bundle.source?.proxy?.status === 'building';
  const proxyReady = bundle.source?.proxy?.status === 'ready';
  const trailingPanelWidth = (selected ? panelSizes.inspectorWidth : 0) + (selected && codexPanelOpen ? panelSizes.codexWidth : 0);
  const dockedBrowserMaximum = Math.max(MIN_PROJECT_BROWSER_WIDTH, Math.min(maxProjectBrowserWidth(window.innerWidth), window.innerWidth - MIN_TIMELINE_WIDTH - trailingPanelWidth));
  const timelineCornerPanel = bundle.source ? <div className="timeline-corner-content">
    <button className="timeline-corner-button" aria-label="Add lane" title="Add lane" onClick={() => void addLane()}><Plus size={11}/></button>
    <button className="timeline-corner-button" aria-label="Fit timeline" title="Fit timeline" onClick={() => updateUi({ zoom: fitTimelineZoom(bundle.source!.duration, timelineViewportWidth), scrollLeft: 0 })}><Maximize2 size={11}/></button>
    {!bundle.transcript && <details className="advanced-import timeline-corner-import"><summary aria-label="Import transcript" title="Import transcript"><FolderInput size={11}/></summary><button className="button ghost compact" onClick={() => void importTranscript()}>Import SRT/VTT</button>{bundle.source.subtitleStreams.length > 0 && <select aria-label="Embedded subtitles" defaultValue="" onChange={(event) => { if (event.target.value) void importEmbedded(Number(event.target.value)); }}><option value="">Embedded subtitles…</option>{bundle.source.subtitleStreams.map((stream) => <option key={stream.index} value={stream.index}>{stream.language || stream.title || `Stream ${stream.index}`} ({stream.codec})</option>)}</select>}</details>}
  </div> : null;
  const source = bundle.source;
  const projectBrowserPanel = <ProjectBrowser project={bundle.project} segments={bundle.segments} links={bundle.links} notes={bundle.notes} taxonomy={taxonomy} research={bundle.research} selectedId={selectedId} onNavigateSegment={navigateToSegment} onClearSelection={clearProjectSelection} onNavigateResearch={navigateToResearch} onOpenEvidence={(value) => { void window.claimspanApi.open(value).catch((reason) => setError(message(reason))); }} onClose={() => undefined}/>;
  const inspectorPanel = selected && source ? <Inspector key={`${selected.id}-${historyRevision}`} segment={selected} notes={bundle.notes[selected.id] ?? ''} allSegments={bundle.segments} links={bundle.links} taxonomy={taxonomy} transcript={bundle.transcript} sourceDuration={source.duration} projectPath={bundle.project.path} preferences={preferences} codexPanelOpen={codexPanelOpen} onPreferencesChange={onPreferences} onOpenCodexPanel={openResearchChat} onAddMatrix={(item) => { const base = { projectId: bundle.project.id, segmentId: selected.id, sourceLabel: bundle.project.name }; const matrixSource = item.kind === 'source' ? { ...base, kind: 'source' as const, entityId: item.entityId } : item.kind === 'quotation' ? sourceForTranscriptSelection({ ...base, kind: 'quotation' as const, start: selected.start, end: selected.end }, item.text, bundle.transcript, item.anchor) : { ...base, kind: 'note' as const, entityId: selected.id }; setMatrixMaterial({ kind: item.kind, title: item.title, text: item.text, source: matrixSource, sourceLinks: item.sourceLink ? [item.sourceLink] : [], tags: selected.tags, color: selected.color }); }} onClose={() => { selectedIdRef.current = undefined; setSelectedId(undefined); updateUi({ selectedSegmentId: undefined }); }} onUpdate={(segment, notes) => void updateSegment(segment, notes)} onDelete={() => void deleteSegment(selected)} onExport={() => void exportRange(selected)} onLink={(to, type, color) => void linkSegments(selected.id, to, type, color)} onUpdateLink={(link) => void updateLink(link)} onRemoveLink={(id) => void removeLink(id)} onNavigate={navigateToSegment} /> : null;
  const researchChatPanel = selected ? codexPanelOpen
    ? <CodexPanel key={bundle.project.path + ':' + selected.id} segment={selected} projectPath={bundle.project.path} preferences={preferences} projectProvider={bundle.project.ai?.provider} job={chatJobs[selected.id]} onProviderChange={setProjectProvider} onAddMatrix={(item) => setMatrixMaterial({ kind: 'chat-excerpt', title: `${selected.label?.trim() || selected.title} · AI research excerpt`, text: item.text, tags: selected.tags, color: '#6c6489', source: { projectId: bundle.project.id, kind: 'chat-message', entityId: item.messageId, segmentId: selected.id, sourceLabel: `${bundle.project.name} · ${item.provider}${item.model ? ` · ${item.model}` : ''}`, aiGenerated: true } })} onClose={() => setResearchChatOpen(false)} onConfigure={onSettings} />
    : <div className="research-chat-launcher"><MessageSquareText size={26}/><strong>Research Chat is closed</strong><span>Open the canonical conversation for {segmentDisplayLabel(selected)}.</span><button type="button" className="button primary" onClick={openResearchChat}>Open Research Chat</button></div>
    : null;
  const saveResearch = async (research: typeof bundle.research) => { const saved = await window.claimspanApi.saveResearchWorkspace(bundle.project.path, research); const next = { ...bundleRef.current, research: saved }; bundleRef.current = next; setBundle(next); };
  const embeddedMatrixPanel = preferences.workspacePath ? embeddedMatrix
    ? <EvidenceMatrixWorkspace workspacePath={preferences.workspacePath} initial={embeddedMatrix} availableProjects={matrixProjects} onOpenFullscreen={openMatrixWorkspace} onOpenProject={(projectPath, segmentId) => { if (projectPath === bundle.project.path) { setEmbeddedMatrix(null); if (segmentId) window.requestAnimationFrame(() => navigateToSegment(segmentId)); return; } void window.claimspanApi.openProjectWindow(projectPath, segmentId).catch((reason) => setError(message(reason))); }} onClose={() => setEmbeddedMatrix(null)}/>
    : <EvidenceMatrixLauncher workspacePath={preferences.workspacePath} project={bundle.project} availableProjects={matrixProjects} embedded onOpen={setEmbeddedMatrix} onOpenFullscreen={openMatrixWorkspace} onClose={() => undefined}/>
    : null;
  const dockPanels: DockablePanelDefinition[] = source ? [
    { id: 'timeline', title: 'Media Timeline', minimumWidth: 520, minimumHeight: 220, content: <Timeline project={bundle.project} taxonomy={taxonomy} source={source} transcript={bundle.transcript} transcriptionBusy={transcriptionStarting || transcriptionActive} onStartTranscription={() => void startTranscription()} onDeleteTranscript={() => void deleteTranscript()} waveform={bundle.waveform} waveformLevels={bundle.waveformLevels} segments={bundle.segments} links={bundle.links} currentTime={currentTime} selection={selection} selectedId={selectedId} laneLabelWidth={panelSizes.laneLabelsWidth} mediaDockHeight={0} cornerPanel={timelineCornerPanel} mediaPanel={null} showLowerDock={false} onResizeLaneLabels={(event) => resizePanel('laneLabelsWidth', event, 1, 120, 360)} onResizeMediaDock={() => undefined} onResetLaneLabels={() => resetPanel('laneLabelsWidth')} onResetMediaDock={() => undefined} onSeek={seek} onSelection={syncSelection} onCreateSegment={() => void persistSelection()} onSelectSource={selectProjectSource} onSelectSegment={(id) => { setSelection(null); setSelectedId(id); updateUi({ selectedSegmentId: id }); }} onOpenCodex={(segment) => { setSelection(null); setSelectedId(segment.id); openResearchChat(); updateUi({ selectedSegmentId: segment.id }); }} onMoveSegment={(id, lane) => void moveSegment(id, lane)} onLanes={(lanes) => void updateLanes(lanes)} onScroll={timelineScrolled} onZoom={(zoom) => updateUi({ zoom })} onViewportWidth={setTimelineViewportWidth} onContext={(event, segmentId) => { event.preventDefault(); event.stopPropagation(); setContext({ x: event.clientX, y: event.clientY, segmentId }); }} onTranscript={updateTranscript} expanded={false} /> },
    { id: 'media-player', title: 'Media Player', minimumWidth: 340, minimumHeight: 220, content: <MediaPlayer source={source} currentTime={currentTime} playing={playing} volume={volume} rate={rate} fullscreen={videoFullscreen} mediaRef={mediaRef} onCurrentTime={setCurrentTime} onPlaying={setPlaying} onSeek={seek} onTogglePlayback={togglePlayback} onVolume={(next) => { setVolume(next); if (mediaRef.current) mediaRef.current.volume = next; }} onRate={changePlaybackRate} onToggleFullscreen={() => void toggleVideoFullscreen()} onPlaybackFailure={playbackFailed}/> },
    { id: 'transcript', title: 'Transcript', minimumWidth: 360, minimumHeight: 220, unavailableMessage: bundle.transcript ? undefined : 'Import subtitles or run local transcription to display searchable text.', content: bundle.transcript ? <ExpandedTranscript transcript={bundle.transcript} currentTime={currentTime} selection={selection} onSeek={seek} onSelection={syncSelection} onCreateSegment={() => void persistSelection()} onEdit={editTranscriptWord}/> : null },
    { id: 'project-browser', title: 'Project Browser', minimumWidth: 280, minimumHeight: 260, content: projectBrowserPanel },
    { id: 'inspector', title: 'Inspector', minimumWidth: 280, minimumHeight: 300, unavailableMessage: selected ? undefined : 'Select a segment to inspect its evidence, notes, tags, sources, and relationships.', content: inspectorPanel },
    { id: 'research-chat', title: 'Research Chat', minimumWidth: 320, minimumHeight: 340, unavailableMessage: selected ? undefined : 'Select a segment to open its Research Chat.', content: researchChatPanel },
    { id: 'evidence-matrix', title: 'Evidence Matrix', minimumWidth: 620, minimumHeight: 420, content: embeddedMatrixPanel },
  ] : [];
  if (activeMatrix && preferences.workspacePath) return <DockableWorkspace key={activeMatrix.matrix.id} workspaceId={`matrix:${activeMatrix.matrix.id}`} kind="matrix" panels={[{ id: 'evidence-matrix', title: `Evidence Matrix · ${activeMatrix.matrix.name}`, minimumWidth: 620, minimumHeight: 420, content: <EvidenceMatrixWorkspace workspacePath={preferences.workspacePath} initial={activeMatrix} availableProjects={matrixProjects} onOpenProject={(projectPath, segmentId) => { if (projectPath === bundle.project.path) { setActiveMatrix(null); if (segmentId) window.requestAnimationFrame(() => navigateToSegment(segmentId)); return; } void window.claimspanApi.openProjectWindow(projectPath, segmentId).catch((reason) => setError(message(reason))); }} onClose={(saved) => { if (saved) setEmbeddedMatrix(saved); setActiveMatrix(null); }}/> }]}/>;
  return <div ref={projectShell} tabIndex={-1} onKeyDown={handleProjectKey} className="app-shell project-shell" style={{ '--video-frame-width': `${mediaPreviewWidth}px`, '--project-browser-width': `${panelSizes.projectBrowserWidth}px` } as CSSProperties} onClick={() => setContext(null)}>
    <header className="project-header"><div className="header-left"><button className="icon-button" onClick={() => void flushPendingEdits().then(onBack).catch(reason=>setError(message(reason)))} title="Close project window"><ArrowLeft size={18} /></button><div className="brand-mark small">{bundle.source?.mediaType === 'audio' ? <AudioLines size={15}/> : <Video size={15} />}</div><div className="project-identity"><strong>{bundle.project.name}</strong><span>{bundle.source ? `${formatTime(bundle.source.duration)} · ${bundle.source.mediaType === 'audio' ? bundle.source.audioCodec : `${bundle.source.width}×${bundle.source.height}`}` : 'No Source Media'}</span></div></div><div className="header-actions"><button className="button ghost compact" onClick={() => setMatrixLauncherOpen(true)}><Network size={15}/> Evidence Matrix</button>{bundle.source && <button className={`button ghost compact project-proxy-button ${proxyBuilding ? 'building' : proxyReady ? 'ready' : 'missing'}`} disabled={proxyBuilding} title={proxyBuilding ? 'Building the playback proxy' : proxyReady ? `Rebuild playback proxy · currently using ${bundle.source.playbackActive ?? 'original'}` : 'Build a compact playback proxy'} onClick={() => void rebuildPlaybackProxy()}><Gauge size={15}/>{proxyBuilding ? 'Building proxy…' : proxyReady ? 'Rebuild proxy' : 'Build proxy'}</button>}<button className="button ghost compact" onClick={() => setContextOpen(true)}><BookOpenText size={15}/> Project context</button><button className="button ghost compact" onClick={() => setSearchOpen(true)}><Search size={15} /> Search</button><button className="button ghost compact" onClick={() => setReportGeneratorOpen({})}><FileText size={15}/> Generate report</button><button className="button ghost compact" onClick={async () => { await flushPendingEdits(); const target = await window.claimspanApi.exportSummary(bundle.project.path); await window.claimspanApi.reveal(target); }}><Download size={15} /> Summary</button><div className="project-layout-host" ref={setLayoutControlHost}/><button className="icon-button" aria-label="Settings" title="Settings" onClick={onSettings}><Settings size={17} /></button></div></header>
    {Boolean(bundle.warnings?.length)&&<div className="toast error-box" role="alert">{bundle.warnings!.join(' · ')}</div>}
    {!bundle.source ? <EmptyProject onAdd={() => void chooseMedia()} onDrop={onDrop} /> : <>
      {!bundle.source.exists && <div className="missing-source"><span>Source Media is missing: {bundle.source.originalFilename ?? bundle.source.originalPath ?? bundle.source.path}</span><button className="button secondary" onClick={async () => { const source = await window.claimspanApi.locateMedia(bundle.project.path); if (source) setBundle((value) => ({ ...value, source })); }}>Locate Source Media</button></div>}
      <DockableWorkspace workspaceId={`project:${bundle.project.id}`} kind="project" panels={dockPanels} layoutControlHost={layoutControlHost}/>
    </>}
    {projectJobs.length > 0 && <div className="activity-bar">{projectJobs.map((job) => <div key={job.id} className="job"><span className="pulse" /><span>{job.message || job.type}</span>{job.progress !== undefined && <progress max="1" value={job.progress} />}{['transcription', 'clip'].includes(job.type) && <button className="button ghost compact" onClick={() => void window.claimspanApi.cancelJob(job.id)}>Cancel</button>}</div>)}</div>}
    {failedJob && <div className="toast error-box">{failedJob.message}<button className="icon-button" aria-label="Dismiss warning" onClick={() => setJobs((current) => current.filter((item) => item.id !== failedJob.id))}>×</button></div>}{error && <div className="toast error-box">{error}<button className="icon-button" onClick={() => setError(null)}>×</button></div>}
    {importCandidate && <ImportDialog path={importCandidate} onCancel={() => setImportCandidate(null)} onChoose={(kind) => void importMedia(kind)} />}
    {searchOpen && <SearchPanel bundle={bundle} onClose={() => setSearchOpen(false)} onGo={(result) => { setSearchOpen(false); seek(result.time); if (result.type !== 'transcript') { setSelection(null); setSelectedId(result.id); updateUi({ selectedSegmentId: result.id }); } }} />}
    {context && <ContextMenu x={context.x} y={context.y} segment={context.segmentId ? bundle.segments.find((item) => item.id === context.segmentId) ?? null : null} hasSelection={Boolean(selection)} onAddMatrix={() => addContextToMatrix(context.segmentId ? bundle.segments.find((item) => item.id === context.segmentId) ?? null : null)} onCreate={() => void persistSelection()} onExport={() => void exportRange(context.segmentId ? bundle.segments.find((item) => item.id === context.segmentId) ?? null : null)} onCopyTranscript={() => void window.claimspanApi.copy(context.segmentId ? bundle.segments.find((item) => item.id === context.segmentId)?.transcriptSnapshot ?? '' : selection?.text ?? '')} onCopyTime={() => { const item = context.segmentId ? bundle.segments.find((segment) => segment.id === context.segmentId) : selection; if (item) void window.claimspanApi.copy(`${formatTime(item.start, true)}–${formatTime(item.end, true)}`); }} onOpen={() => { if (!context.segmentId) return; setSelection(null); setSelectedId(context.segmentId); updateUi({ selectedSegmentId: context.segmentId }); }} onCodex={() => { const item = bundle.segments.find((segment) => segment.id === context.segmentId); if (!item) return void persistSelection(); setSelection(null); setSelectedId(item.id); openResearchChat(); updateUi({ selectedSegmentId: item.id }); }} onAttach={() => { const item = bundle.segments.find((segment) => segment.id === context.segmentId); if (item) void attachToSegment(item); }} onDuplicate={() => { const item = bundle.segments.find((segment) => segment.id === context.segmentId); if (item) void duplicateSegment(item); }} onDelete={() => { const item = bundle.segments.find((segment) => segment.id === context.segmentId); if (item) void deleteSegment(item); }} />}
    {matrixMaterial && preferences.workspacePath && <AddToMatrixDialog workspacePath={preferences.workspacePath} project={bundle.project} material={matrixMaterial} onClose={() => setMatrixMaterial(null)} onAdded={(text) => { setMatrixNotice(text); window.setTimeout(() => setMatrixNotice(''), 4500); }}/>} {matrixNotice && <div className="toast status-line">{matrixNotice}<button className="icon-button" onClick={() => setMatrixNotice('')}>×</button></div>}
    {contextOpen && <ProjectContextDialog projectPath={bundle.project.path} projectName={bundle.project.name} onClose={() => setContextOpen(false)} />}
    {exportOpen && <ProjectExportDialog workspacePath={preferences.workspacePath} projectId={bundle.project.id} projectPath={bundle.project.path} jobs={jobs} onClose={() => setExportOpen(false)} />}
    {reportGeneratorOpen && <ResearchWorkspacePanel key={reportGeneratorOpen.reportId ?? 'new-report'} projectPath={bundle.project.path} workspace={bundle.research} segments={bundle.segments} preferences={preferences} mode="report" initialReportId={reportGeneratorOpen.reportId} onChange={saveResearch} onAddMatrix={(item) => setMatrixMaterial({ kind: item.kind, title: item.title, text: item.text, tags: item.tags ?? [], color: item.color, sourceLinks: item.sourceLink ? [item.sourceLink] : [], source: { projectId: bundle.project.id, kind: item.kind === 'chat-excerpt' ? 'chat-message' : item.kind, entityId: item.entityId, sourceLabel: bundle.project.name, aiGenerated: item.aiGenerated } })} onClose={() => setReportGeneratorOpen(null)}/>}
    {matrixLauncherOpen && preferences.workspacePath && <EvidenceMatrixLauncher workspacePath={preferences.workspacePath} project={bundle.project} availableProjects={matrixProjects} onOpen={openMatrixWorkspace} onClose={() => setMatrixLauncherOpen(false)}/>}
    {settingsOpen && <SettingsPanel preferences={preferences} project={bundle.project} source={bundle.source} segments={bundle.segments} links={bundle.links} onSourceChange={(source) => setBundle((value) => ({ ...value, source }))} onChange={onPreferences} onProjectChange={(project) => { checkpoint(captureHistory()); const next = { ...bundleRef.current, project }; bundleRef.current = next; setBundle(next); }} onClose={closeSettings} />}
  </div>;
}

function EmptyProject({ onAdd, onDrop }: { onAdd: () => void; onDrop: (event: React.DragEvent) => void }) { return <main className="empty-project" onDragOver={(event) => event.preventDefault()} onDrop={(event) => void onDrop(event)}><div className="empty-project-orbit"><AudioLines size={34} /><span /><span /></div><div className="eyebrow">Empty research canvas</div><h1>Add Source Media</h1><p>Import local video or audio to build a time-anchored evidence trail. Broad media support powered by FFmpeg.</p><button className="button primary large" onClick={onAdd}><Plus size={18} /> Add Source Media</button><small>or drop any media file here</small></main>; }
function ImportDialog({ path, onCancel, onChoose }: { path: string; onCancel: () => void; onChoose: (kind: 'reference' | 'copy') => void }) { const [kind, setKind] = useState<'reference' | 'copy'>('reference'); return <div className="modal-backdrop"><section className="modal compact"><div className="modal-title"><div><div className="eyebrow">Source Media</div><h2>How should this file be added?</h2></div></div><p className="path-preview">{path}</p><button type="button" className={`choice-card choice-card-button ${kind === 'reference' ? 'selected' : ''}`} aria-pressed={kind === 'reference'} onClick={() => setKind('reference')}><span className="choice-card-dot" aria-hidden="true">{kind === 'reference' ? '●' : '○'}</span><span><strong>Reference original file</strong><small>No duplicate; claimspan remembers this location.</small></span></button><button type="button" className={`choice-card choice-card-button ${kind === 'copy' ? 'selected' : ''}`} aria-pressed={kind === 'copy'} onClick={() => setKind('copy')}><span className="choice-card-dot" aria-hidden="true">{kind === 'copy' ? '●' : '○'}</span><span><strong>Copy into project</strong><small>Portable, but uses additional disk space.</small></span></button><div className="modal-actions"><button className="button ghost" onClick={onCancel}>Cancel</button><button className="button primary" onClick={() => onChoose(kind)}>Add Source Media</button></div></section></div>; }

function SearchPanel({ bundle, onClose, onGo }: { bundle: ProjectBundle; onClose: () => void; onGo: (result: SearchResult) => void }) { const [query, setQuery] = useState(''); const results = useMemo(() => { const q = query.trim().toLowerCase(); if (!q) return []; const found: SearchResult[] = []; bundle.transcript?.chunks.forEach((chunk) => { if (chunk.text.toLowerCase().includes(q)) found.push({ type: 'transcript', id: chunk.id, time: chunk.start, label: formatTime(chunk.start), context: chunk.text }); }); bundle.segments.forEach((segment) => { const displayLabel = segmentDisplayLabel(segment); if ([segment.id, displayLabel, segment.title].some((value) => value.toLowerCase().includes(q))) found.push({ type: 'segment', id: segment.id, time: segment.start, label: `${displayLabel} · ${formatTime(segment.start)}`, context: segment.title }); const notes = bundle.notes[segment.id] ?? ''; if (notes.toLowerCase().includes(q)) found.push({ type: 'notes', id: segment.id, time: segment.start, label: `${displayLabel} notes`, context: notes.slice(Math.max(0, notes.toLowerCase().indexOf(q) - 60), notes.toLowerCase().indexOf(q) + q.length + 120) }); }); return found.slice(0, 80); }, [query, bundle]); return <div className="modal-backdrop search-backdrop" onClick={onClose}><section className="search-panel" onClick={(event) => event.stopPropagation()}><div className="search-input"><Search size={18} /><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search transcript, segment labels, titles, and notes…"/><kbd>Esc</kbd></div><div className="search-results">{query && !results.length && <div className="search-empty"><FileSearch size={24} /> No matches</div>}{results.map((result, index) => <button key={`${result.type}-${result.id}-${index}`} onClick={() => onGo(result)}><span className={`result-type ${result.type}`}>{result.type}</span><span><strong>{result.label}</strong><small>{result.context}</small></span></button>)}</div></section></div>; }

function ContextMenu({ x, y, segment, hasSelection, onAddMatrix, onCreate, onExport, onCopyTranscript, onCopyTime, onOpen, onCodex, onAttach, onDuplicate, onDelete }: { x: number; y: number; segment: Segment | null; hasSelection: boolean; onAddMatrix: () => void; onCreate: () => void; onExport: () => void; onCopyTranscript: () => void; onCopyTime: () => void; onOpen: () => void; onCodex: () => void; onAttach: () => void; onDuplicate: () => void; onDelete: () => void }) { return <div className="context-menu" style={{ left: x, top: y }} onClick={(event) => event.stopPropagation()}>{segment ? <><button onClick={onOpen}>Open Inspector / Edit Notes</button><button onClick={onAddMatrix}>Add to Evidence Matrix</button><button onClick={onCodex}>Open / Continue Research Chat</button><button onClick={onCodex}>Ask AI provider…</button><button onClick={onExport}>Export Source Clip</button><button onClick={onCopyTranscript}>Copy Transcript</button><button onClick={onCopyTime}>Copy Time Range</button><button onClick={onAttach}>Attach Source…</button><button onClick={onOpen}>Link or Move…</button><button onClick={onDuplicate}>Duplicate</button><hr/><button className="danger" onClick={onDelete}>Delete Segment</button></> : hasSelection ? <><button onClick={onCreate}>Create Research Segment</button><button onClick={onAddMatrix}>Add selection to Evidence Matrix</button><button onClick={onExport}>Export Source Clip</button><button onClick={onCopyTranscript}>Copy Transcript</button><button onClick={onCopyTime}>Copy Time Range</button><button onClick={onCodex}>Open Research Chat</button></> : <button disabled>No active selection</button>}</div>; }

function ProjectExportDialog({ workspacePath, projectId, projectPath, jobs, onClose }: { workspacePath: string | null; projectId: string; projectPath: string; jobs: JobEvent[]; onClose: () => void }) {
  const [options, setOptions] = useState<ProjectExportOptions>({ exportType: 'research', includeClips: false, includeAttachedSources: true });
  const [estimate, setEstimate] = useState<ProjectExportEstimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [matrixDependencies, setMatrixDependencies] = useState<string[]>([]);
  const archiveJob = jobs.find((job) => job.type === 'archive');
  useEffect(() => { let active = true; void window.claimspanApi.estimateProjectExport(projectPath, options).then((value) => { if (active) setEstimate(value); }).catch((reason) => { if (active) setStatus(message(reason)); }); return () => { active = false; }; }, [projectPath, options.exportType, options.includeClips, options.includeAttachedSources]);
  useEffect(() => {
    if (!workspacePath) return;
    let active = true;
    void window.claimspanApi.listEvidenceMatrices(workspacePath).then(async (items) => {
      const names: string[] = [];
      for (const item of items) {
        const bundle = await window.claimspanApi.loadEvidenceMatrix(workspacePath, item.id);
        if (bundle.matrix.projects.some((project) => project.projectId === projectId)) names.push(item.name);
      }
      if (active) setMatrixDependencies(names);
    }).catch(() => { if (active) setMatrixDependencies([]); });
    return () => { active = false; };
  }, [workspacePath, projectId]);
  async function runExport() { setBusy(true); setStatus(''); try { await flushPendingEdits(); const target = await window.claimspanApi.exportProjectArchive(projectPath, options); if (target) { setStatus(`Saved ${target}`); await window.claimspanApi.reveal(target); } } catch (reason) { setStatus(message(reason)); } finally { setBusy(false); } }
  return <div className="modal-backdrop"><section className="modal compact archive-dialog"><div className="modal-title"><div><div className="eyebrow"><Archive size={13}/> claimspan archive</div><h2>Export project</h2></div><button className="icon-button" onClick={onClose}>×</button></div>
    <label className={`choice-card ${options.exportType === 'research' ? 'selected' : ''}`}><input type="radio" checked={options.exportType === 'research'} onChange={() => setOptions({ ...options, exportType: 'research' })}/><span><strong>Research Project</strong><small>Metadata, transcript, notes, links, sources, and Research Chat. Source Media stays external.</small></span></label>
    <label className={`choice-card ${options.exportType === 'portable' ? 'selected' : ''}`}><input type="radio" checked={options.exportType === 'portable'} onChange={() => setOptions({ ...options, exportType: 'portable' })}/><span><strong>Portable Project</strong><small>Includes original Source Media for a self-contained archive. This may be very large.</small></span></label>
    <label className="switch-row"><span><strong>Include exported clips</strong><small>Otherwise clip records remain but media files are omitted.</small></span><input type="checkbox" checked={options.includeClips} onChange={(event) => setOptions({ ...options, includeClips: event.target.checked })}/></label>
    <label className="switch-row"><span><strong>Include attached source files</strong><small>Linked external files are copied into the archive.</small></span><input type="checkbox" checked={options.includeAttachedSources} onChange={(event) => setOptions({ ...options, includeAttachedSources: event.target.checked })}/></label>
    <div className="archive-estimate"><strong>{estimate ? formatBytes(estimate.bytes) : 'Calculating…'}</strong><span>{estimate ? `${estimate.fileCount} files${estimate.sourceVideoBytes ? ` · video ${formatBytes(estimate.sourceVideoBytes)}` : ''}` : ''}</span></div>
    {matrixDependencies.length > 0 && <div className="warning-box"><strong>Used by {matrixDependencies.length} workspace Evidence {matrixDependencies.length === 1 ? 'Matrix' : 'Matrices'}</strong><span>This project archive does not contain workspace Matrices. Export {matrixDependencies.join(', ')} as a .claimspan-matrix bundle to preserve the dependency graph.</span></div>}
    {archiveJob && archiveJob.status === 'progress' && <div className="archive-progress"><progress max="1" value={archiveJob.progress ?? 0}/><span>{archiveJob.message}</span></div>}
    {status && <div className="status-line">{status}</div>}
    <div className="modal-actions"><button className="button ghost" disabled={busy} onClick={onClose}>Close</button>{busy && archiveJob && <button className="button secondary" onClick={() => void window.claimspanApi.cancelArchive(archiveJob.id)}>Cancel export</button>}<button className="button primary" disabled={busy} onClick={() => void runExport()}>{busy ? 'Exporting…' : 'Choose destination and export'}</button></div>
  </section></div>;
}

function formatBytes(bytes: number): string { if (bytes < 1024) return `${bytes} B`; const units = ['KB', 'MB', 'GB', 'TB']; let value = bytes / 1024; let unit = units[0]; for (let index = 1; value >= 1024 && index < units.length; index += 1) { value /= 1024; unit = units[index]; } return `${value.toFixed(value >= 10 ? 1 : 2)} ${unit}`; }
