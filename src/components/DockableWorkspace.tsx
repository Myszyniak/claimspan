import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Grip, LayoutPanelTop, Maximize2, Minimize2, Minus, Move, RotateCcw, Save, X } from 'lucide-react';
import {
  activateWorkspacePanel,
  activateWorkspaceTab,
  detachWorkspacePanel,
  dockWorkspacePanel,
  floatWorkspacePanel,
  matrixWorkspaceDefault,
  minimizeWorkspacePanel,
  normaliseBounds,
  normaliseWorkspaceLayout,
  previewWorkspaceDock,
  projectWorkspaceDefault,
  resizeWorkspaceSplit,
  updateWorkspacePanelBounds,
  workspaceDockEdgeAtPoint,
  workspacePanelIds,
  type WorkspaceBounds,
  type WorkspaceDockEdge,
  type WorkspaceDockNode,
  type WorkspaceLayout,
  type WorkspacePanelMinimums,
  type WorkspacePreset
} from '../lib/workspaceLayout';
import '../workspace.css';

export interface DockablePanelDefinition {
  id: string;
  title: string;
  content: ReactNode;
  minimumWidth?: number;
  minimumHeight?: number;
  unavailableMessage?: string;
}

interface Props {
  workspaceId: string;
  kind: 'project' | 'matrix';
  panels: DockablePanelDefinition[];
  defaultLayout?: WorkspaceLayout;
  layoutControlHost?: HTMLElement | null;
  className?: string;
}

interface PanelRestorePlacement { mode: 'docked' | 'floating' | 'detached'; bounds?: WorkspaceBounds; targetId?: string }
interface StoredWorkspaceState { layout: WorkspaceLayout; presets: WorkspacePreset[]; restore?: Record<string, PanelRestorePlacement> }
interface DockPreview { layout: WorkspaceLayout; targetId: string; edge: WorkspaceDockEdge; tabIndex?: number; signature: string }
interface ActivePanelDrag { panelId: string; title: string; mode: 'docked' | 'floating'; sourceSize: { width: number; height: number }; x: number; y: number }
interface PanelDragRuntime {
  panelId: string;
  title: string;
  mode: 'docked' | 'floating';
  origin: WorkspaceLayout;
  sourceSize: { width: number; height: number };
  start: { x: number; y: number };
  point: { x: number; y: number };
  originalFloatingBounds?: WorkspaceBounds;
  targetId?: string;
  targetBounds?: WorkspaceBounds;
  edge?: WorkspaceDockEdge;
  active: boolean;
  frame?: number;
  cleanup: () => void;
}

const storageKey = (workspaceId: string) => `claimspan:workspace-layout:${workspaceId}`;
const presetKey = (kind: Props['kind']) => `claimspan:workspace-presets:${kind}`;

function readJson<T>(key: string): T | undefined {
  try { const value = localStorage.getItem(key); return value ? JSON.parse(value) as T : undefined; } catch { return undefined; }
}

