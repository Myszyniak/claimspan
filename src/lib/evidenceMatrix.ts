import type { EvidenceMatrix, EvidenceMatrixBundle, EvidenceMatrixScope, EvidenceMatrixSummary, MatrixAttachment, MatrixBrowserFolder, MatrixEdge, MatrixNode, MatrixNodeKind, MatrixPortSide, MatrixProjectReference, MatrixProjectSnapshot, MatrixRegion, MatrixSourceReference, MatrixTimelineEvent, ProjectRecord, ResearchEntityKind, Transcript } from '../shared/types';
import { DEFAULT_EVIDENCE_RELATIONS } from './researchWorkspace';
import type { TextSelectionAnchor } from './textSelection';

const now = () => new Date().toISOString();
const uid = (prefix: string) => `${prefix}-${globalThis.crypto.randomUUID()}`;

export interface MatrixPoint { x: number; y: number }

export interface MatrixCanvasSnapshot {
  svg: string;
  width: number;
  height: number;
}

export function matrixBrowserItemKey(projectId: string, kind: string, id: string): string {
  return `${projectId}|${kind}|${id}`;
}

export function moveMatrixBrowserFolder(matrix: EvidenceMatrix, folderId: string, parentId?: string): EvidenceMatrix {
  if (folderId === parentId || !matrix.browserFolders.some((folder) => folder.id === folderId)) return matrix;
  if (parentId && !matrix.browserFolders.some((folder) => folder.id === parentId)) return matrix;
  let cursor = parentId;
  const byId = new Map(matrix.browserFolders.map((folder) => [folder.id, folder]));
  while (cursor) {
    if (cursor === folderId) return matrix;
    cursor = byId.get(cursor)?.parentId;
  }
  const timestamp = now();
  return { ...matrix, browserFolders: matrix.browserFolders.map((folder) => folder.id === folderId ? { ...folder, parentId, updatedAt: timestamp } : folder), updatedAt: timestamp };
}

export function placeMatrixBrowserItem(matrix: EvidenceMatrix, itemKey: string, folderId: string | undefined, descendantKeys: string[] = []): EvidenceMatrix {
  if (folderId && !matrix.browserFolders.some((folder) => folder.id === folderId)) return matrix;
  const movedKeys = new Set([itemKey, ...descendantKeys]);
  const placements = matrix.browserPlacements.filter((placement) => !movedKeys.has(placement.itemKey));
  if (folderId) placements.push({ itemKey, folderId });
  const timestamp = now();
  return { ...matrix, browserPlacements: placements, updatedAt: timestamp };
}

export function removeMatrixBrowserFolder(matrix: EvidenceMatrix, folderId: string): EvidenceMatrix {
  const folder = matrix.browserFolders.find((item) => item.id === folderId);
  if (!folder) return matrix;
  const timestamp = now();
  return {
    ...matrix,
    browserFolders: matrix.browserFolders.filter((item) => item.id !== folderId).map((item) => item.parentId === folderId ? { ...item, parentId: folder.parentId, updatedAt: timestamp } : item),
    browserPlacements: matrix.browserPlacements.flatMap((placement) => placement.folderId !== folderId ? [placement] : folder.parentId ? [{ ...placement, folderId: folder.parentId }] : []),
    updatedAt: timestamp
  };
}

/** Returns a stable, human-readable Canvas item for recovering a lost viewport. */
export function matrixCameraTargetNode(nodes: MatrixNode[], lastSelectedNodeId?: string): MatrixNode | undefined {
  const contentNodes = nodes.filter((node) => node.kind !== 'junction');
  const remembered = lastSelectedNodeId ? contentNodes.find((node) => node.id === lastSelectedNodeId) : undefined;
  if (remembered) return remembered;
  const segmentNodes = contentNodes.filter((node) => node.kind === 'segment');
  return (segmentNodes.length ? segmentNodes : contentNodes).reduce<MatrixNode | undefined>((earliest, node) => {
    if (!earliest) return node;
    return node.createdAt < earliest.createdAt ? node : earliest;
  }, undefined);
}

/** Finds the Canvas node created from one exact project segment. */
export function matrixSegmentCanvasNode(nodes: MatrixNode[], projectId: string, segmentId: string): MatrixNode | undefined {
  return nodes.find((node) => node.kind === 'segment'
    && node.source?.projectId === projectId
    && node.source.kind === 'segment'
    && (node.source.segmentId === segmentId || node.source.entityId === segmentId));
}

export function matrixJunctionIdsNearPoint(nodes: MatrixNode[], point: MatrixPoint, radius: number): string[] {
  const thresholdSquared = Math.max(0, radius) ** 2;
  return nodes
    .filter((node) => {
      if (node.kind !== 'junction') return false;
      const dx = node.x + node.width / 2 - point.x;
      const dy = node.y + node.height / 2 - point.y;
      return dx * dx + dy * dy <= thresholdSquared;
    })
    .map((node) => node.id);
}

