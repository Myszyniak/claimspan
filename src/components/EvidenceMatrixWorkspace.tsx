import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BoxSelect, CalendarDays, Camera, ChevronDown, ChevronRight, ChevronUp, Crosshair, Download, FilePlus2, FolderOpen, FolderPlus, Link2, Maximize2, MoreHorizontal, MousePointer2, PanelLeftClose, PanelLeftOpen, Plus, Redo2, Search, Trash2, Undo2, X } from 'lucide-react';
import type { EvidenceMatrix, EvidenceMatrixBundle, MatrixAttachmentStorage, MatrixBrowserFolder, MatrixEdge, MatrixExportMode, MatrixExportPreview, MatrixNode, MatrixPortSide, MatrixRegion, MatrixTimeline, MatrixTimelineEvent, ProjectRecord, ResearchEntityKind } from '../shared/types';
import { addMatrixEdgeJunction, addMatrixNode, addQuotationNode, addSnapshotEntity, freeMatrixNodePosition, matrixBrowserItemKey, matrixCameraTargetNode, matrixEdgeRoute, matrixJunctionIdsNearPoint, matrixNodePortPosition, matrixSegmentCanvasNode, moveMatrixBrowserFolder, placeMatrixBrowserItem, removeMatrixBrowserFolder, removeMatrixGraphItems, renderEvidenceMatrixSvg, resizeMatrixRegion, sourceForSelectedText, timelineYearPosition, type MatrixRegionResizeHandle } from '../lib/evidenceMatrix';
import { MatrixAttachmentNodePreview, MatrixAttachmentPreviewDialog } from './MatrixAttachmentPreview';
import { usePointerGesture } from '../lib/usePointerGesture';
import { captureTextSelection, type TextSelectionAnchor } from '../lib/textSelection';
import { MatrixSaveQueue, registerMatrixFlush } from '../lib/matrixPersistence';
import '../matrix.css';

const stamp = () => new Date().toISOString();
const uid = (prefix: string) => `${prefix}-${globalThis.crypto.randomUUID()}`;
const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));
type MatrixBrowserKind = ResearchEntityKind | 'note' | 'chat-message';
interface MatrixBrowserItem {
  projectId: string; projectName: string; kind: MatrixBrowserKind; id: string; key: string; title: string; detail: string; available: boolean;
  segmentId?: string; caseId?: string; aiGenerated?: boolean;
}
const MATRIX_PORT_SIDES: MatrixPortSide[] = ['top', 'right', 'bottom', 'left'];
const MATRIX_JUNCTION_REVEAL_RADIUS_PX = 72;
const MATRIX_SELECTION_TARGETS = '.matrix-node,.matrix-region,.matrix-connection-hit,.matrix-edge-editor,.matrix-timeline-event';

function matrixPointerKeepsSelection(target: EventTarget | null): boolean {
  return Boolean((target as Element | null)?.closest?.(`${MATRIX_SELECTION_TARGETS},button,input,textarea,select,a,label,summary,[contenteditable=true],[role=textbox],.matrix-tree-item,.matrix-tree-folder,.modal,.context-menu`));
}

interface Props {
  workspacePath: string;
  initial: EvidenceMatrixBundle;
  availableProjects: ProjectRecord[];
  onOpenFullscreen?: (bundle: EvidenceMatrixBundle) => void;
  onOpenProject: (projectPath: string, segmentId?: string) => void;
  onClose: (bundle?: EvidenceMatrixBundle) => void;
}

