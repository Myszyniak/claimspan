import type { ProjectTaxonomy, RelationDefinition, RelationType, SegmentStatus, StatusDefinition } from '../shared/types';

export const DEFAULT_STATUS_DEFINITIONS: readonly StatusDefinition[] = [
  { id: 'Unreviewed', label: 'Unreviewed', emoji: '🕓', color: '#8994a2' },
  { id: 'Researching', label: 'Researching', emoji: '🔎', color: '#4f86ad' },
  { id: 'Verified', label: 'Verified', emoji: '✅', color: '#4f8a5b' },
  { id: 'False', label: 'False', emoji: '❌', color: '#b04f59' },
  { id: 'Misleading', label: 'Misleading', emoji: '⚠️', color: '#b6813f' },
  { id: 'Unverified', label: 'Unverified', emoji: '❔', color: '#6f7783' }
];

export const DEFAULT_RELATION_DEFINITIONS: readonly RelationDefinition[] = [
  { id: 'Related', label: 'Related', color: '#94602f' },
  { id: 'Supports', label: 'Supports', color: '#4f8a5b' },
  { id: 'Contradicts', label: 'Contradicts', color: '#b04f59' },
  { id: 'Same claim / continuation', label: 'Same claim / continuation', color: '#735f9d' }
];

function validColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

export function normaliseProjectTaxonomy(input?: Partial<ProjectTaxonomy>): ProjectTaxonomy {
  const statuses = (Array.isArray(input?.statuses) && input.statuses.length ? input.statuses : DEFAULT_STATUS_DEFINITIONS).slice(0, 200);
  const relations = (Array.isArray(input?.relations) && input.relations.length ? input.relations : DEFAULT_RELATION_DEFINITIONS).slice(0, 200);
  const retiredStatuses = (Array.isArray(input?.retiredStatuses) ? input.retiredStatuses : []).slice(0, 200);
  const retiredRelations = (Array.isArray(input?.retiredRelations) ? input.retiredRelations : []).slice(0, 200);
  const uniqueStatuses = new Map<string, StatusDefinition>();
  const uniqueRelations = new Map<string, RelationDefinition>();
  const uniqueRetiredStatuses = new Map<string, StatusDefinition>();
  const uniqueRetiredRelations = new Map<string, RelationDefinition>();
  const statusValue = (item: StatusDefinition, index: number): StatusDefinition | null => {
    const id = String(item?.id || `status-${index + 1}`).trim().slice(0, 200); if (!id) return null;
    return { id, label: (String(item.label || id).trim() || id).slice(0, 200), emoji: (String(item.emoji || '•').trim() || '•').slice(0, 100), color: validColor(item.color, '#8994a2') };
  };
  const relationValue = (item: RelationDefinition, index: number): RelationDefinition | null => {
    const id = String(item?.id || `relation-${index + 1}`).trim().slice(0, 200); if (!id) return null;
    return { id, label: (String(item.label || id).trim() || id).slice(0, 200), color: validColor(item.color, '#94602f') };
  };
  statuses.forEach((item, index) => { const value = statusValue(item, index); if (value && !uniqueStatuses.has(value.id)) uniqueStatuses.set(value.id, value); });
  relations.forEach((item, index) => { const value = relationValue(item, index); if (value && !uniqueRelations.has(value.id)) uniqueRelations.set(value.id, value); });
  retiredStatuses.forEach((item, index) => { const value = statusValue(item, index); if (value && !uniqueStatuses.has(value.id) && !uniqueRetiredStatuses.has(value.id)) uniqueRetiredStatuses.set(value.id, value); });
  retiredRelations.forEach((item, index) => { const value = relationValue(item, index); if (value && !uniqueRelations.has(value.id) && !uniqueRetiredRelations.has(value.id)) uniqueRetiredRelations.set(value.id, value); });
  return {
    statuses: uniqueStatuses.size ? [...uniqueStatuses.values()] : DEFAULT_STATUS_DEFINITIONS.map((item) => ({ ...item })),
    relations: uniqueRelations.size ? [...uniqueRelations.values()] : DEFAULT_RELATION_DEFINITIONS.map((item) => ({ ...item })),
    retiredStatuses: [...uniqueRetiredStatuses.values()],
    retiredRelations: [...uniqueRetiredRelations.values()]
  };
}

export function mergeProjectTaxonomies(...inputs: Array<Partial<ProjectTaxonomy> | undefined>): ProjectTaxonomy {
  const merged = normaliseProjectTaxonomy(inputs[0]);
  for (const input of inputs.slice(1)) {
    if (!input) continue;
    const next = normaliseProjectTaxonomy(input);
    const statusIds = new Set([...merged.statuses, ...(merged.retiredStatuses ?? [])].map((item) => item.id));
    const relationIds = new Set([...merged.relations, ...(merged.retiredRelations ?? [])].map((item) => item.id));
    for (const item of next.statuses) if (!statusIds.has(item.id) && merged.statuses.length < 200) { merged.statuses.push(item); statusIds.add(item.id); }
    for (const item of next.retiredStatuses ?? []) if (!statusIds.has(item.id) && (merged.retiredStatuses?.length ?? 0) < 200) { (merged.retiredStatuses ??= []).push(item); statusIds.add(item.id); }
    for (const item of next.relations) if (!relationIds.has(item.id) && merged.relations.length < 200) { merged.relations.push(item); relationIds.add(item.id); }
    for (const item of next.retiredRelations ?? []) if (!relationIds.has(item.id) && (merged.retiredRelations?.length ?? 0) < 200) { (merged.retiredRelations ??= []).push(item); relationIds.add(item.id); }
  }
  return normaliseProjectTaxonomy(merged);
}

export function statusDefinition(status: SegmentStatus, taxonomy?: Partial<ProjectTaxonomy>): StatusDefinition {
  const definitions = taxonomy?.statuses?.length ? [...taxonomy.statuses, ...(taxonomy.retiredStatuses ?? [])] : DEFAULT_STATUS_DEFINITIONS;
  return definitions.find((item) => item.id === status) ?? { id: status, label: status, emoji: '•', color: '#8994a2' };
}

export function relationDefinition(type: RelationType, taxonomy?: Partial<ProjectTaxonomy>): RelationDefinition {
  const definitions = taxonomy?.relations?.length ? [...taxonomy.relations, ...(taxonomy.retiredRelations ?? [])] : DEFAULT_RELATION_DEFINITIONS;
  return definitions.find((item) => item.id === type) ?? { id: type, label: type, color: '#94602f' };
}
