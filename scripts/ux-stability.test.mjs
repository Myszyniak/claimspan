import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (...parts) => readFileSync(path.join(root, ...parts), 'utf8');
const { searchTranscript, transcriptSearchIndex } = require('../dist-electron/src/lib/transcriptSearch.js');
const { buildProjectBrowserIndex, buildProjectBrowserSearchEntries, searchProjectBrowser } = require('../dist-electron/src/lib/projectBrowser.js');
const { normalisePanelSizes, PROJECT_BROWSER_OVERLAY_BREAKPOINT } = require('../dist-electron/src/lib/layout.js');
const { normaliseProjectTaxonomy } = require('../dist-electron/src/lib/taxonomy.js');
const { renderEvidenceReport } = require('../dist-electron/electron/report.js');
const { parseE2eWindowBounds, safeDetachedWindowBounds } = require('../dist-electron/electron/windowBounds.js');
const { hasActiveProjectJob, startProjectJob } = require('../dist-electron/electron/ownership.js');
const { proxyFailureMessage } = require('../dist-electron/electron/media.js');
const { ProcessExitError } = require('../dist-electron/electron/process.js');

test('active proxy ownership is distinguishable from an interrupted building marker', () => {
  const projectPath = path.join(root, '.e2e-proxy-ownership-fixture');
  const job = startProjectJob(projectPath, 'proxy', () => undefined);
  assert.equal(hasActiveProjectJob(projectPath, 'proxy'), true);
  assert.equal(hasActiveProjectJob(projectPath, 'waveform'), false);
  job.finish();
  assert.equal(hasActiveProjectJob(projectPath, 'proxy'), false);
});

test('forced proxy process termination is presented as an actionable interruption', () => {
  const message = proxyFailureMessage(new ProcessExitError(null, '', 'raw ffmpeg diagnostics', 'SIGKILL'));
  assert.match(message, /interrupted before completion/i);
  assert.match(message, /original Source Media is unchanged/i);
  assert.doesNotMatch(message, /raw ffmpeg diagnostics/i);
});

test('E2E window placement accepts complete display bounds and rejects unsafe input', () => {
  assert.deepEqual(parseE2eWindowBounds('0,0,1080,1920'), { x: 0, y: 0, width: 1080, height: 1920 });
  assert.deepEqual(parseE2eWindowBounds('-1920,0,1920,1080'), { x: -1920, y: 0, width: 1920, height: 1080 });
  assert.equal(parseE2eWindowBounds(undefined), undefined);
  assert.deepEqual(parseE2eWindowBounds('0,0,1036,1860'), { x: 0, y: 0, width: 1036, height: 1860 });
  assert.equal(parseE2eWindowBounds('0,0,700,500'), undefined);
  assert.equal(parseE2eWindowBounds('0,0,1080,1920,unexpected'), undefined);
  assert.equal(parseE2eWindowBounds('0,0,Infinity,1920'), undefined);
});

test('detached windows support negative coordinates and recover from disconnected displays', () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1040 };
  const portraitLeft = { x: -1080, y: -200, width: 1080, height: 1920 };
  assert.deepEqual(safeDetachedWindowBounds({ x: -1000, y: -120, width: 720, height: 900 }, [primary, portraitLeft], primary), { x: -1000, y: -120, width: 720, height: 900 });
  assert.deepEqual(safeDetachedWindowBounds({ x: 9000, y: 8000, width: 760, height: 560 }, [primary, portraitLeft], primary), { x: 1800, y: 980, width: 760, height: 560 });
  assert.deepEqual(safeDetachedWindowBounds({ x: -900, y: -100, width: 5000, height: 5000 }, [primary, portraitLeft], primary), { x: -900, y: -100, width: 1080, height: 1920 });
});

function word(id, text, start) {
  return { id, text, start, end: start + .4 };
}