export function EvidenceMatrixWorkspace({ workspacePath, initial, availableProjects, onOpenFullscreen, onOpenProject, onClose }: Props) {
  const pointerGesture = usePointerGesture();
  const embedded = Boolean(onOpenFullscreen);
  const browserStorageKey = `claimspan:matrix-browser:${initial.matrix.id}:${embedded ? 'embedded' : 'fullscreen'}`;
  const cameraStorageKey = `claimspan:matrix-camera-target:${initial.matrix.id}`;
  const [bundle, setBundle] = useState(initial);
  const [draft, setDraft] = useState(initial.matrix);
  const [history, setHistory] = useState<EvidenceMatrix[]>([]);
  const [future, setFuture] = useState<EvidenceMatrix[]>([]);
  const [selectedNodes, setSelectedNodes] = useState<string[]>([]);
  const [selectedEdge, setSelectedEdge] = useState<string>();
  const [selectedRegion, setSelectedRegion] = useState<string>();
  const [query, setQuery] = useState('');
  const [browserCollapsed, setBrowserCollapsed] = useState(() => { try { return localStorage.getItem(browserStorageKey) === 'collapsed'; } catch { return false; } });
  const [collapsedBrowserProjects, setCollapsedBrowserProjects] = useState<string[]>([]);
  const [collapsedBrowserFolders, setCollapsedBrowserFolders] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  const [saveError, setSaveError] = useState('');
  const [panMode, setPanMode] = useState(false);
  const [panning, setPanning] = useState(false);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [timelineForm, setTimelineForm] = useState(false);
  const [timelineTitle, setTimelineTitle] = useState('Research chronology');
  const [timelineStart, setTimelineStart] = useState(String(new Date().getFullYear() - 25));
  const [timelineEnd, setTimelineEnd] = useState(String(new Date().getFullYear()));
  const [pendingTimelineNode, setPendingTimelineNode] = useState<string>();
  const [pendingTimelineDate, setPendingTimelineDate] = useState('');
  const [pendingTimelineTitle, setPendingTimelineTitle] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [canvasExportOpen, setCanvasExportOpen] = useState(false);
  const [quoteContext, setQuoteContext] = useState<{ x: number; y: number; nodeId: string; text: string; anchor: TextSelectionAnchor }>();
  const [pendingAttachments, setPendingAttachments] = useState<{ paths: string[]; x: number; y: number }>();
  const [attachmentStorage, setAttachmentStorage] = useState<MatrixAttachmentStorage>('managed');
  const [previewAttachment, setPreviewAttachment] = useState<{ attachmentId: string; nodeId: string }>();
  const [connectionDraft, setConnectionDraft] = useState<{ fromNodeId: string; fromSide: MatrixPortSide; x: number; y: number }>();
  const [nearbyJunctions, setNearbyJunctions] = useState<string[]>([]);
  const [surfaceSize, setSurfaceSize] = useState({ width: 0, height: 0 });
  const workspaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const lastSelectedNodeId = useRef<string | undefined>((() => { try { return localStorage.getItem(cameraStorageKey) ?? undefined; } catch { return undefined; } })());
  const draftRef = useRef(draft);
  const editRevision = useRef(0);
  const savedEditRevision = useRef(0);
  const savedBundle = useRef(initial);
  const writer = useRef(new MatrixSaveQueue(initial.matrix, value => window.claimspanApi.saveEvidenceMatrix(workspacePath, value)));
  const operation = useRef<Promise<unknown>>();
  const mutationBusy = useRef(false);
  const recoveryKey = `claimspan:matrix-draft:${workspacePath}:${initial.matrix.id}:${embedded ? 'embedded' : 'fullscreen'}`;
  function retainDraft(value?: EvidenceMatrix) {
    try { if (value) localStorage.setItem(recoveryKey, JSON.stringify(value)); else localStorage.removeItem(recoveryKey); }
    catch (error) { setSaveError('Cannot retain a recovery draft: ' + String(error)); }
  }
  useEffect(() => {
    try {
      const raw = localStorage.getItem(recoveryKey);
      if (raw) {
        const retained = JSON.parse(raw) as EvidenceMatrix;
        if (retained.id !== initial.matrix.id || retained.version !== 1) throw new Error('Invalid Matrix recovery draft.');
        writer.current.adopt(retained); draftRef.current = retained; editRevision.current++; setDraft(retained);
        setStatus('Recovered unsaved Matrix draft.');
      }
    } catch (error) { setSaveError(String(error)); }
    return registerMatrixFlush(async () => { await operation.current; await flushMatrix(); });
  }, []);

  const snapshots = useMemo(() => new Map(bundle.projects.map((item) => [item.project.id, item])), [bundle.projects]);
  const activeTimeline = draft.timelines.find((item) => item.id === draft.activeTimelineId) ?? draft.timelines[0];
  const openedAttachment = previewAttachment ? draft.attachments.find((item) => item.id === previewAttachment.attachmentId) : undefined;
  const nearbyJunctionSet = useMemo(() => new Set(nearbyJunctions), [nearbyJunctions]);
  const selectedEdgeValue = selectedEdge ? draft.edges.find((edge) => edge.id === selectedEdge) : undefined;
  const selectedEdgeDefinition = selectedEdgeValue ? draft.relationDefinitions.find((definition) => definition.id === selectedEdgeValue.type) : undefined;
  const compactToolbar = surfaceSize.width < 1280 || surfaceSize.height < 720;

  useEffect(() => { try { localStorage.setItem(browserStorageKey, browserCollapsed ? 'collapsed' : 'open'); } catch { /* UI preference persistence is best effort. */ } }, [browserCollapsed, browserStorageKey]);

  function rememberCameraTarget(node: MatrixNode) {
    if (node.kind === 'junction') return;
    lastSelectedNodeId.current = node.id;
    try { localStorage.setItem(cameraStorageKey, node.id); } catch { /* UI preference persistence is best effort. */ }
  }

  useEffect(() => {
    const element = workspaceRef.current;
    if (!element) return;
    const update = (width: number, height: number) => setSurfaceSize((current) => current.width === width && current.height === height ? current : { width, height });
    const rect = element.getBoundingClientRect(); update(Math.round(rect.width), Math.round(rect.height));
    const observer = new ResizeObserver(([entry]) => update(Math.round(entry.contentRect.width), Math.round(entry.contentRect.height)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function mutate(updater: (current: EvidenceMatrix) => EvidenceMatrix, record = true) {
    if (mutationBusy.current) return;
    const current = draftRef.current, next = updater(current);
    if (next === current) return;
    editRevision.current += 1;
    if (record) setHistory((items) => [...items.slice(-49), current]);
    if (record) setFuture([]);
    draftRef.current = { ...next, revision: current.revision, updatedAt: stamp() };
    retainDraft(draftRef.current); setDraft(draftRef.current);
  }
  function undo() { const previous = history.at(-1); if (!previous || mutationBusy.current) return; const current = draftRef.current; setFuture((items) => [current, ...items].slice(0, 50)); setHistory((items) => items.slice(0, -1)); mutate(() => previous, false); }
  function redo() { const next = future[0]; if (!next || mutationBusy.current) return; const current = draftRef.current; setHistory((items) => [...items, current].slice(-50)); setFuture((items) => items.slice(1)); mutate(() => next, false); }

  async function save(value = draftRef.current) {
    if (savedEditRevision.current === editRevision.current) return savedBundle.current;
    // Save state belongs to the title/error indicator. Background acknowledgements
    // must not erase the result of an export, import or other user operation.
    const editsAtStart = editRevision.current;
    try {
      const saved = await writer.current.save(value);
      savedEditRevision.current = editsAtStart; savedBundle.current = saved; setBundle(saved);
      draftRef.current = editsAtStart === editRevision.current ? saved.matrix : { ...draftRef.current, revision: saved.matrix.revision };
      setDraft(draftRef.current); retainDraft(editsAtStart === editRevision.current ? undefined : draftRef.current);
      setSaveError(''); return saved;
    } catch (error) { setSaveError(String(error)); retainDraft(draftRef.current); throw error; }
  }

  async function flushMatrix() {
    await writer.current.settled();
    while (savedEditRevision.current !== editRevision.current) await save();
    await writer.current.settled();
    return savedBundle.current;
  }

  function withMatrixMutation<T>(work: () => Promise<T>, flush = true): Promise<T> {
    if (mutationBusy.current) return Promise.reject(new Error('A Matrix file operation is already running.'));
    mutationBusy.current = true;
    if (workspaceRef.current) workspaceRef.current.inert = true;
    const pending = (async () => { await writer.current.settled(); if (flush) await flushMatrix(); return work(); })().finally(() => {
      mutationBusy.current = false; if (workspaceRef.current) workspaceRef.current.inert = false;
      operation.current = undefined;
    });
    operation.current = pending; return pending;
  }

  function adoptSavedBundle(saved: EvidenceMatrixBundle, nextStatus: string) {
    editRevision.current += 1; savedEditRevision.current = editRevision.current; savedBundle.current = saved; writer.current.adopt(saved.matrix);
    draftRef.current = saved.matrix; setBundle(saved); setDraft(saved.matrix); retainDraft(); setSaveError(''); setStatus(nextStatus);
  }

  useEffect(() => {
    if (savedEditRevision.current === editRevision.current || mutationBusy.current) return;
    const timer = window.setTimeout(() => { if (!mutationBusy.current) void save(draftRef.current).catch(() => undefined); }, 700);
    return () => window.clearTimeout(timer);
  }, [draft]);

  async function closeWorkspace() {
    try { await operation.current; const saved = await flushMatrix(); onClose(saved); }
    catch { /* save() already exposes the error in the toolbar */ }
  }

  async function openFullscreen() {
    if (!onOpenFullscreen) return;
    try { await operation.current; onOpenFullscreen(await flushMatrix()); }
    catch { /* save() already exposes the error in the toolbar */ }
  }

  async function toggleProject(project: ProjectRecord, checked: boolean) {
    if (draftRef.current.scope.kind !== 'workspace' || draftRef.current.scope.includeFutureProjects) return;
    const timestamp = stamp();
    const next: EvidenceMatrix = {
      ...draftRef.current,
      scope: { ...draftRef.current.scope, projectIds: checked ? [...new Set([...draftRef.current.scope.projectIds, project.id])] : draftRef.current.scope.projectIds.filter((id) => id !== project.id) },
      projects: checked
        ? [...draftRef.current.projects.filter((item) => item.projectId !== project.id), { projectId: project.id, projectPath: project.path, name: project.name, addedAt: timestamp, snapshotUpdatedAt: project.updatedAt }]
        : draftRef.current.projects.filter((item) => item.projectId !== project.id),
      updatedAt: timestamp
    };
    mutate(() => next);
    await save().catch(() => undefined);
  }

  function clearSelection() {
    setSelectedNodes([]); setSelectedEdge(undefined); setSelectedRegion(undefined); setQuoteContext(undefined);
  }

  async function deleteSelection() {
    // The selected node may own focus and is about to disappear. Keep subsequent Undo
    // in this Matrix rather than allowing focus to fall through to the project/body.
    workspaceRef.current?.focus({ preventScroll: true });
    if (selectedNodes.length) {
      const ids = new Set(selectedNodes);
      const attachmentIds = [...new Set(draftRef.current.nodes.filter((item) => ids.has(item.id) && item.attachmentId).map((item) => item.attachmentId!))];
      if (attachmentIds.length) {
        try {
          await withMatrixMutation(async () => {
          let saved: EvidenceMatrixBundle | undefined;
          for (const attachmentId of attachmentIds) {
            saved = await window.claimspanApi.removeMatrixAttachment(workspacePath, draftRef.current.id, attachmentId);
            if (saved.matrix.attachments.some((attachment) => attachment.id === attachmentId)) { adoptSavedBundle(saved, 'Attachment removal cancelled.'); return; }
            draftRef.current = saved.matrix;
          }
          if (!saved) return;
          const remainingNodeIds = new Set(saved.matrix.nodes.filter((item) => ids.has(item.id)).map((item) => item.id));
          if (remainingNodeIds.size) saved = await window.claimspanApi.saveEvidenceMatrix(workspacePath, removeMatrixGraphItems(saved.matrix, { nodeIds: remainingNodeIds }));
          adoptSavedBundle(saved, `${attachmentIds.length === 1 ? 'Attachment' : 'Attachments'} and connected evidence removed.`); clearSelection();
          const prune = (value: EvidenceMatrix) => removeMatrixGraphItems(value, { nodeIds: value.nodes.filter(node => attachmentIds.includes(node.attachmentId ?? node.source?.attachmentId ?? '')).map(node => node.id) });
          setHistory(items => items.map(prune)); setFuture(items => items.map(prune));
          });
        } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
        return;
      }
      mutate((value) => removeMatrixGraphItems(value, { nodeIds: ids }));
      setSelectedNodes([]); return;
    }
    if (selectedEdge) { mutate((value) => removeMatrixGraphItems(value, { edgeIds: [selectedEdge] })); setSelectedEdge(undefined); return; }
    if (selectedRegion) { mutate((value) => ({ ...value, regions: value.regions.filter((item) => item.id !== selectedRegion) })); setSelectedRegion(undefined); }
  }

  function handleMatrixKey(event: React.KeyboardEvent<HTMLDivElement>) {
      // Portal events retain their target in detached windows; never forward a targetless
      // keyboard event to the project window, where Delete/Undo have a different owner.
      event.stopPropagation();
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (workspaceRef.current?.querySelector('.modal-backdrop,[role="dialog"]')) return;
      if ((event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true],[role=textbox]')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save().catch(() => undefined); }
      else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); void deleteSelection(); }
      else if (event.key === 'Escape') clearSelection();
  }

  const allBrowserItems = useMemo<MatrixBrowserItem[]>(() => {
    return bundle.projects.flatMap((snapshot) => {
      const project = snapshot.project;
      const values = [
        ...snapshot.segments.map((item) => ({ projectId: project.id, kind: 'segment' as ResearchEntityKind, id: item.id, title: item.label?.trim() || item.title, detail: item.transcriptSnapshot })),
        ...Object.entries(snapshot.notes).filter(([, note]) => note.trim()).map(([segmentId, note]) => ({ projectId: project.id, kind: 'note' as const, id: segmentId, segmentId, title: `${snapshot.segments.find((item) => item.id === segmentId)?.label?.trim() || segmentId} research notes`, detail: note })),
        ...snapshot.chatMessages.filter((item) => item.message.role === 'assistant').map((item) => ({ projectId: project.id, kind: 'chat-message' as const, id: item.message.id, segmentId: item.segmentId, title: `Research Chat · ${snapshot.segments.find((segment) => segment.id === item.segmentId)?.label?.trim() || item.segmentId}`, detail: item.message.content, aiGenerated: true })),
        ...snapshot.cases.map((item) => ({ projectId: project.id, kind: 'case' as ResearchEntityKind, id: item.id, title: item.title, detail: item.description })),
        ...snapshot.cases.flatMap((researchCase) => researchCase.messages.filter((message) => message.role === 'assistant').map((message) => ({ projectId: project.id, kind: 'chat-message' as const, id: message.id, caseId: researchCase.id, title: `${researchCase.title} · Research Chat`, detail: message.content, aiGenerated: true }))),
        ...snapshot.artifacts.map((item) => ({ projectId: project.id, kind: item.kind as ResearchEntityKind, id: item.id, title: item.label, detail: item.description || item.value })),
        ...snapshot.events.map((item) => ({ projectId: project.id, kind: 'event' as ResearchEntityKind, id: item.id, title: item.title, detail: `${item.date} ${item.description}` }))
      ];
      return values.map((item) => ({ ...item, key: matrixBrowserItemKey(project.id, item.kind, item.id), projectName: project.name, available: snapshot.available }));
    });
  }, [bundle.projects]);
  const browserItems = useMemo(() => { const needle = query.trim().toLocaleLowerCase(); return !needle ? allBrowserItems : allBrowserItems.filter((item) => `${item.projectName} ${item.title} ${item.detail}`.toLocaleLowerCase().includes(needle)); }, [allBrowserItems, query]);

  const browserPlacementByItem = useMemo(() => new Map(draft.browserPlacements.map((placement) => [placement.itemKey, placement.folderId])), [draft.browserPlacements]);

  function browserDescendantKeys(item: MatrixBrowserItem): string[] {
    if (item.kind === 'segment') return allBrowserItems.filter((candidate) => candidate.projectId === item.projectId && candidate.key !== item.key && candidate.segmentId === item.id).map((candidate) => candidate.key);
    if (item.kind === 'case') return allBrowserItems.filter((candidate) => candidate.projectId === item.projectId && candidate.key !== item.key && candidate.caseId === item.id).map((candidate) => candidate.key);
    return [];
  }

  function placeBrowserItem(item: MatrixBrowserItem, folderId?: string) {
    mutate((value) => placeMatrixBrowserItem(value, item.key, folderId, browserDescendantKeys(item)));
  }

  function createBrowserFolder(parentId?: string) {
    const timestamp = stamp(); const folder: MatrixBrowserFolder = { id: uid('folder'), name: 'New folder', color: '#58718c', parentId, createdAt: timestamp, updatedAt: timestamp };
    mutate((value) => ({ ...value, browserFolders: [...value.browserFolders, folder] }));
    setCollapsedBrowserFolders((current) => current.filter((id) => id !== parentId));
  }

  function dropIntoBrowserFolder(event: React.DragEvent, folderId?: string) {
    event.preventDefault(); event.stopPropagation();
    const draggedFolderId = event.dataTransfer.getData('application/x-claimspan-matrix-folder');
    if (draggedFolderId) { mutate((value) => moveMatrixBrowserFolder(value, draggedFolderId, folderId)); return; }
    const raw = event.dataTransfer.getData('application/x-claimspan-matrix-object'); if (!raw) return;
    const payload = JSON.parse(raw) as Pick<MatrixBrowserItem, 'projectId' | 'kind' | 'id'>;
    const item = browserItems.find((candidate) => candidate.projectId === payload.projectId && candidate.kind === payload.kind && candidate.id === payload.id);
    if (item) placeBrowserItem(item, folderId);
  }

  function dropBrowserItem(event: React.DragEvent) {
    event.preventDefault();
    const raw = event.dataTransfer.getData('application/x-claimspan-matrix-object');
    if (!raw) return;
    const item = JSON.parse(raw) as { projectId: string; kind: MatrixBrowserKind; id: string; segmentId?: string; caseId?: string; title?: string; detail?: string; aiGenerated?: boolean };
    const snapshot = snapshots.get(item.projectId); const canvas = canvasRef.current; if (!snapshot || !canvas) return;
    const rect = canvas.getBoundingClientRect(); const viewport = draftRef.current.viewport;
    const position = { x: (event.clientX - rect.left - viewport.x) / viewport.zoom, y: (event.clientY - rect.top - viewport.y) / viewport.zoom };
    if (item.kind === 'note') { const note = snapshot.notes[item.id] ?? item.detail ?? ''; mutate((value) => addMatrixNode(value, { kind: 'note', title: item.title ?? 'Research notes', text: note, source: { projectId: snapshot.project.id, kind: 'note', entityId: item.id, segmentId: item.segmentId ?? item.id, sourceLabel: snapshot.project.name }, ...position })); return; }
    if (item.kind === 'chat-message') { const direct = snapshot.chatMessages.find((entry) => entry.message.id === item.id); const caseMessage = snapshot.cases.flatMap((entry) => entry.messages.map((message) => ({ researchCase: entry, message }))).find((entry) => entry.message.id === item.id); const content = direct?.message.content ?? caseMessage?.message.content ?? item.detail ?? ''; mutate((value) => addMatrixNode(value, { kind: 'chat-excerpt', title: item.title ?? 'AI research excerpt', text: content, color: '#6c6489', source: { projectId: snapshot.project.id, kind: 'chat-message', entityId: item.id, segmentId: direct?.segmentId ?? item.segmentId, sourceLabel: snapshot.project.name, aiGenerated: true }, ...position })); return; }
    mutate((value) => addSnapshotEntity(value, snapshot, item.kind as ResearchEntityKind, item.id, position));
  }

  function canvasPosition(clientX?: number, clientY?: number): { x: number; y: number } {
    const canvas = canvasRef.current; const viewport = draftRef.current.viewport;
    if (!canvas) return { x: 80, y: 80 };
    const rect = canvas.getBoundingClientRect(); const x = clientX ?? rect.left + rect.width / 2; const y = clientY ?? rect.top + rect.height / 2;
    return { x: (x - rect.left - viewport.x) / viewport.zoom, y: (y - rect.top - viewport.y) / viewport.zoom };
  }

  function updateJunctionProximity(clientX: number, clientY: number) {
    const viewport = draftRef.current.viewport;
    const nearby = matrixJunctionIdsNearPoint(draftRef.current.nodes, canvasPosition(clientX, clientY), MATRIX_JUNCTION_REVEAL_RADIUS_PX / viewport.zoom);
    setNearbyJunctions((current) => current.length === nearby.length && current.every((id, index) => id === nearby[index]) ? current : nearby);
  }

  async function chooseAttachmentFiles() {
    try { const paths = await window.claimspanApi.pickMatrixAttachmentFiles(workspacePath); if (paths.length) { setAttachmentStorage('managed'); setPendingAttachments({ paths, ...canvasPosition() }); } }
    catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
  }

  async function chooseAttachmentFolder() {
    try { const paths = await window.claimspanApi.pickMatrixAttachmentFolder(workspacePath); if (paths.length) { setAttachmentStorage('managed'); setPendingAttachments({ paths, ...canvasPosition() }); } }
    catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
  }

  async function dropOnCanvas(event: React.DragEvent) {
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files ?? []);
    if (!files.length) { dropBrowserItem(event); return; }
    const position = canvasPosition(event.clientX, event.clientY);
    try { const paths = await window.claimspanApi.registerDroppedMatrixFiles(workspacePath, files); if (paths.length) { setAttachmentStorage('managed'); setPendingAttachments({ paths, ...position }); } }
    catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
  }

  async function importPendingAttachments() {
    if (!pendingAttachments) return;
    setStatus(attachmentStorage === 'managed' ? 'Copying attachments into Matrix storage…' : 'Adding external file references…');
    try {
      await withMatrixMutation(async () => {
      const before = draftRef.current;
      const entries = pendingAttachments.paths.map((filePath, index) => ({ path: filePath, x: pendingAttachments.x + index % 3 * 350, y: pendingAttachments.y + Math.floor(index / 3) * 250 }));
      const saved = await window.claimspanApi.addMatrixAttachments(workspacePath, before.id, entries, attachmentStorage);
      setHistory((items) => [...items.slice(-49), before]); setFuture([]); adoptSavedBundle(saved, `${entries.length} attachment${entries.length === 1 ? '' : 's'} added`); setPendingAttachments(undefined);
      });
    } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
  }

  async function reloadMatrix() {
    if (!workspaceRef.current?.ownerDocument.defaultView?.confirm('Reload the saved Matrix and discard this editor’s unsaved changes? Newer saved evidence will be kept.')) return;
    try { await withMatrixMutation(async () => { const loaded = await window.claimspanApi.loadEvidenceMatrix(workspacePath, draftRef.current.id); adoptSavedBundle(loaded, 'Matrix reloaded.'); setHistory([]); setFuture([]); }, false); }
    catch (error) { setSaveError(String(error)); }
  }

  function addAttachmentExcerpt(nodeId: string, attachmentId: string, text: string, location: { pageNumber?: number; textStart?: number; textEnd?: number }) {
    const node = draftRef.current.nodes.find((item) => item.id === nodeId); const attachment = draftRef.current.attachments.find((item) => item.id === attachmentId);
    if (!node || !attachment || !text.trim()) return;
    mutate((value) => addQuotationNode(value, node.id, text, { projectId: 'matrix-local', kind: 'attachment', entityId: attachment.id, attachmentId: attachment.id, sourceLabel: attachment.originalName, ...location }, freeMatrixNodePosition(value, { x: node.x + node.width + 40, y: node.y + 20 })));
  }

  function startNodeDrag(event: React.PointerEvent, node: MatrixNode) {
    if (event.button !== 0 || (event.target as HTMLElement).closest('.matrix-node-text,.matrix-node-resize,.matrix-node-port,button,input,textarea')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const additive = event.ctrlKey || event.metaKey;
    rememberCameraTarget(node);
    const ids = selectedNodes.includes(node.id) ? selectedNodes : additive ? [...selectedNodes, node.id] : [node.id];
    const start = { x: event.clientX, y: event.clientY, positions: new Map(draftRef.current.nodes.filter((item) => ids.includes(item.id)).map((item) => [item.id, { x: item.x, y: item.y }])) };
    if (!selectedNodes.includes(node.id) && !additive) setSelectedNodes([node.id]);
    const move = (next: PointerEvent) => {
      const dx = (next.clientX - start.x) / draftRef.current.viewport.zoom; const dy = (next.clientY - start.y) / draftRef.current.viewport.zoom;
      mutate((value) => ({ ...value, nodes: value.nodes.map((item) => ids.includes(item.id) ? { ...item, x: start.positions.get(item.id)!.x + dx, y: start.positions.get(item.id)!.y + dy, updatedAt: stamp() } : item) }), false);
    };
    const up = () => { const previous = { ...draftRef.current, nodes: draftRef.current.nodes.map((item) => start.positions.has(item.id) ? { ...item, ...start.positions.get(item.id)! } : item) }; setHistory((items) => [...items.slice(-49), previous]); setFuture([]); };
    pointerGesture(event, { move, finish: up, cancel: up });
  }

  function startResize(event: React.PointerEvent, node: MatrixNode) {
    if (event.button !== 0) return;
    event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId);
    const before = draftRef.current; const startX = event.clientX; const startY = event.clientY;
    const move = (next: PointerEvent) => mutate((value) => ({ ...value, nodes: value.nodes.map((item) => item.id === node.id ? { ...item, width: clamp(node.width + (next.clientX - startX) / value.viewport.zoom, 180, 800), height: clamp(node.height + (next.clientY - startY) / value.viewport.zoom, 100, 600), updatedAt: stamp() } : item) }), false);
    const up = () => { setHistory((items) => [...items.slice(-49), before]); setFuture([]); };
    pointerGesture(event, { move, finish: up, cancel: up });
  }

  function startPan(event: React.PointerEvent) {
    const middleButton = event.button === 1;
    if (!middleButton && !(panMode && event.button === 0 && !matrixPointerKeepsSelection(event.target))) return;
    event.preventDefault(); setPanning(true); const before = draftRef.current; const startX = event.clientX; const startY = event.clientY;
    const move = (next: PointerEvent) => mutate((value) => ({ ...value, viewport: { ...value.viewport, x: before.viewport.x + next.clientX - startX, y: before.viewport.y + next.clientY - startY } }), false);
    const finish = () => { setPanning(false); setHistory((items) => [...items.slice(-49), before]); setFuture([]); };
    pointerGesture(event, { move, finish, cancel: finish });
  }

  function zoomCanvas(event: React.WheelEvent) {
    if (!canvasRef.current) return; event.preventDefault();
    const rect = canvasRef.current.getBoundingClientRect(); const current = draftRef.current.viewport; const zoom = clamp(current.zoom * Math.exp(-event.deltaY * .001), .2, 2.5);
    const localX = (event.clientX - rect.left - current.x) / current.zoom; const localY = (event.clientY - rect.top - current.y) / current.zoom;
    mutate((value) => ({ ...value, viewport: { x: event.clientX - rect.left - localX * zoom, y: event.clientY - rect.top - localY * zoom, zoom } }), false);
  }

  function connectSelected() {
    if (selectedNodes.length !== 2) return;
    const timestamp = stamp();
    mutate((value) => ({ ...value, edges: [...value.edges, { id: uid('edge'), fromNodeId: selectedNodes[0], toNodeId: selectedNodes[1], type: value.relationDefinitions[0]?.id ?? 'related-to', notes: '', createdAt: timestamp, updatedAt: timestamp }] }));
  }

  function startConnection(event: React.PointerEvent, node: MatrixNode, side: MatrixPortSide) {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    const ownerDocument = event.currentTarget.ownerDocument;
    const start = matrixNodePortPosition(node, side); setConnectionDraft({ fromNodeId: node.id, fromSide: side, ...start });
    const move = (next: PointerEvent) => setConnectionDraft((current) => current ? { ...current, ...canvasPosition(next.clientX, next.clientY) } : current);
    const finish = (next: PointerEvent) => {
      const target = ownerDocument.elementFromPoint(next.clientX, next.clientY)?.closest<HTMLElement>('[data-matrix-port-node]');
      const toNodeId = target?.dataset.matrixPortNode; const toSide = target?.dataset.matrixPortSide as MatrixPortSide | undefined;
      if (toNodeId && toSide && toNodeId !== node.id) {
        const timestamp = stamp(); const edge: MatrixEdge = { id: uid('edge'), fromNodeId: node.id, toNodeId, fromSide: side, toSide, type: draftRef.current.relationDefinitions[0]?.id ?? 'related-to', notes: '', createdAt: timestamp, updatedAt: timestamp };
        mutate((value) => ({ ...value, edges: [...value.edges, edge] })); setSelectedEdge(edge.id); setSelectedNodes([]); setSelectedRegion(undefined);
      }
      setConnectionDraft(undefined);
    };
    const cancel = () => setConnectionDraft(undefined);
    pointerGesture(event, { move, finish, cancel });
  }

  function addJunction(edgeId: string, clientX: number, clientY: number) {
    const result = addMatrixEdgeJunction(draftRef.current, edgeId, canvasPosition(clientX, clientY));
    if (!result.junctionId) return;
    const previous = draftRef.current;
    editRevision.current += 1; setHistory((items) => [...items.slice(-49), previous]); setFuture([]); draftRef.current = result.matrix; setDraft(result.matrix); setSelectedNodes([result.junctionId]); setSelectedEdge(undefined); setSelectedRegion(undefined);
  }

  function createRegion() {
    const timestamp = stamp(); const region: MatrixRegion = { id: uid('region'), title: 'Research region', x: 50, y: 50, width: 620, height: 360, color: '#94602f', opacity: .12, createdAt: timestamp, updatedAt: timestamp };
    mutate((value) => ({ ...value, regions: [...value.regions, region] })); setSelectedRegion(region.id); setSelectedNodes([]); setSelectedEdge(undefined);
  }

  function createTimeline() {
    const startYear = Number(timelineStart); const endYear = Number(timelineEnd);
    if (!Number.isInteger(startYear) || !Number.isInteger(endYear) || endYear <= startYear) return setStatus('Timeline end year must be later than its start year.');
    const timestamp = stamp(); const timeline: MatrixTimeline = { id: uid('timeline'), title: timelineTitle.trim() || 'Research chronology', description: '', startYear, endYear, events: [], zoom: 1, scrollLeft: 0, createdAt: timestamp, updatedAt: timestamp };
    mutate((value) => ({ ...value, timelines: [...value.timelines, timeline], activeTimelineId: timeline.id, timelineVisible: true })); setTimelineForm(false);
  }

  function addTimelineEvent() {
    if (!activeTimeline || !pendingTimelineDate.trim() || !pendingTimelineTitle.trim()) return;
    const node = draft.nodes.find((item) => item.id === pendingTimelineNode); const timestamp = stamp();
    const event: MatrixTimelineEvent = { id: uid('timeline-event'), title: pendingTimelineTitle.trim(), description: node?.text ?? '', date: pendingTimelineDate.trim(), precision: /^\d{4}$/.test(pendingTimelineDate.trim()) ? 'year' : /^\d{4}-\d{2}-\d{2}/.test(pendingTimelineDate.trim()) ? 'day' : 'uncertain', nodeIds: node ? [node.id] : [], source: node?.source, createdAt: timestamp, updatedAt: timestamp };
    mutate((value) => ({ ...value, timelines: value.timelines.map((item) => item.id === activeTimeline.id ? { ...item, events: [...item.events, event], updatedAt: timestamp } : item) })); setPendingTimelineNode(undefined); setPendingTimelineDate(''); setPendingTimelineTitle('');
  }

  function openQuoteContext(event: React.MouseEvent, node: MatrixNode) {
    const selection = captureTextSelection(event.currentTarget);
    if (!selection) return;
    event.preventDefault(); event.stopPropagation(); setQuoteContext({ x: event.clientX, y: event.clientY, nodeId: node.id, ...selection });
  }

  function addQuoteFromContext() {
    if (!quoteContext) return;
    const node = draftRef.current.nodes.find((item) => item.id === quoteContext.nodeId); if (!node) return setQuoteContext(undefined);
    const text = quoteContext.text;
    const base = node.source ?? { projectId: 'matrix-local', kind: 'quotation' as const };
    const source = sourceForSelectedText(base, text, node.source ? snapshots.get(node.source.projectId) : undefined, quoteContext.anchor);
    mutate((value) => addQuotationNode(value, node.id, text, source, freeMatrixNodePosition(value, { x: node.x + node.width + 40, y: node.y + 20 })));
    workspaceRef.current?.ownerDocument.getSelection()?.removeAllRanges(); setQuoteContext(undefined);
    if (source.segmentId && ['segment', 'quotation'].includes(source.kind) && !source.wordIds?.length) setStatus('Quotation added with segment context only; its exact occurrence could not be verified.');
  }

  function focusNode(nodeId: string, ensureReadable = false) {
    const node = draftRef.current.nodes.find((item) => item.id === nodeId); const canvas = canvasRef.current;
    if (!node || !canvas) return;
    rememberCameraTarget(node);
    setSelectedNodes([nodeId]); setSelectedEdge(undefined); setSelectedRegion(undefined);
    const zoom = ensureReadable ? clamp(draftRef.current.viewport.zoom, .65, 1.25) : draftRef.current.viewport.zoom;
    mutate((value) => ({ ...value, viewport: { x: canvas.clientWidth / 2 - (node.x + node.width / 2) * zoom, y: canvas.clientHeight / 2 - (node.y + node.height / 2) * zoom, zoom } }), false);
  }

  function returnCameraToWork() {
    const remembered = lastSelectedNodeId.current;
    const target = matrixCameraTargetNode(draftRef.current.nodes, remembered);
    if (!target) { setStatus('Canvas has no items to focus.'); return; }
    focusNode(target.id, true);
    setStatus(remembered === target.id ? 'Returned to the last selected Canvas item.' : 'Returned to the first Canvas item.');
  }

  function focusBrowserSegment(projectId: string, segmentId: string) {
    const node = matrixSegmentCanvasNode(draftRef.current.nodes, projectId, segmentId);
    if (!node) return;
    focusNode(node.id, true);
  }

  const cameraRecoveryButton = <button className="icon-button matrix-camera-recovery" title="Find the last selected Canvas item" aria-label="Find last Canvas item" disabled={!draft.nodes.some((node) => node.kind !== 'junction')} onClick={returnCameraToWork}><Crosshair size={17}/><span>Find last</span></button>;
  const toolbarControls = <><button className="icon-button" title="Undo" disabled={!history.length} onClick={undo}><Undo2 size={15}/><span>Undo</span></button><button className="icon-button" title="Redo" disabled={!future.length} onClick={redo}><Redo2 size={15}/><span>Redo</span></button><button className={`icon-button ${panMode ? 'active' : ''}`} title="Pan Canvas" onClick={() => setPanMode((value) => !value)}><MousePointer2 size={15}/><span>Pan Canvas</span></button><button className="button secondary compact" disabled={draft.scope.kind === 'project' || draft.scope.includeFutureProjects} title={draft.scope.kind === 'project' ? 'This Matrix belongs to one project' : draft.scope.includeFutureProjects ? 'This Matrix automatically includes every project' : 'Choose projects'} onClick={() => setProjectPickerOpen((value) => !value)}><BoxSelect size={14}/> Projects ({draft.projects.length})</button><button className="button secondary compact" onClick={() => void chooseAttachmentFiles()}><FilePlus2 size={14}/> Files ({draft.attachments.length})</button><button className="button secondary compact" onClick={() => void chooseAttachmentFolder()}><FolderOpen size={14}/> Folder</button><button className="button secondary compact" onClick={() => mutate((value) => addMatrixNode(value, { kind: 'note', title: 'Research note', text: '', color: '#58718c' }))}><Plus size={14}/> Note</button><button className="button secondary compact" onClick={createRegion}><Maximize2 size={14}/> Region</button><button className="button secondary compact" disabled={selectedNodes.length !== 2} onClick={connectSelected}><Link2 size={14}/> Connect</button><button className="button secondary compact" onClick={() => mutate((value) => ({ ...value, timelineVisible: !value.timelineVisible }))}><CalendarDays size={14}/> Timeline</button><button className="button secondary compact" onClick={() => setExportOpen(true)}><Download size={14}/> Export</button><button className="button primary compact" onClick={() => setCanvasExportOpen(true)}><Camera size={14}/> Canvas screenshot</button>{onOpenFullscreen && <button className="icon-button" title="Open fullscreen" aria-label="Open Evidence Matrix fullscreen" onClick={() => void openFullscreen()}><Maximize2 size={17}/><span>Open fullscreen</span></button>}<button className="icon-button" aria-label="Close Matrix" onClick={() => void closeWorkspace()}><X size={17}/><span>Close Matrix</span></button></>;

  function dragBrowserItem(event: React.DragEvent, item: MatrixBrowserItem) {
    event.stopPropagation(); event.dataTransfer.setData('application/x-claimspan-matrix-object', JSON.stringify(item)); event.dataTransfer.effectAllowed = 'copyMove';
  }

  function browserItemChildren(item: MatrixBrowserItem): MatrixBrowserItem[] {
    if (item.kind === 'segment') return browserItems.filter((candidate) => candidate.projectId === item.projectId && candidate.key !== item.key && candidate.segmentId === item.id && !browserPlacementByItem.has(candidate.key));
    if (item.kind === 'case') return browserItems.filter((candidate) => candidate.projectId === item.projectId && candidate.key !== item.key && candidate.caseId === item.id && !browserPlacementByItem.has(candidate.key));
    return [];
  }

  function renderBrowserItem(item: MatrixBrowserItem, nested = false) {
    const children = browserItemChildren(item);
    return <div className={`matrix-tree-item-wrap ${nested ? 'nested' : ''}`} key={item.key}>
      <article className="matrix-tree-item" draggable data-project-id={item.projectId} data-kind={item.kind} data-entity-id={item.id} title={item.kind === 'segment' ? 'Double-click to find this segment on Canvas' : item.title} onDoubleClick={(event) => { event.preventDefault(); event.stopPropagation(); if (item.kind === 'segment') focusBrowserSegment(item.projectId, item.id); }} onDragStart={(event) => dragBrowserItem(event, item)}>
        <span className="matrix-tree-kind">{item.kind === 'chat-message' ? 'chat' : item.kind}</span><span className="matrix-tree-copy"><strong>{item.title}</strong><small>{item.detail}</small></span>
      </article>
      {children.length > 0 && <div className="matrix-tree-children">{children.map((child) => renderBrowserItem(child, true))}</div>}
    </div>;
  }

  function renderBrowserFolder(folder: MatrixBrowserFolder, ancestry = new Set<string>()): React.ReactNode {
    if (ancestry.has(folder.id)) return null;
    const nextAncestry = new Set(ancestry); nextAncestry.add(folder.id);
    const open = Boolean(query.trim()) || !collapsedBrowserFolders.includes(folder.id);
    const childFolders = draft.browserFolders.filter((item) => item.parentId === folder.id);
    const items = browserItems.filter((item) => browserPlacementByItem.get(item.key) === folder.id);
    return <section key={folder.id} className="matrix-tree-folder" style={{ '--matrix-folder-color': folder.color } as React.CSSProperties} onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; }} onDrop={(event) => dropIntoBrowserFolder(event, folder.id)}>
      <div className="matrix-tree-folder-row" draggable onDragStart={(event) => { event.stopPropagation(); event.dataTransfer.setData('application/x-claimspan-matrix-folder', folder.id); event.dataTransfer.effectAllowed = 'move'; }}>
        <button type="button" className="matrix-tree-toggle" aria-label={open ? 'Collapse folder' : 'Expand folder'} onClick={() => setCollapsedBrowserFolders((current) => open ? [...new Set([...current, folder.id])] : current.filter((id) => id !== folder.id))}>{open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}</button>
        <input type="color" aria-label={`${folder.name} folder color`} value={folder.color} onClick={(event) => event.stopPropagation()} onChange={(event) => mutate((value) => ({ ...value, browserFolders: value.browserFolders.map((item) => item.id === folder.id ? { ...item, color: event.target.value, updatedAt: stamp() } : item) }))}/>
        <input className="matrix-tree-folder-name" aria-label="Folder name" value={folder.name} onPointerDown={(event) => event.stopPropagation()} onChange={(event) => mutate((value) => ({ ...value, browserFolders: value.browserFolders.map((item) => item.id === folder.id ? { ...item, name: event.target.value, updatedAt: stamp() } : item) }), false)}/>
        <button type="button" className="icon-button" title="New subfolder" aria-label={`Create subfolder in ${folder.name}`} onClick={() => createBrowserFolder(folder.id)}><FolderPlus size={13}/></button>
        <button type="button" className="icon-button danger-text" title="Delete folder; contents return to automatic sorting" aria-label={`Delete folder ${folder.name}`} onClick={() => mutate((value) => removeMatrixBrowserFolder(value, folder.id))}><Trash2 size={12}/></button>
      </div>
      {open && <div className="matrix-tree-children">{items.map((item) => renderBrowserItem(item, true))}{childFolders.map((child) => renderBrowserFolder(child, nextAncestry))}{!items.length && !childFolders.length && <span className="matrix-tree-empty">Drop evidence or another folder here</span>}</div>}
    </section>;
  }

  function renderAutomaticCategory(label: string, items: MatrixBrowserItem[]) {
    if (!items.length) return null;
    return <details className="matrix-tree-category" open><summary><span>{label}</span><em>{items.length}</em></summary><div className="matrix-tree-children">{items.map((item) => renderBrowserItem(item, true))}</div></details>;
  }

  return <div ref={workspaceRef} tabIndex={-1} onKeyDown={handleMatrixKey} className={`matrix-workspace ${embedded ? 'embedded' : 'fullscreen'} ${compactToolbar ? 'compact-controls' : 'expanded-controls'} ${browserCollapsed ? 'browser-collapsed' : 'browser-open'}`} onPointerDownCapture={(event) => {
    if (event.button !== 0) return;
    const target = event.target as Element;
    if (!target?.closest('input,textarea,select,[contenteditable=true],[role=textbox]')) workspaceRef.current?.focus({ preventScroll: true });
    if (!matrixPointerKeepsSelection(event.target)) clearSelection();
  }}>
    <header className="matrix-toolbar"><div className="matrix-title"><button className="icon-button" aria-label="Close Evidence Matrix" onClick={() => void closeWorkspace()}><ArrowLeft size={17}/></button><div><span className="eyebrow">{draft.scope.kind === 'project' ? 'Project-only Evidence Matrix' : draft.scope.includeFutureProjects ? 'All-project Evidence Matrix' : 'Cross-project Evidence Matrix'} · {saveError ? 'NOT SAVED' : savedEditRevision.current === editRevision.current ? 'saved' : 'unsaved changes'}</span><input value={draft.name} aria-label="Matrix name" onChange={(event) => mutate((value) => ({ ...value, name: event.target.value }))}/></div></div><div className="matrix-toolbar-primary">{saveError && <details className="matrix-toolbar-menu matrix-save-error" open><summary className="button secondary compact">Save error</summary><div className="matrix-toolbar-menu-popover" role="alert"><span>{saveError}</span><button className="button secondary" onClick={() => void reloadMatrix()}>Reload saved Matrix…</button></div></details>}{cameraRecoveryButton}{compactToolbar ? <details className="matrix-toolbar-menu"><summary className="icon-button" aria-label="Matrix tools" title="Matrix tools"><MoreHorizontal size={17}/></summary><div className="matrix-toolbar-menu-popover"><span className="matrix-toolbar-status">{status}</span>{toolbarControls}</div></details> : <div className="matrix-toolbar-actions"><span className="matrix-toolbar-status">{status}</span>{toolbarControls}</div>}</div></header>
    {projectPickerOpen && <section className="matrix-project-picker"><div><strong>Referenced projects</strong><small>Closed projects are indexed without opening media, proxy, transcription, or AI.</small></div>{availableProjects.map((project) => <label className="check-row" key={project.id}><input type="checkbox" checked={draft.projects.some((item) => item.projectId === project.id)} onChange={(event) => void toggleProject(project, event.target.checked)}/><span>{project.name}<small>{project.description || project.id}</small></span></label>)}</section>}
    <div className={`matrix-main ${draft.timelineVisible ? 'with-timeline' : ''} ${browserCollapsed ? 'browser-collapsed' : ''}`}>
      {!browserCollapsed && <aside className="matrix-browser">
        <div className="matrix-browser-head"><span>Evidence catalog</span><button type="button" className="icon-button" title="New root folder" aria-label="Create root folder" onClick={() => createBrowserFolder()}><FolderPlus size={14}/></button><button type="button" className="icon-button" aria-label="Collapse Evidence browser" title="Collapse Evidence browser" onClick={() => setBrowserCollapsed(true)}><PanelLeftClose size={14}/></button></div>
        <label className="matrix-search"><Search size={14}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search evidence…"/></label>
        <div className="matrix-browser-tree">
          {draft.browserFolders.length > 0 && <section className="matrix-custom-folders" onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }} onDrop={(event) => dropIntoBrowserFolder(event)}><header><FolderOpen size={13}/><strong>Custom folders</strong><span>{draft.browserFolders.length}</span></header>{draft.browserFolders.filter((folder) => !folder.parentId).map((folder) => renderBrowserFolder(folder))}</section>}
          {draft.projects.map((reference) => {
            const snapshot = snapshots.get(reference.projectId); const projectItems = browserItems.filter((item) => item.projectId === reference.projectId);
            const topLevelItems = projectItems.filter((item) => {
              if (browserPlacementByItem.has(item.key)) return false;
              const parent = item.segmentId ? projectItems.find((candidate) => candidate.kind === 'segment' && candidate.id === item.segmentId) : item.caseId ? projectItems.find((candidate) => candidate.kind === 'case' && candidate.id === item.caseId) : undefined;
              return !parent;
            });
            const segments = topLevelItems.filter((item) => item.kind === 'segment'); const cases = topLevelItems.filter((item) => item.kind === 'case'); const sources = topLevelItems.filter((item) => item.kind === 'source' || item.kind === 'document'); const events = topLevelItems.filter((item) => item.kind === 'event'); const other = topLevelItems.filter((item) => !['segment', 'case', 'source', 'document', 'event'].includes(item.kind));
            const browserGroupOpen = Boolean(query.trim()) || !collapsedBrowserProjects.includes(reference.projectId);
            return <section key={reference.projectId} className="matrix-project-tree" onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }} onDrop={(event) => dropIntoBrowserFolder(event)}>
              <button type="button" className="matrix-project-tree-row" onClick={() => setCollapsedBrowserProjects((current) => browserGroupOpen ? [...new Set([...current, reference.projectId])] : current.filter((id) => id !== reference.projectId))}>{browserGroupOpen ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}<FolderOpen size={13}/><strong>{reference.name}</strong><span>{projectItems.length}</span><em className={snapshot?.available ? 'available' : 'missing'}>{snapshot?.available ? 'indexed' : 'missing'}</em></button>
              {browserGroupOpen && <div className="matrix-tree-children">{!snapshot?.available && <p className="matrix-tree-warning">{snapshot?.missingReason ?? 'Unavailable project'}</p>}{renderAutomaticCategory('Segments', segments)}{renderAutomaticCategory('Research cases', cases)}{renderAutomaticCategory('Sources & documents', sources)}{renderAutomaticCategory('Events', events)}{renderAutomaticCategory('Notes & chats', other)}{snapshot?.available && !topLevelItems.length && <span className="matrix-tree-empty">No matching evidence</span>}</div>}
            </section>;
          })}
        </div>
      </aside>}
      {browserCollapsed && <button type="button" className="matrix-browser-reopen" aria-label="Expand Evidence browser" title="Expand Evidence browser" onClick={() => setBrowserCollapsed(false)}><PanelLeftOpen size={14}/><span>Evidence</span></button>}
      <main ref={canvasRef} className={`matrix-canvas ${panMode ? 'pan-mode' : ''} ${panning ? 'panning' : ''}`} onWheel={zoomCanvas} onPointerMove={(event) => updateJunctionProximity(event.clientX, event.clientY)} onPointerLeave={() => setNearbyJunctions([])} onPointerDown={startPan} onAuxClick={(event) => { if (event.button === 1) event.preventDefault(); }} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }} onDrop={(event) => void dropOnCanvas(event)}>
        <div className="matrix-world" style={{ transform: `translate(${draft.viewport.x}px,${draft.viewport.y}px) scale(${draft.viewport.zoom})` }}>
          {draft.regions.map((region) => <MatrixRegionView key={region.id} region={region} zoom={draft.viewport.zoom} selected={selectedRegion === region.id} onSelect={() => { setSelectedRegion(region.id); setSelectedNodes([]); setSelectedEdge(undefined); }} onChange={(patch, record) => mutate((value) => ({ ...value, regions: value.regions.map((item) => item.id === region.id ? { ...item, ...patch, updatedAt: stamp() } : item) }), record)} onCommit={(before) => { setHistory((items) => [...items.slice(-49), { ...draftRef.current, regions: draftRef.current.regions.map((item) => item.id === before.id ? before : item) }]); setFuture([]); }}/>) }
          <svg className="matrix-connections" width="6000" height="4000">{draft.edges.map((edge) => { const route = matrixEdgeRoute(edge, draft.nodes); if (!route.length) return null; const definition = draft.relationDefinitions.find((item) => item.id === edge.type); const color = edge.color ?? definition?.color ?? '#b7b09e'; const lineStyle = edge.lineStyle ?? definition?.lineStyle ?? 'solid'; const path = route.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' '); const select = (event: React.PointerEvent<SVGPathElement>) => { if (event.button !== 0) return; event.stopPropagation(); setSelectedEdge(edge.id); setSelectedNodes([]); setSelectedRegion(undefined); }; const junction = (event: React.MouseEvent<SVGPathElement>) => { if (event.button !== 0) return; event.preventDefault(); event.stopPropagation(); addJunction(edge.id, event.clientX, event.clientY); }; return <g key={edge.id}><path d={path} className="matrix-connection-hit" onPointerDown={select} onDoubleClick={junction}/><path d={path} className={selectedEdge === edge.id ? 'selected' : ''} stroke={color} strokeDasharray={lineStyle === 'dashed' ? '10 7' : lineStyle === 'dotted' ? '2 7' : undefined}/></g>; })}{connectionDraft && (() => { const source = draft.nodes.find((node) => node.id === connectionDraft.fromNodeId); if (!source) return null; const start = matrixNodePortPosition(source, connectionDraft.fromSide); return <path className="matrix-connection-preview" d={`M ${start.x} ${start.y} L ${connectionDraft.x} ${connectionDraft.y}`}/>; })()}</svg>
          {draft.nodes.map((node) => { const attachment = node.attachmentId ? draft.attachments.find((item) => item.id === node.attachmentId) : undefined; const junctionNearby = node.kind === 'junction' && nearbyJunctionSet.has(node.id); return <article key={node.id} tabIndex={0} aria-label={`${node.kind} ${node.title}`} className={`matrix-node kind-${node.kind} ${selectedNodes.includes(node.id) ? 'selected' : ''} ${junctionNearby ? 'junction-nearby' : ''}`} style={{ left: node.x, top: node.y, width: node.width, height: node.kind === 'junction' ? node.height : node.collapsed ? 44 : node.height, borderColor: node.color, opacity: node.kind === 'junction' ? junctionNearby ? 1 : .4 : undefined }} onPointerDown={(event) => { event.currentTarget.focus({ preventScroll: true }); startNodeDrag(event, node); }} onClick={(event) => { event.stopPropagation(); rememberCameraTarget(node); setSelectedNodes((current) => event.ctrlKey || event.metaKey ? current.includes(node.id) ? current.filter((id) => id !== node.id) : [...current, node.id] : [node.id]); setSelectedEdge(undefined); setSelectedRegion(undefined); }}>
            {node.kind === 'junction' ? <span className="matrix-junction-core" title="Drag to move this connection point"/> : <>
            <header style={{ backgroundColor: `${node.color}22` }}><span>{node.kind}</span><input className="matrix-node-title" aria-label="Spoiler / node title" title="Rename this Canvas item" value={node.title} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onChange={(event) => mutate((value) => ({ ...value, nodes: value.nodes.map((item) => item.id === node.id ? { ...item, title: event.target.value, updatedAt: stamp() } : item) }), false)}/><button className="icon-button" title={node.collapsed ? 'Show spoiler contents' : 'Hide contents under this named spoiler'} aria-label={node.collapsed ? 'Expand node' : 'Collapse node'} onClick={(event) => { event.stopPropagation(); mutate((value) => ({ ...value, nodes: value.nodes.map((item) => item.id === node.id ? { ...item, collapsed: !item.collapsed } : item) })); }}>{node.collapsed ? <ChevronDown size={12}/> : <ChevronUp size={12}/>}</button></header>
            {!node.collapsed && <>{attachment ? <MatrixAttachmentNodePreview workspacePath={workspacePath} matrixId={draft.id} attachment={attachment} onOpen={() => setPreviewAttachment({ attachmentId: attachment.id, nodeId: node.id })}/> : <div className="matrix-node-text" onContextMenu={(event) => openQuoteContext(event, node)}>{node.text || <em>Empty note</em>}</div>}<footer>{node.kind === 'quotation' && node.source?.segmentId && ['segment', 'quotation'].includes(node.source.kind) && !node.source.wordIds?.length && <strong title="Exact transcript occurrence could not be verified; times describe source context only.">Segment context only · exact occurrence unavailable</strong>}{node.source?.sourceLabel && <span>{node.source.sourceLabel}</span>}{node.source?.start !== undefined && <span>{node.source.start.toFixed(3)}–{node.source.end?.toFixed(3)} s</span>}{node.source?.pageNumber !== undefined && <span>page {node.source.pageNumber}</span>}{node.source?.textStart !== undefined && <span>chars {node.source.textStart}–{node.source.textEnd}</span>}{node.source?.aiGenerated && <strong>AI-generated · unverified</strong>}{node.status && <span>{node.status}</span>}{node.tags.length > 0 && <span>#{node.tags.slice(0, 3).join(' #')}</span>}{node.sourceLinks.length > 0 && <span>{node.sourceLinks.length} source link{node.sourceLinks.length === 1 ? '' : 's'}</span>}{node.contextLens?.enabled && <span>Context Lens −{node.contextLens.beforeSeconds}s/+{node.contextLens.afterSeconds}s</span>}<span className="matrix-timeline-drag" draggable title="Drag onto the active Matrix timeline" onDragStart={(event) => { event.stopPropagation(); event.dataTransfer.setData('application/x-claimspan-matrix-node', node.id); event.dataTransfer.effectAllowed = 'link'; }}><CalendarDays size={11}/></span></footer>{node.source && snapshots.get(node.source.projectId)?.available && <button className="matrix-open-source" onClick={(event) => { event.stopPropagation(); const path = snapshots.get(node.source!.projectId)!.project.path; onOpenProject(path, node.source?.segmentId); }}>Open in Source Project</button>}<span className="matrix-node-resize" onPointerDown={(event) => startResize(event, node)}/></>}
            </>}{MATRIX_PORT_SIDES.map((side) => <span key={side} className={`matrix-node-port port-${side}`} data-matrix-port-node={node.id} data-matrix-port-side={side} title={`Drag a connection from the ${side} side`} onPointerDown={(event) => startConnection(event, node, side)}/>) }
          </article>; })}
        </div>
        {selectedEdgeValue && <section className="matrix-edge-editor" onPointerDown={(event) => event.stopPropagation()}>
          <strong>Selected line</strong>
          <label>Color<input aria-label="Selected line color" type="color" value={selectedEdgeValue.color ?? selectedEdgeDefinition?.color ?? '#58718c'} onChange={(event) => mutate((value) => ({ ...value, edges: value.edges.map((edge) => edge.id === selectedEdgeValue.id ? { ...edge, color: event.target.value, updatedAt: stamp() } : edge) }))}/></label>
          <label>Type<select aria-label="Selected line relationship type" value={selectedEdgeValue.type} onChange={(event) => mutate((value) => ({ ...value, edges: value.edges.map((edge) => edge.id === selectedEdgeValue.id ? { ...edge, type: event.target.value, updatedAt: stamp() } : edge) }))}>{draft.relationDefinitions.map((definition) => <option key={definition.id} value={definition.id}>{definition.label}</option>)}</select></label>
          <label>Style<select aria-label="Selected line style" value={selectedEdgeValue.lineStyle ?? selectedEdgeDefinition?.lineStyle ?? 'solid'} onChange={(event) => mutate((value) => ({ ...value, edges: value.edges.map((edge) => edge.id === selectedEdgeValue.id ? { ...edge, lineStyle: event.target.value as MatrixEdge['lineStyle'], updatedAt: stamp() } : edge) }))}><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select></label>
          <button type="button" className="button ghost compact" onClick={() => mutate((value) => ({ ...value, edges: value.edges.map((edge) => edge.id === selectedEdgeValue.id ? { ...edge, color: undefined, lineStyle: undefined, updatedAt: stamp() } : edge) }))}>Use type defaults</button>
        </section>}
        <div className="matrix-zoom-indicator">{Math.round(draft.viewport.zoom * 100)}%</div>
      </main>
    </div>
    {draft.timelineVisible && <section className="matrix-timeline" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { const nodeId = event.dataTransfer.getData('application/x-claimspan-matrix-node'); if (!nodeId) return; const node = draft.nodes.find((item) => item.id === nodeId); if (!node) return; setPendingTimelineNode(nodeId); setPendingTimelineTitle(node.title); }}>
      <header><select value={activeTimeline?.id ?? ''} onChange={(event) => mutate((value) => ({ ...value, activeTimelineId: event.target.value }))}><option value="">Choose timeline…</option>{draft.timelines.map((item) => <option value={item.id} key={item.id}>{item.title} · {item.startYear}–{item.endYear}</option>)}</select><button className="button secondary compact" onClick={() => setTimelineForm(true)}><Plus size={13}/> Timeline</button>{activeTimeline && <><input aria-label="Matrix timeline title" value={activeTimeline.title} onChange={(event) => mutate((value) => ({ ...value, timelines: value.timelines.map((item) => item.id === activeTimeline.id ? { ...item, title: event.target.value, updatedAt: stamp() } : item) }))}/><input aria-label="Matrix timeline description" placeholder="Timeline description" value={activeTimeline.description} onChange={(event) => mutate((value) => ({ ...value, timelines: value.timelines.map((item) => item.id === activeTimeline.id ? { ...item, description: event.target.value, updatedAt: stamp() } : item) }))}/><label>Start<input type="number" value={activeTimeline.startYear} onChange={(event) => mutate((value) => ({ ...value, timelines: value.timelines.map((item) => item.id === activeTimeline.id ? { ...item, startYear: Number(event.target.value) } : item) }))}/></label><label>End<input type="number" value={activeTimeline.endYear} onChange={(event) => mutate((value) => ({ ...value, timelines: value.timelines.map((item) => item.id === activeTimeline.id ? { ...item, endYear: Number(event.target.value) } : item) }))}/></label><label>Zoom<input aria-label="Matrix timeline zoom" type="range" min="1" max="10" step="0.25" value={activeTimeline.zoom} onChange={(event) => mutate((value) => ({ ...value, timelines: value.timelines.map((item) => item.id === activeTimeline.id ? { ...item, zoom: Number(event.target.value), updatedAt: stamp() } : item) }))}/></label><button className="button ghost compact" onClick={() => { setPendingTimelineTitle('New event'); setPendingTimelineDate(''); setPendingTimelineNode(undefined); }}>+ Event</button></>}</header>
      {activeTimeline ? <div className="matrix-timeline-scroll" ref={(element) => { if (element && Math.abs(element.scrollLeft - activeTimeline.scrollLeft) > 1) element.scrollLeft = activeTimeline.scrollLeft; }} onScroll={(event) => { const scrollLeft = event.currentTarget.scrollLeft; mutate((value) => ({ ...value, timelines: value.timelines.map((item) => item.id === activeTimeline.id ? { ...item, scrollLeft } : item) }), false); }}><div className="matrix-timeline-track" style={{ width: `${Math.max(100, activeTimeline.zoom * 100)}%` }}><div className="timeline-range"><span>{activeTimeline.startYear}</span><span>{activeTimeline.endYear}</span></div>{activeTimeline.events.map((event) => { const position = timelineYearPosition(event, activeTimeline.startYear, activeTimeline.endYear); return <button key={event.id} className={`matrix-timeline-event ${position.outside ? 'outside' : ''}`} style={{ left: `${position.start * 100}%` }} title={position.outside ? 'Outside configured timeline range' : event.date} onClick={() => { if (event.nodeIds[0]) focusNode(event.nodeIds[0]); }}><strong>{event.title}</strong><small>{event.date}</small></button>; })}</div></div> : <div className="matrix-timeline-empty">Create a timeline with an explicit year range, then drag Matrix nodes here.</div>}
    </section>}
    {timelineForm && <div className="modal-backdrop"><section className="modal compact"><div className="modal-title"><h2>New Matrix timeline</h2><button className="icon-button" onClick={() => setTimelineForm(false)}>×</button></div><label>Name<input autoFocus value={timelineTitle} onChange={(event) => setTimelineTitle(event.target.value)}/></label><div className="event-form-grid"><label>Start year<input type="number" value={timelineStart} onChange={(event) => setTimelineStart(event.target.value)}/></label><label>End year<input type="number" value={timelineEnd} onChange={(event) => setTimelineEnd(event.target.value)}/></label></div><div className="modal-actions"><button className="button ghost" onClick={() => setTimelineForm(false)}>Cancel</button><button className="button primary" onClick={createTimeline}>Create timeline</button></div></section></div>}
    {(pendingTimelineNode !== undefined || pendingTimelineTitle) && activeTimeline && <div className="modal-backdrop"><section className="modal compact"><div className="modal-title"><h2>Add to {activeTimeline.title}</h2><button className="icon-button" onClick={() => { setPendingTimelineNode(undefined); setPendingTimelineTitle(''); }}>×</button></div><label>Event title<input value={pendingTimelineTitle} onChange={(event) => setPendingTimelineTitle(event.target.value)}/></label><label>Date or uncertain period<input autoFocus value={pendingTimelineDate} placeholder="2025-03-14, 2025, or spring 2025" onChange={(event) => setPendingTimelineDate(event.target.value)}/></label><div className="modal-actions"><button className="button ghost" onClick={() => { setPendingTimelineNode(undefined); setPendingTimelineTitle(''); }}>Cancel</button><button className="button primary" disabled={!pendingTimelineTitle.trim() || !pendingTimelineDate.trim()} onClick={addTimelineEvent}>Add event</button></div></section></div>}
    {compactToolbar && status && <div className="matrix-operation-status" role="status"><span>{status}</span><button type="button" className="icon-button" aria-label="Dismiss Matrix notification" onClick={() => setStatus('')}><X size={13}/></button></div>}
    {exportOpen && <MatrixExportDialog workspacePath={workspacePath} matrixId={draft.id} onClose={() => setExportOpen(false)} onExported={(target) => setStatus(`Exported ${target}`)}/>} 
    {canvasExportOpen && <MatrixCanvasExportDialog workspacePath={workspacePath} matrix={draft} onClose={() => setCanvasExportOpen(false)} onExported={(target) => setStatus(`Canvas image exported to ${target}`)}/>} 
    {pendingAttachments && <div className="modal-backdrop"><section className="modal compact matrix-attachment-import-dialog"><div className="modal-title"><div><div className="eyebrow">Matrix file evidence</div><h2>Add {pendingAttachments.paths.length} file{pendingAttachments.paths.length === 1 ? '' : 's'}</h2></div><button className="icon-button" onClick={() => setPendingAttachments(undefined)}><X size={16}/></button></div><div className="matrix-attachment-import-list">{pendingAttachments.paths.slice(0, 8).map((file) => <span key={file}>{file.split(/[\\/]/).at(-1)}</span>)}{pendingAttachments.paths.length > 8 && <span>…and {pendingAttachments.paths.length - 8} more</span>}</div><button type="button" className={`choice-card choice-card-button ${attachmentStorage === 'managed' ? 'selected' : ''}`} aria-pressed={attachmentStorage === 'managed'} onClick={() => setAttachmentStorage('managed')}><span className="choice-card-dot" aria-hidden="true">{attachmentStorage === 'managed' ? '●' : '○'}</span><span><strong>Copy into Matrix storage</strong><small>Portable managed copy. The original remains unchanged.</small></span></button><button type="button" className={`choice-card choice-card-button ${attachmentStorage === 'external' ? 'selected' : ''}`} aria-pressed={attachmentStorage === 'external'} onClick={() => setAttachmentStorage('external')}><span className="choice-card-dot" aria-hidden="true">{attachmentStorage === 'external' ? '●' : '○'}</span><span><strong>Reference files in their current location</strong><small>No duplicate. Moving or deleting an original will mark it missing until relocated.</small></span></button><p>{attachmentStorage === 'managed' ? 'Large folders and media may take time and use substantial Matrix storage.' : 'External references are lightweight but must be explicitly included in a portable export.'}</p><div className="modal-actions"><button className="button ghost" onClick={() => setPendingAttachments(undefined)}>Cancel</button><button className="button primary" onClick={() => void importPendingAttachments()}>Add files</button></div></section></div>}
    {previewAttachment && openedAttachment && <MatrixAttachmentPreviewDialog workspacePath={workspacePath} matrixId={draft.id} attachment={openedAttachment} onRelocate={() => withMatrixMutation(async () => { const saved = await window.claimspanApi.relocateMatrixAttachment(workspacePath, draftRef.current.id, openedAttachment.id); if (saved) adoptSavedBundle(saved, 'Attachment relocated.'); return Boolean(saved); })} onClose={() => setPreviewAttachment(undefined)} onRelocated={() => setPreviewAttachment(undefined)} onExcerpt={(text, location) => addAttachmentExcerpt(previewAttachment.nodeId, openedAttachment.id, text, location)}/>} 
    {quoteContext && <div className="context-menu" style={{ left: quoteContext.x, top: quoteContext.y }} onPointerDown={(event) => event.stopPropagation()}><button onClick={addQuoteFromContext}>Add selection to Canvas</button><button onClick={() => setQuoteContext(undefined)}>Cancel</button></div>}
  </div>;
}

