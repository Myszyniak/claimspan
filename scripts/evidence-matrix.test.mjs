import assert from 'node:assert/strict';
import { createWriteStream, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { ZipArchive } = require('archiver');
const { StorageService } = require('../dist-electron/electron/storage.js');
const { exportMatrixBundle, importMatrixBundle } = require('../dist-electron/electron/matrixArchive.js');
const { addMatrixEdgeJunction, addMatrixNode, addQuotationNode, emptyEvidenceMatrix, evidenceMatrixVisibleAtWorkspaceHome, evidenceMatrixVisibleToProject, freeMatrixNodePosition, matrixBrowserItemKey, matrixCameraTargetNode, matrixEdgeRoute, matrixJunctionIdsNearPoint, matrixProjectReferences, matrixSegmentCanvasNode, moveMatrixBrowserFolder, normaliseEvidenceMatrix, placeMatrixBrowserItem, removeMatrixBrowserFolder, removeMatrixGraphItems, renderEvidenceMatrixSvg, resizeMatrixRegion, sourceForSelectedText } = require('../dist-electron/src/lib/evidenceMatrix.js');
const { createSegment } = require('../dist-electron/src/lib/research.js');
const { timelineYearPosition } = require('../dist-electron/src/lib/evidenceMatrix.js');

test('REM-024 chronology uses complete signed years and never truncates out-of-range years', () => {
  assert.deepEqual(timelineYearPosition({date:'-10000'},-10000,20000),{start:0,end:0,outside:false});
  assert.deepEqual(timelineYearPosition({date:'20000'},-10000,20000),{start:1,end:1,outside:false});
  assert.deepEqual(timelineYearPosition({date:'circa -10000',endDate:'20000'},-10000,20000),{start:0,end:1,outside:false});
  assert.deepEqual(timelineYearPosition({date:'100000'},-10000,20000),{start:1,end:1,outside:true});
  assert.deepEqual(timelineYearPosition({date:'-100000'},-10000,20000),{start:0,end:0,outside:true});
  assert.deepEqual(timelineYearPosition({date:'1954-05-14T23:00:00-11:00'},1900,2000),{start:.54,end:.54,outside:false});
  assert.deepEqual(timelineYearPosition({date:'spring 2022'},2000,2100),{start:.22,end:.22,outside:false});
  assert.deepEqual(timelineYearPosition({date:'unknown'},1900,2000),{start:0,end:0,outside:true});
});

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-evidence-matrix-'));
  const workspace = path.join(root, 'workspace'); const appData = path.join(root, 'app-data');
  await fs.mkdir(workspace, { recursive: true }); await fs.mkdir(appData, { recursive: true });
  const storage = new StorageService(appData); await storage.initializeWorkspace(workspace);
  const projects = [];
  for (const name of ['Alpha project', 'Beta project', 'Gamma project']) {
    const project = await storage.createProject(workspace, name, `${name} description`);
    const created = createSegment({ segments: [], lanes: [], start: 4, end: 8, transcript: `Evidence from ${name}.` });
    created.segment.codex.cwd = project.path; project.lanes = [created.lane];
    await storage.saveProject(project); await storage.saveSegment(project.path, created.segment, `${name} notes`);
    await storage.saveTranscript(project.path, { version: 1, language: 'en', source: 'srt', complete: true, words: [
      { id: `${project.id}-w1`, text: 'Evidence', start: 4, end: 4.5 }, { id: `${project.id}-w2`, text: 'from', start: 4.6, end: 4.9 }, { id: `${project.id}-w3`, text: name, start: 5, end: 6 }
    ], chunks: [{ id: `${project.id}-c1`, text: `Evidence from ${name}`, start: 4, end: 6, wordIds: [`${project.id}-w1`, `${project.id}-w2`, `${project.id}-w3`] }] });
    projects.push({ project, segment: created.segment });
  }
  return { root, workspace, storage, projects };
}

test('multiple independently saved matrices hydrate metadata from several closed projects', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const first = await value.storage.createEvidenceMatrix(value.workspace, 'Cross-project claims', 'Three-project Canvas');
  const second = await value.storage.createEvidenceMatrix(value.workspace, 'Independent chronology', 'Separate state');
  const timestamp = new Date().toISOString();
  first.matrix.projects = value.projects.map(({ project }) => ({ projectId: project.id, projectPath: project.path, name: project.name, addedAt: timestamp }));
  first.matrix = addMatrixNode(first.matrix, { kind: 'segment', title: value.projects[0].segment.title, text: value.projects[0].segment.transcriptSnapshot, source: { projectId: value.projects[0].project.id, kind: 'segment', entityId: value.projects[0].segment.id, segmentId: value.projects[0].segment.id, start: 4, end: 8 } });
  await value.storage.saveEvidenceMatrix(value.workspace, first.matrix);
  const summaries = await value.storage.listEvidenceMatrices(value.workspace);
  assert.equal(summaries.length, 2); assert.notEqual(first.matrix.id, second.matrix.id);
  const reopened = await value.storage.loadEvidenceMatrix(value.workspace, first.matrix.id);
  assert.equal(reopened.projects.length, 3); assert.ok(reopened.projects.every((item) => item.available));
  assert.equal(reopened.projects[1].notes[value.projects[1].segment.id], 'Beta project notes');
  assert.equal(reopened.projects[2].transcript.words.length, 3);
  const removed = path.join(value.root, 'temporarily-unavailable'); await fs.rename(value.projects[2].project.path, removed);
  const degraded = await value.storage.loadEvidenceMatrix(value.workspace, first.matrix.id);
  assert.equal(degraded.projects.find((item) => item.project.id === value.projects[2].project.id).available, false);
  assert.equal(degraded.matrix.nodes[0].text, value.projects[0].segment.transcriptSnapshot);
});

test('Matrix scope keeps project-only canvases private and all-future canvases current', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const [alpha, beta] = value.projects.map(({ project }) => project);
  const privateMatrix = await value.storage.createEvidenceMatrix(value.workspace, 'Alpha private', '');
  privateMatrix.matrix.scope = { kind: 'project', projectId: alpha.id };
  privateMatrix.matrix.projects = matrixProjectReferences(privateMatrix.matrix.scope, [alpha, beta]);
  const savedPrivate = await value.storage.saveEvidenceMatrix(value.workspace, privateMatrix.matrix);
  assert.equal(savedPrivate.projects.length, 1);
  assert.equal(savedPrivate.projects[0].project.id, alpha.id);
  assert.equal(evidenceMatrixVisibleToProject(savedPrivate.matrix, alpha.id), true);
  assert.equal(evidenceMatrixVisibleToProject(savedPrivate.matrix, beta.id), false);
  assert.equal(evidenceMatrixVisibleAtWorkspaceHome(savedPrivate.matrix), false);

  const shared = await value.storage.createEvidenceMatrix(value.workspace, 'Everywhere', '');
  shared.matrix.scope = { kind: 'workspace', projectIds: [], includeFutureProjects: true };
  await value.storage.saveEvidenceMatrix(value.workspace, shared.matrix);
  const future = await value.storage.createProject(value.workspace, 'Future project', 'Created after the Matrix');
  const reopened = await value.storage.loadEvidenceMatrix(value.workspace, shared.matrix.id);
  assert.equal(evidenceMatrixVisibleToProject(reopened.matrix, future.id), true);
  assert.ok(reopened.matrix.projects.some((reference) => reference.projectId === future.id));
});