type MatrixPositionedNode = Pick<MatrixNode, 'x' | 'y' | 'width' | 'height'> & Partial<Pick<MatrixNode, 'kind' | 'collapsed'>>;
const matrixNodeRenderedHeight = (node: MatrixPositionedNode) => node.kind !== 'junction' && node.collapsed ? 44 : node.height;

export function matrixNodePortPosition(node: MatrixPositionedNode, side: MatrixPortSide): MatrixPoint {
  const height = matrixNodeRenderedHeight(node);
  if (side === 'top') return { x: node.x + node.width / 2, y: node.y };
  if (side === 'right') return { x: node.x + node.width, y: node.y + height / 2 };
  if (side === 'bottom') return { x: node.x + node.width / 2, y: node.y + height };
  return { x: node.x, y: node.y + height / 2 };
}

export function matrixDefaultPortSides(from: MatrixPositionedNode, to: MatrixPositionedNode): { fromSide: MatrixPortSide; toSide: MatrixPortSide } {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2); const dy = to.y + matrixNodeRenderedHeight(to) / 2 - (from.y + matrixNodeRenderedHeight(from) / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? { fromSide: 'right', toSide: 'left' } : { fromSide: 'left', toSide: 'right' };
  return dy >= 0 ? { fromSide: 'bottom', toSide: 'top' } : { fromSide: 'top', toSide: 'bottom' };
}

export function matrixEdgeRoute(edge: Pick<MatrixEdge, 'fromNodeId' | 'toNodeId' | 'fromSide' | 'toSide' | 'viaNodeIds'>, nodes: MatrixNode[]): MatrixPoint[] {
  const byId = new Map(nodes.map((node) => [node.id, node])); const from = byId.get(edge.fromNodeId); const to = byId.get(edge.toNodeId);
  if (!from || !to) return [];
  const automatic = matrixDefaultPortSides(from, to); const fromSide = edge.fromSide ?? automatic.fromSide; const toSide = edge.toSide ?? automatic.toSide;
  const start = matrixNodePortPosition(from, fromSide); const end = matrixNodePortPosition(to, toSide);
  const vector = (side: MatrixPortSide): MatrixPoint => side === 'top' ? { x: 0, y: -28 } : side === 'right' ? { x: 28, y: 0 } : side === 'bottom' ? { x: 0, y: 28 } : { x: -28, y: 0 };
  const startVector = vector(fromSide); const endVector = vector(toSide);
  const junctions = (edge.viaNodeIds ?? []).map((id) => byId.get(id)).filter((node): node is MatrixNode => Boolean(node)).map((node) => ({ x: node.x + node.width / 2, y: node.y + node.height / 2 }));
  return [start, { x: start.x + startVector.x, y: start.y + startVector.y }, ...junctions, { x: end.x + endVector.x, y: end.y + endVector.y }, end];
}

function pointSegmentDistance(point: MatrixPoint, start: MatrixPoint, end: MatrixPoint): number {
  const dx = end.x - start.x; const dy = end.y - start.y; const lengthSquared = dx * dx + dy * dy;
  if (!lengthSquared) return Math.hypot(point.x - start.x, point.y - start.y);
  const progress = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
  return Math.hypot(point.x - (start.x + progress * dx), point.y - (start.y + progress * dy));
}

export function addMatrixEdgeJunction(matrix: EvidenceMatrix, edgeId: string, position: MatrixPoint): { matrix: EvidenceMatrix; junctionId?: string } {
  const edge = matrix.edges.find((item) => item.id === edgeId); const from = matrix.nodes.find((item) => item.id === edge?.fromNodeId); const to = matrix.nodes.find((item) => item.id === edge?.toNodeId);
  if (!edge || !from || !to) return { matrix };
  const timestamp = now();
  const junction: MatrixNode = { id: uid('junction'), kind: 'junction', title: 'Connection point', text: '', x: position.x - 20, y: position.y - 20, width: 40, height: 40, color: edge.color ?? '#d6a062', collapsed: true, tags: [], sourceLinks: [], createdAt: timestamp, updatedAt: timestamp };
  const byId = new Map(matrix.nodes.map((node) => [node.id, node])); const automatic = matrixDefaultPortSides(from, to);
  const logicalPoints = [matrixNodePortPosition(from, edge.fromSide ?? automatic.fromSide), ...(edge.viaNodeIds ?? []).map((id) => byId.get(id)).filter((node): node is MatrixNode => Boolean(node)).map((node) => ({ x: node.x + node.width / 2, y: node.y + node.height / 2 })), matrixNodePortPosition(to, edge.toSide ?? automatic.toSide)];
  let insertion = 0; let closest = Number.POSITIVE_INFINITY;
  for (let index = 0; index < logicalPoints.length - 1; index++) { const distance = pointSegmentDistance(position, logicalPoints[index], logicalPoints[index + 1]); if (distance < closest) { closest = distance; insertion = index; } }
  const viaNodeIds = [...(edge.viaNodeIds ?? [])]; viaNodeIds.splice(insertion, 0, junction.id);
  return { matrix: { ...matrix, nodes: [...matrix.nodes, junction], edges: matrix.edges.map((item) => item.id === edge.id ? { ...item, viaNodeIds, updatedAt: timestamp } : item), updatedAt: timestamp }, junctionId: junction.id };
}