function MatrixExportDialog({ workspacePath, matrixId, onClose, onExported }: { workspacePath: string; matrixId: string; onClose: () => void; onExported: (target: string) => void }) {
  const [mode, setMode] = useState<MatrixExportMode>('research'); const [includeExternalAttachments, setIncludeExternalAttachments] = useState(false); const [estimate, setEstimate] = useState<MatrixExportPreview>(); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  useEffect(() => { let active = true; setEstimate(undefined); void window.claimspanApi.estimateMatrixExport(workspacePath, matrixId, mode).then((value) => { if (active) setEstimate(value); }).catch((reason) => { if (active) setError(String(reason)); }); return () => { active = false; }; }, [workspacePath, matrixId, mode]);
  async function run() { setBusy(true); setError(''); try { const target = await window.claimspanApi.exportMatrixBundle(workspacePath, matrixId, { mode, includeExternalAttachments }); if (target) { onExported(target); await window.claimspanApi.reveal(target); onClose(); } } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(false); } }
  const size = estimate ? matrixBytes(estimate.estimatedBytes) : 'Calculating…';
  const portableBlocked = mode === 'portable' && Boolean(estimate?.missingProjectIds.length || estimate?.missingAttachmentIds.length || estimate?.externalAttachmentCount && !includeExternalAttachments);
  return <div className="modal-backdrop"><section className="modal compact archive-dialog"><div className="modal-title"><div><div className="eyebrow">Dependency-aware bundle</div><h2>Export Evidence Matrix</h2></div><button className="icon-button" disabled={busy} onClick={onClose}>×</button></div><label className={`choice-card ${mode === 'research' ? 'selected' : ''}`}><input type="radio" checked={mode === 'research'} onChange={() => { setMode('research'); setIncludeExternalAttachments(false); }}/><span><strong>Research-only bundle</strong><small>Includes the Matrix, managed attachments, and research archives. External file references are disclosed but their files are not copied.</small></span></label><label className={`choice-card ${mode === 'portable' ? 'selected' : ''}`}><input type="radio" checked={mode === 'portable'} onChange={() => setMode('portable')}/><span><strong>Portable bundle</strong><small>Includes project media, managed attachments, and—only with explicit approval below—external attachment files. This can be very large.</small></span></label>{mode === 'portable' && Boolean(estimate?.externalAttachmentCount) && <label className="check-row matrix-external-confirm"><input type="checkbox" checked={includeExternalAttachments} onChange={(event) => setIncludeExternalAttachments(event.target.checked)}/><span><strong>Include {estimate?.externalAttachmentCount} external files</strong><small>{matrixBytes(estimate?.externalAttachmentBytes ?? 0)} will be copied into the portable archive. Original files remain unchanged.</small></span></label>}<div className="archive-estimate"><strong>{size}</strong><span>{estimate ? `${estimate.projectCount} projects · ${estimate.attachmentCount} files · ${estimate.nodeCount} nodes` : ''}</span></div>{estimate?.missingProjectIds.length ? <div className="warning-box"><strong>{estimate.missingProjectIds.length} unavailable project dependencies</strong><span>{mode === 'portable' ? 'Portable export is blocked until every project is restored.' : 'The bundle will retain snapshots and mark these dependencies as unavailable.'}</span></div> : null}{estimate?.missingAttachmentIds.length ? <div className="warning-box"><strong>{estimate.missingAttachmentIds.length} unavailable attachment dependencies</strong><span>{mode === 'portable' ? 'Portable export is blocked until every file is located.' : 'The lightweight bundle will preserve metadata and clearly mark the files as missing.'}</span></div> : null}{error && <div className="error-box">{error}</div>}<div className="modal-actions"><button className="button ghost" disabled={busy} onClick={onClose}>Cancel</button><button className="button primary" disabled={busy || !estimate || portableBlocked} onClick={() => void run()}>{busy ? 'Exporting dependencies…' : 'Choose destination and export'}</button></div></section></div>;
}