test('Matrix evidence catalogues persist unlimited nested folders and move a segment with its contents', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const created = await value.storage.createEvidenceMatrix(value.workspace, 'Folder taxonomy', 'Persistent browser organization');
  const timestamp = new Date().toISOString(); const segment = value.projects[0].segment; const project = value.projects[0].project;
  created.matrix.projects = [{ projectId: project.id, projectPath: project.path, name: project.name, addedAt: timestamp }];
  created.matrix.browserFolders = [
    { id: 'folder-root', name: 'Claims', color: '#58718c', createdAt: timestamp, updatedAt: timestamp },
    { id: 'folder-child', name: 'Primary', color: '#94602f', parentId: 'folder-root', createdAt: timestamp, updatedAt: timestamp },
    { id: 'folder-deep', name: 'Verified', color: '#467c5b', parentId: 'folder-child', createdAt: timestamp, updatedAt: timestamp }
  ];
  const segmentKey = matrixBrowserItemKey(project.id, 'segment', segment.id); const noteKey = matrixBrowserItemKey(project.id, 'note', segment.id); const chatKey = matrixBrowserItemKey(project.id, 'chat-message', 'message-1');
  created.matrix.browserPlacements = [{ itemKey: noteKey, folderId: 'folder-root' }, { itemKey: chatKey, folderId: 'folder-child' }];
  created.matrix = placeMatrixBrowserItem(created.matrix, segmentKey, 'folder-deep', [noteKey, chatKey]);
  assert.deepEqual(created.matrix.browserPlacements, [{ itemKey: segmentKey, folderId: 'folder-deep' }], 'moving a segment clears independent placements for its notes and chat');
  assert.strictEqual(moveMatrixBrowserFolder(created.matrix, 'folder-root', 'folder-deep'), created.matrix, 'a descendant cannot become its ancestor');
  const saved = await value.storage.saveEvidenceMatrix(value.workspace, created.matrix); const reopened = await value.storage.loadEvidenceMatrix(value.workspace, saved.matrix.id);
  assert.equal(reopened.matrix.browserFolders.find((folder) => folder.id === 'folder-deep').parentId, 'folder-child');
  assert.deepEqual(reopened.matrix.browserPlacements, [{ itemKey: segmentKey, folderId: 'folder-deep' }]);
  const withoutChild = removeMatrixBrowserFolder(reopened.matrix, 'folder-child');
  assert.equal(withoutChild.browserFolders.find((folder) => folder.id === 'folder-deep').parentId, 'folder-root', 'deleting a folder preserves its nested folders');
});

test('legacy Matrix data opens with an empty evidence catalogue', () => {
  const legacy = emptyEvidenceMatrix('Legacy'); delete legacy.browserFolders; delete legacy.browserPlacements;
  const reopened = normaliseEvidenceMatrix(legacy);
  assert.deepEqual(reopened.browserFolders, []); assert.deepEqual(reopened.browserPlacements, []);
});

test('quotation extraction preserves exact text, word alignment, and automatic parent provenance', () => {
  const matrix = addMatrixNode(emptyEvidenceMatrix('Quote test'), { kind: 'segment', title: 'Source segment', text: 'Evidence from Alpha project.', source: { projectId: 'project-alpha', kind: 'segment', entityId: 'SEG-0001', segmentId: 'SEG-0001', start: 4, end: 8 } });
  const parent = matrix.nodes[0];
  const snapshot = { project: { id: 'project-alpha', name: 'Alpha', description: '', updatedAt: '', path: '' }, available: true, segments: [], notes: {}, cases: [], artifacts: [], events: [], transcript: { version: 1, language: 'en', source: 'srt', complete: true, words: [{ id: 'w1', text: 'Evidence', start: 4, end: 4.5 }, { id: 'w2', text: 'from', start: 4.6, end: 4.9 }, { id: 'w3', text: 'Alpha', start: 5, end: 5.5 }], chunks: [] } };
  const source = sourceForSelectedText(parent.source, 'from Alpha', snapshot);
  assert.deepEqual(source.wordIds, ['w2', 'w3']); assert.equal(source.start, 4.6); assert.equal(source.end, 5.5);
  const quoted = addQuotationNode(matrix, parent.id, 'from Alpha', source, { x: 400, y: 80 });
  assert.equal(quoted.nodes.at(-1).text, 'from Alpha'); assert.equal(quoted.edges.length, 1); assert.equal(quoted.edges[0].toNodeId, parent.id);
  const unmatched = sourceForSelectedText(parent.source, 'words that are not present', snapshot);
  assert.equal(unmatched.wordIds, undefined); assert.equal(unmatched.start, 4); assert.equal(unmatched.end, 8);
});

test('UI-003 quotations use the selected repeated occurrence, not the first text match', () => {
  const words = ['Echo','claim','Echo','claim'].map((text,i)=>({id:`w${i}`,text,start:i*10,end:i*10+1}));
  const snapshot = {transcript:{words}};
  const source = {projectId:'p',kind:'segment',segmentId:'SEG-0001',start:0,end:31};
  const value = sourceForSelectedText(source,'Echo claim',snapshot,{containerText:'Echo claim Echo claim',start:11,end:21});
  assert.deepEqual(value.wordIds,['w2','w3']);assert.equal(value.start,20);assert.equal(value.end,31);
});

test('UI-003 ambiguous text without selection offsets never invents precise word IDs', () => {
  const source={projectId:'p',kind:'segment',segmentId:'SEG-0001',start:0,end:31};
  const words=['Echo','claim','Echo','claim'].map((text,i)=>({id:`w${i}`,text,start:i*10,end:i*10+1}));
  const value=sourceForSelectedText(source,'Echo claim',{transcript:{words}});
  assert.equal(value.wordIds,undefined);assert.equal(value.start,source.start);assert.equal(value.end,source.end);
});

test('UI-003 nested partial-word quotation respects stable parent word IDs', () => {
  const words=['Evidence','Evidence'].map((text,i)=>({id:`w${i}`,text,start:i*20,end:i*20+1}));
  const source={projectId:'p',kind:'quotation',segmentId:'SEG-0001',wordIds:['w1'],start:0,end:21};
  const value=sourceForSelectedText(source,'dence',{transcript:{words}},{containerText:'vidence',start:2,end:7});
  assert.deepEqual(value.wordIds,['w1']);assert.equal(value.start,20);
});

test('UI-003 old transcript snapshot maps original text after later corrections', () => {
  const words=['Echo','claim','Echo','claim'].map((text,i)=>({id:`w${i}`,text,correctedText:i===2?'Corrected':undefined,start:i*10,end:i*10+1}));
  const source={projectId:'p',kind:'segment',segmentId:'SEG-0001',start:0,end:31};
  const value=sourceForSelectedText(source,'Echo claim',{transcript:{words}},{containerText:'Echo claim Echo claim',start:11,end:21});
  assert.deepEqual(value.wordIds,['w2','w3']);assert.equal(value.start,20);
});