export function removeMatrixGraphItems(matrix: EvidenceMatrix, selection: { nodeIds?: Iterable<string>; edgeIds?: Iterable<string> }): EvidenceMatrix {
  const removedNodeIds = new Set(selection.nodeIds ?? []);
  const removedEdgeIds = new Set(selection.edgeIds ?? []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of matrix.edges) {
      if (!removedEdgeIds.has(edge.id) && !removedNodeIds.has(edge.fromNodeId) && !removedNodeIds.has(edge.toNodeId)) continue;
      if (!removedEdgeIds.has(edge.id)) { removedEdgeIds.add(edge.id); changed = true; }
      for (const junctionId of edge.viaNodeIds ?? []) if (!removedNodeIds.has(junctionId)) { removedNodeIds.add(junctionId); changed = true; }
    }
  }
  const edges = matrix.edges
    .filter((edge) => !removedEdgeIds.has(edge.id) && !removedNodeIds.has(edge.fromNodeId) && !removedNodeIds.has(edge.toNodeId))
    .map((edge) => ({ ...edge, viaNodeIds: edge.viaNodeIds?.filter((id) => !removedNodeIds.has(id)) }));
  return {
    ...matrix,
    nodes: matrix.nodes.filter((node) => !removedNodeIds.has(node.id)),
    edges,
    timelines: matrix.timelines.map((timeline) => ({ ...timeline, events: timeline.events.map((event) => ({ ...event, nodeIds: event.nodeIds.filter((id) => !removedNodeIds.has(id)) })) }))
  };
}

export type MatrixRegionResizeHandle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';

export function resizeMatrixRegion(region: Pick<MatrixRegion, 'x' | 'y' | 'width' | 'height'>, handle: MatrixRegionResizeHandle, deltaX: number, deltaY: number): Pick<MatrixRegion, 'x' | 'y' | 'width' | 'height'> {
  const minimumWidth = 160; const maximumWidth = 3_000; const minimumHeight = 100; const maximumHeight = 2_000;
  let { x, y, width, height } = region;
  if (handle.includes('w')) { width = Math.max(minimumWidth, Math.min(maximumWidth, region.width - deltaX)); x = region.x + region.width - width; }
  else if (handle.includes('e')) width = Math.max(minimumWidth, Math.min(maximumWidth, region.width + deltaX));
  if (handle.includes('n')) { height = Math.max(minimumHeight, Math.min(maximumHeight, region.height - deltaY)); y = region.y + region.height - height; }
  else if (handle.includes('s')) height = Math.max(minimumHeight, Math.min(maximumHeight, region.height + deltaY));
  return { x, y, width, height };
}

export function emptyEvidenceMatrix(name = 'Evidence Matrix', description = ''): EvidenceMatrix {
  const createdAt = now();
  return {
    version: 1, revision: 0, id: uid('matrix'), name: name.trim() || 'Evidence Matrix', description: description.trim(), scope: { kind: 'workspace', projectIds: [], includeFutureProjects: false }, projects: [], attachments: [], nodes: [], edges: [], regions: [],
    timelines: [], timelineVisible: false, viewport: { x: 0, y: 0, zoom: 1 }, relationDefinitions: DEFAULT_EVIDENCE_RELATIONS.map((item) => ({ ...item })), browserFolders: [], browserPlacements: [], createdAt, updatedAt: createdAt
  };
}

