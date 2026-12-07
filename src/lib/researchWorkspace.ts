import type { EvidenceArtifact, EvidenceRelationDefinition, ReportBlock, ResearchEntityRef, ResearchWorkspace, Segment } from '../shared/types';

export const DEFAULT_EVIDENCE_RELATIONS: EvidenceRelationDefinition[] = [
  { id: 'supports', label: 'Supports', color: '#4f7a5a', lineStyle: 'solid', directed: true, description: 'Provides evidence supporting the target.' },
  { id: 'contradicts', label: 'Contradicts', color: '#9a5548', lineStyle: 'dashed', directed: true, description: 'Presents conflicting evidence without automatically classifying either claim as false.' },
  { id: 'clarifies', label: 'Clarifies', color: '#6c6489', lineStyle: 'solid', directed: true, description: 'Adds detail or context to the target.' },
  { id: 'repeats', label: 'Repeats', color: '#786a4a', lineStyle: 'dotted', directed: false, description: 'Restates substantially the same information.' },
  { id: 'references', label: 'References', color: '#58718c', lineStyle: 'dashed', directed: true, description: 'Explicitly refers to the target.' },
  { id: 'related-to', label: 'Related to', color: '#6b6f76', lineStyle: 'solid', directed: false, description: 'Has a researcher-defined non-causal relationship.' }
];

export function emptyResearchWorkspace(): ResearchWorkspace {
  return {
    version: 1,
    cases: [],
    artifacts: [],
    relationships: [],
    relationDefinitions: DEFAULT_EVIDENCE_RELATIONS.map((item) => ({ ...item })),
    reports: [],
    missingSegmentIds: [],
    events: []
  };
}

export function normaliseResearchWorkspace(value?: Partial<ResearchWorkspace> | null): ResearchWorkspace {
  const fallback = emptyResearchWorkspace();
  if (!value || value.version !== 1) return fallback;
  const definitions = Array.isArray(value.relationDefinitions) ? value.relationDefinitions : [];
  const known = new Set(definitions.map((item) => item.id));
  return {
    version: 1,
    cases: Array.isArray(value.cases) ? value.cases.map((item) => ({ ...item, notes: item.notes ?? '', color: item.color ?? '#94602f', status: item.status ?? 'Open', tags: item.tags ?? [] })) : [],
    artifacts: Array.isArray(value.artifacts) ? value.artifacts : [],
    relationships: Array.isArray(value.relationships) ? value.relationships : [],
    relationDefinitions: [...definitions.map((item) => ({ ...item, lineStyle: item.lineStyle ?? 'solid' as const, directed: item.directed ?? true, description: item.description ?? '' })), ...fallback.relationDefinitions.filter((item) => !known.has(item.id))],
    reports: Array.isArray(value.reports) ? value.reports : [],
    missingSegmentIds: Array.isArray(value.missingSegmentIds) ? value.missingSegmentIds : [],
    events: Array.isArray(value.events) ? value.events.map((item) => ({ ...item, notes: item.notes ?? '' })) : []
  };
}

export function entityKey(value: ResearchEntityRef): string { return `${value.kind}:${value.id}`; }

/** Preserve historical references while explicitly marking sources that no longer resolve. */
export function withMissingResearchSegments(workspace: ResearchWorkspace, activeIds: ReadonlySet<string>): ResearchWorkspace {
  const referenced = new Set<string>();
  const ref = (value?: ResearchEntityRef) => { if (value?.kind === 'segment') referenced.add(value.id); };
  for (const item of workspace.cases) for (const id of item.segmentIds) referenced.add(id);
  for (const item of workspace.relationships) { ref(item.from); ref(item.to); }
  for (const item of workspace.reports) for (const block of item.blocks) ref(block.evidenceRef);
  for (const item of workspace.events) { item.sourceRefs.forEach(ref); item.segmentIds.forEach(id => referenced.add(id)); }
  return { ...workspace, missingSegmentIds: [...referenced].filter(id => !activeIds.has(id)).sort() };
}

function isEntity(ref: ResearchEntityRef | undefined, target: ResearchEntityRef): boolean {
  return Boolean(ref && ref.kind === target.kind && ref.id === target.id);
}

function withoutEvidenceRef(block: ReportBlock, target: ResearchEntityRef): ReportBlock {
  if (!isEntity(block.evidenceRef, target)) return block;
  const { evidenceRef: _removed, ...remaining } = block;
  return remaining;
}