test('UI-003 a research note mentioning transcript words does not acquire transcript timing', () => {
  const source={projectId:'p',kind:'note',segmentId:'SEG-0001'};
  const value=sourceForSelectedText(source,'Echo',{transcript:{words:[{id:'w0',text:'Echo',start:0,end:1}]}},{containerText:'Echo',start:0,end:4});
  assert.deepEqual(value,source);
});

test('UI-003 unverified child quotations do not inherit precise parent word IDs', () => {
  const source={projectId:'p',kind:'quotation',segmentId:'SEG-0001',wordIds:['w1','w2'],start:1,end:3};
  assert.equal(sourceForSelectedText(source,'unavailable child').wordIds,undefined);
  const legacy={projectId:'p',kind:'quotation',segmentId:'SEG-0001'};
  assert.equal(sourceForSelectedText(legacy,'Echo',{transcript:{words:[{id:'w0',text:'Echo',start:0,end:1}]}}).wordIds,undefined,'Legacy note-derived quotation without temporal anchors is not transcript evidence');
});

test('UI-003 Unicode, newlines and corrected snapshots preserve exact selection context', () => {
  const words=['海洋','Εvidence','🌊','海洋','Εvidence','🌊'].map((text,i)=>({id:`w${i}`,text,start:i,end:i+.5}));
  const source={projectId:'p',kind:'segment',segmentId:'SEG-0001',start:0,end:6};
  const containerText='海洋  Εvidence 🌊\n海洋  Εvidence 🌊',start=containerText.lastIndexOf('海洋');
  const result=sourceForSelectedText(source,'海洋  Εvidence',{transcript:{words}},{containerText,start,end:start+'海洋  Εvidence'.length});
  assert.deepEqual(result.wordIds,['w3','w4']);assert.equal(result.start,3);
});

test('camera recovery returns to the remembered content node or the earliest created fallback', () => {
  let matrix = addMatrixNode(emptyEvidenceMatrix('Camera recovery'), { kind: 'segment', title: 'First evidence', text: '', x: 80, y: 80 });
  matrix = addMatrixNode(matrix, { kind: 'note', title: 'Last clicked', text: '', x: 400, y: 80 });
  const first = { ...matrix.nodes[0], createdAt: '2025-01-01T00:00:00.000Z' }; const remembered = { ...matrix.nodes[1], createdAt: '2025-01-02T00:00:00.000Z' };
  const junction = { ...remembered, id: 'junction-camera', kind: 'junction', title: '', createdAt: '2000-01-01T00:00:00.000Z' };
  const nodes = [remembered, junction, first];
  assert.equal(matrixCameraTargetNode(nodes, remembered.id)?.id, remembered.id, 'the last selected evidence item wins');
  assert.equal(matrixCameraTargetNode(nodes, junction.id)?.id, first.id, 'technical junctions are ignored');
  assert.equal(matrixCameraTargetNode(nodes, 'deleted-node')?.id, first.id, 'a deleted selection falls back to the earliest content item');
  assert.equal(matrixCameraTargetNode([{ ...remembered, kind: 'note', createdAt: '2020-01-01T00:00:00.000Z' }, first])?.id, first.id, 'a segment is preferred over an earlier note when no selection is remembered');
  assert.equal(matrixCameraTargetNode([junction]), undefined, 'a Canvas containing only technical points has no camera target');
});

test('a Project evidence segment locates only its exact Canvas node', () => {
  let matrix = addMatrixNode(emptyEvidenceMatrix('Browser focus'), { kind: 'segment', title: 'Alpha evidence', text: '', source: { projectId: 'project-alpha', kind: 'segment', entityId: 'SEG-0001', segmentId: 'SEG-0001' } });
  matrix = addMatrixNode(matrix, { kind: 'segment', title: 'Same ID in Beta', text: '', source: { projectId: 'project-beta', kind: 'segment', entityId: 'SEG-0001', segmentId: 'SEG-0001' } });
  matrix = addMatrixNode(matrix, { kind: 'quotation', title: 'Derived quote', text: '', source: { projectId: 'project-alpha', kind: 'quotation', entityId: 'quote-1', segmentId: 'SEG-0001' } });
  assert.equal(matrixSegmentCanvasNode(matrix.nodes, 'project-alpha', 'SEG-0001')?.title, 'Alpha evidence');
  assert.equal(matrixSegmentCanvasNode(matrix.nodes, 'project-beta', 'SEG-0001')?.title, 'Same ID in Beta');
  assert.equal(matrixSegmentCanvasNode(matrix.nodes, 'project-alpha', 'SEG-404'), undefined, 'a segment absent from Canvas is a no-op target');
});

test('Matrix regions resize from every edge and corner while preserving the opposite boundary', () => {
  const region = { x: 100, y: 200, width: 620, height: 360 };
  assert.deepEqual(resizeMatrixRegion(region, 'e', 80, 0), { x: 100, y: 200, width: 700, height: 360 });
  assert.deepEqual(resizeMatrixRegion(region, 's', 0, 40), { x: 100, y: 200, width: 620, height: 400 });
  assert.deepEqual(resizeMatrixRegion(region, 'nw', 50, 60), { x: 150, y: 260, width: 570, height: 300 });
  assert.deepEqual(resizeMatrixRegion(region, 'sw', -30, 70), { x: 70, y: 200, width: 650, height: 430 });
  assert.deepEqual(resizeMatrixRegion(region, 'n', 0, 500), { x: 100, y: 460, width: 620, height: 100 });
  assert.deepEqual(resizeMatrixRegion(region, 'w', 900, 0), { x: 560, y: 200, width: 160, height: 360 });
});