export function normaliseEvidenceMatrix(value: EvidenceMatrix): EvidenceMatrix {
  if (!value || value.version !== 1) throw new Error('Unsupported Evidence Matrix schema. Update claimspan; the matrix was not changed.');
  const fallback = emptyEvidenceMatrix(value.name, value.description);
  const projectIds = new Set<string>();
  const projects = (value.projects ?? []).filter((item) => item?.projectId && !projectIds.has(item.projectId) && projectIds.add(item.projectId));
  const attachmentIds = new Set<string>();
  const attachments = (value.attachments ?? []).filter((item) => item?.id && !attachmentIds.has(item.id) && attachmentIds.add(item.id)).map((item) => ({ ...item, missing: item.missing ?? false }));
  const allNodeIds = new Set((value.nodes ?? []).map((item) => item.id));
  const normalisedNodes = (value.nodes ?? []).map((item) => ({ ...item, tags: item.tags ?? [], sourceLinks: item.sourceLinks ?? [], collapsed: item.collapsed ?? false }));
  const edges = (value.edges ?? []).filter((item) => allNodeIds.has(item.fromNodeId) && allNodeIds.has(item.toNodeId) && item.fromNodeId !== item.toNodeId).map((item) => ({ ...item, viaNodeIds: [...new Set(item.viaNodeIds ?? [])].filter((id) => allNodeIds.has(id) && normalisedNodes.find((node) => node.id === id)?.kind === 'junction') }));
  const referencedJunctionIds = new Set(edges.flatMap((edge) => [edge.fromNodeId, edge.toNodeId, ...(edge.viaNodeIds ?? [])]));
  const nodes = normalisedNodes.filter((node) => node.kind !== 'junction' || referencedJunctionIds.has(node.id));
  const nodeIds = new Set(nodes.map((node) => node.id));
  const timelines = (value.timelines ?? []).map((timeline) => ({ ...timeline, events: (timeline.events ?? []).map((event) => ({ ...event, nodeIds: (event.nodeIds ?? []).filter((id) => nodeIds.has(id)) })) }));
  const definitions = value.relationDefinitions?.length ? value.relationDefinitions : fallback.relationDefinitions;
  const rawFolders = Array.isArray(value.browserFolders) ? value.browserFolders : [];
  const folderIds = new Set<string>();
  const browserFolders: MatrixBrowserFolder[] = rawFolders.filter((folder) => folder?.id && !folderIds.has(folder.id) && folderIds.add(folder.id)).map((folder) => ({
    ...folder,
    name: folder.name?.trim() || 'Untitled folder',
    color: /^#[a-fA-F0-9]{6}$/.test(folder.color) ? folder.color : '#58718c',
    createdAt: folder.createdAt || fallback.createdAt,
    updatedAt: folder.updatedAt || fallback.updatedAt
  }));
  const byFolderId = new Map(browserFolders.map((folder) => [folder.id, folder]));
  for (const folder of browserFolders) {
    if (!folder.parentId || !byFolderId.has(folder.parentId) || folder.parentId === folder.id) { folder.parentId = undefined; continue; }
    const seen = new Set([folder.id]); let cursor: string | undefined = folder.parentId;
    while (cursor) {
      if (seen.has(cursor)) { folder.parentId = undefined; break; }
      seen.add(cursor); cursor = byFolderId.get(cursor)?.parentId;
    }
  }
  const placementKeys = new Set<string>();
  const browserPlacements = (Array.isArray(value.browserPlacements) ? value.browserPlacements : []).filter((placement) => placement?.itemKey && byFolderId.has(placement.folderId) && !placementKeys.has(placement.itemKey) && placementKeys.add(placement.itemKey));
  const rawScope = value.scope;
  const scope: EvidenceMatrixScope = rawScope?.kind === 'project' && rawScope.projectId
    ? { kind: 'project', projectId: rawScope.projectId }
    : rawScope?.kind === 'workspace'
      ? { kind: 'workspace', projectIds: [...new Set(rawScope.projectIds ?? [])].filter(Boolean), includeFutureProjects: rawScope.includeFutureProjects ?? false }
      : { kind: 'workspace', projectIds: projects.map((item) => item.projectId), includeFutureProjects: true };
  return { ...fallback, ...value, scope, projects, attachments, nodes, edges, regions: value.regions ?? [], timelines, relationDefinitions: definitions, browserFolders, browserPlacements, timelineVisible: value.timelineVisible ?? false, viewport: value.viewport ?? fallback.viewport };
}

export function evidenceMatrixVisibleToProject(matrix: Pick<EvidenceMatrix | EvidenceMatrixSummary, 'scope'>, projectId: string): boolean {
  return matrix.scope.kind === 'project'
    ? matrix.scope.projectId === projectId
    : matrix.scope.includeFutureProjects || matrix.scope.projectIds.includes(projectId);
}

export function evidenceMatrixVisibleAtWorkspaceHome<T extends Pick<EvidenceMatrix | EvidenceMatrixSummary, 'scope'>>(
  matrix: T,
): matrix is T & { scope: Extract<EvidenceMatrixScope, { kind: 'workspace' }> } {
  return matrix.scope.kind === 'workspace';
}

export function matrixProjectReferences(scope: EvidenceMatrixScope, projects: ProjectRecord[], existing: MatrixProjectReference[] = []): MatrixProjectReference[] {
  const selectedIds = scope.kind === 'project'
    ? new Set([scope.projectId])
    : new Set(scope.includeFutureProjects ? projects.map((project) => project.id) : scope.projectIds);
  const existingById = new Map(existing.map((reference) => [reference.projectId, reference]));
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const timestamp = now();
  return [...selectedIds].map((projectId) => {
    const project = projectsById.get(projectId); const previous = existingById.get(projectId);
    return project ? { projectId, projectPath: project.path, name: project.name, addedAt: previous?.addedAt ?? timestamp, snapshotUpdatedAt: project.updatedAt }
      : previous ?? { projectId, projectPath: '', name: 'Missing project', addedAt: timestamp };
  });
}