function retainedRelationshipIds(workspace: ResearchWorkspace, target: ResearchEntityRef): { relationships: ResearchWorkspace['relationships']; ids: Set<string> } {
  const relationships = workspace.relationships.filter((item) => !isEntity(item.from, target) && !isEntity(item.to, target));
  return { relationships, ids: new Set(relationships.map((item) => item.id)) };
}

export function removeResearchCase(workspace: ResearchWorkspace, caseId: string, updatedAt = new Date().toISOString()): ResearchWorkspace {
  if (!workspace.cases.some((item) => item.id === caseId)) return workspace;
  const target: ResearchEntityRef = { kind: 'case', id: caseId };
  const retained = retainedRelationshipIds(workspace, target);
  return {
    ...workspace,
    cases: workspace.cases
      .filter((item) => item.id !== caseId)
      .map((item) => {
        const relationshipIds = item.relationshipIds.filter((id) => retained.ids.has(id));
        return relationshipIds.length === item.relationshipIds.length ? item : { ...item, relationshipIds, updatedAt };
      }),
    relationships: retained.relationships,
    reports: workspace.reports.map((item) => {
      const blocks = item.blocks.map((block) => withoutEvidenceRef(block, target));
      const changed = item.caseId === caseId || blocks.some((block, index) => block !== item.blocks[index]);
      if (!changed) return item;
      if (item.caseId !== caseId) return { ...item, blocks, updatedAt };
      const { caseId: _removed, ...remaining } = item;
      return { ...remaining, blocks, updatedAt };
    }),
    events: workspace.events.map((item) => {
      const caseIds = item.caseIds.filter((id) => id !== caseId);
      const sourceRefs = item.sourceRefs.filter((ref) => !isEntity(ref, target));
      return caseIds.length === item.caseIds.length && sourceRefs.length === item.sourceRefs.length ? item : { ...item, caseIds, sourceRefs, updatedAt };
    })
  };
}

export function removeResearchArtifact(workspace: ResearchWorkspace, artifact: Pick<EvidenceArtifact, 'id' | 'kind'>, updatedAt = new Date().toISOString()): ResearchWorkspace {
  if (!workspace.artifacts.some((item) => item.id === artifact.id && item.kind === artifact.kind)) return workspace;
  const target: ResearchEntityRef = { kind: artifact.kind, id: artifact.id };
  const retained = retainedRelationshipIds(workspace, target);
  return {
    ...workspace,
    artifacts: workspace.artifacts.filter((item) => item.id !== artifact.id || item.kind !== artifact.kind),
    relationships: retained.relationships,
    cases: workspace.cases.map((item) => {
      const evidenceIds = item.evidenceIds.filter((id) => id !== artifact.id);
      const relationshipIds = item.relationshipIds.filter((id) => retained.ids.has(id));
      return evidenceIds.length === item.evidenceIds.length && relationshipIds.length === item.relationshipIds.length ? item : { ...item, evidenceIds, relationshipIds, updatedAt };
    }),
    reports: workspace.reports.map((item) => {
      const blocks = item.blocks.map((block) => withoutEvidenceRef(block, target));
      return blocks.some((block, index) => block !== item.blocks[index]) ? { ...item, blocks, updatedAt } : item;
    }),
    events: workspace.events.map((item) => {
      const sourceRefs = item.sourceRefs.filter((ref) => !isEntity(ref, target));
      return sourceRefs.length === item.sourceRefs.length ? item : { ...item, sourceRefs, updatedAt };
    })
  };
}

export function researchEntityLabel(workspace: ResearchWorkspace, segments: Segment[], ref: ResearchEntityRef): string {
  if (ref.kind === 'segment') {
    const segment = segments.find((item) => item.id === ref.id);
    return segment ? segment.label?.trim() || segment.title || ref.id : `Missing segment · ${ref.id}`;
  }
  if (ref.kind === 'case') return workspace.cases.find((item) => item.id === ref.id)?.title || ref.id;
  if (ref.kind === 'event') return workspace.events.find((item) => item.id === ref.id)?.title || ref.id;
  return workspace.artifacts.find((item) => item.id === ref.id && item.kind === ref.kind)?.label || ref.id;
}

export function contextLensRange(segment: Segment, duration: number): { start: number; end: number } {
  const lens = segment.contextLens;
  if (!lens?.enabled) return { start: segment.start, end: segment.end };
  return {
    start: Math.max(0, segment.start - Math.max(0, lens?.beforeSeconds ?? 0)),
    end: Math.min(duration, segment.end + Math.max(0, lens?.afterSeconds ?? 0))
  };
}
