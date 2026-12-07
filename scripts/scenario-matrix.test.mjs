import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const time = require('../dist-electron/src/lib/time.js');
const indexes = require('../dist-electron/src/lib/indexes.js');
const transcript = require('../dist-electron/src/lib/transcriptSearch.js');
const tags = require('../dist-electron/src/shared/tags.js');
const taxonomy = require('../dist-electron/src/lib/taxonomy.js');
const browser = require('../dist-electron/src/lib/projectBrowser.js');
const research = require('../dist-electron/src/lib/researchWorkspace.js');
const matrix = require('../dist-electron/src/lib/evidenceMatrix.js');
const media = require('../dist-electron/src/lib/media.js');
const validation = require('../dist-electron/electron/validation.js');
const { parseE2eWindowBounds } = require('../dist-electron/electron/windowBounds.js');

let registered = 0;
function scenario(group, name, run) {
  registered += 1;
  test(`${String(registered).padStart(3, '0')} [${group}] ${name}`, run);
}

const now = '2026-01-02T03:04:05.000Z';
const makeWord = (id, text, start, correctedText) => ({ id, text, start, end: start + .4, ...(correctedText === undefined ? {} : { correctedText }) });
const makeSegment = (id, start, overrides = {}) => ({
  id, label: overrides.label, title: overrides.title ?? `Title ${id}`, start, end: start + 2,
  transcriptSnapshot: overrides.transcriptSnapshot ?? `Transcript ${id}`, laneId: overrides.laneId ?? 'lane-1',
  createdAt: now, updatedAt: now, status: overrides.status ?? 'Unreviewed', color: overrides.color,
  tags: overrides.tags ?? [], sources: overrides.sources ?? [], clips: overrides.clips ?? [], contextLens: overrides.contextLens,
  codex: { cwd: '', status: 'disabled' }
});
const baseSource = (overrides = {}) => ({
  kind: 'reference', originalPath: '/media/source.mp4', path: '/media/source.mp4', url: 'file:///media/source.mp4', exists: true,
  duration: 120, width: 1920, height: 1080, frameRate: 30, videoCodec: 'h264', audioCodec: 'aac', format: 'mov,mp4,m4a,3gp,3g2,mj2',
  container: 'mov,mp4,m4a,3gp,3g2,mj2', waveformReady: true, thumbnails: [], subtitleStreams: [], ...overrides
});

// 45 timeline and time scenarios.
[
  [0, false, '00:00'], [0, true, '00:00.000'], [.001, true, '00:00.001'], [.9996, true, '00:01.000'],
  [59.999, true, '00:59.999'], [60, false, '01:00'], [3599.4, false, '59:59'], [3600, false, '01:00:00'],
  [3661.125, true, '01:01:01.125'], [-5, false, '00:00']
].forEach(([value, precise, expected], index) => scenario('time', `format boundary ${index + 1}`, () => assert.equal(time.formatTime(value, precise), expected)));

[
  ['0', 0], [' 12.5 ', 12.5], ['00:00', 0], ['01:02', 62], ['59:59.5', 3599.5], ['1:00:00', 3600], ['10:20:30.25', 37230.25],
  ['', null], ['abc', null], ['1:2:3:4', null], ['1:60', null], ['1:00:60', null], ['-1', null], ['1:-2', null], ['1::2', null]
].forEach(([value, expected], index) => scenario('time', `parse user input ${index + 1}: ${JSON.stringify(value)}`, () => assert.equal(time.parseTime(value), expected)));

[
  [700, .1], [600, .1], [599, .25], [240, .25], [239, .5], [100, .5], [35, 1], [10, 5], [3, 15], [1.2, 60]
].forEach(([zoom, expected], index) => scenario('time', `ruler scale ${index + 1}`, () => assert.equal(time.rulerStep(zoom), expected)));

[
  ['round trip coordinate', () => assert.equal(time.xToSeconds(time.secondsToX(12.5, 4), 4), 12.5)],
  ['zero zoom coordinate', () => assert.equal(time.xToSeconds(500, 0), 0)],
  ['fit regular duration', () => assert.equal(time.fitTimelineZoom(100, 500), 5)],
  ['fit invalid duration', () => assert.equal(time.fitTimelineZoom(0, 500), .15)],
  ['clamp below fit', () => assert.equal(time.clampTimelineZoom(.1, 100, 500), 5)],
  ['clamp above maximum', () => assert.equal(time.clampTimelineZoom(1000, 100, 500), 900)],
  ['clamp scroll negative', () => assert.equal(time.clampTimelineScroll(-5, 100, 10, 500), 0)],
  ['clamp scroll beyond duration', () => assert.equal(time.clampTimelineScroll(9999, 100, 10, 500), 500)],
  ['wheel zoom in', () => assert.ok(time.timelineWheelZoom(10, -120, 100, 500) > 10)],
  ['wheel zoom out', () => assert.ok(time.timelineWheelZoom(10, 120, 100, 500) < 10)]
].forEach(([name, run]) => scenario('time', name, run));

// 25 indexes and virtual-window scenarios.
[
  [[], 1, 0], [[1], 0, 0], [[1], 1, 0], [[1], 2, 1], [[1, 3, 5], 0, 0], [[1, 3, 5], 1, 0],
  [[1, 3, 5], 2, 1], [[1, 3, 5], 5, 2], [[1, 3, 5], 6, 3], [[-4, 0, 0, 9], 0, 1]
].forEach(([values, needle, expected], index) => scenario('indexes', `lower bound ${index + 1}`, () => assert.equal(indexes.lowerBound(values, needle), expected)));

[
  { name: 'overlap first item', range: [0, 1], expected: ['a'] },
  { name: 'touching endpoints included', range: [2, 3], expected: ['a', 'b'] },
  { name: 'reversed query normalized', range: [6, 3], expected: ['b', 'c'] },
  { name: 'gap returns empty', range: [8, 9], expected: [] },
  { name: 'negative window', range: [-4, -1], expected: [] },
  { name: 'wide window finds all', range: [-1, 20], expected: ['a', 'b', 'c'] },
  { name: 'unsorted input is sorted', range: [4, 5], expected: ['b'] },
  { name: 'zero-width query hits containing item', range: [5, 5], expected: ['b'] }
].forEach(({ name, range, expected }) => scenario('indexes', name, () => {
  const index = new indexes.TimeIndex([{ id: 'c', start: 6, end: 7 }, { id: 'a', start: 0, end: 2 }, { id: 'b', start: 3, end: 5 }]);
  assert.deepEqual(index.range(...range).map((item) => item.id), expected);
}));