export function nextMatrixNodePosition(matrix: EvidenceMatrix): { x: number; y: number } {
  if (!matrix.nodes.length) return { x: 80, y: 80 };
  const occupied = new Set(matrix.nodes.map((item) => `${Math.round(item.x / 32)}:${Math.round(item.y / 32)}`));
  for (let ring = 0; ring < 100; ring++) for (let column = 0; column < 8; column++) {
    const x = 80 + column * 280; const y = 80 + ring * 180;
    if (!occupied.has(`${Math.round(x / 32)}:${Math.round(y / 32)}`)) return { x, y };
  }
  return { x: 80 + (matrix.nodes.length % 8) * 280, y: 80 + Math.floor(matrix.nodes.length / 8) * 180 };
}

export function freeMatrixNodePosition(matrix: EvidenceMatrix, preferred: { x: number; y: number }, width = 260, height = 150): { x: number; y: number } {
  const gap = 24; const stepX = width + 48; const stepY = height + 48;
  const available = (position: { x: number; y: number }) => matrix.nodes.every((node) => position.x + width + gap <= node.x || node.x + node.width + gap <= position.x || position.y + height + gap <= node.y || node.y + node.height + gap <= position.y);
  if (available(preferred)) return preferred;
  for (let ring = 1; ring <= 24; ring++) for (let y = -ring; y <= ring; y++) for (let x = -ring; x <= ring; x++) {
    if (Math.max(Math.abs(x), Math.abs(y)) !== ring) continue;
    const candidate = { x: preferred.x + x * stepX, y: preferred.y + y * stepY };
    if (candidate.x >= 20 && candidate.y >= 20 && available(candidate)) return candidate;
  }
  return nextMatrixNodePosition(matrix);
}

export function addMatrixNode(matrix: EvidenceMatrix, input: {
  kind: MatrixNodeKind; title: string; text: string; source?: MatrixSourceReference; status?: string; tags?: string[]; sourceLinks?: string[];
  attachmentId?: string; contextLens?: MatrixNode['contextLens']; x?: number; y?: number; width?: number; height?: number; color?: string;
}): EvidenceMatrix {
  const duplicate = input.source?.entityId && matrix.nodes.find((item) => item.kind === input.kind && item.source?.projectId === input.source?.projectId && item.source?.kind === input.source?.kind && item.source?.entityId === input.source?.entityId);
  if (duplicate && input.kind !== 'quotation' && input.kind !== 'chat-excerpt' && input.kind !== 'note') return matrix;
  const position = input.x === undefined || input.y === undefined ? nextMatrixNodePosition(matrix) : { x: input.x, y: input.y };
  const timestamp = now();
  const node: MatrixNode = {
    id: uid('node'), kind: input.kind, title: input.title.trim() || input.kind, text: input.text, x: position.x, y: position.y,
    width: input.width ?? (input.kind === 'segment' ? 300 : 260), height: input.height ?? (input.kind === 'segment' ? 180 : 150),
    color: input.color ?? '#94602f', collapsed: false, source: input.source, attachmentId: input.attachmentId, status: input.status, tags: input.tags ?? [], sourceLinks: input.sourceLinks ?? [], contextLens: input.contextLens, createdAt: timestamp, updatedAt: timestamp
  };
  return { ...matrix, nodes: [...matrix.nodes, node], updatedAt: timestamp };
}

export function addAttachmentNode(matrix: EvidenceMatrix, attachment: MatrixAttachment, position?: { x: number; y: number }): EvidenceMatrix {
  return addMatrixNode(matrix, {
    kind: 'attachment', attachmentId: attachment.id, title: attachment.originalName, text: '', color: '#58718c', width: 320, height: 210,
    source: { projectId: 'matrix-local', kind: 'attachment', entityId: attachment.id, attachmentId: attachment.id, sourceLabel: attachment.originalName },
    ...position
  });
}

export function addSnapshotEntity(matrix: EvidenceMatrix, snapshot: MatrixProjectSnapshot, kind: ResearchEntityKind, entityId: string, position?: { x: number; y: number }): EvidenceMatrix {
  if (kind === 'segment') {
    const item = snapshot.segments.find((segment) => segment.id === entityId); if (!item) return matrix;
    return addMatrixNode(matrix, { kind: 'segment', title: item.label?.trim() || item.title, text: item.transcriptSnapshot, status: item.status, tags: item.tags, sourceLinks: item.sources.map((source) => source.value), contextLens: item.contextLens, source: { projectId: snapshot.project.id, kind, entityId, segmentId: item.id, start: item.start, end: item.end, sourceLabel: snapshot.project.name }, ...position });
  }
  if (kind === 'case') {
    const item = snapshot.cases.find((entry) => entry.id === entityId); if (!item) return matrix;
    return addMatrixNode(matrix, { kind: 'case', title: item.title, text: item.description || item.notes, status: item.status, tags: item.tags, source: { projectId: snapshot.project.id, kind, entityId, sourceLabel: snapshot.project.name }, color: item.color, ...position });
  }
  if (kind === 'source' || kind === 'document') {
    const item = snapshot.artifacts.find((entry) => entry.id === entityId && entry.kind === kind); if (!item) return matrix;
    return addMatrixNode(matrix, { kind: 'source', title: item.label, text: item.description || item.value, sourceLinks: item.value ? [item.value] : [], source: { projectId: snapshot.project.id, kind, entityId, sourceLabel: snapshot.project.name }, ...position });
  }
  const item = snapshot.events.find((entry) => entry.id === entityId); if (!item) return matrix;
  return addMatrixNode(matrix, { kind: 'event', title: item.title, text: item.description, source: { projectId: snapshot.project.id, kind: 'event', entityId, sourceLabel: snapshot.project.name }, ...position });
}

