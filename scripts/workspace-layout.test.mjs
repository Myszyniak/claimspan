import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activateWorkspacePanel,
  allWorkspacePanelIds,
  detachWorkspacePanel,
  dockWorkspacePanel,
  floatWorkspacePanel,
  matrixWorkspaceDefault,
  minimizeWorkspacePanel,
  normaliseWorkspaceLayout,
  previewWorkspaceDock,
  projectWorkspaceDefault,
  resizeWorkspaceSplit,
  workspaceDockEdgeAtPoint,
  workspaceDockSplitRatio,
  workspaceNodeMinimumSize,
  workspacePanelIds
} from '../dist-electron/src/lib/workspaceLayout.js';

const panels = ['timeline', 'media-player', 'transcript', 'project-browser', 'inspector', 'research-chat', 'evidence-matrix'];

test('project workspace default places each real panel exactly once', () => {
  const layout = projectWorkspaceDefault(panels);
  assert.deepEqual([...allWorkspacePanelIds(layout)].sort(), [...panels].sort());
  assert.equal(new Set(workspacePanelIds(layout.root)).size, panels.length);
});

test('dock operations remove previous placement and preserve one canonical panel', () => {
  let layout = projectWorkspaceDefault(panels);
  layout = dockWorkspacePanel(layout, 'media-player', 'research-chat', 'tab');
  layout = dockWorkspacePanel(layout, 'media-player', 'timeline', 'left');
  assert.equal(allWorkspacePanelIds(layout).filter((id) => id === 'media-player').length, 1);
});

test('every docking edge, missing targets, and repeated moves keep a valid nested layout', () => {
  for (const edge of ['left', 'right', 'top', 'bottom', 'tab']) {
    let layout = projectWorkspaceDefault(panels);
    for (let index = 0; index < 20; index += 1) layout = dockWorkspacePanel(layout, 'transcript', index % 2 ? 'timeline' : 'missing-target', edge);
    assert.deepEqual([...allWorkspacePanelIds(layout)].sort(), [...panels].sort(), `${edge} docking must preserve every panel once`);
    assert.equal(allWorkspacePanelIds(layout).filter((id) => id === 'transcript').length, 1);
  }
});

test('activating a panel selects its existing tab without moving or duplicating it', () => {
  const layout = projectWorkspaceDefault(panels);
  const next = activateWorkspacePanel(layout, 'inspector');
  assert.equal(allWorkspacePanelIds(next).filter((id) => id === 'inspector').length, 1);
  const findActive = (node) => node?.type === 'tabs' && node.panels.includes('inspector') ? node.active : node?.type === 'split' ? findActive(node.first) ?? findActive(node.second) : undefined;
  assert.equal(findActive(next.root), 'inspector');
});

test('floating, detached, and minimized modes are mutually exclusive', () => {
  let layout = projectWorkspaceDefault(panels);
  layout = floatWorkspacePanel(layout, 'transcript', { x: 20, y: 30, width: 700, height: 500 });
  assert.equal(layout.floating[0].id, 'transcript');
  layout = detachWorkspacePanel(layout, 'transcript', { x: -900, y: 40, width: 800, height: 600 });
  assert.equal(layout.floating.length, 0);
  assert.equal(layout.detached[0].bounds.x, -900);
  layout = minimizeWorkspacePanel(layout, 'transcript');
  assert.equal(layout.detached.length, 0);
  assert.deepEqual(layout.minimized, ['transcript']);
  assert.equal(allWorkspacePanelIds(layout).filter((id) => id === 'transcript').length, 1);
});

test('layout validation rejects duplicates, unknown panels, bad ratios, and missing panels', () => {
  const fallback = projectWorkspaceDefault(panels);
  const malformed = {
    version: 1,
    updatedAt: 'invalid-but-non-fatal',
    root: { type: 'split', id: 'bad', direction: 'horizontal', ratio: 9, first: { type: 'panel', id: 'timeline' }, second: { type: 'tabs', id: 'tabs', panels: ['timeline', 'unknown'], active: 'unknown' } },
    floating: [{ id: 'timeline', bounds: { x: 0, y: 0, width: 1, height: 1 } }],
    detached: [],
    minimized: []
  };
  const layout = normaliseWorkspaceLayout(malformed, panels, fallback);
  assert.deepEqual([...allWorkspacePanelIds(layout)].sort(), [...panels].sort());
  assert.equal(allWorkspacePanelIds(layout).filter((id) => id === 'timeline').length, 1);
  assert.equal(layout.floating.length, 0);
});