[
  ['timeIndex cache reuses immutable list', () => { const list = [{ start: 0, end: 1 }]; assert.strictEqual(indexes.timeIndex(list), indexes.timeIndex(list)); }],
  ['idIndex records last duplicate deterministically', () => assert.equal(indexes.idIndex([{ id: 'x' }, { id: 'x' }]).get('x'), 1)],
  ['idIndex cache reuses list', () => { const list = [{ id: 'x' }]; assert.strictEqual(indexes.idIndex(list), indexes.idIndex(list)); }],
  ['indexByLane groups mixed input', () => assert.deepEqual([...indexes.indexByLane([{ id: 'a', laneId: 'x' }, { id: 'b', laneId: 'y' }, { id: 'c', laneId: 'x' }]).entries()].map(([key, list]) => [key, list.map((item) => item.id)]), [['x', ['a', 'c']], ['y', ['b']]])],
  ['windowRange clamps beginning', () => assert.deepEqual(indexes.windowRange([0, 50, 100, 150], 0, 20, 0), { start: 0, end: 2 })],
  ['windowRange includes overscan', () => assert.deepEqual(indexes.windowRange([0, 50, 100, 150, 200], 100, 10, 60), { start: 0, end: 5 - 1 })],
  ['windowRange clamps end', () => assert.deepEqual(indexes.windowRange([0, 50, 100], 500, 100, 0), { start: 2, end: 2 })]
].forEach(([name, run]) => scenario('indexes', name, run));

// 30 transcript-search scenarios.
[
  ['  Alpha   BETA ', 'alpha beta'], ['ＡＢＣ', 'abc'], ['Straße', 'straße'], ['ΔΟΚΙΜΗ', 'δοκιμη'], ['ZaŻóŁĆ', 'zażółć'],
  ['line\nbreak', 'line break'], ['tab\tbreak', 'tab break'], ['', ''], ['   ', ''], ['e\u0301', 'é']
].forEach(([value, expected], index) => scenario('transcript', `normalization ${index + 1}`, () => assert.equal(transcript.normalizeSearchText(value), expected)));

const words = [makeWord('w1', 'Alpha', 0), makeWord('w2', 'BETA', 1, 'Beta'), makeWord('w3', 'gamma', 2), makeWord('w4', 'Alpha', 3), makeWord('w5', 'delta', 4), makeWord('w6', 'ΔΟΚΙΜΗ', 5), makeWord('w7', 'δεδομενα', 6)];
[
  ['alpha', 2, [0, 3]], ['alpha beta', 1, [0]], ['beta gamma', 1, [1]], ['gamma alpha', 1, [2]], ['delta', 1, [4]],
  ['δοκιμη δεδομενα', 1, [5]], ['ΔΟΚΙΜΗ', 1, [5]], ['missing', 0, []], ['', 0, []], ['   ', 0, []],
  ['alpha   beta', 1, [0]], ['beta gamma alpha', 1, [1]], ['a', 8, [0, 0, 1, 2, 2, 3, 3, 4]], ['Alpha delta', 1, [3]], ['δεδομενα', 1, [6]]
].forEach(([query, count, starts], index) => scenario('transcript', `query ${index + 1}: ${JSON.stringify(query)}`, () => {
  const result = transcript.searchTranscript(words, query);
  assert.equal(result.length, count);
  assert.deepEqual(result.map((item) => item.startWord), starts);
  assert.ok(result.every((item) => item.end >= item.start));
}));

[
  ['index cache is stable', () => assert.strictEqual(transcript.transcriptSearchIndex(words), transcript.transcriptSearchIndex(words))],
  ['empty transcript index', () => assert.deepEqual(transcript.transcriptSearchIndex([]), { text: '', wordStarts: [], wordEnds: [] })],
  ['corrected text is indexed', () => assert.match(transcript.transcriptSearchIndex(words).text, /beta/)],
  ['match preserves display casing', () => assert.equal(transcript.searchTranscript(words, 'beta')[0].text, 'Beta')],
  ['match preserves source timestamps', () => assert.deepEqual(transcript.searchTranscript(words, 'δοκιμη δεδομενα').map(({ start, end }) => ({ start, end })), [{ start: 5, end: 6.4 }])]
].forEach(([name, run]) => scenario('transcript', name, run));

// 30 tags and taxonomy scenarios.
[
  ['  Radar  ', 'Radar'], ['ＡＢＣ', 'ABC'], ['e\u0301', 'é'], ['\tTag\n', 'Tag'], ['', ''], ['   ', '']
].forEach(([value, expected], index) => scenario('tags', `label normalization ${index + 1}`, () => assert.equal(tags.normaliseTagLabel(value), expected)));
[
  [' Radar ', 'radar'], ['RADAR', 'radar'], ['ΔοΚιΜη', 'δοκιμη'], ['ＡＢＣ', 'abc'], ['', ''], ['  ', '']
].forEach(([value, expected], index) => scenario('tags', `key normalization ${index + 1}`, () => assert.equal(tags.normaliseTagKey(value), expected)));

[
  [['Radar', 'radar', ' RADAR '], ['Radar']],
  [['One', '', ' two ', 'ONE'], ['One', 'two']],
  [['ＡＢＣ', 'abc'], ['ABC']],
  [['É', 'e\u0301'], ['É']],
  [[], []],
  [['  ', '\t'], []]
].forEach(([values, expected], index) => scenario('tags', `unique set ${index + 1}`, () => assert.deepEqual(tags.uniqueTags(values), expected)));