export function addQuotationNode(matrix: EvidenceMatrix, parentNodeId: string | undefined, selectedText: string, source: MatrixSourceReference, position?: { x: number; y: number }): EvidenceMatrix {
  const exact = selectedText.normalize('NFC');
  if (!exact.trim()) return matrix;
  let next = addMatrixNode(matrix, { kind: source.aiGenerated ? 'chat-excerpt' : 'quotation', title: source.aiGenerated ? 'AI research excerpt' : 'Quotation', text: exact, source, color: source.aiGenerated ? '#6c6489' : '#d6a062', ...position });
  const node = next.nodes.at(-1);
  if (!parentNodeId || !node || !next.nodes.some((item) => item.id === parentNodeId)) return next;
  const timestamp = now();
  const edge: MatrixEdge = { id: uid('edge'), fromNodeId: node.id, toNodeId: parentNodeId, type: 'references', notes: 'Automatic source attribution', createdAt: timestamp, updatedAt: timestamp };
  next = { ...next, edges: [...next.edges, edge], updatedAt: timestamp };
  return next;
}

export function sourceForSelectedText(source: MatrixSourceReference, selectedText: string, snapshot?: MatrixProjectSnapshot, selection?: TextSelectionAnchor): MatrixSourceReference {
  return sourceForTranscriptSelection(source, selectedText, snapshot?.transcript, selection);
}

export function sourceForTranscriptSelection(source: MatrixSourceReference, selectedText: string, transcript?: Transcript | null, selection?: TextSelectionAnchor): MatrixSourceReference {
  if (!source.segmentId || source.aiGenerated || !['segment', 'quotation'].includes(source.kind)) return { ...source };
  const { wordIds: _parentWordIds, ...contextOnly } = source;
  // Missing or legacy note-derived provenance cannot identify a child occurrence.
  if (!transcript || (!source.wordIds?.length && (source.start === undefined || source.end === undefined))) return contextOnly;
  // A parent quotation's stable IDs take precedence over a broad/coarse time range.
  const parentIds = source.wordIds ? new Set(source.wordIds) : undefined;
  const words = transcript.words.filter((word) => parentIds ? parentIds.has(word.id) : (source.start === undefined || word.end >= source.start) && (source.end === undefined || word.start <= source.end));
  const normalise = (text: string) => text.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  const text = normalise(selectedText);
  if (!text || !words.length) return contextOnly;
  let container = text; let relativeStart = 0;
  if (selection) {
    if (!Number.isSafeInteger(selection.start) || !Number.isSafeInteger(selection.end) || selection.start < 0 || selection.end > selection.containerText.length || selection.end <= selection.start || selection.containerText.slice(selection.start, selection.end) !== selectedText) return contextOnly;
    container = normalise(selection.containerText);
    const trimmedStart = selection.start + (selectedText.match(/^\s*/)?.[0].length ?? 0);
    const prefix = selection.containerText.slice(0, trimmedStart);
    relativeStart = normalise(prefix).length + (normalise(prefix) && /\s$/.test(prefix) ? 1 : 0);
    if (container.slice(relativeStart, relativeStart + text.length) !== text) return contextOnly;
  }
  const candidates = new Map<string, MatrixSourceReference>();
  // A frozen segment snapshot may predate word corrections. Match complete context
  // against both representations; never silently choose between different locations.
  for (const corrected of [true, false]) {
    let joined = '';
    const ranges = words.map((word) => {
      if (joined) joined += ' ';
      const start = joined.length;
      joined += normalise(corrected ? word.correctedText ?? word.text : word.text);
      return { word, start, end: joined.length };
    });
    for (let at = joined.indexOf(container); at >= 0; at = joined.indexOf(container, at + 1)) {
      const offset = at + relativeStart; const end = offset + text.length;
      const selected = ranges.filter((item) => item.end > offset && item.start < end);
      if (!selected.length) continue;
      const ids = selected.map((item) => item.word.id);
      candidates.set(JSON.stringify(ids), { ...source, start: selected[0].word.start, end: selected.at(-1)!.word.end, wordIds: ids });
      if (candidates.size > 1) return contextOnly;
    }
  }
  return candidates.size === 1 ? candidates.values().next().value! : contextOnly;
}

