export const WORKSPACE_LAYOUT_VERSION = 1;

export type WorkspacePanelId = string;
export type WorkspaceSplitDirection = 'horizontal' | 'vertical';
export type WorkspaceDockEdge = 'left' | 'right' | 'top' | 'bottom' | 'tab';

export interface WorkspaceBounds { x: number; y: number; width: number; height: number }
export interface WorkspacePoint { x: number; y: number }
export interface WorkspaceSize { width: number; height: number }
export type WorkspacePanelMinimums = Readonly<Record<WorkspacePanelId, WorkspaceSize>>;

export interface WorkspaceDockOptions {
  splitRatio?: number;
  tabIndex?: number;
}

export interface WorkspaceDockPreviewOptions {
  targetSize: WorkspaceSize;
  draggedSize: WorkspaceSize;
  panelMinimums: WorkspacePanelMinimums;
  desiredIncomingRatio?: number;
  dividerSize?: number;
  tabIndex?: number;
}

export type WorkspaceDockNode =
  | { type: 'panel'; id: WorkspacePanelId }
  | { type: 'tabs'; id: string; panels: WorkspacePanelId[]; active: WorkspacePanelId }
  | { type: 'split'; id: string; direction: WorkspaceSplitDirection; ratio: number; first: WorkspaceDockNode; second: WorkspaceDockNode };

export interface WorkspaceFloatingPanel { id: WorkspacePanelId; bounds: WorkspaceBounds }
export interface WorkspaceDetachedPanel { id: WorkspacePanelId; bounds: WorkspaceBounds }

export interface WorkspaceLayout {
  version: typeof WORKSPACE_LAYOUT_VERSION;
  root: WorkspaceDockNode | null;
  floating: WorkspaceFloatingPanel[];
  detached: WorkspaceDetachedPanel[];
  minimized: WorkspacePanelId[];
  updatedAt: string;
}

export interface WorkspacePreset {
  id: string;
  name: string;
  layout: WorkspaceLayout;
  builtIn?: boolean;
}

const id = (prefix: string) => `${prefix}-${globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)}`;
const clampRatio = (value: number) => Math.max(.12, Math.min(.88, Number.isFinite(value) ? value : .5));
const finite = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const DEFAULT_PANEL_MINIMUM: WorkspaceSize = { width: 220, height: 140 };

export function emptyWorkspaceLayout(): WorkspaceLayout {
  return { version: WORKSPACE_LAYOUT_VERSION, root: null, floating: [], detached: [], minimized: [], updatedAt: new Date().toISOString() };
}

export function panelNode(panelId: WorkspacePanelId): WorkspaceDockNode { return { type: 'panel', id: panelId }; }
export function tabsNode(panels: WorkspacePanelId[], active = panels[0]): WorkspaceDockNode {
  const unique = [...new Set(panels)];
  return unique.length === 1 ? panelNode(unique[0]) : { type: 'tabs', id: id('tabs'), panels: unique, active: unique.includes(active) ? active : unique[0] };
}
export function splitNode(direction: WorkspaceSplitDirection, ratio: number, first: WorkspaceDockNode, second: WorkspaceDockNode): WorkspaceDockNode {
  return { type: 'split', id: id('split'), direction, ratio: clampRatio(ratio), first, second };
}

export function workspacePanelIds(node: WorkspaceDockNode | null): WorkspacePanelId[] {
  if (!node) return [];
  if (node.type === 'panel') return [node.id];
  if (node.type === 'tabs') return [...node.panels];
  return [...workspacePanelIds(node.first), ...workspacePanelIds(node.second)];
}

export function allWorkspacePanelIds(layout: WorkspaceLayout): WorkspacePanelId[] {
  return [...new Set([...workspacePanelIds(layout.root), ...layout.floating.map((item) => item.id), ...layout.detached.map((item) => item.id), ...layout.minimized])];
}