[
  ['defaults are populated', () => { const value = taxonomy.normaliseProjectTaxonomy(); assert.equal(value.statuses.length, 6); assert.equal(value.relations.length, 4); }],
  ['duplicate status IDs collapse', () => assert.equal(taxonomy.normaliseProjectTaxonomy({ statuses: [{ id: 'x', label: 'A', emoji: '1', color: '#112233' }, { id: 'x', label: 'B', emoji: '2', color: '#445566' }] }).statuses.length, 1)],
  ['invalid status color falls back', () => assert.equal(taxonomy.normaliseProjectTaxonomy({ statuses: [{ id: 'x', label: 'X', emoji: '!', color: 'red' }] }).statuses[0].color, '#8994a2')],
  ['invalid relation color falls back', () => assert.equal(taxonomy.normaliseProjectTaxonomy({ relations: [{ id: 'x', label: 'X', color: 'red' }] }).relations[0].color, '#94602f')],
  ['blank label falls back to ID', () => assert.equal(taxonomy.normaliseProjectTaxonomy({ statuses: [{ id: 'x', label: ' ', emoji: '!', color: '#112233' }] }).statuses[0].label, 'x')],
  ['blank emoji falls back to bullet', () => assert.equal(taxonomy.normaliseProjectTaxonomy({ statuses: [{ id: 'x', label: 'X', emoji: ' ', color: '#112233' }] }).statuses[0].emoji, '•')],
  ['retired duplicate active is removed', () => assert.equal(taxonomy.normaliseProjectTaxonomy({ statuses: [{ id: 'x', label: 'X', emoji: '!', color: '#112233' }], retiredStatuses: [{ id: 'x', label: 'Old', emoji: '?', color: '#112233' }] }).retiredStatuses.length, 0)],
  ['custom status lookup', () => assert.equal(taxonomy.statusDefinition('x', { statuses: [{ id: 'x', label: 'Custom', emoji: '!', color: '#112233' }] }).label, 'Custom')],
  ['unknown status remains readable', () => assert.deepEqual(taxonomy.statusDefinition('legacy'), { id: 'legacy', label: 'legacy', emoji: '•', color: '#8994a2' })],
  ['custom relation lookup', () => assert.equal(taxonomy.relationDefinition('x', { relations: [{ id: 'x', label: 'Custom', color: '#112233' }] }).label, 'Custom')],
  ['unknown relation remains readable', () => assert.deepEqual(taxonomy.relationDefinition('legacy'), { id: 'legacy', label: 'legacy', color: '#94602f' })],
  ['merge adds definitions without duplicates', () => { const value = taxonomy.mergeProjectTaxonomies({ statuses: [{ id: 'a', label: 'A', emoji: 'A', color: '#112233' }] }, { statuses: [{ id: 'b', label: 'B', emoji: 'B', color: '#223344' }, { id: 'a', label: 'Other', emoji: 'O', color: '#334455' }] }); assert.deepEqual(value.statuses.map((item) => item.id), ['a', 'b']); }]
].forEach(([name, run]) => scenario('taxonomy', name, run));

// 30 Project Browser scenarios.
const pbSegments = [
  makeSegment('SEG-0002', 20, { label: 'Second claim', title: 'Beta observation', tags: ['Radar', '  NIGHT  '], sources: [{ id: 'src-b', label: 'Photo', kind: 'file', value: 'photo.png' }] }),
  makeSegment('SEG-0001', 10, { label: 'First claim', title: 'Alpha observation', status: 'Verified', tags: ['radar', 'Poland', 'POLAND'], transcriptSnapshot: 'Object over Warsaw' }),
  makeSegment('SEG-0003', 30, { title: 'Gamma observation', tags: [], sources: [{ id: 'src-c', label: 'Report', kind: 'url', value: 'https://example.com/report' }] })
];
const pbLinks = [{ id: 'link-1', from: 'SEG-0001', to: 'SEG-0002', type: 'Supports', createdAt: now }, { id: 'link-2', from: 'SEG-0003', to: 'SEG-9999', type: 'Related', createdAt: now }];
const pbNotes = { 'SEG-0001': 'Cross-check radar archive' };
const pbIndex = browser.buildProjectBrowserIndex(pbSegments, pbLinks, pbNotes);
[
  ['segments sort by start time', () => assert.deepEqual(pbIndex.segments.map((item) => item.segment.id), ['SEG-0001', 'SEG-0002', 'SEG-0003'])],
  ['connection count includes outgoing link', () => assert.equal(pbIndex.segments[0].connectionCount, 1)],
  ['connection count includes incoming link', () => assert.equal(pbIndex.segments[1].connectionCount, 1)],
  ['evidence count follows sources', () => assert.deepEqual(pbIndex.segments.map((item) => item.evidenceCount), [0, 1, 1])],
  ['notes flag trims content', () => assert.equal(pbIndex.segments[0].hasNotes, true)],
  ['duplicate tags collapse case-insensitively', () => assert.equal(pbIndex.tags.find((item) => item.key === 'poland').segments.length, 1)],
  ['shared tag joins segments', () => assert.equal(pbIndex.tags.find((item) => item.key === 'radar').segments.length, 2)],
  ['tag labels preserve first entered form', () => assert.equal(pbIndex.tags.find((item) => item.key === 'radar').label, 'radar')],
  ['missing relationship endpoint is retained', () => assert.deepEqual(pbIndex.connections[1].missingIds, ['SEG-9999'])],
  ['evidence keys remain stable', () => assert.deepEqual(pbIndex.evidence.map((item) => item.key), ['SEG-0002:src-b', 'SEG-0003:src-c'])]
].forEach(([name, run]) => scenario('project-browser', name, run));

[
  ['', [3, 2, 2, 3]], ['alpha', [1, 1, 0, 2]], ['radar', [2, 0, 0, 3]], ['warsaw', [1, 0, 0, 2]], ['photo', [0, 0, 1, 0]],
  ['supports', [0, 1, 0, 0]], ['seg-9999', [0, 1, 0, 0]], ['poland', [1, 0, 0, 2]], ['missing', [0, 0, 0, 0]], [' NIGHT ', [1, 0, 0, 2]]
].forEach(([query, expected], index) => scenario('project-browser', `legacy filter ${index + 1}: ${JSON.stringify(query)}`, () => {
  const result = browser.filterProjectBrowserIndex(pbIndex, query, pbNotes);
  assert.deepEqual([result.segments.length, result.connections.length, result.evidence.length, result.tags.length], expected);
}));