export function timelineYearPosition(event: Pick<MatrixTimelineEvent, 'date' | 'endDate'>, startYear: number, endYear: number): { start: number; end: number; outside: boolean } {
  // Calendar labels retain their stated year and timezone; never coerce them
  // through local Date parsing or truncate signed / expanded historical years.
  const calendarYear = (value: string) => Number(value.match(/(?:^|[^\d])([+-]?\d{4,})(?!\d)/)?.[1]);
  const year = calendarYear(event.date);
  const finish = event.endDate ? calendarYear(event.endDate) : year;
  if (!Number.isFinite(finish)) return { start: 0, end: 0, outside: true };
  if (!Number.isFinite(year) || endYear <= startYear) return { start: 0, end: 0, outside: true };
  const scale = (value: number) => (value - startYear) / (endYear - startYear);
  return { start: Math.max(0, Math.min(1, scale(year))), end: Math.max(0, Math.min(1, scale(finish))), outside: year < startYear || year > endYear || finish < startYear || finish > endYear };
}

export function remapMatrixProjects(matrix: EvidenceMatrix, projectIds: Map<string, { id: string; path: string; name: string }>): EvidenceMatrix {
  const mapSource = (source?: MatrixSourceReference) => source && projectIds.has(source.projectId) ? { ...source, projectId: projectIds.get(source.projectId)!.id } : source;
  const mapBrowserItemKey = (itemKey: string) => { const [projectId, ...rest] = itemKey.split('|'); const mapped = projectIds.get(projectId); return mapped ? [mapped.id, ...rest].join('|') : itemKey; };
  return {
    ...matrix,
    id: uid('matrix'),
    scope: matrix.scope.kind === 'project'
      ? { kind: 'project', projectId: projectIds.get(matrix.scope.projectId)?.id ?? matrix.scope.projectId }
      : { ...matrix.scope, projectIds: matrix.scope.projectIds.map((projectId) => projectIds.get(projectId)?.id ?? projectId) },
    projects: matrix.projects.map((item) => projectIds.has(item.projectId) ? { ...item, projectId: projectIds.get(item.projectId)!.id, projectPath: projectIds.get(item.projectId)!.path, name: projectIds.get(item.projectId)!.name } : { ...item, projectPath: '' }),
    nodes: matrix.nodes.map((item) => ({ ...item, source: mapSource(item.source) })),
    browserPlacements: matrix.browserPlacements.map((item) => ({ ...item, itemKey: mapBrowserItemKey(item.itemKey) })),
    timelines: matrix.timelines.map((timeline) => ({ ...timeline, events: timeline.events.map((event) => ({ ...event, source: mapSource(event.source) })) })),
    createdAt: now(), updatedAt: now()
  };
}

export function matrixDependencies(bundle: EvidenceMatrixBundle): Array<{ projectId: string; available: boolean; nodeCount: number }> {
  return bundle.matrix.projects.map((project) => ({ projectId: project.projectId, available: bundle.projects.find((item) => item.project.id === project.projectId)?.available ?? false, nodeCount: bundle.matrix.nodes.filter((item) => item.source?.projectId === project.projectId).length }));
}

const xmlEscape = (value: string) => value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!);

function snapshotLines(value: string, width: number, maximum: number): string[] {
  const characterLimit = Math.max(12, Math.floor((width - 28) / 8));
  const words = value.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean); const lines: string[] = []; let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= characterLimit) { line = candidate; continue; }
    if (line) lines.push(line);
    line = word.length > characterLimit ? `${word.slice(0, characterLimit - 1)}…` : word;
    if (lines.length >= maximum) break;
  }
  if (line && lines.length < maximum) lines.push(line);
  if (words.length && lines.length === maximum && lines.join(' ').length < words.join(' ').length) lines[maximum - 1] = `${lines[maximum - 1].replace(/…$/, '').slice(0, -1)}…`;
  return lines;
}