test('Matrix side ports persist directional routes and draggable junctions without splitting the relationship', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const created = await value.storage.createEvidenceMatrix(value.workspace, 'Routed graph', 'Port and junction persistence');
  let matrix = addMatrixNode(created.matrix, { kind: 'segment', title: 'Left evidence', text: '', x: 100, y: 100, width: 240, height: 120 });
  matrix = addMatrixNode(matrix, { kind: 'segment', title: 'Right evidence', text: '', x: 700, y: 260, width: 240, height: 120 });
  const timestamp = new Date().toISOString(); const first = matrix.nodes[0]; const second = matrix.nodes[1];
  matrix.edges = [{ id: 'edge-routed', fromNodeId: first.id, toNodeId: second.id, fromSide: 'right', toSide: 'top', type: 'related-to', color: '#467c5b', lineStyle: 'dashed', notes: '', createdAt: timestamp, updatedAt: timestamp }];
  const beforeRoute = matrixEdgeRoute(matrix.edges[0], matrix.nodes);
  assert.deepEqual(beforeRoute[0], { x: 340, y: 160 }); assert.deepEqual(beforeRoute.at(-1), { x: 820, y: 260 });
  const inserted = addMatrixEdgeJunction(matrix, 'edge-routed', { x: 520, y: 210 }); assert.ok(inserted.junctionId);
  const junction = inserted.matrix.nodes.find((node) => node.id === inserted.junctionId); const routedEdge = inserted.matrix.edges[0];
  assert.equal(junction.kind, 'junction'); assert.deepEqual(routedEdge.viaNodeIds, [junction.id]); assert.equal(inserted.matrix.edges.length, 1, 'the canonical relationship remains a single edge');
  assert.deepEqual(matrixJunctionIdsNearPoint(inserted.matrix.nodes, { x: 560, y: 210 }, 41), [junction.id]);
  assert.deepEqual(matrixJunctionIdsNearPoint(inserted.matrix.nodes, { x: 600, y: 210 }, 39), []);
  assert.deepEqual(matrixJunctionIdsNearPoint(inserted.matrix.nodes, { x: 220, y: 160 }, 100), [], 'ordinary evidence nodes are not treated as junctions');
  const moved = { ...inserted.matrix, nodes: inserted.matrix.nodes.map((node) => node.id === junction.id ? { ...node, x: 560, y: 360 } : node) };
  const movedRoute = matrixEdgeRoute(moved.edges[0], moved.nodes); assert.ok(movedRoute.some((point) => point.x === 580 && point.y === 380));
  await value.storage.saveEvidenceMatrix(value.workspace, moved); const reopened = await value.storage.loadEvidenceMatrix(value.workspace, moved.id);
  assert.equal(reopened.matrix.edges[0].fromSide, 'right'); assert.equal(reopened.matrix.edges[0].toSide, 'top'); assert.deepEqual(reopened.matrix.edges[0].viaNodeIds, [junction.id]);
  assert.equal(reopened.matrix.edges[0].color, '#467c5b'); assert.equal(reopened.matrix.edges[0].lineStyle, 'dashed');
});

test('deleting a Matrix node or connection removes every junction owned by its discarded routes', () => {
  let matrix = addMatrixNode(emptyEvidenceMatrix('Cascade delete'), { kind: 'segment', title: 'Source', text: '', x: 40, y: 40 });
  matrix = addMatrixNode(matrix, { kind: 'document', title: 'Document', text: '', x: 600, y: 40 });
  const [source, document] = matrix.nodes; const timestamp = new Date().toISOString();
  matrix.edges = [{ id: 'edge-cascade', fromNodeId: source.id, toNodeId: document.id, type: 'related-to', notes: '', createdAt: timestamp, updatedAt: timestamp }];
  matrix = addMatrixEdgeJunction(matrix, 'edge-cascade', { x: 260, y: 100 }).matrix;
  matrix = addMatrixEdgeJunction(matrix, 'edge-cascade', { x: 440, y: 100 }).matrix;
  const junctionIds = matrix.edges[0].viaNodeIds;
  matrix.timelines = [{ id: 'timeline-delete', title: 'Delete test', description: '', startYear: 2020, endYear: 2030, zoom: 1, scrollLeft: 0, events: [{ id: 'event-delete', title: 'Linked', date: '2025', nodeIds: [source.id, document.id, ...junctionIds], createdAt: timestamp, updatedAt: timestamp }], createdAt: timestamp, updatedAt: timestamp }];

  const withoutSource = removeMatrixGraphItems(matrix, { nodeIds: [source.id] });
  assert.deepEqual(withoutSource.nodes.map((node) => node.id), [document.id]);
  assert.equal(withoutSource.edges.length, 0);
  assert.deepEqual(withoutSource.timelines[0].events[0].nodeIds, [document.id]);

  const withoutEdge = removeMatrixGraphItems(matrix, { edgeIds: ['edge-cascade'] });
  assert.deepEqual(withoutEdge.nodes.map((node) => node.id).sort(), [source.id, document.id].sort());
  assert.equal(withoutEdge.edges.length, 0);
  assert.ok(junctionIds.every((id) => !withoutEdge.nodes.some((node) => node.id === id)));

  const legacyOrphan = { ...withoutSource, nodes: [...withoutSource.nodes, matrix.nodes.find((node) => node.id === junctionIds[0])] };
  assert.deepEqual(normaliseEvidenceMatrix(legacyOrphan).nodes.map((node) => node.id), [document.id], 'old floating connection points are removed while reopening a Matrix');
});

test('research Matrix bundle round-trip restores dependencies and remaps imported copies', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const created = await value.storage.createEvidenceMatrix(value.workspace, 'Portable investigation', 'Round-trip test'); const timestamp = new Date().toISOString();
  created.matrix.projects = value.projects.slice(0, 2).map(({ project }) => ({ projectId: project.id, projectPath: project.path, name: project.name, addedAt: timestamp }));
  created.matrix = addMatrixNode(created.matrix, { kind: 'segment', title: 'Alpha evidence', text: 'Evidence from Alpha project.', source: { projectId: value.projects[0].project.id, kind: 'segment', entityId: value.projects[0].segment.id, segmentId: value.projects[0].segment.id } });
  await value.storage.saveEvidenceMatrix(value.workspace, created.matrix);
  const archive = path.join(value.root, 'investigation.claimspan-matrix');
  await exportMatrixBundle(value.storage, value.workspace, created.matrix.id, archive, 'research', 'test', () => undefined);
  assert.ok((await fs.stat(archive)).size > 0);
  const destinationWorkspace = path.join(value.root, 'destination'); const destinationData = path.join(value.root, 'destination-data');
  await fs.mkdir(destinationWorkspace); await fs.mkdir(destinationData); const destination = new StorageService(destinationData); await destination.initializeWorkspace(destinationWorkspace);
  const imported = await importMatrixBundle(destination, destinationWorkspace, archive, 'copy', () => undefined);
  assert.equal(imported.importedProjectIds.length, 2); assert.equal(imported.missingProjectIds.length, 0);
  const restored = await destination.loadEvidenceMatrix(destinationWorkspace, imported.matrixId);
  assert.equal(restored.projects.length, 2); assert.ok(restored.projects.every((item) => item.available));
  assert.equal(restored.matrix.nodes[0].source.projectId, restored.projects[0].project.id);
  assert.notEqual(restored.projects[0].project.id, value.projects[0].project.id);
});

test('failed Matrix import rolls back only project copies created by that operation', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const created = await value.storage.createEvidenceMatrix(value.workspace, 'Rollback investigation', 'Failure recovery');
  const sourceProject = value.projects[0].project;
  created.matrix.projects = [{ projectId: sourceProject.id, projectPath: sourceProject.path, name: sourceProject.name, addedAt: new Date().toISOString() }];
  await value.storage.saveEvidenceMatrix(value.workspace, created.matrix);
  const archive = path.join(value.root, 'rollback.claimspan-matrix');
  await exportMatrixBundle(value.storage, value.workspace, created.matrix.id, archive, 'research', 'test', () => undefined);
  const destinationWorkspace = path.join(value.root, 'rollback-destination'); const destinationData = path.join(value.root, 'rollback-data');
  await fs.mkdir(destinationWorkspace); await fs.mkdir(destinationData); const destination = new StorageService(destinationData); await destination.initializeWorkspace(destinationWorkspace);
  destination.listProjects = async () => { throw new Error('Injected post-import indexing failure'); };
  await assert.rejects(() => importMatrixBundle(destination, destinationWorkspace, archive, 'copy', () => undefined), /Injected post-import indexing failure/);
  assert.deepEqual(await fs.readdir(path.join(destinationWorkspace, 'projects')), []);
  await assert.rejects(() => fs.access(path.join(destinationWorkspace, '.claimspan', 'matrices')), { code: 'ENOENT' });
});