function removeFromNode(node: WorkspaceDockNode | null, panelId: WorkspacePanelId): WorkspaceDockNode | null {
  if (!node) return null;
  if (node.type === 'panel') return node.id === panelId ? null : node;
  if (node.type === 'tabs') {
    const panels = node.panels.filter((value) => value !== panelId);
    if (!panels.length) return null;
    if (panels.length === 1) return panelNode(panels[0]);
    return { ...node, panels, active: panels.includes(node.active) ? node.active : panels[0] };
  }
  const first = removeFromNode(node.first, panelId);
  const second = removeFromNode(node.second, panelId);
  if (!first) return second;
  if (!second) return first;
  return { ...node, first, second };
}

function replaceNode(node: WorkspaceDockNode, nodeId: string, replacement: WorkspaceDockNode): WorkspaceDockNode {
  if (node.type === 'panel') return node.id === nodeId ? replacement : node;
  if (node.id === nodeId) return replacement;
  if (node.type === 'tabs') return node;
  return { ...node, first: replaceNode(node.first, nodeId, replacement), second: replaceNode(node.second, nodeId, replacement) };
}

function nodeContaining(node: WorkspaceDockNode | null, panelId: WorkspacePanelId): WorkspaceDockNode | null {
  if (!node) return null;
  if (node.type === 'panel') return node.id === panelId ? node : null;
  if (node.type === 'tabs') return node.panels.includes(panelId) ? node : null;
  return nodeContaining(node.first, panelId) ?? nodeContaining(node.second, panelId);
}

export function workspaceNodeMinimumSize(node: WorkspaceDockNode, minimums: WorkspacePanelMinimums, dividerSize = 5): WorkspaceSize {
  if (node.type === 'panel') return minimums[node.id] ?? DEFAULT_PANEL_MINIMUM;
  if (node.type === 'tabs') return node.panels.reduce<WorkspaceSize>((size, panelId) => {
    const minimum = minimums[panelId] ?? DEFAULT_PANEL_MINIMUM;
    return { width: Math.max(size.width, minimum.width), height: Math.max(size.height, minimum.height) };
  }, { width: 0, height: 0 });
  const first = workspaceNodeMinimumSize(node.first, minimums, dividerSize);
  const second = workspaceNodeMinimumSize(node.second, minimums, dividerSize);
  return node.direction === 'horizontal'
    ? { width: first.width + dividerSize + second.width, height: Math.max(first.height, second.height) }
    : { width: Math.max(first.width, second.width), height: first.height + dividerSize + second.height };
}

export function workspaceDockEdgeAtPoint(point: WorkspacePoint, bounds: WorkspaceBounds, previous?: WorkspaceDockEdge, tabStripHeight = 0): WorkspaceDockEdge | null {
  const right = bounds.x + bounds.width; const bottom = bounds.y + bounds.height;
  if (point.x < bounds.x || point.x > right || point.y < bounds.y || point.y > bottom || bounds.width <= 0 || bounds.height <= 0) return null;
  if (tabStripHeight > 0 && point.y <= bounds.y + tabStripHeight) return 'tab';
  const distances: Record<Exclude<WorkspaceDockEdge, 'tab'>, number> = {
    left: point.x - bounds.x,
    right: right - point.x,
    top: point.y - bounds.y,
    bottom: bottom - point.y
  };
  const raw = (Object.entries(distances) as Array<[Exclude<WorkspaceDockEdge, 'tab'>, number]>).sort((a, b) => a[1] - b[1])[0];
  const threshold = Math.min(120, Math.max(32, Math.min(bounds.width, bounds.height) * .24));
  const hysteresis = Math.min(14, threshold * .18);
  if (previous === 'tab' && raw[1] >= threshold - hysteresis) return 'tab';
  if (previous && previous !== 'tab') {
    const previousDistance = distances[previous];
    if (raw[1] > threshold && previousDistance <= threshold + hysteresis) return previous;
    if (raw[0] !== previous && raw[1] + hysteresis >= previousDistance) return previous;
  }
  return raw[1] <= threshold ? raw[0] : 'tab';
}