/** A self-contained vector rendering of the whole research canvas, independent of the current viewport. */
export function renderEvidenceMatrixSvg(matrix: EvidenceMatrix, theme: 'light' | 'dark' = 'light'): MatrixCanvasSnapshot {
  const routes = matrix.edges.map((edge) => ({ edge, points: matrixEdgeRoute(edge, matrix.nodes) })).filter((item) => item.points.length);
  const coordinates = [
    ...matrix.nodes.flatMap((node) => [{ x: node.x, y: node.y }, { x: node.x + node.width, y: node.y + matrixNodeRenderedHeight(node) }]),
    ...matrix.regions.flatMap((region) => [{ x: region.x, y: region.y }, { x: region.x + region.width, y: region.y + region.height }]),
    ...routes.flatMap((route) => route.points)
  ];
  const padding = 80; const minimumWidth = 1200; const minimumHeight = 800;
  const minX = coordinates.length ? Math.min(...coordinates.map((point) => point.x)) : 0; const minY = coordinates.length ? Math.min(...coordinates.map((point) => point.y)) : 0;
  const maxX = coordinates.length ? Math.max(...coordinates.map((point) => point.x)) : minimumWidth - padding * 2; const maxY = coordinates.length ? Math.max(...coordinates.map((point) => point.y)) : minimumHeight - padding * 2;
  const originX = Math.floor(minX - padding); const originY = Math.floor(minY - padding);
  const width = Math.max(minimumWidth, Math.ceil(maxX - minX + padding * 2)); const height = Math.max(minimumHeight, Math.ceil(maxY - minY + padding * 2));
  const colors = theme === 'dark'
    ? { background: '#20232a', grid: '#3e4653', panel: '#30353e', header: '#363d4a', text: '#f0ede7', muted: '#b8beca', line: '#626b79' }
    : { background: '#f6ecdb', grid: '#ded6c1', panel: '#eee6d4', header: '#ded6c1', text: '#302d29', muted: '#625b50', line: '#b7b09e' };
  const regionSvg = matrix.regions.map((region) => `<g><rect x="${region.x}" y="${region.y}" width="${region.width}" height="${region.height}" rx="10" fill="${xmlEscape(region.color)}" fill-opacity="${Math.max(.05, Math.min(.5, region.opacity))}" stroke="${xmlEscape(region.color)}" stroke-width="2"/><text x="${region.x + 14}" y="${region.y + 25}" fill="${colors.text}" font-size="14" font-weight="700">${xmlEscape(region.title)}</text></g>`).join('');
  const edgeSvg = routes.map(({ edge, points }) => {
    const definition = matrix.relationDefinitions.find((item) => item.id === edge.type); const color = edge.color ?? definition?.color ?? colors.line; const style = edge.lineStyle ?? definition?.lineStyle ?? 'solid';
    const dash = style === 'dashed' ? '10 7' : style === 'dotted' ? '2 7' : '';
    return `<polyline points="${points.map((point) => `${point.x},${point.y}`).join(' ')}" fill="none" stroke="${xmlEscape(color)}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  }).join('');
  const nodeSvg = matrix.nodes.map((node) => {
    if (node.kind === 'junction') return `<circle cx="${node.x + node.width / 2}" cy="${node.y + node.height / 2}" r="7" fill="${colors.panel}" stroke="${xmlEscape(node.color)}" stroke-width="3"/>`;
    const kindLabel = node.kind.toUpperCase();
    const kindColumnWidth = Math.max(58, Math.min(112, 26 + kindLabel.length * 6));
    const titleX = node.x + kindColumnWidth;
    const renderedHeight = matrixNodeRenderedHeight(node); const titleLines = snapshotLines(node.title, node.width - kindColumnWidth - 12, node.collapsed ? 1 : 2); const bodyLines = node.collapsed ? [] : snapshotLines(node.text || (node.kind === 'attachment' ? 'Managed file attachment' : 'Empty note'), node.width, Math.max(1, Math.floor((renderedHeight - 84) / 18)));
    const titles = titleLines.map((line, index) => `<tspan x="${titleX}" dy="${index ? 15 : 0}">${xmlEscape(line)}</tspan>`).join('');
    const body = bodyLines.map((line, index) => `<text x="${node.x + 14}" y="${node.y + 65 + index * 18}" fill="${colors.text}" font-size="12">${xmlEscape(line)}</text>`).join('');
    const tags = !node.collapsed && node.tags.length ? `<text x="${node.x + 14}" y="${node.y + renderedHeight - 14}" fill="${colors.muted}" font-size="10">${xmlEscape(`#${node.tags.slice(0, 5).join(' #')}`)}</text>` : '';
    return `<g><rect x="${node.x}" y="${node.y}" width="${node.width}" height="${renderedHeight}" rx="8" fill="${colors.panel}" stroke="${xmlEscape(node.color)}" stroke-width="2"/><path d="M ${node.x + 8} ${node.y} H ${node.x + node.width - 8} Q ${node.x + node.width} ${node.y} ${node.x + node.width} ${node.y + 8} V ${node.y + Math.min(48, renderedHeight)} H ${node.x} V ${node.y + 8} Q ${node.x} ${node.y} ${node.x + 8} ${node.y}" fill="${colors.header}"/><text x="${node.x + 14}" y="${node.y + 24}" fill="${colors.muted}" font-size="9" font-weight="700" letter-spacing="1">${xmlEscape(kindLabel)}</text><text x="${titleX}" y="${node.y + 22}" fill="${colors.text}" font-size="12" font-weight="700">${titles}</text>${body}${tags}</g>`;
  }).join('');
  const gridId = `grid-${matrix.id.replace(/[^a-zA-Z0-9_-]/g, '') || 'matrix'}`;
  const title = xmlEscape(matrix.name || 'Evidence Matrix');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${originX} ${originY} ${width} ${height}" font-family="JetBrains Mono, ui-monospace, monospace"><title>${title}</title><defs><pattern id="${gridId}" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="${colors.grid}"/></pattern></defs><rect x="${originX}" y="${originY}" width="${width}" height="${height}" fill="${colors.background}"/><rect x="${originX}" y="${originY}" width="${width}" height="${height}" fill="url(#${gridId})"/>${regionSvg}${edgeSvg}${nodeSvg}<text x="${originX + 22}" y="${originY + height - 22}" fill="${colors.muted}" font-size="11">${title} · exported by claimspan</text></svg>`;
  return { svg, width, height };
}