test('portable export refuses to pretend a missing project dependency is self-contained', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const created = await value.storage.createEvidenceMatrix(value.workspace, 'Missing dependency', 'Safety test');
  created.matrix.projects = [{ projectId: 'missing-project-id', projectPath: '', name: 'Missing project', addedAt: new Date().toISOString() }];
  await value.storage.saveEvidenceMatrix(value.workspace, created.matrix);
  await assert.rejects(() => exportMatrixBundle(value.storage, value.workspace, created.matrix.id, path.join(value.root, 'unsafe.claimspan-matrix'), 'portable', 'test', () => undefined), /requires every referenced project/i);
});

test('large Canvas graphs and repeated atomic saves reopen without losing references', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const created = await value.storage.createEvidenceMatrix(value.workspace, 'Stress graph', 'Hundreds of nodes and connectors');
  let matrix = created.matrix;
  for (let index = 0; index < 600; index++) matrix = addMatrixNode(matrix, { kind: index % 4 === 0 ? 'note' : 'quotation', title: `Node ${index}`, text: `Stress evidence ${index} Ω`, x: (index % 30) * 230, y: Math.floor(index / 30) * 150 });
  const timestamp = new Date().toISOString();
  matrix.edges = Array.from({ length: 1_200 }, (_, index) => ({ id: `edge-stress-${index}`, fromNodeId: matrix.nodes[index % matrix.nodes.length].id, toNodeId: matrix.nodes[(index + 1 + Math.floor(index / matrix.nodes.length)) % matrix.nodes.length].id, type: index % 2 ? 'supports' : 'related-to', notes: '', createdAt: timestamp, updatedAt: timestamp }));
  matrix.regions = Array.from({ length: 30 }, (_, index) => ({ id: `region-stress-${index}`, title: `Region ${index}`, x: index * 100, y: index * 60, width: 900, height: 480, color: '#94602f', opacity: .12, createdAt: timestamp, updatedAt: timestamp }));
  matrix.timelines = Array.from({ length: 8 }, (_, timelineIndex) => ({ id: `timeline-stress-${timelineIndex}`, title: `Chronology ${timelineIndex}`, description: '', startYear: 1900 + timelineIndex * 10, endYear: 2030, zoom: 2, scrollLeft: 0, createdAt: timestamp, updatedAt: timestamp, events: Array.from({ length: 80 }, (_, eventIndex) => ({ id: `event-${timelineIndex}-${eventIndex}`, title: `Event ${eventIndex}`, description: '', date: String(1900 + timelineIndex * 10 + eventIndex), precision: 'year', nodeIds: [matrix.nodes[(timelineIndex * 80 + eventIndex) % matrix.nodes.length].id], createdAt: timestamp, updatedAt: timestamp })) }));
  matrix.activeTimelineId = matrix.timelines[0].id; matrix.timelineVisible = true;
  // Every accepted edit uses the latest acknowledged revision; stale concurrent
  // snapshots are tested separately and must conflict, never silently overwrite.
  for (let revision = 0; revision < 12; revision++) matrix = (await value.storage.saveEvidenceMatrix(value.workspace, { ...matrix, description: `Atomic revision ${revision}` })).matrix;
  const reopened = await value.storage.loadEvidenceMatrix(value.workspace, matrix.id);
  assert.equal(reopened.matrix.nodes.length, 600); assert.equal(reopened.matrix.edges.length, 1_200); assert.equal(reopened.matrix.regions.length, 30); assert.equal(reopened.matrix.timelines.length, 8);
  assert.ok(reopened.matrix.edges.every((edge) => reopened.matrix.nodes.some((node) => node.id === edge.fromNodeId) && reopened.matrix.nodes.some((node) => node.id === edge.toNodeId)));
  const corrupt = path.join(value.workspace, '.claimspan', 'matrices', 'corrupt.json'); await fs.writeFile(corrupt, '{not valid JSON');
  assert.equal((await value.storage.listEvidenceMatrices(value.workspace)).some((item) => item.id === 'corrupt'), false);
  await assert.rejects(() => value.storage.loadEvidenceMatrix(value.workspace, 'corrupt'));
});

async function writeZip(file, entries) {
  await new Promise((resolve, reject) => {
    const output = createWriteStream(file); const archive = new ZipArchive({ zlib: { level: 1 } });
    output.on('close', resolve); output.on('error', reject); archive.on('error', reject); archive.pipe(output);
    for (const [name, value] of Object.entries(entries)) archive.append(value, { name });
    void archive.finalize();
  });
}

