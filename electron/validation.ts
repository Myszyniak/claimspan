import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { EvidenceMatrix, ProjectRecord, ResearchWorkspace, Segment, SegmentLink, SourceRecord, Transcript, ProviderSafeConfig, AIProviderId } from '../src/shared/types';

export const PROVIDERS = ['none', 'local-ai', 'codex-cli', 'claude-code-cli', 'openai-api', 'anthropic-api', 'gemini-api', 'openai-compatible'] as const;
export function record(value: unknown, label = 'record'): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid ' + label + '.');
  if (Object.keys(value).some(key => ['__proto__', 'constructor', 'prototype'].includes(key))) throw new Error('Unsafe ' + label + ' key.');
  return value as Record<string, any>;
}
export function text(value: unknown, label: string, limit = 1_000_000, empty = true): asserts value is string {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0') || (!empty && !value.trim())) throw new Error('Invalid ' + label + '.');
}
export function finite(value: unknown, label: string, max = 315_576_000): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) throw new Error('Invalid ' + label + '.');
}
export function identifier(value: unknown, label = 'identifier'): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(value)) throw new Error('Invalid ' + label + '.');
}
export function segmentId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^SEG-\d{1,12}$/.test(value)) throw new Error('Invalid segment ID.');
}
export function enumeration<T extends string>(value: unknown, choices: readonly T[], label: string): asserts value is T {
  if (!choices.includes(value as T)) throw new Error('Invalid ' + label + '.');
}
export function array(value: unknown, label: string, max = 1_000_000): asserts value is any[] {
  if (!Array.isArray(value) || value.length > max) throw new Error('Invalid or excessive ' + label + '.');
}
export function validateProject(value: unknown): asserts value is ProjectRecord {
  const p = record(value, 'project');
  if (!Number.isInteger(p.version) || p.version < 1 || p.version > 3) throw new Error('Unsupported project schema version. Update claimspan; the project was not changed.');
  identifier(p.id, 'project ID'); text(p.name, 'project name', 1000, false); text(p.description, 'description');
  identifier(p.slug, 'project slug'); text(p.path, 'project path', 32768);
  text(p.createdAt, 'createdAt', 100); text(p.updatedAt, 'updatedAt', 100);
  array(p.lanes, 'lanes', 100_000); const ids = new Set<string>();
  for (const lane of p.lanes) { const l = record(lane, 'lane'); identifier(l.id); text(l.name, 'lane name', 1000); finite(l.order, 'lane order', 100_000); if (l.emoji !== undefined) text(l.emoji, 'lane emoji', 100); if (l.color !== undefined && !/^#[a-fA-F0-9]{6}$/.test(l.color)) throw new Error('Invalid lane color.'); if (typeof l.collapsed !== 'boolean' || ids.has(l.id)) throw new Error('Invalid/duplicate lane.'); ids.add(l.id); }
  const ui = record(p.uiState, 'UI state'); for (const k of ['zoom', 'scrollLeft', 'playhead']) finite(ui[k], 'UI ' + k, 1e12);
  if (ui.selectedSegmentId) segmentId(ui.selectedSegmentId);
  if (typeof ui.expandedTranscript !== 'boolean') throw new Error('Invalid transcript UI state.');
  if (p.ai) { const ai = record(p.ai, 'project AI'); enumeration(ai.provider, PROVIDERS, 'provider'); if (ai.model !== undefined) text(ai.model, 'model', 200); if (ai.baseUrl) endpoint(ai.baseUrl); }
  if (p.taxonomy) { const tax = record(p.taxonomy); for (const kind of ['statuses', 'relations', 'retiredStatuses', 'retiredRelations']) { if (tax[kind] === undefined && kind.startsWith('retired')) continue; array(tax[kind], kind, 200); for (const entry of tax[kind]) { const e = record(entry); text(e.id, 'taxonomy ID', 200, false); text(e.label, 'label', 200); if (!/^#[a-fA-F0-9]{6}$/.test(e.color)) throw new Error('Invalid taxonomy color.'); if (e.emoji !== undefined) text(e.emoji, 'emoji', 100); } } }
}
export function validateSegment(value: unknown, expectedId?: string): asserts value is Segment {
  const s = record(value, 'segment'); segmentId(s.id);
  if (expectedId && s.id !== expectedId) throw new Error('Segment ID does not match its directory.');
  if (s.label !== undefined) text(s.label, 'segment label', 160);
  for (const field of ['title', 'transcriptSnapshot', 'createdAt', 'updatedAt', 'status']) text(s[field], field);
  identifier(s.laneId, 'lane ID'); finite(s.start, 'segment start'); finite(s.end, 'segment end');
  if (s.end < s.start) throw new Error('Segment ends before it starts.');
  array(s.tags, 'tags', 1000); s.tags.forEach((x: unknown) => text(x, 'tag', 1000));
  array(s.sources, 'sources', 100_000); array(s.clips, 'clips', 100_000);
  for (const source of s.sources) { const x = record(source); identifier(x.id); text(x.label, 'source label', 1000); enumeration(x.kind, ['url', 'file'], 'source kind'); text(x.value, 'source reference', 32768); if (x.kind === 'url') webUrl(x.value); }
  for (const clip of s.clips) { const x = record(clip); identifier(x.id); text(x.path, 'clip path', 32768); text(x.filename, 'clip filename', 1000); finite(x.start, 'clip start'); finite(x.end, 'clip end'); if (x.end < x.start) throw new Error('Invalid clip range.'); }
  if (s.aiProvider !== undefined) enumeration(s.aiProvider, PROVIDERS, 'provider');
  if (s.codex) { const c = record(s.codex); enumeration(c.status, ['disabled', 'creating', 'ready', 'failed'], 'legacy status'); if (c.threadId !== undefined) text(c.threadId, 'native session ID', 200); }
  if (s.color !== undefined && !/^#[a-fA-F0-9]{6}$/.test(s.color)) throw new Error('Invalid segment color.');
  if (s.contextLens !== undefined) { const lens = record(s.contextLens, 'context lens'); finite(lens.beforeSeconds, 'context before', 86_400); finite(lens.afterSeconds, 'context after', 86_400); if (lens.enabled !== undefined && typeof lens.enabled !== 'boolean') throw new Error('Invalid context lens enabled state.'); if (typeof lens.includeLinkedSegments !== 'boolean' || typeof lens.includeSources !== 'boolean') throw new Error('Invalid context lens.'); }
}
export function validateLinks(value: unknown): asserts value is SegmentLink[] {
  array(value, 'links', 100_000); const ids = new Set();
  for (const item of value) { const x = record(item); identifier(x.id); segmentId(x.from); segmentId(x.to); if (x.from === x.to || ids.has(x.id)) throw new Error('Invalid/duplicate link.'); ids.add(x.id); text(x.type, 'relation type', 200, false); if (x.color !== undefined && !/^#[a-fA-F0-9]{6}$/.test(x.color)) throw new Error('Invalid relation color.'); }
}

export function validateResearchWorkspace(value: unknown): asserts value is ResearchWorkspace {
  const workspace = record(value, 'research workspace');
  if (workspace.version !== 1) throw new Error('Unsupported research workspace schema. Update claimspan; the project was not changed.');
  if (workspace.missingSegmentIds !== undefined) { array(workspace.missingSegmentIds, 'missing research segments', 100_000); workspace.missingSegmentIds.forEach((id: unknown) => segmentId(id)); }
  for (const key of ['cases', 'artifacts', 'relationships', 'relationDefinitions', 'reports', 'events']) array(workspace[key], key, 100_000);
  const unique = (items: unknown[], label: string) => { const ids = new Set<string>(); for (const item of items) { const entry = record(item, label); identifier(entry.id, `${label} ID`); if (ids.has(entry.id)) throw new Error(`Duplicate ${label} ID.`); ids.add(entry.id); } };
  unique(workspace.cases, 'case'); unique(workspace.artifacts, 'artifact'); unique(workspace.relationships, 'relationship'); unique(workspace.relationDefinitions, 'relation definition'); unique(workspace.reports, 'report'); unique(workspace.events, 'event');
  for (const item of workspace.reports) {
    array(item.blocks, 'report blocks', 100_000);
    for (const value of item.blocks) {
      const block = record(value, 'report block');
      if (block.level !== undefined && block.level !== 1 && block.level !== 2 && block.level !== 3) throw new Error('Invalid report heading level. Expected 1, 2 or 3.');
    }
  }
  for (const item of workspace.cases) { const entry = record(item, 'case'); text(entry.title, 'case title', 4000, false); text(entry.description, 'case description', 2_000_000); text(entry.notes, 'case notes', 4_000_000); text(entry.color, 'case color', 7, false); if (!/^#[a-fA-F0-9]{6}$/.test(entry.color)) throw new Error('Invalid case color.'); text(entry.status, 'case status', 1000, false); array(entry.tags, 'case tags', 10_000); entry.tags.forEach((tag: unknown) => text(tag, 'case tag', 1000, false)); array(entry.segmentIds, 'case segments', 100_000); entry.segmentIds.forEach((id: unknown) => segmentId(id)); array(entry.evidenceIds, 'case evidence', 100_000); entry.evidenceIds.forEach((id: unknown) => identifier(id)); array(entry.relationshipIds, 'case relationships', 100_000); entry.relationshipIds.forEach((id: unknown) => identifier(id)); enumeration(entry.provider, PROVIDERS, 'provider'); if (entry.model !== undefined) text(entry.model, 'case model', 200); array(entry.messages, 'case messages', 100_000); for (const message of entry.messages) { const m = record(message, 'case message'); identifier(m.id); enumeration(m.role, ['user', 'assistant', 'system'], 'message role'); enumeration(m.provider, PROVIDERS, 'provider'); text(m.content, 'case message', 8_000_000); text(m.createdAt, 'createdAt', 100); } text(entry.createdAt, 'createdAt', 100); text(entry.updatedAt, 'updatedAt', 100); }
  for (const item of workspace.artifacts) { const entry = record(item, 'artifact'); enumeration(entry.kind, ['source', 'document'], 'artifact kind'); text(entry.label, 'artifact label', 4000, false); text(entry.value, 'artifact value', 32768); text(entry.description, 'artifact description', 1_000_000); }
  const validateRef = (value: unknown) => { const ref = record(value, 'research entity reference'); enumeration(ref.kind, ['segment', 'case', 'source', 'document', 'event'], 'entity kind'); text(ref.id, 'entity ID', 200, false); };
  for (const item of workspace.relationships) { const entry = record(item, 'relationship'); validateRef(entry.from); validateRef(entry.to); text(entry.type, 'relationship type', 200, false); text(entry.notes, 'relationship notes', 1_000_000); }
  for (const item of workspace.relationDefinitions) { const entry = record(item, 'relation definition'); text(entry.label, 'relation label', 1000, false); if (!/^#[a-fA-F0-9]{6}$/.test(entry.color)) throw new Error('Invalid evidence relation color.'); enumeration(entry.lineStyle, ['solid', 'dashed', 'dotted'], 'line style'); if (typeof entry.directed !== 'boolean') throw new Error('Invalid relationship direction.'); text(entry.description, 'relationship type description', 100_000); }
  for (const item of workspace.reports) { const entry = record(item, 'report'); text(entry.title, 'report title', 4000, false); text(entry.subtitle, 'report subtitle', 20_000); if (entry.caseId !== undefined) identifier(entry.caseId); array(entry.blocks, 'report blocks', 100_000); for (const block of entry.blocks) { const b = record(block, 'report block'); identifier(b.id); enumeration(b.type, ['heading', 'paragraph', 'list', 'quotation', 'link', 'evidence', 'table'], 'report block type'); text(b.text, 'report block text', 2_000_000); if (b.url !== undefined) text(b.url, 'report link', 32768); if (b.evidenceRef !== undefined) validateRef(b.evidenceRef); if (b.rows !== undefined) { array(b.rows, 'table rows', 10_000); for (const row of b.rows) { array(row, 'table row', 200); row.forEach((cell: unknown) => text(cell, 'table cell', 100_000)); } } } }
  for (const item of workspace.events) { const entry = record(item, 'event'); text(entry.title, 'event title', 4000, false); text(entry.description, 'event description', 1_000_000); if (entry.notes !== undefined) text(entry.notes, 'event notes', 2_000_000); text(entry.date, 'event date', 100, false); if (entry.endDate !== undefined) text(entry.endDate, 'event end date', 100); enumeration(entry.precision, ['year', 'month', 'day', 'time', 'approximate', 'uncertain'], 'date precision'); text(entry.category, 'event category', 1000); enumeration(entry.confidence, ['low', 'medium', 'high'], 'event confidence'); array(entry.sourceRefs, 'event sources', 100_000); entry.sourceRefs.forEach(validateRef); array(entry.segmentIds, 'event segments', 100_000); entry.segmentIds.forEach((id: unknown) => segmentId(id)); array(entry.caseIds, 'event cases', 100_000); entry.caseIds.forEach((id: unknown) => identifier(id)); }
}
export function validateEvidenceMatrix(value: unknown): asserts value is EvidenceMatrix {
  const matrix = record(value, 'Evidence Matrix');
  if (matrix.revision !== undefined && (!Number.isSafeInteger(matrix.revision) || matrix.revision < 0 || matrix.revision >= Number.MAX_SAFE_INTEGER)) throw new Error('Invalid Evidence Matrix revision.');
  if (matrix.version !== 1) throw new Error('Unsupported Evidence Matrix schema. Update claimspan; the matrix was not changed.');
  identifier(matrix.id, 'matrix ID'); text(matrix.name, 'matrix name', 1000, false); text(matrix.description, 'matrix description', 100_000);
  const scope = record(matrix.scope, 'Evidence Matrix scope');
  enumeration(scope.kind, ['project', 'workspace'], 'Evidence Matrix scope kind');
  if (scope.kind === 'project') identifier(scope.projectId, 'Evidence Matrix owner project ID');
  else { array(scope.projectIds, 'Evidence Matrix visible projects', 10_000); const visible = new Set<string>(); scope.projectIds.forEach((id: unknown) => { identifier(id, 'project ID'); if (visible.has(id as string)) throw new Error('Duplicate Evidence Matrix visible project.'); visible.add(id as string); }); if (typeof scope.includeFutureProjects !== 'boolean') throw new Error('Invalid Evidence Matrix future project visibility.'); }
  text(matrix.createdAt, 'createdAt', 100); text(matrix.updatedAt, 'updatedAt', 100);
  array(matrix.projects, 'matrix projects', 10_000); array(matrix.attachments, 'matrix attachments', 100_000); array(matrix.nodes, 'matrix nodes', 100_000); array(matrix.edges, 'matrix edges', 200_000);
  array(matrix.browserFolders, 'matrix browser folders', 100_000); array(matrix.browserPlacements, 'matrix browser placements', 500_000);
  array(matrix.regions, 'matrix regions', 20_000); array(matrix.timelines, 'matrix timelines', 1_000); array(matrix.relationDefinitions, 'matrix relation definitions', 1_000);
  const coordinate = (value: unknown, label: string, minimum = -10_000_000, maximum = 10_000_000) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) throw new Error(`Invalid ${label}.`);
  };
  const ids = (items: unknown[], label: string) => { const seen = new Set<string>(); for (const value of items) { const entry = record(value, label); identifier(entry.id, `${label} ID`); if (seen.has(entry.id)) throw new Error(`Duplicate ${label} ID.`); seen.add(entry.id); } return seen; };
  const projectIds = new Set<string>();
  for (const value of matrix.projects) { const project = record(value, 'matrix project'); identifier(project.projectId, 'project ID'); if (projectIds.has(project.projectId)) throw new Error('Duplicate Matrix project.'); projectIds.add(project.projectId); text(project.projectPath, 'project path', 32768); text(project.name, 'project name', 1000, false); text(project.addedAt, 'addedAt', 100); if (project.snapshotUpdatedAt !== undefined) text(project.snapshotUpdatedAt, 'snapshotUpdatedAt', 100); }
  const browserFolderIds = ids(matrix.browserFolders, 'matrix browser folder');
  for (const value of matrix.browserFolders) { const folder = record(value, 'matrix browser folder'); text(folder.name, 'matrix browser folder name', 1000, false); if (!/^#[a-fA-F0-9]{6}$/.test(folder.color)) throw new Error('Invalid Matrix browser folder color.'); if (folder.parentId !== undefined) { identifier(folder.parentId, 'matrix browser parent folder'); if (!browserFolderIds.has(folder.parentId) || folder.parentId === folder.id) throw new Error('Invalid Matrix browser folder parent.'); } text(folder.createdAt, 'createdAt', 100); text(folder.updatedAt, 'updatedAt', 100); }
  const browserPlacementKeys = new Set<string>();
  for (const value of matrix.browserPlacements) { const placement = record(value, 'matrix browser placement'); text(placement.itemKey, 'matrix browser item key', 1000, false); identifier(placement.folderId, 'matrix browser placement folder'); if (!browserFolderIds.has(placement.folderId) || browserPlacementKeys.has(placement.itemKey)) throw new Error('Invalid or duplicate Matrix browser placement.'); browserPlacementKeys.add(placement.itemKey); }
  const attachmentIds = ids(matrix.attachments, 'matrix attachment');
  for (const value of matrix.attachments) {
    const attachment = record(value, 'matrix attachment');
    enumeration(attachment.kind, ['text', 'image', 'pdf', 'video', 'audio', 'spreadsheet', 'binary'], 'attachment kind');
    enumeration(attachment.storage, ['external', 'managed'], 'attachment storage');
    text(attachment.originalName, 'attachment filename', 1000, false); text(attachment.mimeType, 'attachment MIME type', 200, false);
    finite(attachment.sizeBytes, 'attachment size', Number.MAX_SAFE_INTEGER); if (!Number.isSafeInteger(attachment.sizeBytes) || attachment.sizeBytes < 0) throw new Error('Invalid attachment size.');
    text(attachment.modifiedAt, 'attachment modified time', 100, false); text(attachment.createdAt, 'attachment createdAt', 100, false); text(attachment.updatedAt, 'attachment updatedAt', 100, false);
    text(attachment.fingerprint, 'attachment fingerprint', 128, false); if (!/^[a-f0-9]{64}$/i.test(attachment.fingerprint)) throw new Error('Invalid attachment fingerprint.');
    if (typeof attachment.missing !== 'boolean') throw new Error('Invalid attachment availability.');
    if (attachment.externalPath !== undefined) text(attachment.externalPath, 'external attachment path', 32768);
    if (attachment.managedPath !== undefined) { text(attachment.managedPath, 'managed attachment path', 512, false); if (attachment.managedPath.includes('\\') || attachment.managedPath.startsWith('/') || attachment.managedPath.split('/').some((part: string) => !portableComponent(part))) throw new Error('Unsafe managed attachment path.'); }
    if (attachment.storage === 'managed' && !attachment.managedPath && !attachment.missing) throw new Error('Managed attachment storage reference is missing.');
    if (attachment.storage === 'external' && !attachment.externalPath && !attachment.missing) throw new Error('External attachment reference is missing.');
  }
  const nodeIds = ids(matrix.nodes, 'matrix node');
  const kinds = ['segment', 'quotation', 'source', 'case', 'note', 'chat-excerpt', 'event', 'attachment', 'junction'] as const;
  const refKinds = ['segment', 'case', 'source', 'document', 'event', 'quotation', 'note', 'chat-message', 'attachment'] as const;
  const validateSourceRef = (value: unknown) => { const source = record(value, 'matrix source'); identifier(source.projectId, 'source project ID'); enumeration(source.kind, refKinds, 'source kind'); if (source.entityId !== undefined) text(source.entityId, 'source entity ID', 200, false); if (source.segmentId !== undefined) segmentId(source.segmentId); if (source.attachmentId !== undefined) { identifier(source.attachmentId, 'attachment ID'); if (!attachmentIds.has(source.attachmentId)) throw new Error('Matrix source references an unknown attachment.'); } if (source.start !== undefined) finite(source.start, 'source start'); if (source.end !== undefined) finite(source.end, 'source end'); if (source.start !== undefined && source.end !== undefined && source.end < source.start) throw new Error('Invalid source range.'); if (source.pageNumber !== undefined && (!Number.isInteger(source.pageNumber) || source.pageNumber < 1 || source.pageNumber > 10_000_000)) throw new Error('Invalid PDF page number.'); if (source.textStart !== undefined && (!Number.isSafeInteger(source.textStart) || source.textStart < 0)) throw new Error('Invalid attachment text start.'); if (source.textEnd !== undefined && (!Number.isSafeInteger(source.textEnd) || source.textEnd < 0 || source.textEnd < (source.textStart ?? 0))) throw new Error('Invalid attachment text end.'); if (source.wordIds !== undefined) { array(source.wordIds, 'source word IDs', 100_000); source.wordIds.forEach((id: unknown) => identifier(id, 'word ID')); } if (source.sourceLabel !== undefined) text(source.sourceLabel, 'source label', 4000); if (source.aiGenerated !== undefined && typeof source.aiGenerated !== 'boolean') throw new Error('Invalid AI provenance flag.'); };
  for (const value of matrix.nodes) { const node = record(value, 'matrix node'); enumeration(node.kind, kinds, 'node kind'); text(node.title, 'node title', 4000, false); text(node.text, 'node text', 4_000_000); for (const key of ['x', 'y']) coordinate(node[key], `node ${key}`); for (const key of ['width', 'height']) coordinate(node[key], `node ${key}`, 40, 100_000); if (!/^#[a-fA-F0-9]{6}$/.test(node.color)) throw new Error('Invalid node color.'); if (typeof node.collapsed !== 'boolean') throw new Error('Invalid node collapsed state.'); if (node.attachmentId !== undefined) { identifier(node.attachmentId, 'attachment ID'); if (!attachmentIds.has(node.attachmentId)) throw new Error('Matrix node references an unknown attachment.'); } if (node.kind === 'attachment' && !node.attachmentId) throw new Error('Attachment node is missing its attachment reference.'); if (node.status !== undefined) text(node.status, 'node status', 1000); array(node.tags, 'node tags', 10_000); node.tags.forEach((tag: unknown) => text(tag, 'node tag', 1000)); array(node.sourceLinks, 'node source links', 10_000); node.sourceLinks.forEach((link: unknown) => text(link, 'node source link', 32768)); if (node.contextLens !== undefined) { const lens = record(node.contextLens, 'Context Lens'); if (typeof lens.enabled !== 'boolean' || typeof lens.includeLinkedSegments !== 'boolean' || typeof lens.includeSources !== 'boolean') throw new Error('Invalid Matrix Context Lens snapshot.'); finite(lens.beforeSeconds, 'Context Lens before', 86400); finite(lens.afterSeconds, 'Context Lens after', 86400); } if (node.source !== undefined) validateSourceRef(node.source); text(node.createdAt, 'createdAt', 100); text(node.updatedAt, 'updatedAt', 100); }
  ids(matrix.edges, 'matrix edge');
  for (const value of matrix.edges) { const edge = record(value, 'matrix edge'); identifier(edge.fromNodeId, 'edge source'); identifier(edge.toNodeId, 'edge target'); if (!nodeIds.has(edge.fromNodeId) || !nodeIds.has(edge.toNodeId) || edge.fromNodeId === edge.toNodeId) throw new Error('Matrix edge references an invalid node.'); if (edge.fromSide !== undefined) enumeration(edge.fromSide, ['top', 'right', 'bottom', 'left'], 'edge source side'); if (edge.toSide !== undefined) enumeration(edge.toSide, ['top', 'right', 'bottom', 'left'], 'edge target side'); if (edge.viaNodeIds !== undefined) { array(edge.viaNodeIds, 'edge junctions', 10_000); const seen = new Set<string>(); edge.viaNodeIds.forEach((id: unknown) => { identifier(id, 'junction ID'); if (seen.has(id as string) || !nodeIds.has(id as string) || matrix.nodes.find((node: unknown) => record(node, 'matrix node').id === id && record(node, 'matrix node').kind === 'junction') === undefined) throw new Error('Matrix edge references an invalid junction.'); seen.add(id as string); }); } text(edge.type, 'edge type', 200, false); if (edge.color !== undefined && !/^#[a-fA-F0-9]{6}$/.test(edge.color)) throw new Error('Invalid edge color.'); if (edge.lineStyle !== undefined) enumeration(edge.lineStyle, ['solid', 'dashed', 'dotted'], 'edge line style'); text(edge.notes, 'edge notes', 1_000_000); if (edge.canonicalRelationship !== undefined) { const canonical = record(edge.canonicalRelationship, 'canonical relationship'); identifier(canonical.projectId, 'project ID'); identifier(canonical.relationshipId, 'relationship ID'); } }
  ids(matrix.regions, 'matrix region');
  for (const value of matrix.regions) { const region = record(value, 'matrix region'); text(region.title, 'region title', 4000, false); for (const key of ['x', 'y']) coordinate(region[key], `region ${key}`); for (const key of ['width', 'height']) coordinate(region[key], `region ${key}`, 80, 100_000); if (!/^#[a-fA-F0-9]{6}$/.test(region.color)) throw new Error('Invalid region color.'); coordinate(region.opacity, 'region opacity', 0.05, 1); }
  const timelineIds = ids(matrix.timelines, 'matrix timeline');
  for (const value of matrix.timelines) { const timeline = record(value, 'matrix timeline'); text(timeline.title, 'timeline title', 4000, false); text(timeline.description, 'timeline description', 100_000); if (!Number.isInteger(timeline.startYear) || !Number.isInteger(timeline.endYear) || timeline.startYear < -10_000 || timeline.endYear > 20_000 || timeline.endYear <= timeline.startYear) throw new Error('Invalid Matrix timeline year range.'); coordinate(timeline.zoom, 'timeline zoom', 0.1, 100); coordinate(timeline.scrollLeft, 'timeline scroll', 0, 1e12); array(timeline.events, 'timeline events', 100_000); ids(timeline.events, 'timeline event'); for (const value of timeline.events) { const event = record(value, 'timeline event'); text(event.title, 'timeline event title', 4000, false); text(event.description, 'timeline event description', 1_000_000); text(event.date, 'timeline event date', 100, false); if (event.endDate !== undefined) text(event.endDate, 'timeline event end date', 100); enumeration(event.precision, ['year', 'month', 'day', 'time', 'approximate', 'uncertain'], 'timeline date precision'); array(event.nodeIds, 'timeline event nodes', 100_000); event.nodeIds.forEach((id: unknown) => { identifier(id, 'timeline node ID'); if (!nodeIds.has(id as string)) throw new Error('Timeline event references an invalid Matrix node.'); }); if (event.source !== undefined) validateSourceRef(event.source); } }
  if (matrix.activeTimelineId !== undefined && !timelineIds.has(matrix.activeTimelineId)) throw new Error('Active Matrix timeline was not found.');
  if (typeof matrix.timelineVisible !== 'boolean') throw new Error('Invalid Matrix timeline visibility.');
  const viewport = record(matrix.viewport, 'matrix viewport'); coordinate(viewport.x, 'viewport x'); coordinate(viewport.y, 'viewport y'); coordinate(viewport.zoom, 'viewport zoom', 0.1, 4);
  for (const value of matrix.relationDefinitions) { const definition = record(value, 'matrix relation definition'); identifier(definition.id, 'relation definition ID'); text(definition.label, 'relation label', 1000, false); if (!/^#[a-fA-F0-9]{6}$/.test(definition.color)) throw new Error('Invalid Matrix relation color.'); enumeration(definition.lineStyle, ['solid', 'dashed', 'dotted'], 'line style'); if (typeof definition.directed !== 'boolean') throw new Error('Invalid relationship direction.'); text(definition.description, 'relationship description', 100_000); }
}
export function validateTranscript(value: unknown): asserts value is Transcript {
  const t = record(value, 'transcript'); if (t.version !== 1 || typeof t.complete !== 'boolean') throw new Error('Unsupported transcript schema.');
  enumeration(t.source, ['whisper', 'srt', 'vtt', 'embedded'], 'transcript source'); text(t.language, 'language', 100);
  array(t.words, 'words'); array(t.chunks, 'chunks'); const ids = new Set();
  let previousWordStart = -Infinity, previousWordEnd = -Infinity;
  for (const word of t.words) { const w = record(word); identifier(w.id); if (ids.has(w.id)) throw new Error('Duplicate word ID.'); ids.add(w.id); text(w.text, 'word', 10000); if (w.correctedText !== undefined) text(w.correctedText, 'corrected word', 10000); finite(w.start, 'word start'); finite(w.end, 'word end'); if (w.end < w.start || w.start + .001 < previousWordStart || w.end + .001 < previousWordEnd) throw new Error('Transcript word timestamps are not monotonic.'); previousWordStart = w.start; previousWordEnd = w.end; }
  const wordsById = new Map<string, Transcript['words'][number]>(t.words.map((word: Transcript['words'][number]) => [word.id, word]));
  const chunkIds = new Set<string>(); let previousChunkStart = -Infinity, previousChunkEnd = -Infinity;
  for (const chunk of t.chunks) {
    const c = record(chunk); identifier(c.id); text(c.text, 'chunk text'); finite(c.start, 'chunk start'); finite(c.end, 'chunk end'); array(c.wordIds, 'chunk words');
    if (chunkIds.has(c.id)) throw new Error('Duplicate transcript chunk ID.');
    chunkIds.add(c.id);
    if (c.end < c.start || c.start + .001 < previousChunkStart || c.end + .001 < previousChunkEnd || c.wordIds.some((id: string) => {
      const word = wordsById.get(id);
      return !word || word.start < c.start - .001 || word.end > c.end + .001;
    })) throw new Error('Invalid transcript chunk anchors.');
    previousChunkStart = c.start; previousChunkEnd = c.end;
  }
}
export function validateSource(value: unknown): asserts value is SourceRecord {
  const s = record(value, 'source'); enumeration(s.kind, ['reference', 'copy'], 'media kind');
  for (const key of ['path', 'originalPath']) text(s[key], key, 32768);
  finite(s.duration, 'media duration'); for (const key of ['width', 'height', 'frameRate']) finite(s[key], key, 1_000_000);
  array(s.subtitleStreams ?? [], 'subtitle streams', 10000);
  if (s.playbackMode !== undefined) enumeration(s.playbackMode, ['auto', 'original', 'proxy'], 'playback mode');
}
export function webUrl(value: string): string {
  text(value, 'URL', 8192, false);
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Only credential-free HTTP(S) links are supported.');
  return url.href;
}
export function endpoint(value: string): string {
  text(value, 'URL', 8192, false); let url: URL; try { url = new URL(value); } catch { throw new Error('Invalid HTTP(S) URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('Only credential-free HTTP(S) URLs are supported.');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Remote endpoints require HTTPS; HTTP is supported only for local services.');
  return url.href.replace(/\/+$/, '');
}
export function providerEndpoint(provider: AIProviderId, config: ProviderSafeConfig): string {
  const defaults: Record<string, string> = { 'local-ai': 'http://127.0.0.1:11434/v1', 'openai-api': 'https://api.openai.com/v1', 'anthropic-api': 'https://api.anthropic.com/v1', 'gemini-api': 'https://generativelanguage.googleapis.com/v1beta', 'openai-compatible': 'http://localhost:11434/v1' };
  return endpoint(config.baseUrl || defaults[provider] || 'http://localhost');
}
export function validateProviderConfig(value: unknown): asserts value is ProviderSafeConfig {
  const c = record(value, 'provider configuration');
  for (const key of Object.keys(c)) if (!['model', 'baseUrl', 'executable', 'preset'].includes(key)) throw new Error('Unsupported provider configuration field.');
  if (c.model !== undefined) text(c.model, 'model', 200);
  if (c.executable !== undefined) { text(c.executable, 'executable', 32768, false); if (/[\r\n\0]/.test(c.executable)) throw new Error('Invalid executable.'); }
  if (c.baseUrl) endpoint(c.baseUrl);
  if (c.preset) enumeration(c.preset, ['ollama', 'lm-studio', 'custom'], 'preset');
}
export function inside(root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
export async function safePath(root: string, target: string): Promise<string> {
  root = path.resolve(root); target = path.resolve(target);
  if (!inside(root, target)) throw new Error('Path escapes the project scope.');
  let current = root;
  for (const component of ['', ...path.relative(root, target).split(path.sep).filter(Boolean)]) {
    if (component) current = path.join(current, component);
    try { const stat = await fs.lstat(current); if (stat.isSymbolicLink()) throw new Error('Linked paths are not allowed inside project-owned storage.'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return target;
}
export function portableComponent(value: string): boolean {
  return !!value && value !== '.' && value !== '..' && value === value.normalize('NFC') && Buffer.byteLength(value) <= 120 &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(value) && !/[. ]$/.test(value) && !/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(value);
}
export function portableName(value: string, unique = false): string {
  const name = path.basename(value.replace(/\\/g, '/'));
  const extension = path.extname(name).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 15).replace(/[. ]+$/g,'');
  let base = path.basename(name, path.extname(name)).normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/g, '') || 'evidence';
  while (Buffer.byteLength(base) > 60) base = Array.from(base).slice(0, -1).join('');
  const suffix = unique ? randomUUID() : createHash('sha256').update(name).digest('hex').slice(0, 12);
  return portableComponent(name) && !name.startsWith('.') && !unique ? name : 'file-' + base + '-' + suffix + extension;
}
export function archiveRelative(value: unknown): string {
  text(value, 'archive reference', 512, false);
  if (value.includes('\\') || value.startsWith('/') || /^[a-z]:/i.test(value) || value.split('/').some(p => !portableComponent(p))) throw new Error('Unsafe or non-portable archive reference.');
  return value;
}
export async function readOptionalText(file: string): Promise<string> {
  try { return await fs.readFile(file, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error; }
}
