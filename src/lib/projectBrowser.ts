import type { ProjectRecord, ProjectTaxonomy, ResearchWorkspace, Segment, SegmentLink } from '../shared/types';
import { normaliseTagKey, normaliseTagLabel } from '../shared/tags';
import { relationDefinition, statusDefinition } from './taxonomy';

export interface ProjectBrowserSegment {
  segment: Segment;
  connectionCount: number;
  evidenceCount: number;
  hasNotes: boolean;
}

export interface ProjectBrowserConnection {
  link: SegmentLink;
  from?: Segment;
  to?: Segment;
  missingIds: string[];
}

export interface ProjectBrowserEvidence {
  key: string;
  segment: Segment;
  source: Segment['sources'][number];
}

export interface ProjectBrowserTag {
  key: string;
  label: string;
  segments: ProjectBrowserSegment[];
}

export interface ProjectBrowserIndex {
  segments: ProjectBrowserSegment[];
  connections: ProjectBrowserConnection[];
  evidence: ProjectBrowserEvidence[];
  tags: ProjectBrowserTag[];
  segmentById: Map<string, Segment>;
  connectionsBySegment: Map<string, ProjectBrowserConnection[]>;
}

function searchableSegment(item: ProjectBrowserSegment, notes: Record<string, string>): string {
  const segment = item.segment;
  return [segment.id, segment.label ?? '', segment.title, segment.status, segment.tags.join(' '), segment.transcriptSnapshot, notes[segment.id] ?? ''].join('\n').toLowerCase();
}

function searchableConnection(item: ProjectBrowserConnection): string {
  return [item.link.id, item.link.type, item.link.from, item.link.to, item.from?.label ?? '', item.from?.title ?? '', item.to?.label ?? '', item.to?.title ?? '', ...item.missingIds].join('\n').toLowerCase();
}

function searchableEvidence(item: ProjectBrowserEvidence): string {
  return [item.segment.id, item.segment.label ?? '', item.segment.title, item.source.id, item.source.label, item.source.kind, item.source.value].join('\n').toLowerCase();
}

export function buildProjectBrowserIndex(segments: Segment[], links: SegmentLink[], notes: Record<string, string> = {}): ProjectBrowserIndex {
  const segmentById = new Map(segments.map((segment) => [segment.id, segment]));
  const connectionsBySegment = new Map<string, ProjectBrowserConnection[]>();
  const connections = links.map((link) => {
    const from = segmentById.get(link.from); const to = segmentById.get(link.to);
    const connection: ProjectBrowserConnection = { link, from, to, missingIds: [!from ? link.from : '', !to ? link.to : ''].filter(Boolean) };
    for (const id of new Set([link.from, link.to])) {
      const current = connectionsBySegment.get(id) ?? [];
      current.push(connection); connectionsBySegment.set(id, current);
    }
    return connection;
  });
  const ordered = [...segments].sort((left, right) => left.start - right.start || left.end - right.end || left.id.localeCompare(right.id));
  const indexedSegments = ordered.map((segment) => ({
    segment,
    connectionCount: connectionsBySegment.get(segment.id)?.length ?? 0,
    evidenceCount: segment.sources.length,
    hasNotes: Boolean(notes[segment.id]?.trim())
  }));
  const evidence = ordered.flatMap((segment) => segment.sources.map((source) => ({ key: `${segment.id}:${source.id}`, segment, source })));
  const tagMap = new Map<string, ProjectBrowserTag>();
  for (const item of indexedSegments) {
    const segmentTags = new Set<string>();
    for (const rawTag of item.segment.tags) {
      const key = normaliseTagKey(rawTag);
      if (!key || segmentTags.has(key)) continue;
      segmentTags.add(key);
      const current = tagMap.get(key);
      if (current) current.segments.push(item);
      else tagMap.set(key, { key, label: normaliseTagLabel(rawTag), segments: [item] });
    }
  }
  const tags = [...tagMap.values()].sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
  return { segments: indexedSegments, connections, evidence, tags, segmentById, connectionsBySegment };
}

export function filterProjectBrowserIndex(index: ProjectBrowserIndex, query: string, notes: Record<string, string> = {}): Pick<ProjectBrowserIndex, 'segments' | 'connections' | 'evidence' | 'tags'> {
  const normalized = query.normalize('NFKC').trim().toLowerCase();
  if (!normalized) return { segments: index.segments, connections: index.connections, evidence: index.evidence, tags: index.tags };
  return {
    segments: index.segments.filter((item) => searchableSegment(item, notes).includes(normalized)),
    connections: index.connections.filter((item) => searchableConnection(item).includes(normalized)),
    evidence: index.evidence.filter((item) => searchableEvidence(item).includes(normalized)),
    tags: index.tags.flatMap((tag) => {
      if (tag.key.includes(normalized)) return [tag];
      const matching = tag.segments.filter((item) => searchableSegment(item, notes).includes(normalized));
      return matching.length ? [{ ...tag, segments: matching }] : [];
    })
  };
}

export type ProjectBrowserSearchSection = 'cases' | 'segments' | 'tags' | 'relationships' | 'evidence' | 'reports';
export type ProjectBrowserSearchDestination =
  | { kind: 'segment'; id: string }
  | { kind: 'case'; id: string }
  | { kind: 'evidence'; id: string; value?: string }
  | { kind: 'report'; id: string };

export interface ProjectBrowserSearchEntry {
  id: string;
  section: ProjectBrowserSearchSection;
  label: string;
  detail: string;
  searchable: string;
  destination: ProjectBrowserSearchDestination;
}

export interface ProjectBrowserSearchContext {
  project: ProjectRecord;
  index: ProjectBrowserIndex;
  notes: Record<string, string>;
  taxonomy: ProjectTaxonomy;
  research: ResearchWorkspace;
}