function writeJson(key: string, value: unknown): boolean {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

function panelDefaultBounds(index: number): WorkspaceBounds {
  const width = Math.max(420, Math.min(760, window.innerWidth * .52));
  const height = Math.max(300, Math.min(620, window.innerHeight * .62));
  return { x: 42 + index * 24, y: 42 + index * 22, width, height };
}

function builtInPresets(kind: Props['kind'], ids: readonly string[]): WorkspacePreset[] {
  const make = (id: string, name: string, layout: WorkspaceLayout): WorkspacePreset => ({ id, name, layout, builtIn: true });
  return [make(`${kind}-default`, 'Default', kind === 'project' ? projectWorkspaceDefault(ids) : matrixWorkspaceDefault(ids[0]))];
}

export function DockableWorkspace({ workspaceId, kind, panels, defaultLayout, layoutControlHost, className = '' }: Props) {
  const ids = useMemo(() => panels.map((panel) => panel.id), [panels]);
  const fallback = useMemo(() => defaultLayout ?? (kind === 'project' ? projectWorkspaceDefault(ids) : matrixWorkspaceDefault(ids[0])), [defaultLayout, ids, kind]);
  const [layout, setLayout] = useState<WorkspaceLayout>(() => normaliseWorkspaceLayout(readJson<StoredWorkspaceState>(storageKey(workspaceId))?.layout, ids, fallback));
  const [dragging, setDragging] = useState<ActivePanelDrag>();
  const [dockPreview, setDockPreview] = useState<DockPreview>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const [presetName, setPresetName] = useState('My workspace');
  const [notice, setNotice] = useState('');
  const [maximizedPanelId, setMaximizedPanelId] = useState<string>();
  const panelMap = useMemo(() => new Map(panels.map((panel) => [panel.id, panel])), [panels]);
  const panelMinimums = useMemo<WorkspacePanelMinimums>(() => Object.fromEntries(panels.map((panel) => [panel.id, { width: panel.minimumWidth ?? 220, height: panel.minimumHeight ?? 140 }])), [panels]);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const dragAvatarRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef(layout);
  const dockPreviewRef = useRef<DockPreview>();
  const dragRuntimeRef = useRef<PanelDragRuntime>();
  const panelHosts = useMemo(() => new Map(ids.map((panelId) => {
    const host = document.createElement('div');
    host.className = 'dock-panel-host';
    host.dataset.panelId = panelId;
    return [panelId, host] as const;
  })), [workspaceId, ids.join('\u0000')]);
  const builtIns = useMemo(() => builtInPresets(kind, ids), [ids, kind]);
  const [customPresets, setCustomPresets] = useState<WorkspacePreset[]>(() => readJson<WorkspacePreset[]>(presetKey(kind)) ?? readJson<StoredWorkspaceState>(storageKey(workspaceId))?.presets ?? []);
  const [restoreTargets, setRestoreTargets] = useState<Record<string, PanelRestorePlacement>>(() => readJson<StoredWorkspaceState>(storageKey(workspaceId))?.restore ?? {});

  useEffect(() => setLayout((current) => normaliseWorkspaceLayout(current, ids, fallback)), [ids.join('\u0000')]);
  useEffect(() => { layoutRef.current = layout; }, [layout]);
  useEffect(() => { writeJson(storageKey(workspaceId), { layout, presets: customPresets, restore: restoreTargets } satisfies StoredWorkspaceState); }, [customPresets, layout, restoreTargets, workspaceId]);
  useEffect(() => { writeJson(presetKey(kind), customPresets); }, [customPresets, kind]);

  const change = useCallback((update: (current: WorkspaceLayout) => WorkspaceLayout) => setLayout((current) => normaliseWorkspaceLayout(update(current), ids, fallback)), [fallback, ids]);
  const dock = useCallback((panelId: string, targetId?: string, edge: WorkspaceDockEdge = 'tab') => {
    setMaximizedPanelId((current) => current === panelId ? undefined : current);
    setRestoreTargets((current) => { const next = { ...current }; delete next[panelId]; return next; });
    change((current) => dockWorkspacePanel(current, panelId, targetId, edge));
  }, [change]);
  const float = useCallback((panelId: string) => { setMaximizedPanelId((current) => current === panelId ? undefined : current); setRestoreTargets((current) => { const next = { ...current }; delete next[panelId]; return next; }); change((current) => floatWorkspacePanel(current, panelId, panelDefaultBounds(current.floating.length))); }, [change]);
  const detach = useCallback((panelId: string) => { setMaximizedPanelId((current) => current === panelId ? undefined : current); setRestoreTargets((current) => { const next = { ...current }; delete next[panelId]; return next; }); change((current) => detachWorkspacePanel(current, panelId, {
    x: Math.round(window.screenX + 70), y: Math.round(window.screenY + 70), width: Math.max(480, Math.min(900, window.innerWidth * .62)), height: Math.max(360, Math.min(760, window.innerHeight * .72))
  })); }, [change]);
  const minimize = useCallback((panelId: string) => {
    setMaximizedPanelId((current) => current === panelId ? undefined : current);
    const floating = layout.floating.find((item) => item.id === panelId); const detached = layout.detached.find((item) => item.id === panelId);
    const placement: PanelRestorePlacement = floating ? { mode: 'floating', bounds: floating.bounds } : detached ? { mode: 'detached', bounds: detached.bounds } : { mode: 'docked', targetId: workspacePanelIds(layout.root).find((id) => id !== panelId) };
    setRestoreTargets((current) => ({ ...current, [panelId]: placement })); change((current) => minimizeWorkspacePanel(current, panelId));
  }, [change, layout]);
  const restore = useCallback((panelId: string) => {
    const placement = restoreTargets[panelId];
    setRestoreTargets((current) => { const next = { ...current }; delete next[panelId]; return next; });
    if (placement?.mode === 'floating') change((current) => floatWorkspacePanel(current, panelId, placement.bounds ?? panelDefaultBounds(current.floating.length)));
    else if (placement?.mode === 'detached') change((current) => detachWorkspacePanel(current, panelId, placement.bounds ?? panelDefaultBounds(current.detached.length)));
    else change((current) => dockWorkspacePanel(current, panelId, placement?.targetId, 'tab'));
  }, [change, restoreTargets]);

  const clearDockPreview = useCallback(() => {
    dockPreviewRef.current = undefined;
    setDockPreview(undefined);
  }, []);

  const updatePanelDrag = useCallback((runtime: PanelDragRuntime) => {
    const avatar = dragAvatarRef.current;
    if (avatar) avatar.style.transform = `translate3d(${Math.round(runtime.point.x + 12)}px,${Math.round(runtime.point.y + 12)}px,0)`;
    const surface = surfaceRef.current;
    if (!surface) { clearDockPreview(); return; }
    const surfaceBounds = surface.getBoundingClientRect();
    if (runtime.point.x < surfaceBounds.left || runtime.point.x > surfaceBounds.right || runtime.point.y < surfaceBounds.top || runtime.point.y > surfaceBounds.bottom) {
      runtime.targetId = undefined; runtime.targetBounds = undefined; runtime.edge = undefined; clearDockPreview(); return;
    }
    const elements = document.elementsFromPoint(runtime.point.x, runtime.point.y);
    const heldPlaceholder = elements.map((element) => element.closest<HTMLElement>('.dock-preview-slot')).find(Boolean);
    const leaf = elements.map((element) => element.closest<HTMLElement>('.dock-leaf[data-dock-target-id]')).find(Boolean);
    const targetId = leaf?.dataset.dockTargetId ?? (heldPlaceholder ? runtime.targetId : undefined);
    if (!targetId || targetId === runtime.panelId) { clearDockPreview(); return; }
    if (runtime.targetId && runtime.targetId !== targetId && leaf) {
      const candidate = leaf.getBoundingClientRect();
      const boundaryDepth = Math.min(runtime.point.x - candidate.left, candidate.right - runtime.point.x, runtime.point.y - candidate.top, candidate.bottom - runtime.point.y);
      if (boundaryDepth < 8) return;
    }
    if (runtime.targetId !== targetId || !runtime.targetBounds) {
      const bounds = leaf?.getBoundingClientRect();
      if (!bounds) { clearDockPreview(); return; }
      runtime.targetId = targetId;
      runtime.targetBounds = { x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height };
      runtime.edge = undefined;
    }
    const targetBounds = runtime.targetBounds;
    const tabStrip = leaf?.querySelector<HTMLElement>(':scope > .dock-tabs');
    let edge = workspaceDockEdgeAtPoint(runtime.point, targetBounds, runtime.edge, tabStrip?.getBoundingClientRect().height ?? 0);
    if (!edge) { clearDockPreview(); return; }
    runtime.edge = edge;
    let tabIndex: number | undefined;
    if (edge === 'tab' && leaf) {
      const tabs = [...leaf.querySelectorAll<HTMLElement>(':scope > .dock-tabs > [data-dock-tab-id]')].filter((tab) => tab.dataset.dockTabId !== runtime.panelId);
      tabIndex = tabs.length;
      for (let index = 0; index < tabs.length; index += 1) {
        const bounds = tabs[index].getBoundingClientRect();
        if (runtime.point.x < bounds.left + bounds.width / 2) { tabIndex = index; break; }
      }
    }
    const relativeX = Math.max(0, Math.min(1, (runtime.point.x - targetBounds.x) / Math.max(1, targetBounds.width)));
    const relativeY = Math.max(0, Math.min(1, (runtime.point.y - targetBounds.y) / Math.max(1, targetBounds.height)));
    const desiredIncomingRatio = edge === 'left' ? relativeX : edge === 'right' ? 1 - relativeX : edge === 'top' ? relativeY : edge === 'bottom' ? 1 - relativeY : undefined;
    const quantizedRatio = desiredIncomingRatio === undefined ? undefined : Math.round(desiredIncomingRatio * 100) / 100;
    let preview = previewWorkspaceDock(runtime.origin, runtime.panelId, targetId, edge, {
      targetSize: targetBounds,
      draggedSize: runtime.sourceSize,
      panelMinimums,
      desiredIncomingRatio: quantizedRatio,
      tabIndex
    });
    if (!preview && edge !== 'tab') {
      edge = 'tab'; runtime.edge = edge;
      preview = previewWorkspaceDock(runtime.origin, runtime.panelId, targetId, edge, { targetSize: targetBounds, draggedSize: runtime.sourceSize, panelMinimums, tabIndex });
    }
    if (!preview) { clearDockPreview(); return; }
    const signature = `${targetId}:${edge}:${tabIndex ?? ''}:${quantizedRatio ?? ''}`;
    if (dockPreviewRef.current?.signature === signature) return;
    const next = { layout: preview, targetId, edge, tabIndex, signature } satisfies DockPreview;
    dockPreviewRef.current = next;
    setDockPreview(next);
  }, [clearDockPreview, panelMinimums]);

  const beginPanelDrag = useCallback((panelId: string, mode: 'docked' | 'floating' | 'detached', event: ReactPointerEvent<HTMLElement>) => {
    if (mode === 'detached' || event.button !== 0 || event.isPrimary === false) return;
    const eventWindow = event.currentTarget.ownerDocument.defaultView;
    if (!eventWindow || eventWindow !== window) return;
    event.preventDefault();
    const panel = panelMap.get(panelId); const element = event.currentTarget.closest<HTMLElement>('.dock-panel');
    if (!panel || !element) return;
    dragRuntimeRef.current?.cleanup();
    const rect = element.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY };
    const runtime: PanelDragRuntime = {
      panelId, title: panel.title, mode, origin: structuredClone(layoutRef.current), sourceSize: { width: rect.width, height: rect.height }, start, point: start,
      originalFloatingBounds: layoutRef.current.floating.find((item) => item.id === panelId)?.bounds,
      active: false,
      cleanup: () => undefined
    };
    const schedule = () => {
      if (runtime.frame !== undefined) return;
      runtime.frame = window.requestAnimationFrame(() => { runtime.frame = undefined; if (runtime.active) updatePanelDrag(runtime); });
    };
    const activate = () => {
      if (runtime.active) return;
      runtime.active = true;
      setMaximizedPanelId((current) => current === panelId ? undefined : current);
      setDragging({ panelId, title: panel.title, mode, sourceSize: runtime.sourceSize, x: runtime.point.x, y: runtime.point.y });
      document.documentElement.classList.add('dock-pointer-dragging');
      schedule();
    };
    const cleanup = () => {
      if (runtime.frame !== undefined) window.cancelAnimationFrame(runtime.frame);
      eventWindow.removeEventListener('pointermove', move);
      eventWindow.removeEventListener('pointerup', finish);
      eventWindow.removeEventListener('pointercancel', cancel);
      eventWindow.removeEventListener('keydown', keydown, true);
      document.documentElement.classList.remove('dock-pointer-dragging');
      if (dragRuntimeRef.current === runtime) dragRuntimeRef.current = undefined;
    };
    const resetVisuals = () => { clearDockPreview(); setDragging(undefined); };
    const cancel = () => { cleanup(); resetVisuals(); };
    const finish = () => {
      cleanup();
      if (!runtime.active) return;
      const accepted = dockPreviewRef.current;
      if (accepted) {
        setRestoreTargets((current) => { const next = { ...current }; delete next[panelId]; return next; });
        setLayout(normaliseWorkspaceLayout(accepted.layout, ids, fallback));
      } else if (mode === 'floating' && runtime.originalFloatingBounds) {
        const dx = runtime.point.x - runtime.start.x; const dy = runtime.point.y - runtime.start.y;
        const surface = surfaceRef.current; const bounds = runtime.originalFloatingBounds;
        const x = surface ? Math.max(-bounds.width + 72, Math.min(surface.clientWidth - 72, bounds.x + dx)) : bounds.x + dx;
        const y = surface ? Math.max(0, Math.min(surface.clientHeight - 27, bounds.y + dy)) : bounds.y + dy;
        change((current) => updateWorkspacePanelBounds(current, panelId, { ...bounds, x, y }, 'floating'));
      }
      resetVisuals();
    };
    const move = (next: PointerEvent) => {
      runtime.point = { x: next.clientX, y: next.clientY };
      if (!runtime.active && Math.hypot(runtime.point.x - start.x, runtime.point.y - start.y) >= 5) activate();
      if (runtime.active) schedule();
    };
    const keydown = (next: KeyboardEvent) => { if (next.key === 'Escape') { next.preventDefault(); cancel(); } };
    runtime.cleanup = cleanup; dragRuntimeRef.current = runtime;
    eventWindow.addEventListener('pointermove', move);
    eventWindow.addEventListener('pointerup', finish, { once: true });
    eventWindow.addEventListener('pointercancel', cancel, { once: true });
    eventWindow.addEventListener('keydown', keydown, true);
  }, [change, clearDockPreview, fallback, ids, panelMap, updatePanelDrag]);

  useEffect(() => () => dragRuntimeRef.current?.cleanup(), []);
  useLayoutEffect(() => {
    if (!dragging || !dragAvatarRef.current) return;
    dragAvatarRef.current.style.transform = `translate3d(${Math.round(dragging.x + 12)}px,${Math.round(dragging.y + 12)}px,0)`;
  }, [dragging]);

  useEffect(() => {
    const showPanel = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId?: string; panelId?: string }>).detail;
      if (detail?.workspaceId !== workspaceId || !detail.panelId || !panelMap.has(detail.panelId)) return;
      const panelId = detail.panelId;
      setLayout((current) => {
        if (current.minimized.includes(panelId) || current.detached.some((item) => item.id === panelId)) {
          return normaliseWorkspaceLayout(dockWorkspacePanel(current, panelId, workspacePanelIds(current.root)[0], 'tab'), ids, fallback);
        }
        return normaliseWorkspaceLayout(activateWorkspacePanel(current, panelId), ids, fallback);
      });
    };
    window.addEventListener('claimspan:workspace-show-panel', showPanel);
    return () => window.removeEventListener('claimspan:workspace-show-panel', showPanel);
  }, [fallback, ids, panelMap, workspaceId]);

  function applyPreset(preset: WorkspacePreset) {
    setRestoreTargets({});
    setLayout(normaliseWorkspaceLayout(structuredClone(preset.layout), ids, fallback));
    setMenuOpen(false); setNotice(`${preset.name} layout applied`); window.setTimeout(() => setNotice(''), 2500);
  }
  function openPresetDialog() {
    setPresetName('My workspace'); setMenuOpen(false); setPresetDialogOpen(true);
  }
  function savePreset() {
    const name = presetName.replace(/\s+/g, ' ').trim();
    if (!name) return;
    const key = name.toLocaleLowerCase();
    const existing = customPresets.find((preset) => preset.name.toLocaleLowerCase() === key);
    const preset: WorkspacePreset = { id: existing?.id ?? `preset-${crypto.randomUUID()}`, name, layout: structuredClone(layoutRef.current) };
    const next = existing ? customPresets.map((item) => item.id === existing.id ? preset : item) : [...customPresets, preset];
    if (!writeJson(presetKey(kind), next)) { setPresetDialogOpen(false); setNotice('Could not save the layout preset'); window.setTimeout(() => setNotice(''), 3500); return; }
    setCustomPresets(next); setPresetDialogOpen(false); setNotice(`${existing ? 'Updated' : 'Saved'} preset “${name}”`); window.setTimeout(() => setNotice(''), 2500);
  }
  function reset() { setRestoreTargets({}); setMaximizedPanelId(undefined); setLayout(structuredClone(fallback)); setMenuOpen(false); }

  const draggingId = dragging?.panelId;
  const visibleLayout = dockPreview?.layout ?? layout;
  const renderPanel = (panelId: string) => {
    if (panelId === draggingId) return <DockPreviewSlot title={panelMap.get(panelId)?.title ?? panelId} edge={dockPreview?.edge}/>;
    const host = panelHosts.get(panelId); return host ? <PanelSlot panelId={panelId} host={host}/> : null;
  };
  const layoutControl = <div className="dock-workspace-menu-wrap">
    <button className="button ghost compact" aria-label="Workspace layouts" aria-expanded={menuOpen} onClick={() => setMenuOpen((value) => !value)}><LayoutPanelTop size={13}/> Layout</button>
    {menuOpen && <div className="dock-workspace-menu" role="menu">
      <strong>Layouts</strong>
      {builtIns.map((preset) => <button key={preset.id} onClick={() => applyPreset(preset)}>{preset.name}</button>)}
      {customPresets.length > 0 && <><hr/><strong>Saved layouts</strong>{customPresets.map((preset) => <div key={preset.id}><button onClick={() => applyPreset(preset)}>{preset.name}</button><button aria-label={`Delete ${preset.name}`} onClick={() => setCustomPresets((current) => current.filter((item) => item.id !== preset.id))}><X size={12}/></button></div>)}</>}
      <hr/><button onClick={openPresetDialog}><Save size={12}/> Save current layout…</button><button onClick={reset}><RotateCcw size={12}/> Reset workspace</button>
    </div>}
  </div>;

  return <section className={`dock-workspace ${layoutControlHost ? 'external-layout-control' : ''} ${dragging ? 'dock-live-reflow' : ''} ${className}`} data-workspace-kind={kind}>
    {panels.map((panel) => {
      const host = panelHosts.get(panel.id); if (!host) return null;
      const mode = layout.detached.some((item) => item.id === panel.id) ? 'detached' : layout.floating.some((item) => item.id === panel.id) ? 'floating' : 'docked';
      return createPortal(<PanelFrame panel={panel} mode={mode} dragging={draggingId === panel.id} maximized={maximizedPanelId === panel.id} onMaximize={() => setMaximizedPanelId((current) => current === panel.id ? undefined : panel.id)} onDragStart={(event) => beginPanelDrag(panel.id, mode, event)} onDock={(edge) => dock(panel.id, undefined, edge)} onFloat={() => float(panel.id)} onDetach={() => detach(panel.id)} onMinimize={() => minimize(panel.id)} onClose={() => minimize(panel.id)}>{panel.content}</PanelFrame>, host, panel.id);
    })}
    {layoutControlHost ? createPortal(layoutControl, layoutControlHost) : <div className="dock-workspace-toolbar">{layoutControl}</div>}
    <div ref={surfaceRef} className="dock-workspace-surface">
      {visibleLayout.root ? <DockNodeView node={visibleLayout.root} dragging={draggingId} renderPanel={renderPanel} panelTitle={(panelId) => panelMap.get(panelId)?.title ?? panelId} onActivate={(tabId, panelId) => change((current) => activateWorkspaceTab(current, tabId, panelId))} onResize={(splitId, ratio) => change((current) => resizeWorkspaceSplit(current, splitId, ratio))}/> : <div className="dock-workspace-empty">Restore a panel from the bar below or reset the workspace.</div>}
      <div className="dock-floating-layer">
        {visibleLayout.floating.map((item) => <FloatingPanel key={item.id} item={item} host={draggingId === item.id ? undefined : panelHosts.get(item.id)} onBounds={(bounds) => change((current) => updateWorkspacePanelBounds(current, item.id, bounds, 'floating'))}/>) }
      </div>
      {visibleLayout.detached.map((item) => <DetachedPanel key={item.id} item={item} panelTitle={panelMap.get(item.id)?.title} host={panelHosts.get(item.id)} onDock={() => dock(item.id)} onMinimize={() => minimize(item.id)} onBounds={(bounds) => change((current) => updateWorkspacePanelBounds(current, item.id, bounds, 'detached'))}/>) }
    </div>
    <div className="dock-panel-parking" aria-hidden="true">{layout.minimized.map((panelId) => { const host = panelHosts.get(panelId); return host ? <PanelSlot key={panelId} panelId={panelId} host={host}/> : null; })}</div>
    {draggingId && <div className="dock-drag-parking" aria-hidden="true" style={{ width: dragging.sourceSize.width, height: dragging.sourceSize.height }}><PanelSlot panelId={draggingId} host={panelHosts.get(draggingId)!}/></div>}
    {dragging && <div ref={dragAvatarRef} className="dock-drag-avatar" aria-hidden="true"><Grip size={11}/><span>{dragging.title}</span></div>}
    {layout.minimized.length > 0 && <div className="dock-minimized-bar" aria-label="Minimized workspace panels">{layout.minimized.map((panelId) => <button key={panelId} onClick={() => restore(panelId)}><Maximize2 size={12}/>{panelMap.get(panelId)?.title ?? panelId}</button>)}</div>}
    {notice && <div className="dock-workspace-notice">{notice}</div>}
    {presetDialogOpen && createPortal(<div className="modal-backdrop workspace-preset-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) setPresetDialogOpen(false); }}><form className="modal compact workspace-preset-dialog" onSubmit={(event) => { event.preventDefault(); savePreset(); }}><div className="modal-title"><div><div className="eyebrow">Workspace layout</div><h2>Save current layout</h2></div><button type="button" className="icon-button" aria-label="Close layout dialog" onClick={() => setPresetDialogOpen(false)}><X size={16}/></button></div><label>Layout name<input autoFocus maxLength={80} value={presetName} onChange={(event) => setPresetName(event.target.value)} onFocus={(event) => event.currentTarget.select()}/></label><p>Panel positions, tab groups, floating windows, and minimized panels will be saved as a reusable preset.</p><div className="modal-actions"><button type="button" className="button ghost" onClick={() => setPresetDialogOpen(false)}>Cancel</button><button type="submit" className="button primary" disabled={!presetName.trim()}><Save size={14}/> Save layout</button></div></form></div>, document.body)}
  </section>;
}

function DockNodeView({ node, dragging, renderPanel, panelTitle, onActivate, onResize }: {
  node: WorkspaceDockNode; dragging?: string; renderPanel: (panelId: string, mode: 'docked', tabNodeId?: string) => ReactNode;
  panelTitle: (panelId: string) => string;
  onActivate: (tabId: string, panelId: string) => void; onResize: (splitId: string, ratio: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  if (node.type === 'split') {
    const startResize = (event: ReactPointerEvent) => {
      event.preventDefault(); const element = ref.current; if (!element) return;
      const bounds = element.getBoundingClientRect();
      const move = (next: PointerEvent) => onResize(node.id, node.direction === 'horizontal' ? (next.clientX - bounds.left) / bounds.width : (next.clientY - bounds.top) / bounds.height);
      const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', end, { once: true });
    };
    return <div ref={ref} className={`dock-split ${node.direction}`} style={{ '--dock-ratio': `${node.ratio * 100}%` } as CSSProperties}>
      <div className="dock-split-child first"><DockNodeView node={node.first} dragging={dragging} renderPanel={renderPanel} panelTitle={panelTitle} onActivate={onActivate} onResize={onResize}/></div>
      <button className="dock-split-resizer" aria-label={`Resize ${node.direction} workspace split`} onPointerDown={startResize}/>
      <div className="dock-split-child second"><DockNodeView node={node.second} dragging={dragging} renderPanel={renderPanel} panelTitle={panelTitle} onActivate={onActivate} onResize={onResize}/></div>
    </div>;
  }
  const target = node.type === 'tabs' ? node.panels.find((panelId) => panelId !== dragging) ?? node.panels[0] : node.id;
  const validTarget = target && target !== dragging ? target : undefined;
  return <div className="dock-leaf" data-dock-target-id={validTarget} data-dock-node-id={node.id}>
    {node.type === 'tabs' && <div className="dock-tabs" role="tablist">{node.panels.map((panelId) => <button role="tab" aria-selected={panelId === node.active} data-dock-tab-id={panelId} key={panelId} onClick={() => onActivate(node.id, panelId)}>{panelTitle(panelId)}</button>)}</div>}
    <div className="dock-leaf-content">{node.type === 'tabs' ? node.panels.map((panelId) => <div className="dock-tab-panel" key={panelId} hidden={panelId !== node.active}>{renderPanel(panelId, 'docked', node.id)}</div>) : renderPanel(node.id, 'docked')}</div>
  </div>;
}

function DockPreviewSlot({ title, edge }: { title: string; edge?: WorkspaceDockEdge }) {
  return <div className={`dock-preview-slot ${edge ?? ''}`}><span><Grip size={11}/>{title}</span></div>;
}

function PanelSlot({ panelId, host }: { panelId: string; host: HTMLDivElement }) {
  const slotRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    slot.append(host);
    return () => { if (slot.contains(host)) slot.removeChild(host); };
  }, [host]);
  return <div ref={slotRef} className="dock-panel-slot" data-panel-slot-id={panelId}/>;
}

function PanelFrame({ panel, mode, dragging, maximized = false, children, onMaximize, onDragStart, onDock, onFloat, onDetach, onMinimize, onClose }: {
  panel: DockablePanelDefinition; mode: 'docked' | 'floating' | 'detached'; dragging: boolean; maximized?: boolean; children: ReactNode; tabNodeId?: string;
  onMaximize?: () => void;
  onDragStart: (event: ReactPointerEvent<HTMLElement>) => void; onDock: (edge: WorkspaceDockEdge) => void; onFloat?: () => void; onDetach: () => void; onMinimize: () => void; onClose: () => void;
}) {
  return <article className={`dock-panel ${mode} ${dragging ? 'workspace-dragging' : ''} ${maximized ? 'workspace-maximized' : ''}`} style={{ '--panel-min-width': `${panel.minimumWidth ?? 220}px`, '--panel-min-height': `${panel.minimumHeight ?? 140}px` } as CSSProperties}>
    <header className="dock-panel-header" onPointerDown={onDragStart}>
      <span className="dock-panel-title"><Grip size={12}/>{panel.title}</span>
      <div className="dock-panel-actions" onPointerDown={(event) => event.stopPropagation()}>
        {mode !== 'docked' && <button title="Dock panel" aria-label={`Dock ${panel.title}`} onClick={() => onDock('tab')}><LayoutPanelTop size={12}/></button>}
        {mode === 'docked' && onFloat && <button title="Float inside workspace" aria-label={`Float ${panel.title}`} onClick={onFloat}><Move size={12}/></button>}
        {mode !== 'detached' && onMaximize && <button title={maximized ? 'Restore panel size' : 'Maximize panel'} aria-label={`${maximized ? 'Restore' : 'Maximize'} ${panel.title}`} onClick={onMaximize}>{maximized ? <Minimize2 size={12}/> : <Maximize2 size={12}/>}</button>}
        {mode !== 'detached' && <button title="Detach to native window" aria-label={`Detach ${panel.title}`} onClick={onDetach}><ExternalLink size={12}/></button>}
        <button title="Minimize panel" aria-label={`Minimize ${panel.title}`} onClick={onMinimize}><Minus size={12}/></button>
        {mode === 'floating' && <button title="Close panel" aria-label={`Close ${panel.title}`} onClick={onClose}><X size={12}/></button>}
      </div>
    </header>
    <div className="dock-panel-body">{panel.unavailableMessage ? <div className="dock-panel-unavailable">{panel.unavailableMessage}</div> : children}</div>
  </article>;
}

function FloatingPanel({ item, host, onBounds }: {
  item: { id: string; bounds: WorkspaceBounds }; host?: HTMLDivElement; onBounds: (bounds: WorkspaceBounds) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  if (!host) return null;
  return <div ref={ref} className="dock-floating-panel" style={{ left: item.bounds.x, top: item.bounds.y, width: item.bounds.width, height: item.bounds.height }} onPointerUp={() => { const box = ref.current?.getBoundingClientRect(); const parent = ref.current?.parentElement?.getBoundingClientRect(); if (box && parent) onBounds({ x: box.left - parent.left, y: box.top - parent.top, width: box.width, height: box.height }); }}>
    <PanelSlot panelId={item.id} host={host}/>
  </div>;
}

function DetachedPanel({ item, panelTitle, host, onDock, onMinimize, onBounds }: { item: { id: string; bounds: WorkspaceBounds }; panelTitle?: string; host?: HTMLDivElement; onDock: () => void; onMinimize: () => void; onBounds: (bounds: WorkspaceBounds) => void }) {
  const intentionalClose = useRef(false);
  useEffect(() => {
    if (!panelTitle || !host) return;
    const features = `popup=yes,left=${Math.round(item.bounds.x)},top=${Math.round(item.bounds.y)},width=${Math.round(item.bounds.width)},height=${Math.round(item.bounds.height)}`;
    const popup = window.open('about:blank', `claimspan-panel-${encodeURIComponent(item.id)}`, features);
    if (!popup) { onDock(); return; }
    popup.document.title = `${panelTitle} — claimspan`;
    popup.document.documentElement.dataset.theme = document.documentElement.dataset.theme;
    popup.document.documentElement.style.colorScheme = document.documentElement.style.colorScheme;
    for (const style of [...document.head.querySelectorAll('style,link[rel="stylesheet"]')]) popup.document.head.append(style.cloneNode(true));
    const root = popup.document.createElement('div'); root.className = 'detached-panel-root'; popup.document.body.append(root); root.append(host);
    const updateBounds = () => { if (!popup.closed) onBounds(normaliseBounds({ x: popup.screenX, y: popup.screenY, width: popup.outerWidth, height: popup.outerHeight })); };
    let visibilityTimer: number | undefined;
    const visibilityChanged = () => {
      window.clearTimeout(visibilityTimer);
      if (popup.document.hidden && !intentionalClose.current) visibilityTimer = window.setTimeout(() => { if (popup.document.hidden && !intentionalClose.current) { intentionalClose.current = true; updateBounds(); onMinimize(); } }, 250);
    };
    const beforeUnload = () => { updateBounds(); if (!intentionalClose.current) onDock(); };
    popup.addEventListener('beforeunload', beforeUnload);
    popup.document.addEventListener('visibilitychange', visibilityChanged);
    const timer = window.setInterval(() => { if (popup.closed) { window.clearInterval(timer); if (!intentionalClose.current) onDock(); } else updateBounds(); }, 1000);
    const themeObserver = new MutationObserver(() => { popup.document.documentElement.dataset.theme = document.documentElement.dataset.theme; popup.document.documentElement.style.colorScheme = document.documentElement.style.colorScheme; });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    return () => { intentionalClose.current = true; window.clearInterval(timer); window.clearTimeout(visibilityTimer); themeObserver.disconnect(); popup.document.removeEventListener('visibilitychange', visibilityChanged); popup.removeEventListener('beforeunload', beforeUnload); updateBounds(); if (root.contains(host)) root.removeChild(host); if (!popup.closed) popup.close(); };
  }, [host, item.id, panelTitle]);
  return null;
}