test('transcript search supports Unicode, phrases, repeated matches, and timestamp provenance', () => {
  const words = [
    word('w1', 'Zażółć', 1), word('w2', 'gęślą', 2), word('w3', 'jaźń', 3),
    word('w4', 'ΔΟΚΙΜΗ', 4), word('w5', 'δεδομενα', 5), word('w6', 'Zażółć', 6),
  ];
  const polish = searchTranscript(words, '  ZAŻÓŁĆ   gęślą ');
  assert.equal(polish.length, 1);
  assert.deepEqual({ startWord: polish[0].startWord, endWord: polish[0].endWord, start: polish[0].start, end: polish[0].end }, { startWord: 0, endWord: 1, start: 1, end: 2.4 });
  const greek = searchTranscript(words, 'δοκιμη δεδομενα');
  assert.equal(greek.length, 1);
  assert.equal(greek[0].start, 4);
  assert.equal(searchTranscript(words, 'zażółć').length, 2);
  assert.strictEqual(transcriptSearchIndex(words), transcriptSearchIndex(words), 'the immutable word array should reuse its normalized index');
});

test('large transcript searches remain indexed and responsive', () => {
  const words = Array.from({ length: 120_000 }, (_, index) => word(`word-${index}`, index % 997 === 0 ? 'Needle' : `token${index % 300}`, index * .45));
  const indexedAt = performance.now();
  transcriptSearchIndex(words);
  const indexMs = performance.now() - indexedAt;
  const searchedAt = performance.now();
  const matches = searchTranscript(words, 'needle');
  const searchMs = performance.now() - searchedAt;
  assert.ok(matches.length > 100);
  assert.ok(indexMs < 2_000, `indexing took ${indexMs.toFixed(1)} ms`);
  assert.ok(searchMs < 1_000, `cached search took ${searchMs.toFixed(1)} ms`);
});

function searchFixture() {
  const now = '2026-01-01T00:00:00.000Z';
  const segment = { id: 'seg-1', label: 'Primary claim', title: 'Orbital observation', start: 1, end: 2, transcriptSnapshot: 'Observed object over Warsaw', laneId: 'lane-1', createdAt: now, updatedAt: now, status: 'verified', color: '#94602f', tags: ['Poland'], sources: [{ id: 'source-1', label: 'Archive image', kind: 'file', value: 'archive.png' }], clips: [], codex: { cwd: '', status: 'disabled' } };
  const project = { version: 3, id: 'project-1', name: 'Project', slug: 'project', description: '', createdAt: now, updatedAt: now, path: '', lanes: [{ id: 'lane-1', name: 'Observations', order: 0, collapsed: false }], uiState: { zoom: 1, scrollLeft: 0, playhead: 0, expandedTranscript: true } };
  const research = {
    version: 1,
    cases: [{ id: 'case-1', title: 'Warsaw case', description: 'Case description', notes: 'Cross-check radar', color: '#94602f', status: 'Open', tags: ['Radar'], segmentIds: ['seg-1'], evidenceIds: ['artifact-1'], relationshipIds: [], provider: 'none', messages: [], createdAt: now, updatedAt: now }],
    artifacts: [{ id: 'artifact-1', kind: 'document', label: 'Radar report', value: 'report.pdf', description: 'Primary document', createdAt: now, updatedAt: now }],
    relationships: [],
    relationDefinitions: [],
    reports: [{ id: 'report-1', title: 'Investigation summary', subtitle: 'Radar findings', blocks: [{ id: 'block-1', type: 'paragraph', text: 'Corroborated observation' }], createdAt: now, updatedAt: now }],
    events: [{ id: 'event-1', title: 'Observation recorded', description: 'Aerial report', date: '2026-01-01', precision: 'day', category: 'sighting', confidence: 'high', sourceRefs: [], segmentIds: ['seg-1'], caseIds: ['case-1'], createdAt: now, updatedAt: now }]
  };
  const index = buildProjectBrowserIndex([segment], [], { 'seg-1': 'Independent research note' });
  return { project, index, notes: { 'seg-1': 'Independent research note' }, taxonomy: normaliseProjectTaxonomy(undefined), research };
}