async function attachmentFiles(root) {
  const files = {
    text: path.join(root, 'research notes.md'), image: path.join(root, 'evidence.png'), pdf: path.join(root, 'document.pdf'),
    video: path.join(root, 'long-video.mp4'), audio: path.join(root, 'interview.wav'), spreadsheet: path.join(root, 'findings.csv'), workbook: path.join(root, 'workbook.xlsx'), openDocumentSheet: path.join(root, 'open-document.ods'), binary: path.join(root, 'archive.custom'), corrupt: path.join(root, 'corrupt-image.png'), corruptPdf: path.join(root, 'corrupt-document.pdf')
  };
  await fs.writeFile(files.text, '# Finding\nExact quoted evidence survives.\n');
  await fs.writeFile(files.image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  await fs.writeFile(files.pdf, '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 3/Kids[]>>endobj\n%%EOF\n');
  await fs.writeFile(files.video, Buffer.alloc(0)); await fs.truncate(files.video, 16 * 1024 * 1024);
  await fs.writeFile(files.audio, Buffer.from('RIFF0000WAVEfmt '));
  await fs.writeFile(files.spreadsheet, 'Claim,Status,Note\n"Orbital, object",Verified,"Exact evidence"\n');
  await writeZip(files.workbook, {
    'xl/sharedStrings.xml': '<sst><si><t>Claim</t></si><si><t>Verified finding</t></si></sst>',
    'xl/workbook.xml': '<workbook><sheets><sheet name="Evidence"/></sheets></workbook>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row><row><c r="A2" t="s"><v>1</v></c></row></sheetData></worksheet>'
  });
  await writeZip(files.openDocumentSheet, { 'content.xml': '<office:document-content><table:table table:name="ODS Evidence"><table:table-row><table:table-cell><text:p>Claim</text:p></table:table-cell><table:table-cell><text:p>Status</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Archive</text:p></table:table-cell><table:table-cell><text:p>Verified</text:p></table:table-cell></table:table-row></table:table></office:document-content>' });
  await fs.writeFile(files.binary, Buffer.from([0, 1, 2, 3, 254, 255])); await fs.writeFile(files.corrupt, 'not a real image'); await fs.writeFile(files.corruptPdf, '%PDF-corrupt');
  return files;
}

test('standalone Matrix imports every supported evidence family without creating a project or reading large media into metadata', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const files = await attachmentFiles(value.root); const created = await value.storage.createEvidenceMatrix(value.workspace, 'Independent files', 'No project dependency');
  const entries = Object.values(files).map((filePath, index) => ({ path: filePath, x: 50 + index * 25, y: 80 + index * 25 }));
  const added = await value.storage.addMatrixAttachments(value.workspace, created.matrix.id, entries, 'external');
  assert.deepEqual(new Set(added.matrix.attachments.map((item) => item.kind)), new Set(['text', 'image', 'pdf', 'video', 'audio', 'spreadsheet', 'binary']));
  assert.equal(added.matrix.nodes.filter((node) => node.kind === 'attachment').length, entries.length);
  assert.equal(added.matrix.projects.length, 0); assert.equal((await value.storage.listProjects(value.workspace)).length, 3);
  const video = added.matrix.attachments.find((item) => item.originalName === path.basename(files.video));
  assert.equal(video.sizeBytes, 16 * 1024 * 1024); assert.ok(JSON.stringify(added.matrix).length < 100_000);
  const text = added.matrix.attachments.find((item) => item.kind === 'text'); const preview = await value.storage.previewMatrixAttachment(value.workspace, created.matrix.id, text.id);
  assert.match(preview.text, /Exact quoted evidence/); assert.equal(preview.truncated, false);
  const pdf = added.matrix.attachments.find((item) => item.kind === 'pdf'); const pdfPreview = await value.storage.previewMatrixAttachment(value.workspace, created.matrix.id, pdf.id);
  assert.equal(pdfPreview.pdfPageCount, 3); assert.match(pdfPreview.url, /^file:/);
  const corruptPdf = added.matrix.attachments.find((item) => item.originalName === 'corrupt-document.pdf'); const corruptPdfPreview = await value.storage.previewMatrixAttachment(value.workspace, created.matrix.id, corruptPdf.id);
  assert.equal(corruptPdfPreview.attachment.missing, true); assert.match(corruptPdfPreview.error, /PDF header is corrupt/i);
  const image = added.matrix.attachments.find((item) => item.originalName === 'corrupt-image.png'); const corruptPreview = await value.storage.previewMatrixAttachment(value.workspace, created.matrix.id, image.id);
  assert.match(corruptPreview.url, /^file:/, 'corrupt media is exposed lazily and renderer decoding may fail safely');
  const spreadsheet = added.matrix.attachments.find((item) => item.kind === 'spreadsheet'); const spreadsheetPreview = await value.storage.previewMatrixAttachment(value.workspace, created.matrix.id, spreadsheet.id);
  assert.deepEqual(spreadsheetPreview.table[0], ['Claim', 'Status', 'Note']); assert.deepEqual(spreadsheetPreview.table[1], ['Orbital, object', 'Verified', 'Exact evidence']);
  const workbook = added.matrix.attachments.find((item) => item.originalName === 'workbook.xlsx'); const workbookPreview = await value.storage.previewMatrixAttachment(value.workspace, created.matrix.id, workbook.id);
  assert.equal(workbookPreview.sheetName, 'Evidence'); assert.deepEqual(workbookPreview.table, [['Claim', '42'], ['Verified finding']]);
  const ods = added.matrix.attachments.find((item) => item.originalName === 'open-document.ods'); const odsPreview = await value.storage.previewMatrixAttachment(value.workspace, created.matrix.id, ods.id);
  assert.equal(odsPreview.sheetName, 'ODS Evidence'); assert.deepEqual(odsPreview.table, [['Claim', 'Status'], ['Archive', 'Verified']]);
  const binary = added.matrix.attachments.find((item) => item.kind === 'binary'); const binaryPreview = await value.storage.previewMatrixAttachment(value.workspace, created.matrix.id, binary.id);
  assert.match(binaryPreview.warning, /safe embedded renderer/); assert.equal(binaryPreview.hexPreview, '00010203feff');
});

test('segment attachments are copied into the owning segment and previewed without opening an external application', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const files = await attachmentFiles(value.root); const { project } = value.projects[0]; const segment = structuredClone(value.projects[0].segment);
  const attached = await value.storage.attachSource(project.path, segment.id, files.spreadsheet, true);
  segment.sources.push({ id: 'source-managed-table', kind: 'file', label: attached.label, value: attached.value, linked: false });
  await value.storage.saveSegment(project.path, segment);
  assert.equal(path.dirname(attached.value), path.join(project.path, 'segments', segment.id, 'sources'));
  assert.notEqual(attached.value, files.spreadsheet); assert.equal(await fs.readFile(files.spreadsheet, 'utf8'), await fs.readFile(attached.value, 'utf8'));
  const preview = await value.storage.previewSegmentAttachment(project.path, segment.id, 'source-managed-table');
  assert.equal(preview.attachment.kind, 'spreadsheet'); assert.deepEqual(preview.table[1], ['Orbital, object', 'Verified', 'Exact evidence']);
});

test('segment attachment preview recognizes a workspace alias and enforces the owning directory', async (t) => {
  const value = await fixture();
  t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const workspaceAlias = path.join(value.root, 'workspace-alias');
  const directoryLinkType = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.symlink(value.workspace, workspaceAlias, directoryLinkType);
  const { project } = value.projects[0];
  const projectPath = path.join(workspaceAlias, 'projects', project.slug);
  const segment = structuredClone(value.projects[0].segment);
  const spreadsheet = path.join(value.root, 'evidence.csv');
  await fs.writeFile(spreadsheet, 'Claim,Status\nManaged,Verified\n');
  const attached = await value.storage.attachSource(projectPath, segment.id, spreadsheet, true);
  const sources = path.dirname(attached.value);
  const sibling = path.join(path.dirname(sources), 'sources-other');
  await fs.mkdir(sibling);
  await fs.copyFile(spreadsheet, path.join(sibling, 'evidence.csv'));
  const linkedDirectory = path.join(sources, 'linked-directory');
  await fs.symlink(sibling, linkedDirectory, directoryLinkType);
  const managed = process.platform === 'win32' ? attached.value.toUpperCase() : attached.value;
  const traversal = [sources, '..', 'sources-other', 'evidence.csv'].join(path.sep);
  segment.sources.push(
    { id: 'managed-table', kind: 'file', label: attached.label, value: managed, linked: false },
    { id: 'outside-table', kind: 'file', label: 'Outside table', value: traversal, linked: true },
    { id: 'linked-table', kind: 'file', label: 'Linked table', value: path.join(linkedDirectory, 'evidence.csv'), linked: true }
  );
  await value.storage.saveSegment(projectPath, segment);

  const preview = await value.storage.previewSegmentAttachment(projectPath, segment.id, 'managed-table');
  assert.deepEqual(preview.table[1], ['Managed', 'Verified']);
  await assert.rejects(value.storage.previewSegmentAttachment(projectPath, segment.id, 'outside-table'), /Only managed files/);
  await assert.rejects(value.storage.previewSegmentAttachment(projectPath, segment.id, 'linked-table'), /Only managed files/);
  await fs.rename(sources, path.join(path.dirname(sources), 'sources-original'));
  await fs.symlink(sibling, sources, directoryLinkType);
  await assert.rejects(value.storage.previewSegmentAttachment(projectPath, segment.id, 'managed-table'), /Linked paths are not allowed/);
});