export interface ProjectBrowserSearchProvider {
  id: string;
  collect(context: ProjectBrowserSearchContext): ProjectBrowserSearchEntry[];
}

function normalizedSearchable(values: unknown[]): string {
  return values.flat(Infinity).filter((value) => value !== undefined && value !== null).join('\n').normalize('NFKC').toLocaleLowerCase();
}

function entry(input: Omit<ProjectBrowserSearchEntry, 'searchable'>, values: unknown[]): ProjectBrowserSearchEntry {
  return { ...input, searchable: normalizedSearchable([input.label, input.detail, input.section, values]) };
}

export const PROJECT_BROWSER_SEARCH_PROVIDERS: readonly ProjectBrowserSearchProvider[] = [
  {
    id: 'segments', collect: ({ index, notes, taxonomy, project }) => {
      const lanes = new Map(project.lanes.map((lane) => [lane.id, lane.name]));
      return index.segments.map(({ segment }) => {
        const status = statusDefinition(segment.status, taxonomy);
        return entry({ id: `segment:${segment.id}`, section: 'segments', label: segment.label || segment.id, detail: segment.title, destination: { kind: 'segment', id: segment.id } }, [segment.id, segment.title, status.label, status.emoji, segment.tags, segment.transcriptSnapshot, notes[segment.id], lanes.get(segment.laneId), 'Segments']);
      });
    }
  },
  {
    id: 'cases', collect: ({ research }) => research.cases.map((item) => entry({ id: `case:${item.id}`, section: 'cases', label: item.title, detail: item.description || item.status, destination: { kind: 'case', id: item.id } }, [item.id, item.description, item.notes, item.status, item.tags, item.segmentIds, item.evidenceIds, 'Research Cases']))
  },
  {
    id: 'tags', collect: ({ index }) => index.tags.map((item) => entry({ id: `tag:${item.key}`, section: 'tags', label: item.label, detail: `${item.segments.length} segments`, destination: { kind: 'segment', id: item.segments[0]?.segment.id ?? '' } }, [item.key, item.segments.map(({ segment }) => [segment.id, segment.label, segment.title]), 'Tags']))
  },
  {
    id: 'segment-relationships', collect: ({ index, taxonomy }) => index.connections.map((item) => {
      const definition = relationDefinition(item.link.type, taxonomy);
      return entry({ id: `relationship:${item.link.id}`, section: 'relationships', label: definition.label, detail: `${item.from?.label || item.from?.id || item.link.from} → ${item.to?.label || item.to?.id || item.link.to}`, destination: { kind: 'segment', id: item.from?.id ?? item.to?.id ?? '' } }, [item.link.id, item.link.type, item.from?.title, item.to?.title, item.missingIds, 'Relationships']);
    })
  },
  {
    id: 'research-relationships', collect: ({ research }) => research.relationships.map((item) => {
      const definition = research.relationDefinitions.find((value) => value.id === item.type);
      const destination = item.from.kind === 'segment' || item.to.kind === 'segment'
        ? { kind: 'segment' as const, id: item.from.kind === 'segment' ? item.from.id : item.to.id }
        : item.from.kind === 'case' || item.to.kind === 'case'
          ? { kind: 'case' as const, id: item.from.kind === 'case' ? item.from.id : item.to.id }
          : { kind: 'evidence' as const, id: item.from.id };
      return entry({ id: `research-relationship:${item.id}`, section: 'relationships', label: definition?.label ?? item.type, detail: `${item.from.kind}:${item.from.id} → ${item.to.kind}:${item.to.id}`, destination }, [item.id, item.type, definition?.description, item.notes, 'Relationships']);
    })
  },
  {
    id: 'segment-evidence', collect: ({ index }) => index.evidence.map((item) => entry({ id: `evidence:${item.key}`, section: 'evidence', label: item.source.label || item.source.value, detail: `${item.source.kind} · ${item.segment.label || item.segment.id}`, destination: { kind: 'segment', id: item.segment.id } }, [item.source.id, item.source.kind, item.source.value, item.segment.title, 'Sources Evidence']))
  },
  {
    id: 'research-evidence', collect: ({ research }) => research.artifacts.map((item) => entry({ id: `artifact:${item.id}`, section: 'evidence', label: item.label, detail: item.description || item.kind, destination: { kind: 'evidence', id: item.id, value: item.value } }, [item.id, item.kind, item.value, item.description, 'Sources Evidence Documents']))
  },
  {
    id: 'reports', collect: ({ research }) => research.reports.map((item) => entry({ id: `report:${item.id}`, section: 'reports', label: item.title, detail: item.subtitle || `${item.blocks.length} blocks`, destination: { kind: 'report', id: item.id } }, [item.id, item.caseId, item.blocks.map((block) => [block.type, block.text, block.url, block.rows]), 'Reports']))
  },
];

export function buildProjectBrowserSearchEntries(context: ProjectBrowserSearchContext, providers: readonly ProjectBrowserSearchProvider[] = PROJECT_BROWSER_SEARCH_PROVIDERS): ProjectBrowserSearchEntry[] {
  const seen = new Set<string>();
  return providers.flatMap((provider) => provider.collect(context)).filter((value) => {
    if (!value.destination.id || seen.has(value.id)) return false;
    seen.add(value.id);
    return true;
  });
}

export function searchProjectBrowser(entries: readonly ProjectBrowserSearchEntry[], query: string): ProjectBrowserSearchEntry[] {
  const normalized = query.normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu, ' ').trim();
  if (!normalized) return [];
  const terms = normalized.split(' ');
  return entries.filter((value) => terms.every((term) => value.searchable.includes(term)));
}