test('split ratios are clamped to usable limits', () => {
  const layout = projectWorkspaceDefault(panels);
  assert.equal(layout.root?.type, 'split');
  if (layout.root?.type !== 'split') return;
  const narrow = resizeWorkspaceSplit(layout, layout.root.id, -.5);
  const wide = resizeWorkspaceSplit(layout, layout.root.id, 2);
  assert.equal(narrow.root?.type === 'split' ? narrow.root.ratio : 0, .12);
  assert.equal(wide.root?.type === 'split' ? wide.root.ratio : 0, .88);
});

test('matrix layout remains a single portable dockable panel', () => {
  const layout = matrixWorkspaceDefault();
  assert.deepEqual(allWorkspacePanelIds(layout), ['evidence-matrix']);
});

test('pointer intent uses narrow boundaries, central tab grouping, and edge hysteresis', () => {
  const bounds = { x: 100, y: 80, width: 800, height: 500 };
  assert.equal(workspaceDockEdgeAtPoint({ x: 108, y: 300 }, bounds), 'left');
  assert.equal(workspaceDockEdgeAtPoint({ x: 892, y: 300 }, bounds), 'right');
  assert.equal(workspaceDockEdgeAtPoint({ x: 500, y: 88 }, bounds), 'top');
  assert.equal(workspaceDockEdgeAtPoint({ x: 500, y: 572 }, bounds), 'bottom');
  assert.equal(workspaceDockEdgeAtPoint({ x: 500, y: 330 }, bounds), 'tab');
  assert.equal(workspaceDockEdgeAtPoint({ x: 500, y: 92 }, bounds, undefined, 28), 'tab', 'tab strip must group without a central overlay');
  assert.equal(workspaceDockEdgeAtPoint({ x: 217, y: 330 }, bounds, 'left'), 'left', 'a small boundary movement must not flicker to another target');
  assert.equal(workspaceDockEdgeAtPoint({ x: 99, y: 330 }, bounds), null, 'application chrome and outside regions are not dock targets');
});

test('live reflow derives split space from pointer position and minimum dimensions', () => {
  const target = { width: 1000, height: 700 };
  const incoming = { width: 260, height: 180 };
  const existing = { width: 420, height: 240 };
  assert.equal(workspaceDockSplitRatio('left', target, .3, incoming, existing), .3);
  assert.equal(workspaceDockSplitRatio('right', target, .3, incoming, existing), .7);
  assert.equal(workspaceDockSplitRatio('top', target, .05, incoming, existing), 180 / 700, 'incoming size is raised to its real minimum');
  assert.equal(workspaceDockSplitRatio('left', { width: 600, height: 700 }, .4, { width: 320, height: 180 }, { width: 320, height: 180 }), null, 'impossible splits are rejected');
});

test('preview layout reflows without mutating committed state and can be cancelled losslessly', () => {
  const layout = projectWorkspaceDefault(panels);
  const snapshot = structuredClone(layout);
  const minimums = Object.fromEntries(panels.map((id) => [id, { width: id === 'timeline' ? 520 : 220, height: id === 'timeline' ? 220 : 140 }]));
  const preview = previewWorkspaceDock(layout, 'research-chat', 'timeline', 'left', {
    targetSize: { width: 1200, height: 700 }, draggedSize: { width: 380, height: 600 }, panelMinimums: minimums, desiredIncomingRatio: .28
  });
  assert.ok(preview);
  assert.deepEqual(layout, snapshot, 'pointer movement must never overwrite the saved tree');
  assert.deepEqual([...allWorkspacePanelIds(preview)].sort(), [...panels].sort());
  assert.deepEqual(layout, snapshot, 'discarding the preview is an exact Escape cancellation');
});