const pbResearch = research.emptyResearchWorkspace();
pbResearch.cases.push({ id: 'case-1', title: 'Warsaw radar case', description: 'Compare reports', notes: '', color: '#94602f', status: 'Open', tags: ['Radar'], segmentIds: ['SEG-0001'], evidenceIds: [], relationshipIds: [], provider: 'none', messages: [], createdAt: now, updatedAt: now });
pbResearch.artifacts.push({ id: 'doc-1', kind: 'document', label: 'Flight report', value: 'report.pdf', description: 'Official file', createdAt: now, updatedAt: now });
pbResearch.events.push({ id: 'event-1', title: 'Observation night', description: 'Recorded event', date: '2026-01-01', precision: 'day', category: 'Sighting', confidence: 'high', sourceRefs: [], segmentIds: ['SEG-0001'], caseIds: ['case-1'], createdAt: now, updatedAt: now });
const pbProject = { version: 3, id: 'project-1', name: 'Project', slug: 'project', description: '', createdAt: now, updatedAt: now, path: '/project', lanes: [{ id: 'lane-1', name: 'Observations', order: 0, collapsed: false }], uiState: { zoom: 1, scrollLeft: 0, playhead: 0, expandedTranscript: true } };
const pbEntries = browser.buildProjectBrowserSearchEntries({ project: pbProject, index: pbIndex, notes: pbNotes, taxonomy: taxonomy.normaliseProjectTaxonomy(), research: pbResearch });
[
  ['empty query intentionally shows no global results', '', 0], ['multi-term segment search', 'alpha verified', 1], ['case search', 'warsaw case', 1],
  ['artifact search', 'official file', 1], ['removed event search stays hidden', 'observation sighting', 0], ['lane name search', 'observations first', 1],
  ['Unicode-compatible casing', 'WARSAW RADAR', 2], ['all terms are required', 'alpha nonexistent', 0], ['source value search', 'example.com report', 1],
  ['removed event section stays hidden', 'events recorded', 0]
].forEach(([name, query, expected]) => scenario('project-browser', name, () => assert.equal(browser.searchProjectBrowser(pbEntries, query).length, expected)));

// 30 Research Workspace scenarios.
[
  ['empty workspace shape', () => { const value = research.emptyResearchWorkspace(); assert.equal(value.version, 1); assert.equal(value.cases.length, 0); assert.equal(value.relationDefinitions.length, 6); }],
  ['empty workspaces do not share definitions', () => { const a = research.emptyResearchWorkspace(); const b = research.emptyResearchWorkspace(); a.relationDefinitions[0].label = 'Changed'; assert.notEqual(b.relationDefinitions[0].label, 'Changed'); }],
  ['invalid version resets safely', () => assert.equal(research.normaliseResearchWorkspace({ version: 2 }).cases.length, 0)],
  ['missing arrays reset safely', () => assert.equal(research.normaliseResearchWorkspace({ version: 1 }).reports.length, 0)],
  ['missing case defaults are restored', () => { const value = research.normaliseResearchWorkspace({ version: 1, cases: [{ id: 'c' }], artifacts: [], relationships: [], relationDefinitions: [], reports: [], events: [] }); assert.equal(value.cases[0].status, 'Open'); assert.deepEqual(value.cases[0].tags, []); }],
  ['missing event notes are restored', () => { const value = research.normaliseResearchWorkspace({ version: 1, cases: [], artifacts: [], relationships: [], relationDefinitions: [], reports: [], events: [{ id: 'e' }] }); assert.equal(value.events[0].notes, ''); }],
  ['custom relation retains defaults', () => { const value = research.normaliseResearchWorkspace({ version: 1, cases: [], artifacts: [], relationships: [], relationDefinitions: [{ id: 'custom', label: 'Custom', color: '#112233' }], reports: [], events: [] }); assert.ok(value.relationDefinitions.some((item) => item.id === 'custom')); assert.ok(value.relationDefinitions.some((item) => item.id === 'supports')); }],
  ['relation defaults fill optional fields', () => { const value = research.normaliseResearchWorkspace({ version: 1, cases: [], artifacts: [], relationships: [], relationDefinitions: [{ id: 'custom', label: 'Custom', color: '#112233' }], reports: [], events: [] }); assert.equal(value.relationDefinitions[0].lineStyle, 'solid'); assert.equal(value.relationDefinitions[0].directed, true); }]
].forEach(([name, run]) => scenario('research', name, run));

const lensSegment = makeSegment('SEG-0001', 10, { contextLens: { enabled: true, beforeSeconds: 5, afterSeconds: 8, includeLinkedSegments: true, includeSources: true } });
[
  ['disabled lens uses exact range', () => assert.deepEqual(research.contextLensRange({ ...lensSegment, contextLens: { ...lensSegment.contextLens, enabled: false } }, 100), { start: 10, end: 12 })],
  ['enabled lens expands range', () => assert.deepEqual(research.contextLensRange(lensSegment, 100), { start: 5, end: 20 })],
  ['lens clips at media start', () => assert.equal(research.contextLensRange({ ...lensSegment, start: 2 }, 100).start, 0)],
  ['lens clips at media end', () => assert.equal(research.contextLensRange({ ...lensSegment, end: 98 }, 100).end, 100)],
  ['negative before is ignored', () => assert.equal(research.contextLensRange({ ...lensSegment, contextLens: { ...lensSegment.contextLens, beforeSeconds: -5 } }, 100).start, 10)],
  ['negative after is ignored', () => assert.equal(research.contextLensRange({ ...lensSegment, contextLens: { ...lensSegment.contextLens, afterSeconds: -5 } }, 100).end, 12)],
  ['missing lens uses exact range', () => assert.deepEqual(research.contextLensRange({ ...lensSegment, contextLens: undefined }, 100), { start: 10, end: 12 })],
  ['duration below segment end clips output', () => assert.equal(research.contextLensRange(lensSegment, 11).end, 11)]
].forEach(([name, run]) => scenario('research', name, run));

