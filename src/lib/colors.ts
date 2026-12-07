import type { ProjectTaxonomy, RelationType } from '../shared/types';
import { relationDefinition } from './taxonomy';

export const DEFAULT_SEGMENT_COLOR = '#76553b';

export const SEGMENT_COLORS = [
  '#76553b',
  '#59657b',
  '#69558c',
  '#8a5a44',
  '#7a6537',
  '#3f7652',
  '#7b4551',
  '#4d5b6a'
] as const;

export function relationColor(type: RelationType, custom?: string, taxonomy?: Partial<ProjectTaxonomy>): string {
  return custom || relationDefinition(type, taxonomy).color;
}

export function storedRelationColor(type: RelationType, color: string | undefined, customColor: boolean | undefined, taxonomy?: Partial<ProjectTaxonomy>): string {
  const legacyDefault = relationDefinition(type).color;
  const isCustom = customColor === true || (customColor === undefined && Boolean(color) && color !== legacyDefault);
  return relationColor(type, isCustom ? color : undefined, taxonomy);
}
