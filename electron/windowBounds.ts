export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayWorkArea extends WindowBounds {}

const MIN_WIDTH = 800;
const MIN_HEIGHT = 600;
const MAX_DIMENSION = 16_384;

export function parseE2eWindowBounds(value: string | undefined): WindowBounds | undefined {
  if (!value || !/^-?\d+,-?\d+,\d+,\d+$/.test(value)) return undefined;
  const [x, y, width, height] = value.split(',').map(Number);
  if (![x, y, width, height].every(Number.isSafeInteger)) return undefined;
  if (width < MIN_WIDTH || height < MIN_HEIGHT || width > MAX_DIMENSION || height > MAX_DIMENSION) return undefined;
  return { x, y, width, height };
}

export function safeDetachedWindowBounds(requested: Partial<WindowBounds>, availableWorkAreas: readonly DisplayWorkArea[], primaryWorkArea: DisplayWorkArea): WindowBounds {
  const workAreas = availableWorkAreas.length ? availableWorkAreas : [primaryWorkArea];
  const finite = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const width = Math.max(320, Math.min(finite(requested.width, 760), Math.max(...workAreas.map((area) => area.width))));
  const height = Math.max(220, Math.min(finite(requested.height, 560), Math.max(...workAreas.map((area) => area.height))));
  const x = finite(requested.x, primaryWorkArea.x + 50);
  const y = finite(requested.y, primaryWorkArea.y + 50);
  const matching = workAreas.find((area) => x + Math.min(width, 120) > area.x && x < area.x + area.width - 40 && y + 40 > area.y && y < area.y + area.height - 40) ?? primaryWorkArea;
  return {
    x: Math.round(Math.max(matching.x, Math.min(x, matching.x + matching.width - Math.min(width, 120)))),
    y: Math.round(Math.max(matching.y, Math.min(y, matching.y + matching.height - 60))),
    width: Math.round(Math.min(width, matching.width)),
    height: Math.round(Math.min(height, matching.height))
  };
}