test('insufficient edge space falls back cleanly while tab grouping remains valid', () => {
  const layout = projectWorkspaceDefault(panels);
  const minimums = Object.fromEntries(panels.map((id) => [id, { width: 360, height: 220 }]));
  assert.equal(previewWorkspaceDock(layout, 'inspector', 'timeline', 'right', {
    targetSize: { width: 600, height: 500 }, draggedSize: { width: 400, height: 400 }, panelMinimums: minimums, desiredIncomingRatio: .4
  }), null);
  const grouped = previewWorkspaceDock(layout, 'inspector', 'timeline', 'tab', {
    targetSize: { width: 600, height: 500 }, draggedSize: { width: 400, height: 400 }, panelMinimums: minimums, tabIndex: 0
  });
  assert.ok(grouped);
  const containing = (node) => node?.type === 'tabs' && node.panels.includes('timeline') ? node : node?.type === 'split' ? containing(node.first) ?? containing(node.second) : undefined;
  assert.deepEqual(containing(grouped.root)?.panels.slice(0, 2), ['inspector', 'timeline']);
});

test('existing tab groups can be reordered without remounting or duplicating a panel identity', () => {
  const layout = projectWorkspaceDefault(panels);
  const reordered = dockWorkspacePanel(layout, 'transcript', 'media-player', 'tab', { tabIndex: 0 });
  const containing = (node) => node?.type === 'tabs' && node.panels.includes('media-player') ? node : node?.type === 'split' ? containing(node.first) ?? containing(node.second) : undefined;
  assert.deepEqual(containing(reordered.root)?.panels, ['transcript', 'media-player']);
  assert.equal(allWorkspacePanelIds(reordered).filter((id) => id === 'transcript').length, 1);
});

test('small and ultrawide preview geometry selects only layouts that satisfy panel constraints', () => {
  const layout = projectWorkspaceDefault(panels);
  const minimums = Object.fromEntries(panels.map((id) => [id, { width: id === 'timeline' ? 520 : 280, height: id === 'research-chat' ? 340 : 220 }]));
  const small = previewWorkspaceDock(layout, 'research-chat', 'timeline', 'left', {
    targetSize: { width: 760, height: 620 }, draggedSize: { width: 340, height: 500 }, panelMinimums: minimums, desiredIncomingRatio: .28
  });
  assert.equal(small, null, 'a narrow leaf cannot hide either constrained panel');
  for (const edge of ['left', 'right', 'top', 'bottom']) {
    const wide = previewWorkspaceDock(layout, 'research-chat', 'timeline', edge, {
      targetSize: { width: 2560, height: 1200 }, draggedSize: { width: 430, height: 520 }, panelMinimums: minimums, desiredIncomingRatio: .22
    });
    assert.ok(wide, `ultrawide ${edge} preview must remain valid`);
    assert.deepEqual([...allWorkspacePanelIds(wide).sort()], [...panels].sort());
  }
});

test('nested minimum-size calculation is local and direction aware', () => {
  const layout = projectWorkspaceDefault(panels);
  const minimums = Object.fromEntries(panels.map((id) => [id, { width: 200, height: 100 }]));
  assert.ok(layout.root);
  const size = workspaceNodeMinimumSize(layout.root, minimums);
  assert.ok(size.width >= 405);
  assert.ok(size.height >= 205);
});

test('repeated live-preview calculations remain bounded and canonical', () => {
  const layout = projectWorkspaceDefault(panels);
  const minimums = Object.fromEntries(panels.map((id) => [id, { width: 180, height: 120 }]));
  const started = performance.now();
  let preview;
  for (let index = 0; index < 5_000; index += 1) {
    preview = previewWorkspaceDock(layout, 'research-chat', index % 2 ? 'timeline' : 'project-browser', index % 3 ? 'left' : 'bottom', {
      targetSize: { width: 1400, height: 850 }, draggedSize: { width: 360, height: 500 }, panelMinimums: minimums, desiredIncomingRatio: .2 + index % 40 / 100
    });
  }
  const elapsed = performance.now() - started;
  assert.ok(preview);
  assert.deepEqual([...allWorkspacePanelIds(preview)].sort(), [...panels].sort());
  assert.ok(elapsed < 2_000, `5,000 previews took ${elapsed.toFixed(1)} ms`);
});