export function workspaceDockSplitRatio(edge: Exclude<WorkspaceDockEdge, 'tab'>, targetSize: WorkspaceSize, desiredIncomingRatio: number, incomingMinimum: WorkspaceSize, targetMinimum: WorkspaceSize, dividerSize = 5): number | null {
  const horizontal = edge === 'left' || edge === 'right';
  const incomingFirst = edge === 'left' || edge === 'top';
  const available = horizontal ? targetSize.width : targetSize.height;
  const incomingMin = horizontal ? incomingMinimum.width : incomingMinimum.height;
  const targetMin = horizontal ? targetMinimum.width : targetMinimum.height;
  if (!Number.isFinite(available) || available <= dividerSize || available - dividerSize < incomingMin + targetMin) return null;
  const firstMin = incomingFirst ? incomingMin : targetMin;
  const secondMin = incomingFirst ? targetMin : incomingMin;
  const lower = Math.max(.12, firstMin / available);
  const upper = Math.min(.88, (available - dividerSize - secondMin) / available);
  if (lower > upper) return null;
  const requestedIncoming = Math.max(0, Math.min(1, Number.isFinite(desiredIncomingRatio) ? desiredIncomingRatio : .34));
  const requestedFirst = incomingFirst ? requestedIncoming : 1 - requestedIncoming;
  return Math.max(lower, Math.min(upper, requestedFirst));
}

function touch(layout: WorkspaceLayout): WorkspaceLayout { return { ...layout, updatedAt: new Date().toISOString() }; }

export function removeWorkspacePanel(layout: WorkspaceLayout, panelId: WorkspacePanelId): WorkspaceLayout {
  return touch({ ...layout, root: removeFromNode(layout.root, panelId), floating: layout.floating.filter((item) => item.id !== panelId), detached: layout.detached.filter((item) => item.id !== panelId), minimized: layout.minimized.filter((id) => id !== panelId) });
}

export function dockWorkspacePanel(layout: WorkspaceLayout, panelId: WorkspacePanelId, targetId?: WorkspacePanelId, edge: WorkspaceDockEdge = 'tab', options: WorkspaceDockOptions = {}): WorkspaceLayout {
  const clean = removeWorkspacePanel(layout, panelId);
  if (!clean.root) return touch({ ...clean, root: panelNode(panelId) });
  const target = targetId ? nodeContaining(clean.root, targetId) : clean.root;
  if (!target) return touch({ ...clean, root: splitNode('horizontal', .72, clean.root, panelNode(panelId)) });
  let replacement: WorkspaceDockNode;
  if (edge === 'tab') {
    const panels = target.type === 'tabs' ? [...target.panels] : workspacePanelIds(target);
    const index = Number.isFinite(options.tabIndex) ? Math.max(0, Math.min(panels.length, Math.round(options.tabIndex!))) : panels.length;
    panels.splice(index, 0, panelId);
    replacement = target.type === 'tabs' ? { ...target, panels, active: panelId } : tabsNode(panels, panelId);
  } else {
    const vertical = edge === 'top' || edge === 'bottom';
    const incomingFirst = edge === 'left' || edge === 'top';
    const ratio = options.splitRatio ?? (incomingFirst ? .34 : .66);
    replacement = splitNode(vertical ? 'vertical' : 'horizontal', ratio, incomingFirst ? panelNode(panelId) : target, incomingFirst ? target : panelNode(panelId));
  }
  return touch({ ...clean, root: replaceNode(clean.root, target.type === 'panel' ? target.id : target.id, replacement) });
}

export function previewWorkspaceDock(layout: WorkspaceLayout, panelId: WorkspacePanelId, targetId: WorkspacePanelId, edge: WorkspaceDockEdge, options: WorkspaceDockPreviewOptions): WorkspaceLayout | null {
  const clean = removeWorkspacePanel(layout, panelId);
  const target = nodeContaining(clean.root, targetId);
  if (!target) return null;
  if (edge === 'tab') return dockWorkspacePanel(layout, panelId, targetId, edge, { tabIndex: options.tabIndex });
  const incomingMinimum = options.panelMinimums[panelId] ?? DEFAULT_PANEL_MINIMUM;
  const targetMinimum = workspaceNodeMinimumSize(target, options.panelMinimums, options.dividerSize);
  const preferredSpan = edge === 'left' || edge === 'right' ? options.draggedSize.width : options.draggedSize.height;
  const availableSpan = edge === 'left' || edge === 'right' ? options.targetSize.width : options.targetSize.height;
  const desiredIncomingRatio = options.desiredIncomingRatio ?? preferredSpan / Math.max(1, availableSpan);
  const splitRatio = workspaceDockSplitRatio(edge, options.targetSize, desiredIncomingRatio, incomingMinimum, targetMinimum, options.dividerSize);
  return splitRatio === null ? null : dockWorkspacePanel(layout, panelId, targetId, edge, { splitRatio });
}