const researchFixture = (() => {
  const value = research.emptyResearchWorkspace();
  value.cases = [
    { id: 'case-a', title: 'Case Alpha', description: '', notes: '', color: '#94602f', status: 'Open', tags: [], segmentIds: ['SEG-0001'], evidenceIds: ['doc-a'], relationshipIds: ['rel-case', 'rel-doc'], provider: 'none', messages: [], createdAt: now, updatedAt: now },
    { id: 'case-b', title: 'Case Beta', description: '', notes: '', color: '#94602f', status: 'Open', tags: [], segmentIds: [], evidenceIds: ['doc-a'], relationshipIds: ['rel-case', 'rel-doc'], provider: 'none', messages: [], createdAt: now, updatedAt: now }
  ];
  value.artifacts = [{ id: 'doc-a', kind: 'document', label: 'Document Alpha', value: 'a.pdf', description: '', createdAt: now, updatedAt: now }];
  value.relationships = [
    { id: 'rel-case', from: { kind: 'case', id: 'case-a' }, to: { kind: 'case', id: 'case-b' }, type: 'related-to', notes: '', createdAt: now, updatedAt: now },
    { id: 'rel-doc', from: { kind: 'document', id: 'doc-a' }, to: { kind: 'case', id: 'case-b' }, type: 'supports', notes: '', createdAt: now, updatedAt: now }
  ];
  value.reports = [{ id: 'report-a', title: 'Report', subtitle: '', caseId: 'case-a', blocks: [{ id: 'block-a', type: 'evidence', text: 'Quote', evidenceRef: { kind: 'document', id: 'doc-a' } }, { id: 'block-b', type: 'evidence', text: 'Case', evidenceRef: { kind: 'case', id: 'case-a' } }], createdAt: now, updatedAt: now }];
  value.events = [{ id: 'event-a', title: 'Event Alpha', description: '', notes: '', date: '2026', precision: 'year', category: '', confidence: 'high', sourceRefs: [{ kind: 'document', id: 'doc-a' }, { kind: 'case', id: 'case-a' }], segmentIds: [], caseIds: ['case-a', 'case-b'], createdAt: now, updatedAt: now }];
  return value;
})();

[
  ['entity key is unambiguous', () => assert.equal(research.entityKey({ kind: 'case', id: 'x' }), 'case:x')],
  ['segment label prefers user label', () => assert.equal(research.researchEntityLabel(researchFixture, [makeSegment('SEG-0001', 0, { label: 'Visible name' })], { kind: 'segment', id: 'SEG-0001' }), 'Visible name')],
  ['segment label falls back to title', () => assert.equal(research.researchEntityLabel(researchFixture, [makeSegment('SEG-0001', 0)], { kind: 'segment', id: 'SEG-0001' }), 'Title SEG-0001')],
  ['case label resolves title', () => assert.equal(research.researchEntityLabel(researchFixture, [], { kind: 'case', id: 'case-a' }), 'Case Alpha')],
  ['document label resolves artifact', () => assert.equal(research.researchEntityLabel(researchFixture, [], { kind: 'document', id: 'doc-a' }), 'Document Alpha')],
  ['missing entity falls back to ID', () => assert.equal(research.researchEntityLabel(researchFixture, [], { kind: 'event', id: 'missing' }), 'missing')]
].forEach(([name, run]) => scenario('research', name, run));

[
  ['unknown case deletion is identity', () => assert.strictEqual(research.removeResearchCase(researchFixture, 'missing'), researchFixture)],
  ['case deletion removes case', () => assert.equal(research.removeResearchCase(researchFixture, 'case-a', now).cases.some((item) => item.id === 'case-a'), false)],
  ['case deletion removes relationships', () => assert.deepEqual(research.removeResearchCase(researchFixture, 'case-a', now).relationships.map((item) => item.id), ['rel-doc'])],
  ['case deletion clears reports and events', () => { const value = research.removeResearchCase(researchFixture, 'case-a', now); assert.equal(value.reports[0].caseId, undefined); assert.deepEqual(value.events[0].caseIds, ['case-b']); assert.equal(value.events[0].sourceRefs.some((ref) => ref.id === 'case-a'), false); }],
  ['unknown artifact deletion is identity', () => assert.strictEqual(research.removeResearchArtifact(researchFixture, { id: 'missing', kind: 'document' }), researchFixture)],
  ['artifact deletion removes artifact', () => assert.equal(research.removeResearchArtifact(researchFixture, { id: 'doc-a', kind: 'document' }, now).artifacts.length, 0)],
  ['artifact deletion removes case evidence and relationships', () => { const value = research.removeResearchArtifact(researchFixture, { id: 'doc-a', kind: 'document' }, now); assert.ok(value.cases.every((item) => !item.evidenceIds.includes('doc-a'))); assert.deepEqual(value.relationships.map((item) => item.id), ['rel-case']); }],
  ['artifact deletion clears report and event references', () => { const value = research.removeResearchArtifact(researchFixture, { id: 'doc-a', kind: 'document' }, now); assert.equal(value.reports[0].blocks[0].evidenceRef, undefined); assert.equal(value.events[0].sourceRefs.some((ref) => ref.id === 'doc-a'), false); }]
].forEach(([name, run]) => scenario('research', name, run));

// 40 Evidence Matrix scenarios.
[
  ['blank name gets fallback', () => assert.equal(matrix.emptyEvidenceMatrix('  ').name, 'Evidence Matrix')],
  ['description is trimmed', () => assert.equal(matrix.emptyEvidenceMatrix('X', '  D  ').description, 'D')],
  ['new matrices have independent definitions', () => { const a = matrix.emptyEvidenceMatrix(); const b = matrix.emptyEvidenceMatrix(); a.relationDefinitions[0].label = 'Changed'; assert.notEqual(b.relationDefinitions[0].label, 'Changed'); }],
  ['unsupported schema is rejected', () => assert.throws(() => matrix.normaliseEvidenceMatrix({ version: 2 }), /Unsupported Evidence Matrix schema/)],
  ['duplicate projects collapse', () => { const value = matrix.emptyEvidenceMatrix(); value.projects = [{ projectId: 'p', projectPath: '/a', name: 'A', addedAt: now }, { projectId: 'p', projectPath: '/b', name: 'B', addedAt: now }]; assert.equal(matrix.normaliseEvidenceMatrix(value).projects.length, 1); }],
  ['duplicate attachments collapse', () => { const value = matrix.emptyEvidenceMatrix(); const item = { id: 'att', kind: 'text', storage: 'external', originalName: 'a.txt', mimeType: 'text/plain', sizeBytes: 1, modifiedAt: now, fingerprint: 'a'.repeat(64), externalPath: '/a', missing: false, createdAt: now, updatedAt: now }; value.attachments = [item, { ...item }]; assert.equal(matrix.normaliseEvidenceMatrix(value).attachments.length, 1); }],
  ['dangling edges are removed', () => { const value = matrix.emptyEvidenceMatrix(); value.edges = [{ id: 'e', fromNodeId: 'a', toNodeId: 'b', type: 'supports', notes: '', createdAt: now, updatedAt: now }]; assert.equal(matrix.normaliseEvidenceMatrix(value).edges.length, 0); }],
  ['missing node defaults are restored', () => { const value = matrix.emptyEvidenceMatrix(); value.nodes = [{ id: 'n', kind: 'note', title: 'N', text: '', x: 0, y: 0, width: 100, height: 100, color: '#112233', createdAt: now, updatedAt: now }]; const node = matrix.normaliseEvidenceMatrix(value).nodes[0]; assert.deepEqual(node.tags, []); assert.equal(node.collapsed, false); }]
].forEach(([name, run]) => scenario('matrix', name, run));