test('Project Browser search indexes collapsed and non-rendered research entities', () => {
  const entries = buildProjectBrowserSearchEntries(searchFixture());
  assert.deepEqual(new Set(entries.map((entry) => entry.section)), new Set(['cases', 'segments', 'tags', 'evidence', 'reports']));
  assert.equal(searchProjectBrowser(entries, 'verified').at(0)?.destination.kind, 'segment');
  assert.equal(searchProjectBrowser(entries, 'radar report').at(0)?.destination.kind, 'evidence');
  assert.equal(searchProjectBrowser(entries, 'corroborated').at(0)?.destination.kind, 'report');
  assert.equal(searchProjectBrowser(entries, 'sighting').length, 0);
  assert.equal(searchProjectBrowser(entries, 'independent note').at(0)?.destination.kind, 'segment');
});

test('Project Browser search accepts future section providers without component changes', () => {
  const context = searchFixture();
  const provider = {
    id: 'future-objects',
    collect: () => [{ id: 'future:1', section: 'evidence', label: 'Future object', detail: 'Registered extension', searchable: 'future object registered extension', destination: { kind: 'evidence', id: 'future-1' } }]
  };
  const entries = buildProjectBrowserSearchEntries(context, [provider]);
  assert.equal(searchProjectBrowser(entries, 'registered extension')[0]?.id, 'future:1');
});

test('REM-025 report table cells participate in search and follow edits and deletion', () => {
  const context=searchFixture(),report=context.research.reports[0];
  report.blocks.push({id:'table-search',type:'table',text:'',rows:[['UniqueTableCellAlpha','Zażółć'],['Ｆｕｌｌｗｉｄｔｈ','Ελληνικά']]});
  let entries=buildProjectBrowserSearchEntries(context);
  for(const query of ['UniqueTableCellAlpha','zażółć','fullwidth','ελληνικά'])assert.equal(searchProjectBrowser(entries,query).at(0)?.id,'report:report-1',query);
  report.blocks[1].rows[0][0]='UniqueTableCellBeta';entries=buildProjectBrowserSearchEntries(context);
  assert.equal(searchProjectBrowser(entries,'UniqueTableCellAlpha').length,0);assert.equal(searchProjectBrowser(entries,'UniqueTableCellBeta').at(0)?.id,'report:report-1');
  report.blocks.splice(1,1);entries=buildProjectBrowserSearchEntries(context);
  assert.equal(searchProjectBrowser(entries,'UniqueTableCellBeta').length,0);
});