export function floatWorkspacePanel(layout: WorkspaceLayout, panelId: WorkspacePanelId, bounds: WorkspaceBounds): WorkspaceLayout {
  const clean = removeWorkspacePanel(layout, panelId);
  return touch({ ...clean, floating: [...clean.floating, { id: panelId, bounds: normaliseBounds(bounds) }] });
}

export function detachWorkspacePanel(layout: WorkspaceLayout, panelId: WorkspacePanelId, bounds: WorkspaceBounds): WorkspaceLayout {
  const clean = removeWorkspacePanel(layout, panelId);
  return touch({ ...clean, detached: [...clean.detached, { id: panelId, bounds: normaliseBounds(bounds) }] });
}

export function minimizeWorkspacePanel(layout: WorkspaceLayout, panelId: WorkspacePanelId): WorkspaceLayout {
  const clean = removeWorkspacePanel(layout, panelId);
  return touch({ ...clean, minimized: [...clean.minimized, panelId] });
}

export function activateWorkspaceTab(layout: WorkspaceLayout, tabNodeId: string, panelId: WorkspacePanelId): WorkspaceLayout {
  function visit(node: WorkspaceDockNode): WorkspaceDockNode {
    if (node.type === 'tabs' && node.id === tabNodeId && node.panels.includes(panelId)) return { ...node, active: panelId };
    if (node.type !== 'split') return node;
    return { ...node, first: visit(node.first), second: visit(node.second) };
  }
  return touch({ ...layout, root: layout.root ? visit(layout.root) : null });
}

export function activateWorkspacePanel(layout: WorkspaceLayout, panelId: WorkspacePanelId): WorkspaceLayout {
  function visit(node: WorkspaceDockNode): WorkspaceDockNode {
    if (node.type === 'tabs' && node.panels.includes(panelId)) return { ...node, active: panelId };
    if (node.type !== 'split') return node;
    return { ...node, first: visit(node.first), second: visit(node.second) };
  }
  return touch({ ...layout, root: layout.root ? visit(layout.root) : null });
}

export function resizeWorkspaceSplit(layout: WorkspaceLayout, splitId: string, ratio: number): WorkspaceLayout {
  function visit(node: WorkspaceDockNode): WorkspaceDockNode {
    if (node.type !== 'split') return node;
    if (node.id === splitId) return { ...node, ratio: clampRatio(ratio) };
    return { ...node, first: visit(node.first), second: visit(node.second) };
  }
  return touch({ ...layout, root: layout.root ? visit(layout.root) : null });
}

export function updateWorkspacePanelBounds(layout: WorkspaceLayout, panelId: WorkspacePanelId, bounds: WorkspaceBounds, kind: 'floating' | 'detached'): WorkspaceLayout {
  const normalised = normaliseBounds(bounds);
  return touch(kind === 'floating'
    ? { ...layout, floating: layout.floating.map((item) => item.id === panelId ? { ...item, bounds: normalised } : item) }
    : { ...layout, detached: layout.detached.map((item) => item.id === panelId ? { ...item, bounds: normalised } : item) });
}

export function normaliseBounds(value: Partial<WorkspaceBounds> | undefined): WorkspaceBounds {
  return { x: finite(value?.x, 80), y: finite(value?.y, 80), width: Math.max(320, finite(value?.width, 680)), height: Math.max(220, finite(value?.height, 520)) };
}