[
  ['first node position', () => assert.deepEqual(matrix.nextMatrixNodePosition(matrix.emptyEvidenceMatrix()), { x: 80, y: 80 })],
  ['next node avoids occupied cell', () => { const value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'note', title: 'A', text: '', x: 80, y: 80 }); assert.deepEqual(matrix.nextMatrixNodePosition(value), { x: 360, y: 80 }); }],
  ['preferred free position remains', () => assert.deepEqual(matrix.freeMatrixNodePosition(matrix.emptyEvidenceMatrix(), { x: 100, y: 100 }), { x: 100, y: 100 })],
  ['overlap is moved', () => { const value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'note', title: 'A', text: '', x: 100, y: 100 }); assert.notDeepEqual(matrix.freeMatrixNodePosition(value, { x: 100, y: 100 }), { x: 100, y: 100 }); }],
  ['negative candidates are avoided', () => { const value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'note', title: 'A', text: '', x: 20, y: 20 }); const position = matrix.freeMatrixNodePosition(value, { x: 20, y: 20 }); assert.ok(position.x >= 20 && position.y >= 20); }],
  ['explicit coordinates are retained', () => { const value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'note', title: 'A', text: '', x: 321, y: 654 }); assert.deepEqual({ x: value.nodes[0].x, y: value.nodes[0].y }, { x: 321, y: 654 }); }],
  ['segment default size is larger', () => { const value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'segment', title: 'A', text: '' }); assert.deepEqual({ width: value.nodes[0].width, height: value.nodes[0].height }, { width: 300, height: 180 }); }],
  ['note default size is compact', () => { const value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'note', title: 'A', text: '' }); assert.deepEqual({ width: value.nodes[0].width, height: value.nodes[0].height }, { width: 260, height: 150 }); }]
].forEach(([name, run]) => scenario('matrix', name, run));

const matrixSource = { projectId: 'project-1', kind: 'segment', entityId: 'SEG-0001', segmentId: 'SEG-0001', start: 0, end: 5, sourceLabel: 'Project' };
[
  ['blank title falls back to kind', () => assert.equal(matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'note', title: ' ', text: '' }).nodes[0].title, 'note')],
  ['tags and links are retained', () => { const value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'note', title: 'A', text: '', tags: ['x'], sourceLinks: ['https://example.com'] }); assert.deepEqual(value.nodes[0].tags, ['x']); assert.deepEqual(value.nodes[0].sourceLinks, ['https://example.com']); }],
  ['duplicate canonical segment is ignored', () => { let value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'segment', title: 'A', text: '', source: matrixSource }); const same = matrix.addMatrixNode(value, { kind: 'segment', title: 'B', text: '', source: matrixSource }); assert.strictEqual(same, value); }],
  ['quotation duplicates are allowed', () => { let value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'quotation', title: 'A', text: 'x', source: matrixSource }); value = matrix.addMatrixNode(value, { kind: 'quotation', title: 'B', text: 'x', source: matrixSource }); assert.equal(value.nodes.length, 2); }],
  ['attachment node records source provenance', () => { const attachment = { id: 'att-1', originalName: 'document.pdf' }; const value = matrix.addAttachmentNode(matrix.emptyEvidenceMatrix(), attachment, { x: 4, y: 5 }); assert.equal(value.nodes[0].source.attachmentId, 'att-1'); assert.deepEqual({ x: value.nodes[0].x, y: value.nodes[0].y }, { x: 4, y: 5 }); }],
  ['empty quotation is ignored', () => { const value = matrix.emptyEvidenceMatrix(); assert.strictEqual(matrix.addQuotationNode(value, undefined, '   ', matrixSource), value); }],
  ['quotation without parent has no edge', () => assert.equal(matrix.addQuotationNode(matrix.emptyEvidenceMatrix(), undefined, 'Exact quote', matrixSource).edges.length, 0)],
  ['quotation with parent adds attribution edge', () => { let value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'segment', title: 'Parent', text: '', source: matrixSource }); value = matrix.addQuotationNode(value, value.nodes[0].id, 'Exact quote', matrixSource); assert.equal(value.edges.length, 1); assert.equal(value.edges[0].type, 'references'); }]
].forEach(([name, run]) => scenario('matrix', name, run));

const selectionWords = [makeWord('w1', 'One', 0), makeWord('w2', 'two', 1), makeWord('w3', 'three', 2), makeWord('w4', 'four', 3)];
const selectionTranscript = { version: 1, language: 'en', source: 'srt', complete: true, words: selectionWords, chunks: [] };
[
  ['selection maps exact words', () => { const value = matrix.sourceForTranscriptSelection(matrixSource, 'two three', selectionTranscript); assert.deepEqual(value.wordIds, ['w2', 'w3']); assert.equal(value.start, 1); assert.equal(value.end, 2.4); }],
  ['selection normalizes whitespace', () => assert.deepEqual(matrix.sourceForTranscriptSelection(matrixSource, 'two   three', selectionTranscript).wordIds, ['w2', 'w3'])],
  ['selection is case-insensitive', () => assert.deepEqual(matrix.sourceForTranscriptSelection(matrixSource, 'TWO THREE', selectionTranscript).wordIds, ['w2', 'w3'])],
  ['missing selection leaves provenance unchanged', () => assert.deepEqual(matrix.sourceForTranscriptSelection(matrixSource, 'missing', selectionTranscript), matrixSource)],
  ['missing transcript leaves provenance unchanged', () => assert.deepEqual(matrix.sourceForTranscriptSelection(matrixSource, 'two', null), matrixSource)],
  ['source without segment leaves provenance unchanged', () => { const source = { projectId: 'p', kind: 'note' }; assert.deepEqual(matrix.sourceForTranscriptSelection(source, 'two', selectionTranscript), source); }],
  ['source range limits candidate words', () => { const source = { ...matrixSource, start: 2, end: 4 }; assert.equal(matrix.sourceForTranscriptSelection(source, 'two', selectionTranscript).wordIds, undefined); }],
  ['corrected text participates in provenance', () => { const words = [makeWord('w1', 'wrong', 0, 'correct')]; const value = matrix.sourceForTranscriptSelection(matrixSource, 'correct', { ...selectionTranscript, words }); assert.deepEqual(value.wordIds, ['w1']); }]
].forEach(([name, run]) => scenario('matrix', name, run));