test('Evidence Matrix exposes a collapsible evidence tree, directional ports, and junction editing', () => {
  const workspace = read('src', 'components', 'EvidenceMatrixWorkspace.tsx'); const styles = read('src', 'matrix.css');
  assert.match(workspace, /className="matrix-browser-tree"/); assert.match(workspace, /MATRIX_PORT_SIDES/);
  assert.match(workspace, /onDoubleClick=.*focusBrowserSegment/); assert.match(workspace, /matrixSegmentCanvasNode/);
  assert.match(workspace, /matrix-camera-recovery/); assert.doesNotMatch(workspace, /data-on-canvas/);
  assert.match(styles, /\.matrix-camera-recovery/); assert.doesNotMatch(styles, /article\.on-canvas/);
  assert.match(workspace, /onDoubleClick=\{junction\}/); assert.match(workspace, /addJunction\(edge\.id/); assert.match(workspace, /data-matrix-port-node/);
  assert.match(workspace, /MATRIX_JUNCTION_REVEAL_RADIUS_PX = 72/); assert.match(workspace, /matrixJunctionIdsNearPoint/); assert.match(workspace, /junction-nearby/);
  assert.match(styles, /\.matrix-tree-category>summary/); assert.match(styles, /\.matrix-node-port:hover::after/); assert.match(styles, /\.matrix-node\.kind-junction\{opacity:\.4/); assert.match(styles, /junction-nearby[^}]*\{opacity:1\}/);
});

test('report generation is a project-header action instead of a Research Workspace tab', () => {
  const research = read('src', 'components', 'ResearchWorkspacePanel.tsx'); const project = read('src', 'components', 'ProjectView.tsx');
  assert.doesNotMatch(research, /ResearchTab|<nav>/); assert.doesNotMatch(research, /\['cases', 'matrix', 'reports'\] as Tab\[\]/);
  assert.match(project, /Generate report/); assert.match(project, /mode="report"/); assert.doesNotMatch(project, /title: 'Research Workspace'/);
});

test('Research Workspace and the duplicate Project Evidence view are replaced by one Evidence Matrix canvas', () => {
  const matrix = read('src', 'components', 'EvidenceMatrixWorkspace.tsx');
  const project = read('src', 'components', 'ProjectView.tsx');
  assert.doesNotMatch(matrix, /projectEvidencePanel|matrix-view-tabs|matrix-project-evidence/);
  assert.doesNotMatch(project, /id: 'research-workspace'|matrixInitialView|researchWorkspaceOpen/);
  assert.match(project, /id: 'evidence-matrix'/);
  assert.match(project, /embeddedMatrixPanel/);
  assert.match(project, /onOpenFullscreen/);
});

test('legacy Event Timeline data remains readable but its duplicate workspace controls are hidden', () => {
  const project = read('src', 'components', 'ProjectView.tsx');
  assert.doesNotMatch(project, /EventTimelineView|timelineMode|id: 'event-timeline'/);
});

test('dockable panels retain a reachable scroll region in horizontal, vertical, floating, and detached placements', () => {
  const workspace = read('src', 'workspace.css'); const styles = read('src', 'styles.css');
  assert.match(workspace, /\.dock-panel-body > \.codex-panel \.codex-panel-body \{[^}]*overflow-y: auto/);
  assert.match(workspace, /\.dock-panel-body > \.codex-panel \.codex-messages \{ flex: 1 0 96px/);
  assert.match(workspace, /\.dock-panel-body > \.player-strip \{ overflow: auto/);
  for (const selector of ['timeline-scroll', 'expanded-text', 'project-browser-scroll', 'inspector-scroll', 'research-tab-scroll']) assert.match(styles, new RegExp(`\\.${selector}[^}]*overflow\\s*:\\s*auto`));
  assert.match(workspace, /\.detached-panel-root > \.dock-panel/); assert.match(workspace, /\.dock-floating-panel/);
});

test('the project dock exposes Evidence Matrix instead of Research Workspace', () => {
  const project = read('src', 'components', 'ProjectView.tsx');
  const layout = read('src', 'lib', 'workspaceLayout.ts');
  assert.match(project, /id: 'evidence-matrix', title: 'Evidence Matrix'/);
  assert.doesNotMatch(project, /id: 'research-workspace'/);
  assert.match(layout, /\['research-chat', 'evidence-matrix'\]/);
});

test('responsive panel constraints preserve useful widths at standard and ultrawide viewports', () => {
  const viewports = [[1060, 680], [1366, 768], [1920, 1080], [2560, 1080], [2560, 1440], [3440, 1440], [3840, 2160], [5120, 1440]];
  for (const [width, height] of viewports) {
    const sizes = normalisePanelSizes({ projectBrowserWidth: 900, inspectorWidth: 680, codexWidth: 850, laneLabelsWidth: 360, playerHeight: 500 }, width, height, true, true, true);
    const browserDocked = width >= PROJECT_BROWSER_OVERLAY_BREAKPOINT;
    const occupied = (browserDocked ? sizes.projectBrowserWidth : 0) + sizes.inspectorWidth + sizes.codexWidth;
    assert.ok(width - occupied >= 500, `${width}x${height} leaves only ${width - occupied}px for the Timeline`);
    assert.ok(sizes.playerHeight >= 180);
    assert.ok(sizes.laneLabelsWidth >= 120);
  }
});

test('display scaling relies on Chromium CSS pixels without transforms or manual DPR font scaling', () => {
  const styles = read('src', 'theme.css') + read('src', 'styles.css');
  const main = read('electron', 'main.ts');
  assert.doesNotMatch(styles, /transform\s*:\s*scale\(/i);
  assert.doesNotMatch(main, /setZoomFactor|force-device-scale-factor/i);
  assert.match(styles, /:root\[data-theme\]\s*\{\s*font-size:\s*13px/);
  assert.match(styles, /@media\(max-width:1279px\)/);
  assert.match(styles, /\.research-case-browser-item\{grid-template-columns:20px minmax\(0,1fr\)\}/);
});

test('Ctrl+F routes to one focused search scope and plain F remains fullscreen', () => {
  const projectView = read('src', 'components', 'ProjectView.tsx');
  const transcript = read('src', 'components', 'ExpandedTranscript.tsx');
  const browser = read('src', 'components', 'ProjectBrowser.tsx');
  assert.match(projectView, /modifier && key === 'f'/);
  assert.match(projectView, /claimspan:open-find/);
  assert.match(projectView, /!modifier && event\.key\.toLowerCase\(\) === 'f'/);
  assert.match(transcript, /data-find-scope="transcript"/);
  assert.match(browser, /data-find-scope="project-browser"/);
  assert.match(transcript, /transcript-find-markers/);
  assert.match(browser, /PROJECT_BROWSER_SEARCH_PROVIDERS|buildProjectBrowserSearchEntries/);
  const timeline = read('src', 'components', 'Timeline.tsx');
  assert.match(timeline, /visibleWords\.length <= Math\.max\(250, Math\.ceil\(viewportWidth \/ 4\)\)/);
  assert.match(timeline, /!showTranscriptWords \? visibleChunks\.map/);
});

test('E2E display placement cannot alter packaged application windows', () => {
  const main = read('electron', 'main.ts');
  assert.match(main, /app\.isPackaged \? undefined : parseE2eWindowBounds\(process\.env\.CLAIMSPAN_E2E_WINDOW_BOUNDS\)/);
});

test('narrow Project Browser navigation closes its overlay and reveals off-screen Timeline selections', () => {
  const projectView = read('src', 'components', 'ProjectView.tsx');
  const timeline = read('src', 'components', 'Timeline.tsx');
  assert.match(projectView, /window\.innerWidth < PROJECT_BROWSER_OVERLAY_BREAKPOINT/);
  assert.match(projectView, /updateUi\(\{ selectedSegmentId: id, playhead: segment\.start \}\);\s*closeProjectBrowserOverlay\(\)/);
  assert.match(timeline, /selectedLeft < element\.scrollLeft \|\| selectedRight > element\.scrollLeft \+ element\.clientWidth/);
  assert.match(timeline, /laneTop < element\.scrollTop \+ rulerHeight \|\| laneBottom > element\.scrollTop \+ element\.clientHeight/);
});

test('Matrix attachment mutations preserve the current Canvas draft before IPC reloads storage', () => {
  const workspace = read('src', 'components', 'EvidenceMatrixWorkspace.tsx');
  const preview = read('src', 'components', 'MatrixAttachmentPreview.tsx');
  assert.match(workspace, /async function importPendingAttachments[\s\S]*?await withMatrixMutation\(async \(\) => \{[\s\S]*?window\.claimspanApi\.addMatrixAttachments/);
  assert.match(workspace, /await writer\.current\.settled\(\); if \(flush\) await flushMatrix\(\); return work\(\)/, 'file operations must await pending acknowledgements and flush all editor revisions before starting');
  assert.match(workspace, /onRelocate=\{\(\) => withMatrixMutation\(async \(\) => \{[\s\S]*?relocateMatrixAttachment/);
  assert.match(preview, /if \(await onRelocate\(\)\) onRelocated\(\)/);
  assert.match(preview, /await onBeforeMutate\(\); await window\.claimspanApi\.removeMatrixAttachment/);
});

test('file workflow covers managed copies, external references, segment previews, named spoilers, and complete Canvas image export', () => {
  const workspace = read('src', 'components', 'EvidenceMatrixWorkspace.tsx');
  const inspector = read('src', 'components', 'Inspector.tsx');
  const preview = read('src', 'components', 'MatrixAttachmentPreview.tsx');
  const matrixCss = read('src', 'matrix.css');
  const preload = read('electron', 'preload.ts');
  const main = read('electron', 'main.ts');
  assert.match(workspace, /pickMatrixAttachmentFolder\(workspacePath\)/);
  assert.match(workspace, /addMatrixAttachments\(workspacePath, before\.id, entries, attachmentStorage\)/);
  assert.match(workspace, /Copy into Matrix storage/); assert.match(workspace, /Reference files in their current location/);
  assert.match(workspace, /aria-label="Spoiler \/ node title"/); assert.match(workspace, /Hide contents under this named spoiler/);
  assert.match(inspector, /attachSegmentFiles\(projectPath, draft\.id\)/); assert.match(inspector, /SegmentAttachmentPreviewDialog/);
  assert.match(preview, /current\.kind === 'spreadsheet'/); assert.match(preview, /current\.kind === 'binary'/);
  assert.match(matrixCss, /\.matrix-attachment-preview-dialog\{width:min\(1440px,75vw\)/);
  assert.match(matrixCss, /\.matrix-attachment-view\.kind-pdf\{[^}]*grid-template-columns:minmax\(0,1fr\)[^}]*align-items:stretch[^}]*justify-content:stretch/);
  assert.match(preview, /<object key=\{page\}[\s\S]*<div className="matrix-pdf-toolbar"/);
  assert.match(matrixCss, /\.matrix-pdf-toolbar\{justify-content:flex-end[^}]*border-top:1px/);
  assert.match(matrixCss, /\.matrix-pdf-toolbar input\{width:46px/);
  assert.match(preview, /onPointerUp=\{\(event\) => updateTextSelection/);
  assert.match(preview, /role="dialog" aria-label="Create Canvas excerpt from selected text"/);
  assert.match(preview, /onClick=\{addTextExcerpt\}/);
  assert.match(preview, /Added to Canvas — continue reading and selecting\./);
  assert.doesNotMatch(preview, /onExcerpt\(pdfExcerpt, \{ pageNumber: page \}\); onClose\(\)/);
  assert.match(matrixCss, /\.matrix-text-selection-action\{position:fixed;z-index:160/);
  assert.match(workspace, /freeMatrixNodePosition\(value, \{ x: node\.x \+ node\.width \+ 40, y: node\.y \+ 20 \}\)/);
  assert.match(workspace, /renderEvidenceMatrixSvg/); assert.match(workspace, /SVG — recommended for wall printing/); assert.match(workspace, /100-megapixel Canvas limit/);
  assert.match(preload, /matrix:canvas-export/); assert.match(main, /Export complete Evidence Matrix Canvas/);
});

test('Evidence Matrix interaction regressions cover middle-button panning, proximity junctions, autosave, and screenshot naming', () => {
  const workspace = read('src', 'components', 'EvidenceMatrixWorkspace.tsx');
  const transcript = read('src', 'components', 'ExpandedTranscript.tsx');
  const matrixCss = read('src', 'matrix.css');
  const workspaceCss = read('src', 'workspace.css');
  const projectView = read('src', 'components', 'ProjectView.tsx');
  assert.match(workspace, /const middleButton = event\.button === 1/);
  assert.match(workspace, /pointerGesture\(event, \{ move, finish, cancel: finish \}\)/);
  const gesture = read('src', 'lib', 'usePointerGesture.ts');
  assert.match(gesture, /target\.ownerDocument/);
  assert.match(gesture, /document\.defaultView/);
  assert.match(gesture, /owner\.addEventListener\('pointermove', move\)/);
  assert.match(gesture, /owner\.removeEventListener\('pointermove', move\)/);
  assert.match(gesture, /owner\.addEventListener\('pointercancel', pointerCancel\)/);
  assert.match(gesture, /owner\.addEventListener\('blur', cancel\)/);
  assert.match(gesture, /observer\.disconnect\(\)/);
  assert.match(workspace, /MATRIX_JUNCTION_REVEAL_RADIUS_PX \/ viewport\.zoom/);
  assert.match(workspace, /opacity: node\.kind === 'junction' \? junctionNearby \? 1 : \.4/);
  assert.match(matrixCss, /\.matrix-node\.kind-junction\{opacity:\.4/);
  assert.match(matrixCss, /\.matrix-node\.kind-junction\.junction-nearby\{opacity:1\}/);
  assert.match(workspace, /saveError \? 'NOT SAVED'/);
  assert.match(workspace, /savedEditRevision\.current === editRevision\.current/);
  assert.match(workspace, /savedEditRevision\.current = editsAtStart/);
  assert.match(workspace, /editsAtStart === editRevision\.current/);
  assert.match(workspace, /Canvas screenshot/); assert.doesNotMatch(workspace, />Save<\/button>/);
  assert.match(workspace, /removeMatrixGraphItems\(value, \{ nodeIds: ids \}\)/);
  assert.doesNotMatch(workspace, /Use Remove attachment in Inspector/);
  assert.match(workspace, /removeMatrixAttachment\(workspacePath, draftRef\.current\.id, attachmentId\)/);
  assert.match(workspace, /onPointerDownCapture=[\s\S]*matrixPointerKeepsSelection/);
  assert.match(workspace, /onKeyDown=\{handleMatrixKey\}/);
  assert.match(workspace, /function handleMatrixKey[\s\S]*event\.stopPropagation\(\)/);
  assert.match(workspace, /async function deleteSelection\(\)[\s\S]*workspaceRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(projectView, /onKeyDown=\{handleProjectKey\}/);
  assert.doesNotMatch(read('src', 'components', 'DockableWorkspace.tsx'), /forwardKeys|dispatchEvent\(new KeyboardEvent/);
  assert.match(workspace, /tabIndex=\{0\}[\s\S]*currentTarget\.focus\(\{ preventScroll: true \}\)/);
  assert.match(transcript, /className="transcript-selection-action"/);
  assert.match(transcript, /event\.clientX \+ 10/);
  assert.match(transcript, /onCreateSegment\(\)/);
  assert.match(workspaceCss, /\.dock-panel\s*\{[^}]*border:\s*1px solid/);
  assert.match(projectView, /setKind\('reference'\)/); assert.match(projectView, /setKind\('copy'\)/);
  assert.match(projectView, /className=\{`choice-card choice-card-button/);
});

test('Evidence Matrix main area always occupies the flexible workspace row', () => {
  const css = read('src', 'matrix.css');
  assert.match(css, /\.matrix-workspace>\.matrix-toolbar\{grid-row:1\}/);
  assert.match(css, /\.matrix-workspace>\.matrix-project-picker\{grid-row:2\}/);
  assert.match(css, /\.matrix-workspace>\.matrix-main\{grid-row:3\}/);
  assert.doesNotMatch(css, /\.matrix-workspace>\.matrix-project-evidence\{grid-row:2\/4\}/);
});

test('Evidence Matrix browser collapses independently in embedded and fullscreen workspaces', () => {
  const workspace = read('src', 'components', 'EvidenceMatrixWorkspace.tsx');
  const css = read('src', 'matrix.css');
  assert.match(workspace, /claimspan:matrix-browser:\$\{initial\.matrix\.id\}:\$\{embedded \? 'embedded' : 'fullscreen'\}/);
  assert.match(workspace, /aria-label="Collapse Evidence browser"/);
  assert.match(workspace, /aria-label="Expand Evidence browser"/);
  assert.match(workspace, /localStorage\.setItem\(browserStorageKey, browserCollapsed \? 'collapsed' : 'open'\)/);
  assert.match(css, /\.matrix-main\.browser-collapsed\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(css, /\.matrix-workspace\.embedded \.matrix-main\.browser-collapsed\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(css, /\.matrix-workspace\.browser-collapsed \.matrix-timeline\{left:0\}/);
});

test('Save current layout uses a persistent in-app dialog instead of Electron prompt', () => {
  const workspace = read('src', 'components', 'DockableWorkspace.tsx');
  assert.doesNotMatch(workspace, /\bprompt\(/);
  assert.match(workspace, /<h2>Save current layout<\/h2>/);
  assert.match(workspace, /writeJson\(presetKey\(kind\), next\)/);
  assert.match(workspace, /setCustomPresets\(next\)/);
  assert.match(workspace, /Saved layouts/);
  assert.match(workspace, /existing \? customPresets\.map/);
});

test('embedded Evidence Matrix measures its own panel, compacts evidence, and removes the permanent Inspector', () => {
  const workspace = read('src', 'components', 'EvidenceMatrixWorkspace.tsx');
  const css = read('src', 'matrix.css');
  assert.match(workspace, /new ResizeObserver/);
  assert.match(workspace, /surfaceSize\.width < 1280 \|\| surfaceSize\.height < 720/);
  assert.match(workspace, /className="matrix-toolbar-menu"/);
  assert.match(workspace, /className="matrix-toolbar-menu-popover"/);
  assert.doesNotMatch(workspace, /className="matrix-inspector"/);
  assert.match(css, /\.matrix-main\{grid-template-columns:240px minmax\(0,1fr\)\}/);
  assert.match(css, /\.matrix-workspace\.embedded \.matrix-main\{grid-template-columns:190px minmax\(0,1fr\)\}/);
  assert.match(css, /\.matrix-tree-children\{[^}]*padding:3px 3px 4px 10px/);
  assert.match(workspace, /matrixBrowserItemKey/); assert.match(workspace, /renderBrowserFolder/); assert.match(workspace, /Selected line color/);
  assert.match(css, /\.matrix-toolbar-menu-popover\{[^}]*position:absolute[^}]*right:0/);
});

test('Evidence Matrix is reachable as both a project panel and a fullscreen canvas', () => {
  const projectView = read('src', 'components', 'ProjectView.tsx');
  const launcher = read('src', 'components', 'EvidenceMatrixLauncher.tsx');
  assert.match(projectView, /setMatrixLauncherOpen\(true\)[^\n]*<Network size=\{15\}\/> Evidence Matrix/);
  assert.match(projectView, /embeddedMatrixPanel/);
  assert.match(projectView, /onOpenFullscreen=\{openMatrixWorkspace\}/);
  assert.match(projectView, /<EvidenceMatrixLauncher[^>]*onOpen=\{openMatrixWorkspace\}/);
  assert.match(launcher, /listEvidenceMatrices\(workspacePath\)/);
  assert.match(launcher, /loadEvidenceMatrix\(workspacePath, matrixId\)/);
  assert.match(launcher, /MatrixScopePicker/);
});

test('Evidence Matrix import actions fill the dialog instead of collapsing into the marker column', () => {
  const app = read('src', 'App.tsx');
  const styles = read('src', 'styles.css');
  assert.match(app, /className="choice-card matrix-import-choice"/);
  assert.match(styles, /\.matrix-import-choice\{[^}]*width:100%[^}]*grid-template-columns:minmax\(0,1fr\)/);
  assert.match(styles, /\.matrix-import-choice>span\{[^}]*min-width:0/);
});

test('selected segments can open Research Chat directly from its docked panel', () => {
  const projectView = read('src', 'components', 'ProjectView.tsx');
  const styles = read('src', 'styles.css');
  assert.match(projectView, /className="research-chat-launcher"/);
  assert.match(projectView, /onClick=\{openResearchChat\}>Open Research Chat/);
  assert.match(projectView, /requestAnimationFrame\(\(\) => showWorkspacePanel\('research-chat'\)\)/);
  assert.match(projectView, /unavailableMessage: selected \? undefined : 'Select a segment to open its Research Chat\.'/);
  assert.match(styles, /\.research-chat-launcher\{[^}]*width:100%[^}]*height:100%/);
});

test('multi-page Evidence Reports use the print margin box instead of an overlapping fixed footer', () => {
  const html = renderEvidenceReport({ id: 'report-1', title: 'Report', subtitle: 'Long output', blocks: [], createdAt: '', updatedAt: '' }, { version: 1, cases: [], artifacts: [], relationships: [], relationDefinitions: [], reports: [], events: [] }, []);
  assert.match(html, /<title>Report<\/title>/);
  assert.match(html, /@bottom-center\{content:"Generated by claimspan/);
  assert.doesNotMatch(html, /footer\{position:fixed|<footer>/);
});

test('Evidence Report export participates in deterministic dialog testing', () => {
  const mainSource = read('electron', 'main.ts');
  assert.match(mainSource, /e2eSaveDialog\(ownerWindow\(_event\), \{ title: 'Export Evidence Report as PDF'/);
  assert.match(mainSource, /e2eOpenDialog\(ownerWindow\(_event\), \{ title: 'Open or Import claimspan Project'/);
  assert.match(mainSource, /await drainWrites\(\);\s*quitApproved = true/);
});