function parseNode(value: unknown, allowed: Set<string>, seen: Set<string>): WorkspaceDockNode | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Record<string, unknown>;
  if (item.type === 'panel' && typeof item.id === 'string' && allowed.has(item.id) && !seen.has(item.id)) { seen.add(item.id); return panelNode(item.id); }
  if (item.type === 'tabs' && Array.isArray(item.panels)) {
    const panels = item.panels.filter((entry): entry is string => typeof entry === 'string' && allowed.has(entry) && !seen.has(entry));
    panels.forEach((entry) => seen.add(entry));
    if (!panels.length) return null;
    const active = typeof item.active === 'string' && panels.includes(item.active) ? item.active : panels[0];
    return panels.length === 1 ? panelNode(panels[0]) : { type: 'tabs', id: typeof item.id === 'string' ? item.id : id('tabs'), panels, active };
  }
  if (item.type === 'split') {
    const first = parseNode(item.first, allowed, seen); const second = parseNode(item.second, allowed, seen);
    if (!first) return second; if (!second) return first;
    return { type: 'split', id: typeof item.id === 'string' ? item.id : id('split'), direction: item.direction === 'vertical' ? 'vertical' : 'horizontal', ratio: clampRatio(finite(item.ratio, .5)), first, second };
  }
  return null;
}

export function normaliseWorkspaceLayout(value: unknown, allowedPanelIds: readonly string[], fallback: WorkspaceLayout): WorkspaceLayout {
  if (!value || typeof value !== 'object') return structuredClone(fallback);
  const item = value as Partial<WorkspaceLayout>;
  if (item.version !== WORKSPACE_LAYOUT_VERSION) return structuredClone(fallback);
  const allowed = new Set(allowedPanelIds); const seen = new Set<string>();
  let root = parseNode(item.root, allowed, seen);
  const parseSpecial = (entries: unknown, kind: 'floating' | 'detached') => Array.isArray(entries) ? entries.flatMap((entry): Array<WorkspaceFloatingPanel | WorkspaceDetachedPanel> => {
    if (!entry || typeof entry !== 'object') return [];
    const candidate = entry as { id?: unknown; bounds?: Partial<WorkspaceBounds> };
    if (typeof candidate.id !== 'string' || !allowed.has(candidate.id) || seen.has(candidate.id)) return [];
    seen.add(candidate.id); return [{ id: candidate.id, bounds: normaliseBounds(candidate.bounds) }];
  }) : [];
  const floating = parseSpecial(item.floating, 'floating') as WorkspaceFloatingPanel[];
  const detached = parseSpecial(item.detached, 'detached') as WorkspaceDetachedPanel[];
  const minimized = Array.isArray(item.minimized) ? item.minimized.filter((entry): entry is string => typeof entry === 'string' && allowed.has(entry) && !seen.has(entry) && (seen.add(entry), true)) : [];
  for (const panelId of allowedPanelIds) if (!seen.has(panelId)) root = root ? splitNode('horizontal', .76, root, panelNode(panelId)) : panelNode(panelId);
  return { version: WORKSPACE_LAYOUT_VERSION, root, floating, detached, minimized, updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString() };
}

export function projectWorkspaceDefault(panelIds: readonly string[]): WorkspaceLayout {
  const has = (value: string) => panelIds.includes(value);
  const group = (values: string[], active?: string): WorkspaceDockNode | null => values.length ? tabsNode(values, active) : null;
  const timeline = has('timeline') ? panelNode('timeline') : panelIds[0] ? panelNode(panelIds[0]) : null;
  const lower = group(['media-player', 'transcript'].filter(has), has('transcript') ? 'transcript' : undefined);
  const main = timeline && lower ? splitNode('vertical', .62, timeline, lower) : timeline ?? lower;
  const sideTop = group(['project-browser', 'inspector'].filter(has), has('project-browser') ? 'project-browser' : undefined);
  const sideBottom = group(['research-chat', 'evidence-matrix'].filter(has), has('research-chat') ? 'research-chat' : undefined);
  const side = sideTop && sideBottom ? splitNode('vertical', .45, sideTop, sideBottom) : sideTop ?? sideBottom;
  const root = main && side ? splitNode('horizontal', .74, main, side) : main ?? side;
  return { version: WORKSPACE_LAYOUT_VERSION, root, floating: [], detached: [], minimized: [], updatedAt: new Date().toISOString() };
}

export function matrixWorkspaceDefault(panelId = 'evidence-matrix'): WorkspaceLayout {
  return { version: WORKSPACE_LAYOUT_VERSION, root: panelNode(panelId), floating: [], detached: [], minimized: [], updatedAt: new Date().toISOString() };
}