function matrixBytes(bytes: number): string { if (bytes < 1024) return `${bytes} B`; const units = ['KB', 'MB', 'GB', 'TB']; let value = bytes / 1024; let index = 0; while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; } return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[index]}`; }

function MatrixCanvasExportDialog({ workspacePath, matrix, onClose, onExported }: { workspacePath: string; matrix: EvidenceMatrix; onClose: () => void; onExported: (target: string) => void }) {
  const [format, setFormat] = useState<'svg' | 'png'>('svg'); const [scale, setScale] = useState(4); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  const snapshot = useMemo(() => renderEvidenceMatrixSvg(matrix, theme), [matrix, theme]);
  const pixelWidth = snapshot.width * scale; const pixelHeight = snapshot.height * scale; const pngAllowed = pixelWidth <= 32767 && pixelHeight <= 32767 && pixelWidth * pixelHeight <= 100_000_000;
  async function run() {
    setBusy(true); setError('');
    try {
      let payload: string | Uint8Array = snapshot.svg;
      if (format === 'png') {
        if (!pngAllowed) throw new Error('This PNG would exceed Chromium’s safe 100-megapixel Canvas limit. Reduce the scale or export SVG for unlimited print scaling.');
        payload = await renderSvgPng(snapshot.svg, pixelWidth, pixelHeight);
      }
      const target = await window.claimspanApi.exportMatrixCanvas(workspacePath, matrix.id, format, payload);
      if (target) { onExported(target); onClose(); }
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  return <div className="modal-backdrop"><section className="modal compact matrix-canvas-export-dialog"><div className="modal-title"><div><div className="eyebrow">Entire Canvas · every node and connection</div><h2>Export Canvas image</h2></div><button className="icon-button" disabled={busy} onClick={onClose}><X size={16}/></button></div><label className={`choice-card ${format === 'svg' ? 'selected' : ''}`}><input type="radio" checked={format === 'svg'} onChange={() => setFormat('svg')}/><span><strong>SVG — recommended for wall printing</strong><small>Vector text, nodes, regions, and connections stay sharp at any physical size.</small></span></label><label className={`choice-card ${format === 'png' ? 'selected' : ''}`}><input type="radio" checked={format === 'png'} onChange={() => setFormat('png')}/><span><strong>High-resolution PNG</strong><small>Raster image for software that cannot import SVG.</small></span></label>{format === 'png' && <label>Resolution multiplier: {scale}×<input type="range" min="1" max="8" step="1" value={scale} onChange={(event) => setScale(Number(event.target.value))}/><small>{pixelWidth.toLocaleString()} × {pixelHeight.toLocaleString()} pixels · {Math.round(pixelWidth * pixelHeight / 1_000_000)} MP</small></label>}<div className="archive-estimate"><strong>{snapshot.width.toLocaleString()} × {snapshot.height.toLocaleString()} base units</strong><span>The export uses full Canvas bounds, not the visible viewport.</span></div>{format === 'png' && !pngAllowed && <div className="warning-box">The selected PNG is too large for safe rasterization. Reduce the multiplier or choose SVG.</div>}{error && <div className="error-box">{error}</div>}<div className="modal-actions"><button className="button ghost" disabled={busy} onClick={onClose}>Cancel</button><button className="button primary" disabled={busy || format === 'png' && !pngAllowed} onClick={() => void run()}>{busy ? 'Rendering complete Canvas…' : 'Choose destination and export'}</button></div></section></div>;
}

async function renderSvgPng(svg: string, width: number, height: number): Promise<Uint8Array> {
  // The generated SVG is self-contained. data: images are already allowed by
  // the app CSP, whereas blob: images are deliberately not permitted.
  const image = new Image(); image.decoding = 'async';
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Chromium could not rasterize the Canvas SVG.'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d'); if (!context) throw new Error('Chromium Canvas rendering is unavailable.');
  context.drawImage(image, 0, 0, width, height);
  const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error('PNG encoding failed.')), 'image/png'));
  return new Uint8Array(await png.arrayBuffer());
}

function MatrixRegionView({ region, zoom, selected, onSelect, onChange, onCommit }: { region: MatrixRegion; zoom: number; selected: boolean; onSelect: () => void; onChange: (patch: Partial<MatrixRegion>, record?: boolean) => void; onCommit: (before: MatrixRegion) => void }) {
  const pointerGesture = usePointerGesture();
  function drag(event: React.PointerEvent) { if (event.button !== 0) return; event.stopPropagation(); onSelect(); const start = { x: event.clientX, y: event.clientY, left: region.x, top: region.y }; const move = (next: PointerEvent) => onChange({ x: start.left + (next.clientX - start.x) / zoom, y: start.top + (next.clientY - start.y) / zoom }, false); const up = () => onCommit(region); pointerGesture(event, { move, finish: up, cancel: up }); }
  function resize(event: React.PointerEvent, handle: MatrixRegionResizeHandle) {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); onSelect();
    const start = { x: event.clientX, y: event.clientY, region };
    const move = (next: PointerEvent) => onChange(resizeMatrixRegion(start.region, handle, (next.clientX - start.x) / zoom, (next.clientY - start.y) / zoom), false);
    const finish = () => onCommit(start.region);
    pointerGesture(event, { move, finish, cancel: finish });
  }
  const handles: MatrixRegionResizeHandle[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
  return <section className={`matrix-region ${selected ? 'selected' : ''}`} style={{ left: region.x, top: region.y, width: region.width, height: region.height, backgroundColor: region.color, opacity: region.opacity }}><header onPointerDown={drag}>{region.title}</header>{handles.map((handle) => <span key={handle} className={`matrix-region-resize handle-${handle}`} onPointerDown={(event) => resize(event, handle)}/>)}</section>;
}