test('complete Canvas export is self-contained vector artwork and ignores the current viewport', () => {
  let matrix = addMatrixNode(emptyEvidenceMatrix('Wall <map> & evidence'), { kind: 'note', title: 'Claim <one>', text: 'A long, readable finding with special characters & provenance.', x: -220, y: 120, width: 300, height: 170, color: '#94602f' });
  matrix = addMatrixNode(matrix, { kind: 'attachment', title: 'Named spoiler', text: '', x: 1800, y: 920, width: 320, height: 210, color: '#58718c' }); matrix.nodes[1].collapsed = true;
  const timestamp = new Date().toISOString(); matrix.edges = [{ id: 'edge-export', fromNodeId: matrix.nodes[0].id, toNodeId: matrix.nodes[1].id, type: 'supports', notes: '', createdAt: timestamp, updatedAt: timestamp }];
  matrix.regions = [{ id: 'region-export', title: 'Printable region', x: -260, y: 80, width: 2500, height: 1100, color: '#94602f', opacity: .12, createdAt: timestamp, updatedAt: timestamp }];
  matrix.viewport = { x: -9999, y: 7777, zoom: .2 };
  const exported = renderEvidenceMatrixSvg(matrix, 'light');
  assert.ok(exported.width >= 2500); assert.ok(exported.height >= 1100); assert.match(exported.svg, /^<svg /); assert.match(exported.svg, /<polyline/); assert.match(exported.svg, /Named spoiler/);
  assert.match(exported.svg, /Wall &lt;map&gt; &amp; evidence/); assert.doesNotMatch(exported.svg, /-9999|7777/); assert.match(exported.svg, /exported by claimspan/);
  assert.match(exported.svg, /<text x="1814"[^>]*>ATTACHMENT<\/text><text x="1886"/, 'long node kinds must reserve enough header space before the title');
});

test('managed copies are atomic, renderer saves cannot replace trusted attachment paths, and originals stay untouched', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const files = await attachmentFiles(value.root); const original = await fs.readFile(files.text, 'utf8'); const created = await value.storage.createEvidenceMatrix(value.workspace, 'Managed files', 'Atomic copy');
  const added = await value.storage.addMatrixAttachments(value.workspace, created.matrix.id, [{ path: files.text, x: 10, y: 20 }], 'managed');
  const attachment = added.matrix.attachments[0]; const managed = await value.storage.getMatrixAttachmentPath(value.workspace, created.matrix.id, attachment.id);
  assert.notEqual(managed, files.text); assert.equal(await fs.readFile(managed, 'utf8'), original);
  const tampered = structuredClone(added.matrix); tampered.attachments[0].managedPath = `${attachment.id}/../../outside.txt`; tampered.attachments[0].externalPath = path.join(value.root, 'secret.txt');
  await assert.rejects(() => value.storage.saveEvidenceMatrix(value.workspace, tampered), /Unsafe managed attachment path/);
  let reopened = await value.storage.loadEvidenceMatrix(value.workspace, created.matrix.id);
  assert.equal(reopened.matrix.attachments[0].managedPath, attachment.managedPath); assert.equal(reopened.matrix.attachments[0].externalPath, undefined);
  const replacement = path.join(value.root, 'replacement notes.md'); await fs.writeFile(replacement, '# Replacement\nManaged evidence remains internal.\n');
  reopened = await value.storage.relocateMatrixAttachment(value.workspace, created.matrix.id, attachment.id, replacement);
  const relocated = reopened.matrix.attachments[0]; const relocatedPath = await value.storage.getMatrixAttachmentPath(value.workspace, created.matrix.id, attachment.id);
  assert.equal(relocated.storage, 'managed'); assert.equal(relocated.externalPath, undefined); assert.notEqual(relocatedPath, replacement); assert.match(await fs.readFile(relocatedPath, 'utf8'), /remains internal/);
  await assert.rejects(() => fs.access(managed)); assert.match(await fs.readFile(replacement, 'utf8'), /Replacement/);
  await assert.rejects(() => value.storage.addMatrixAttachments(value.workspace, created.matrix.id, [{ path: files.image, x: 30, y: 30 }, { path: path.join(value.root, 'vanished.pdf'), x: 60, y: 60 }], 'managed'));
  const afterFailure = await value.storage.loadEvidenceMatrix(value.workspace, created.matrix.id); assert.equal(afterFailure.matrix.attachments.length, 1);
  const attachmentRoot = path.join(value.workspace, '.claimspan', 'matrix-attachments', created.matrix.id); const entries = await fs.readdir(attachmentRoot);
  assert.deepEqual(entries, [attachment.id]); assert.equal(await fs.readFile(files.text, 'utf8'), original);
});

test('attachment excerpts preserve exact text offsets or PDF pages and remain linkable after reopen', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const files = await attachmentFiles(value.root); const created = await value.storage.createEvidenceMatrix(value.workspace, 'Attachment excerpts', 'Provenance');
  const added = await value.storage.addMatrixAttachments(value.workspace, created.matrix.id, [{ path: files.text, x: 10, y: 20 }, { path: files.pdf, x: 400, y: 20 }], 'external');
  const textAttachment = added.matrix.attachments.find((item) => item.kind === 'text'); const textNode = added.matrix.nodes.find((item) => item.attachmentId === textAttachment.id);
  const exact = 'Exact quoted evidence'; const full = await fs.readFile(files.text, 'utf8'); const start = full.indexOf(exact);
  const firstPosition = freeMatrixNodePosition(added.matrix, { x: textNode.x + textNode.width + 40, y: textNode.y + 20 });
  let matrix = addQuotationNode(added.matrix, textNode.id, exact, { projectId: 'matrix-local', kind: 'attachment', entityId: textAttachment.id, attachmentId: textAttachment.id, sourceLabel: textAttachment.originalName, textStart: start, textEnd: start + exact.length }, firstPosition);
  const secondPosition = freeMatrixNodePosition(matrix, { x: textNode.x + textNode.width + 40, y: textNode.y + 20 });
  matrix = addQuotationNode(matrix, textNode.id, 'Second excerpt selected without closing the document.', { projectId: 'matrix-local', kind: 'attachment', entityId: textAttachment.id, attachmentId: textAttachment.id, sourceLabel: textAttachment.originalName, textStart: start + exact.length, textEnd: start + exact.length + 10 }, secondPosition);
  const [firstQuote, secondQuote] = matrix.nodes.slice(-2);
  assert.ok(firstQuote.x + firstQuote.width <= secondQuote.x || secondQuote.x + secondQuote.width <= firstQuote.x || firstQuote.y + firstQuote.height <= secondQuote.y || secondQuote.y + secondQuote.height <= firstQuote.y, 'repeated excerpts must be placed without overlap');
  const pdfAttachment = added.matrix.attachments.find((item) => item.kind === 'pdf'); const pdfNode = added.matrix.nodes.find((item) => item.attachmentId === pdfAttachment.id);
  matrix = addQuotationNode(matrix, pdfNode.id, 'Evidence copied from PDF page three.', { projectId: 'matrix-local', kind: 'attachment', entityId: pdfAttachment.id, attachmentId: pdfAttachment.id, sourceLabel: pdfAttachment.originalName, pageNumber: 3 });
  await value.storage.saveEvidenceMatrix(value.workspace, matrix); const reopened = await value.storage.loadEvidenceMatrix(value.workspace, matrix.id);
  const textQuote = reopened.matrix.nodes.find((item) => item.text === exact); const pdfQuote = reopened.matrix.nodes.find((item) => item.source?.pageNumber === 3);
  assert.equal(textQuote.source.textStart, start); assert.equal(textQuote.source.textEnd, start + exact.length); assert.equal(pdfQuote.source.attachmentId, pdfAttachment.id);
  assert.ok(reopened.matrix.edges.some((edge) => edge.fromNodeId === textQuote.id && edge.toNodeId === textNode.id));
});