[
  ['timeline position inside range', () => assert.deepEqual(matrix.timelineYearPosition({ date: '1950' }, 1900, 2000), { start: .5, end: .5, outside: false })],
  ['timeline range uses end date', () => assert.deepEqual(matrix.timelineYearPosition({ date: '1925-01', endDate: '1975' }, 1900, 2000), { start: .25, end: .75, outside: false })],
  ['timeline before range clamps', () => assert.deepEqual(matrix.timelineYearPosition({ date: '1800' }, 1900, 2000), { start: 0, end: 0, outside: true })],
  ['timeline after range clamps', () => assert.deepEqual(matrix.timelineYearPosition({ date: '2100' }, 1900, 2000), { start: 1, end: 1, outside: true })],
  ['invalid timeline range is safe', () => assert.deepEqual(matrix.timelineYearPosition({ date: '1950' }, 2000, 2000), { start: 0, end: 0, outside: true })],
  ['project remap updates node source', () => { let value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'segment', title: 'A', text: '', source: matrixSource }); value.projects = [{ projectId: 'project-1', projectPath: '/old', name: 'Old', addedAt: now }]; const mapped = matrix.remapMatrixProjects(value, new Map([['project-1', { id: 'project-2', path: '/new', name: 'New' }]])); assert.equal(mapped.nodes[0].source.projectId, 'project-2'); assert.equal(mapped.projects[0].projectPath, '/new'); }],
  ['unmapped project loses stale path', () => { const value = matrix.emptyEvidenceMatrix(); value.projects = [{ projectId: 'missing', projectPath: '/stale', name: 'Missing', addedAt: now }]; assert.equal(matrix.remapMatrixProjects(value, new Map()).projects[0].projectPath, ''); }],
  ['dependency report counts nodes', () => { let value = matrix.addMatrixNode(matrix.emptyEvidenceMatrix(), { kind: 'segment', title: 'A', text: '', source: matrixSource }); value.projects = [{ projectId: 'project-1', projectPath: '/p', name: 'P', addedAt: now }]; const deps = matrix.matrixDependencies({ matrix: value, projects: [{ project: { id: 'project-1' }, available: true }] }); assert.deepEqual(deps, [{ projectId: 'project-1', available: true, nodeCount: 1 }]); }]
].forEach(([name, run]) => scenario('matrix', name, run));

// 20 media/proxy scenarios.
[
  ['browser H264 MP4 stays original', baseSource(), false],
  ['4K source gets proxy', baseSource({ width: 3840, height: 2160 }), true],
  ['high bitrate gets proxy', baseSource({ bitRate: 30_000_000 }), true],
  ['unsupported HEVC gets proxy', baseSource({ videoCodec: 'hevc' }), true],
  ['unsupported AVI gets proxy', baseSource({ container: 'avi', format: 'avi' }), true],
  ['MP3 audio stays original', baseSource({ mediaType: 'audio', width: 0, height: 0, videoCodec: 'none', audioCodec: 'mp3', container: 'mp3', format: 'mp3' }), false],
  ['unsupported audio codec gets proxy', baseSource({ mediaType: 'audio', width: 0, height: 0, videoCodec: 'none', audioCodec: 'wma', container: 'wav', format: 'wav' }), true],
  ['unsupported audio container gets proxy', baseSource({ mediaType: 'audio', width: 0, height: 0, videoCodec: 'none', audioCodec: 'aac', container: 'asf', format: 'asf' }), true]
].forEach(([name, source, expected]) => scenario('media', name, () => assert.equal(media.shouldUseProxy(source), expected)));

[
  ['original mode ignores ready proxy', () => assert.equal(media.selectPlaybackSource(baseSource(), 'original', true), 'original')],
  ['proxy mode uses ready proxy', () => assert.equal(media.selectPlaybackSource(baseSource(), 'proxy', true), 'proxy')],
  ['proxy mode falls back when missing', () => assert.equal(media.selectPlaybackSource(baseSource(), 'proxy', false), 'original')],
  ['auto uses proxy for heavy media', () => assert.equal(media.selectPlaybackSource(baseSource({ videoCodec: 'hevc' }), 'auto', true), 'proxy')],
  ['auto skips proxy for compatible media', () => assert.equal(media.selectPlaybackSource(baseSource(), 'auto', true), 'original')],
  ['auto cannot use unavailable proxy', () => assert.equal(media.selectPlaybackSource(baseSource({ videoCodec: 'hevc' }), 'auto', false), 'original')]
].forEach(([name, run]) => scenario('media', name, run));

[
  ['normalization infers video', () => assert.equal(media.normaliseSourceRecord(baseSource({ mediaType: undefined })).mediaType, 'video')],
  ['normalization infers audio', () => assert.equal(media.normaliseSourceRecord(baseSource({ mediaType: undefined, width: 0, height: 0, videoCodec: 'none', audioCodec: 'mp3', container: 'mp3', format: 'mp3' })).mediaType, 'audio')],
  ['normalization creates thumbnail timings', () => assert.deepEqual(media.normaliseSourceRecord(baseSource({ duration: 10, thumbnails: ['a', 'b', 'c'] })).thumbnailFrames.map((item) => item.time), [0, 5, 10])],
  ['normalization selects ready heavy proxy', () => assert.equal(media.normaliseSourceRecord(baseSource({ videoCodec: 'hevc', proxy: { path: '/proxy.mp4', url: 'file:///proxy.mp4', status: 'ready' } })).playbackActive, 'proxy')]
].forEach(([name, run]) => scenario('media', name, run));

[
  ['media labels and extensions match kind', () => { assert.equal(media.clipExtension(baseSource()), 'mp4'); assert.equal(media.sourceMediaLabel(baseSource()), 'Source Video + Audio'); }],
  ['audio labels and extensions match kind', () => { const source = baseSource({ mediaType: 'audio', width: 0, height: 0 }); assert.equal(media.clipExtension(source), 'm4a'); assert.equal(media.sourceMediaLabel(source), 'Source Audio'); }]
].forEach(([name, run]) => scenario('media', name, run));

