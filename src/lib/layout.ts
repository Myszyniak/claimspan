import type { ProjectPanelSizes } from '../shared/types';
import { clamp } from './time';

export const MIN_PROJECT_BROWSER_WIDTH = 280;
export const MAX_PROJECT_BROWSER_WIDTH = 900;
export const MIN_PROJECT_BROWSER_REMAINDER = 700;
export const PROJECT_BROWSER_OVERLAY_BREAKPOINT = 1280;
export const DEFAULT_PANEL_SIZES: ProjectPanelSizes = { playerHeight: 210, laneLabelsWidth: 178, inspectorWidth: 350, codexWidth: 390, transcriptHeight: 160, projectBrowserWidth: 460 };
export const MIN_TIMELINE_WIDTH = 500;
export const MIN_TIMELINE_CONTENT_WIDTH = 260;
export const MIN_TIMELINE_SURFACE_HEIGHT = 220;
export const MIN_TRANSCRIPT_HEIGHT = 100;
export const MIN_PLAYER_HEIGHT = 180;
export const MIN_WORK_AREA_HEIGHT = MIN_TIMELINE_SURFACE_HEIGHT + MIN_PLAYER_HEIGHT;
export const PROJECT_FIXED_ROWS_HEIGHT = 27;

export function maxProjectBrowserWidth(viewportWidth: number): number {
  const width = Number.isFinite(viewportWidth) ? viewportWidth : MIN_PROJECT_BROWSER_WIDTH + MIN_PROJECT_BROWSER_REMAINDER;
  return Math.max(MIN_PROJECT_BROWSER_WIDTH, Math.min(MAX_PROJECT_BROWSER_WIDTH, width - MIN_PROJECT_BROWSER_REMAINDER));
}

export function sourceMediaAspect(width?: number, height?: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || Number(width) <= 0 || Number(height) <= 0) return 16 / 9;
  return clamp(Number(width) / Number(height), .25, 4);
}

export function sourceMediaPreviewWidth(playerHeight: number, sourceWidth?: number, sourceHeight?: number): number {
  // Reserve room for the compact transport row below the media. The lower bound
  // keeps portrait and audio sources useful beside the expanded transcript.
  const innerHeight = Math.max(1, (Number.isFinite(playerHeight) ? playerHeight : DEFAULT_PANEL_SIZES.playerHeight) - 58);
  return clamp(innerHeight * sourceMediaAspect(sourceWidth, sourceHeight), 280, 560);
}

export function normalisePanelSizes(input: Partial<ProjectPanelSizes> | undefined, viewportWidth: number, viewportHeight: number, inspectorOpen: boolean, codexOpen: boolean, projectBrowserOpen = false): ProjectPanelSizes {
  const value = (candidate: number | undefined, fallback: number) => Number.isFinite(candidate) ? Number(candidate) : fallback;
  const safeWidth = Number.isFinite(viewportWidth) ? viewportWidth : 1540;
  const safeHeight = Number.isFinite(viewportHeight) ? viewportHeight : 980;
  const maximumPlayerHeight = Math.max(MIN_PLAYER_HEIGHT, safeHeight - PROJECT_FIXED_ROWS_HEIGHT - MIN_TIMELINE_SURFACE_HEIGHT);
  const next: ProjectPanelSizes = {
    playerHeight: clamp(value(input?.playerHeight, DEFAULT_PANEL_SIZES.playerHeight), MIN_PLAYER_HEIGHT, maximumPlayerHeight),
    laneLabelsWidth: clamp(value(input?.laneLabelsWidth, DEFAULT_PANEL_SIZES.laneLabelsWidth), 120, Math.max(120, Math.min(360, safeWidth * .3))),
    inspectorWidth: clamp(value(input?.inspectorWidth, DEFAULT_PANEL_SIZES.inspectorWidth), 260, 680),
    codexWidth: clamp(value(input?.codexWidth, DEFAULT_PANEL_SIZES.codexWidth), 300, 850),
    transcriptHeight: value(input?.transcriptHeight, DEFAULT_PANEL_SIZES.transcriptHeight),
    projectBrowserWidth: clamp(value(input?.projectBrowserWidth, DEFAULT_PANEL_SIZES.projectBrowserWidth), MIN_PROJECT_BROWSER_WIDTH, maxProjectBrowserWidth(safeWidth))
  };
  next.transcriptHeight = clamp(next.transcriptHeight, MIN_TRANSCRIPT_HEIGHT, Math.max(MIN_TRANSCRIPT_HEIGHT, safeHeight - next.playerHeight - PROJECT_FIXED_ROWS_HEIGHT - MIN_TIMELINE_SURFACE_HEIGHT));
  const browserDocked = projectBrowserOpen && !(inspectorOpen && safeWidth < PROJECT_BROWSER_OVERLAY_BREAKPOINT);
  const minimumSidePanels = (browserDocked ? MIN_PROJECT_BROWSER_WIDTH : 0) + (inspectorOpen ? 260 : 0) + (codexOpen ? 300 : 0);
  const maximumSidePanels = Math.max(minimumSidePanels, safeWidth - MIN_TIMELINE_WIDTH);
  let excess = Math.max(0,
    (browserDocked ? next.projectBrowserWidth : 0) +
    (inspectorOpen ? next.inspectorWidth : 0) +
    (codexOpen ? next.codexWidth : 0) - maximumSidePanels
  );
  if (codexOpen) { const reduction = Math.min(excess, next.codexWidth - 300); next.codexWidth -= reduction; excess -= reduction; }
  if (inspectorOpen) { const reduction = Math.min(excess, next.inspectorWidth - 260); next.inspectorWidth -= reduction; excess -= reduction; }
  if (browserDocked) next.projectBrowserWidth -= Math.min(excess, next.projectBrowserWidth - MIN_PROJECT_BROWSER_WIDTH);
  const sidePanelWidth = (browserDocked ? next.projectBrowserWidth : 0) + (inspectorOpen ? next.inspectorWidth : 0) + (codexOpen ? next.codexWidth : 0);
  const timelineWidth = Math.max(MIN_TIMELINE_WIDTH, safeWidth - sidePanelWidth);
  next.laneLabelsWidth = Math.min(next.laneLabelsWidth, Math.max(120, timelineWidth - MIN_TIMELINE_CONTENT_WIDTH));
  return Object.fromEntries(Object.entries(next).map(([key, size]) => [key, Math.round(size)])) as unknown as ProjectPanelSizes;
}

export function samePanelSizes(left: ProjectPanelSizes, right: ProjectPanelSizes): boolean { return (Object.keys(DEFAULT_PANEL_SIZES) as Array<keyof ProjectPanelSizes>).every((key) => left[key] === right[key]); }
