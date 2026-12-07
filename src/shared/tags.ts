export function normaliseTagLabel(value: string): string {
  return value.normalize('NFKC').trim();
}

export function normaliseTagKey(value: string): string {
  return normaliseTagLabel(value).toLowerCase();
}

export function uniqueTags(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const label = normaliseTagLabel(value);
    const key = normaliseTagKey(label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(label);
  }
  return result;
}