// 50 validation, security and cross-platform path scenarios.
[
  ['plain record accepted', () => assert.deepEqual(validation.record({ a: 1 }), { a: 1 })],
  ['null record rejected', () => assert.throws(() => validation.record(null), /Invalid/)],
  ['array record rejected', () => assert.throws(() => validation.record([]), /Invalid/)],
  ['prototype key rejected', () => assert.throws(() => validation.record(JSON.parse('{"__proto__":1}')), /Unsafe/)]
].forEach(([name, run]) => scenario('validation', name, run));

[
  ['text accepts Unicode', () => assert.doesNotThrow(() => validation.text('Zażółć 世界', 'text'))],
  ['text rejects NUL', () => assert.throws(() => validation.text('a\0b', 'text'), /Invalid/)],
  ['required text rejects whitespace', () => assert.throws(() => validation.text('  ', 'text', 10, false), /Invalid/)],
  ['finite accepts zero', () => assert.doesNotThrow(() => validation.finite(0, 'value'))],
  ['finite rejects negative', () => assert.throws(() => validation.finite(-1, 'value'), /Invalid/)],
  ['finite rejects infinity', () => assert.throws(() => validation.finite(Infinity, 'value'), /Invalid/)],
  ['identifier accepts portable token', () => assert.doesNotThrow(() => validation.identifier('Alpha_1-2'))],
  ['identifier rejects spaces', () => assert.throws(() => validation.identifier('Alpha 1'), /Invalid/)],
  ['segment ID accepts canonical format', () => assert.doesNotThrow(() => validation.segmentId('SEG-0001'))],
  ['segment ID rejects lowercase', () => assert.throws(() => validation.segmentId('seg-0001'), /Invalid segment ID/)]
].forEach(([name, run]) => scenario('validation', name, run));

[
  ['HTTP URL accepted', () => assert.equal(validation.webUrl('http://example.com/path'), 'http://example.com/path')],
  ['HTTPS URL accepted', () => assert.equal(validation.webUrl('https://example.com/path'), 'https://example.com/path')],
  ['credentials in URL rejected', () => assert.throws(() => validation.webUrl('https://user:pass@example.com'), /credential-free/)],
  ['file URL rejected', () => assert.throws(() => validation.webUrl('file:///tmp/a'), /credential-free/)],
  ['remote HTTP endpoint rejected', () => assert.throws(() => validation.endpoint('http://example.com/v1'), /require HTTPS/)],
  ['localhost HTTP endpoint accepted', () => assert.equal(validation.endpoint('http://localhost:11434/v1/'), 'http://localhost:11434/v1')],
  ['endpoint fragments rejected', () => assert.throws(() => validation.endpoint('https://example.com/v1#secret'), /credential-free/)],
  ['provider default endpoint is safe', () => assert.equal(validation.providerEndpoint('openai-api', {}), 'https://api.openai.com/v1')]
].forEach(([name, run]) => scenario('validation', name, run));

[
  ['portable ASCII component', 'evidence.txt', true], ['portable Unicode component', 'zażółć.pdf', true], ['empty component', '', false],
  ['dot component', '.', false], ['parent component', '..', false], ['slash rejected', 'a/b', false], ['backslash rejected', 'a\\b', false],
  ['colon rejected', 'a:b', false], ['trailing dot rejected', 'file.', false], ['trailing space rejected', 'file ', false], ['reserved CON rejected', 'CON', false],
  ['reserved COM1 rejected', 'COM1.txt', false], ['normal word containing con accepted', 'context.txt', true], ['NFC required', 'e\u0301.txt', false],
  ['long byte sequence rejected', '界'.repeat(50), false]
].forEach(([name, value, expected]) => scenario('validation', name, () => assert.equal(validation.portableComponent(value), expected)));

[
  ['safe archive path accepted', 'attachments/file.txt', 'attachments/file.txt'],
  ['absolute archive path rejected', '/etc/passwd', null],
  ['parent traversal rejected', '../secret', null],
  ['Windows drive path rejected', 'C:/secret', null],
  ['Windows separators rejected', 'attachments\\file.txt', null]
].forEach(([name, value, expected]) => scenario('validation', name, () => expected === null ? assert.throws(() => validation.archiveRelative(value), /Unsafe/) : assert.equal(validation.archiveRelative(value), expected)));

const validProject = { version: 3, id: 'project-1', name: 'Project', description: '', slug: 'project', path: '/project', createdAt: now, updatedAt: now, lanes: [{ id: 'lane-1', name: 'Lane', order: 0, collapsed: false }], uiState: { zoom: 1, scrollLeft: 0, playhead: 0, expandedTranscript: true } };
const validSegment = makeSegment('SEG-0001', 0);
const validTranscript = { version: 1, source: 'srt', language: 'en', complete: true, words: [makeWord('w1', 'One', 0)], chunks: [{ id: 'c1', text: 'One', start: 0, end: .4, wordIds: ['w1'] }] };
[
  ['project accepts valid fixture', () => assert.doesNotThrow(() => validation.validateProject(validProject))],
  ['project rejects duplicate lanes', () => assert.throws(() => validation.validateProject({ ...validProject, lanes: [validProject.lanes[0], validProject.lanes[0]] }), /duplicate lane/i)],
  ['segment accepts valid fixture', () => assert.doesNotThrow(() => validation.validateSegment(validSegment, 'SEG-0001'))],
  ['segment rejects reversed time', () => assert.throws(() => validation.validateSegment({ ...validSegment, start: 5, end: 4 }), /ends before/)],
  ['transcript accepts anchored chunk', () => assert.doesNotThrow(() => validation.validateTranscript(validTranscript))],
  ['transcript rejects duplicate words', () => assert.throws(() => validation.validateTranscript({ ...validTranscript, words: [validTranscript.words[0], validTranscript.words[0]] }), /Duplicate word ID/)],
  ['source accepts playback mode', () => assert.doesNotThrow(() => validation.validateSource(baseSource({ playbackMode: 'proxy' })))],
  ['window bounds reject undersized and accept Samsung', () => { assert.equal(parseE2eWindowBounds('0,0,700,500'), undefined); assert.deepEqual(parseE2eWindowBounds('0,0,1036,1860'), { x: 0, y: 0, width: 1036, height: 1860 }); }]
].forEach(([name, run]) => scenario('validation', name, run));

assert.equal(registered, 300, `scenario matrix must register exactly 300 tests, registered ${registered}`);