test('missing external files degrade safely, can be relocated, and managed removal never modifies originals', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const files = await attachmentFiles(value.root); const created = await value.storage.createEvidenceMatrix(value.workspace, 'Missing files', 'Recovery');
  let added = await value.storage.addMatrixAttachments(value.workspace, created.matrix.id, [{ path: files.audio, x: 10, y: 10 }], 'external'); const attachment = added.matrix.attachments[0];
  const replacement = path.join(value.root, 'replacement.wav'); await fs.copyFile(files.audio, replacement); await fs.rm(files.audio);
  added = await value.storage.loadEvidenceMatrix(value.workspace, created.matrix.id); assert.equal(added.matrix.attachments[0].missing, true);
  const unavailable = await value.storage.previewMatrixAttachment(value.workspace, created.matrix.id, attachment.id); assert.equal(unavailable.attachment.missing, true); assert.ok(unavailable.error);
  added = await value.storage.relocateMatrixAttachment(value.workspace, created.matrix.id, attachment.id, replacement); assert.equal(added.matrix.attachments[0].missing, false);
  const replacementBytes = await fs.readFile(replacement); added = await value.storage.removeMatrixAttachment(value.workspace, created.matrix.id, attachment.id);
  assert.equal(added.matrix.attachments.length, 0); assert.equal(added.matrix.nodes.length, 0); assert.deepEqual(await fs.readFile(replacement), replacementBytes);
});

test('lightweight and portable Matrix archives disclose or restore independent attachment dependencies', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const files = await attachmentFiles(value.root); const created = await value.storage.createEvidenceMatrix(value.workspace, 'Attachment archive', 'Portability');
  let added = await value.storage.addMatrixAttachments(value.workspace, created.matrix.id, [{ path: files.text, x: 10, y: 10 }], 'managed');
  added = await value.storage.addMatrixAttachments(value.workspace, created.matrix.id, [{ path: files.video, x: 100, y: 10 }], 'external');
  const managedId = added.matrix.attachments.find((item) => item.storage === 'managed').id; const externalId = added.matrix.attachments.find((item) => item.storage === 'external').id;
  const lightweight = path.join(value.root, 'lightweight.claimspan-matrix'); await exportMatrixBundle(value.storage, value.workspace, created.matrix.id, lightweight, { mode: 'research', includeExternalAttachments: false }, 'test', () => undefined);
  const destinationWorkspace = path.join(value.root, 'attachment-destination'); const destinationData = path.join(value.root, 'attachment-data'); await fs.mkdir(destinationWorkspace); await fs.mkdir(destinationData); const destination = new StorageService(destinationData); await destination.initializeWorkspace(destinationWorkspace);
  const lightweightImport = await importMatrixBundle(destination, destinationWorkspace, lightweight, 'copy', () => undefined); assert.deepEqual(lightweightImport.missingAttachmentIds, [externalId]);
  const lightweightMatrix = await destination.loadEvidenceMatrix(destinationWorkspace, lightweightImport.matrixId); assert.equal(lightweightMatrix.matrix.attachments.find((item) => item.id === managedId).missing, false); assert.equal(lightweightMatrix.matrix.attachments.find((item) => item.id === externalId).missing, true);
  await assert.rejects(() => exportMatrixBundle(value.storage, value.workspace, created.matrix.id, path.join(value.root, 'unapproved.claimspan-matrix'), { mode: 'portable', includeExternalAttachments: false }, 'test', () => undefined), /explicit approval/i);
  const portable = path.join(value.root, 'portable.claimspan-matrix'); await exportMatrixBundle(value.storage, value.workspace, created.matrix.id, portable, { mode: 'portable', includeExternalAttachments: true }, 'test', () => undefined);
  const portableImport = await importMatrixBundle(destination, destinationWorkspace, portable, 'copy', () => undefined); assert.deepEqual(portableImport.missingAttachmentIds, []);
  const portableMatrix = await destination.loadEvidenceMatrix(destinationWorkspace, portableImport.matrixId); assert.ok(portableMatrix.matrix.attachments.every((item) => item.storage === 'managed' && !item.missing));
  assert.equal((await fs.stat(await destination.getMatrixAttachmentPath(destinationWorkspace, portableImport.matrixId, externalId))).size, 16 * 1024 * 1024);
});

test('portable Matrix archives validate and restore spreadsheet and binary attachments', async (t) => {
  const value = await fixture(); t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const files = await attachmentFiles(value.root); const created = await value.storage.createEvidenceMatrix(value.workspace, 'Spreadsheet and binary archive', 'Archive validator regression');
  let added = await value.storage.addMatrixAttachments(value.workspace, created.matrix.id, [{ path: files.spreadsheet, x: 10, y: 10 }], 'managed');
  added = await value.storage.addMatrixAttachments(value.workspace, created.matrix.id, [{ path: files.binary, x: 400, y: 10 }], 'external');
  assert.deepEqual(new Set(added.matrix.attachments.map((item) => item.kind)), new Set(['spreadsheet', 'binary']));
  const archive = path.join(value.root, 'spreadsheet-binary.claimspan-matrix');
  await exportMatrixBundle(value.storage, value.workspace, created.matrix.id, archive, { mode: 'portable', includeExternalAttachments: true }, 'test', () => undefined);
  const destinationWorkspace = path.join(value.root, 'spreadsheet-binary-destination'); const destinationData = path.join(value.root, 'spreadsheet-binary-data');
  await fs.mkdir(destinationWorkspace); await fs.mkdir(destinationData); const destination = new StorageService(destinationData); await destination.initializeWorkspace(destinationWorkspace);
  const imported = await importMatrixBundle(destination, destinationWorkspace, archive, 'copy', () => undefined);
  assert.deepEqual(imported.missingAttachmentIds, []);
  const reopened = await destination.loadEvidenceMatrix(destinationWorkspace, imported.matrixId);
  assert.deepEqual(new Set(reopened.matrix.attachments.map((item) => item.kind)), new Set(['spreadsheet', 'binary']));
  assert.ok(reopened.matrix.attachments.every((item) => item.storage === 'managed' && !item.missing));
  for (const attachment of reopened.matrix.attachments) await fs.access(await destination.getMatrixAttachmentPath(destinationWorkspace, imported.matrixId, attachment.id));
});
