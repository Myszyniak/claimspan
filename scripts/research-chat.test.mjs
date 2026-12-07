import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { StorageService } = require('../dist-electron/electron/storage.js');
const { AIService, parseCodexModelCatalog } = require('../dist-electron/electron/ai.js');
const { createSegment, renameTimelineLane, segmentDisplayLabel, timelineLaneDisplayName } = require('../dist-electron/src/lib/research.js');
const { DEFAULT_LANE_COLOR, DEFAULT_LANE_EMOJI, EMOJI_OPTIONS } = require('../dist-electron/src/shared/laneAppearance.js');
const { normaliseTagKey, uniqueTags } = require('../dist-electron/src/shared/tags.js');
const { emptyResearchWorkspace, removeResearchArtifact, removeResearchCase } = require('../dist-electron/src/lib/researchWorkspace.js');
const {
  appendResearchMessages,
  readResearchChat,
  reconstructConversation,
  setNativeSession,
  setResearchProvider
} = require('../dist-electron/electron/conversation.js');

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-research-chat-'));
  const workspace = path.join(root, 'workspace');
  const appData = path.join(root, 'app-data');
  await fs.mkdir(workspace, { recursive: true });
  await fs.mkdir(appData, { recursive: true });
  const storage = new StorageService(appData);
  await storage.initializeWorkspace(workspace);
  const project = await storage.createProject(workspace, 'Research test', '');
  const first = createSegment({ segments: [], lanes: [], start: 1, end: 3, transcript: 'A test claim.' });
  const second = createSegment({ segments: [first.segment], lanes: [first.lane], start: 4, end: 6, transcript: 'Another claim.' });
  first.segment.codex.cwd = project.path;
  second.segment.codex.cwd = project.path;
  project.lanes = [first.lane, second.lane];
  await storage.saveProject(project);
  await storage.saveSegment(project.path, first.segment, 'A note.');
  await storage.saveSegment(project.path, second.segment, 'Another note.');
  return { root, storage, project, segment: first.segment, secondSegment: second.segment };
}

test('new projects start with an empty Project Context', async (t) => {
  const value = await fixture();
  t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  assert.equal(await fs.readFile(path.join(value.project.path, 'RESEARCH_CONTEXT.md'), 'utf8'), '');
});

test('deleting the project transcript preserves segment research and keeps a recovery copy', async (t) => {
  const value = await fixture();
  t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const transcript = { version: 1, language: 'en', source: 'srt', complete: true, words: [{ id: 'word-1', start: 1, end: 2, text: 'Evidence' }], chunks: [{ id: 'chunk-1', start: 1, end: 2, text: 'Evidence', wordIds: ['word-1'] }] };
  await value.storage.saveTranscript(value.project.path, transcript);
  assert.equal((await value.storage.loadProject(value.project.path)).transcript?.words[0].text, 'Evidence');
  assert.equal(await value.storage.deleteTranscript(value.project.path), true);
  const reopened = await value.storage.loadProject(value.project.path);
  assert.equal(reopened.transcript, null);
  assert.equal(reopened.segments.length, 2);
  assert.equal(reopened.notes[value.segment.id], 'A note.');
  const recovery = await fs.readdir(path.join(value.project.path, '.recovery'));
  assert.ok(recovery.some((name) => name.startsWith('transcript-')));
  assert.equal(await value.storage.deleteTranscript(value.project.path), false);
});

test('structured research workspace persists cases, evidence, reports, and calendar events', async (t) => {
  const value = await fixture();
  t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const loaded = await value.storage.loadProject(value.project.path);
  assert.equal(loaded.research.version, 1);
  assert.ok(loaded.research.relationDefinitions.some((item) => item.id === 'supports'));
  const at = new Date().toISOString();
  const research = {
    ...loaded.research,
    artifacts: [{ id: 'evidence-one', kind: 'source', label: 'Primary source', value: 'https://example.com', description: 'Test evidence', createdAt: at, updatedAt: at }],
    cases: [{ id: 'case-one', title: 'Test case', description: 'Cross-segment question', notes: 'Independent case notes', color: '#94602f', status: 'Open', tags: ['cross-check'], segmentIds: [value.segment.id, value.secondSegment.id], evidenceIds: ['evidence-one'], relationshipIds: [], provider: 'none', messages: [], createdAt: at, updatedAt: at }],
    reports: [{ id: 'report-one', title: 'Evidence Report', subtitle: '', caseId: 'case-one', blocks: [{ id: 'block-one', type: 'evidence', text: 'Primary evidence', evidenceRef: { kind: 'source', id: 'evidence-one' } }], createdAt: at, updatedAt: at }],
    events: [{ id: 'event-one', title: 'Recorded event', description: '', notes: '', date: '2026-11-17', precision: 'day', category: 'test', confidence: 'high', sourceRefs: [{ kind: 'source', id: 'evidence-one' }], segmentIds: [value.segment.id], caseIds: ['case-one'], createdAt: at, updatedAt: at }]
  };
  await value.storage.saveResearchWorkspace(value.project.path, research);
  const reopened = await value.storage.loadProject(value.project.path);
  assert.deepEqual(reopened.research, research);
});

test('deleting cases and evidence cascades every cross-module reference and survives reopen', async (t) => {
  const value = await fixture();
  t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const at = '2026-11-17T12:00:00.000Z';
  const changedAt = '2026-11-17T13:00:00.000Z';
  const artifact = { id: 'evidence-one', kind: 'document', label: 'Primary document', value: 'documents/primary.md', description: '', createdAt: at, updatedAt: at };
  const research = {
    ...emptyResearchWorkspace(),
    artifacts: [artifact],
    cases: [
      { id: 'case-delete', title: 'Delete me', description: '', notes: '', color: '#94602f', status: 'Open', tags: [], segmentIds: [value.segment.id], evidenceIds: [artifact.id], relationshipIds: ['rel-case', 'rel-artifact'], provider: 'none', messages: [], createdAt: at, updatedAt: at },
      { id: 'case-keep', title: 'Keep me', description: '', notes: '', color: '#94602f', status: 'Open', tags: [], segmentIds: [value.secondSegment.id], evidenceIds: [artifact.id], relationshipIds: ['rel-case', 'rel-artifact'], provider: 'none', messages: [], createdAt: at, updatedAt: at }
    ],
    relationships: [
      { id: 'rel-case', from: { kind: 'case', id: 'case-delete' }, to: { kind: 'segment', id: value.segment.id }, type: 'supports', notes: '', createdAt: at, updatedAt: at },
      { id: 'rel-artifact', from: { kind: 'case', id: 'case-keep' }, to: { kind: artifact.kind, id: artifact.id }, type: 'supports', notes: '', createdAt: at, updatedAt: at }
    ],
    reports: [
      { id: 'report-delete-owner', title: 'Owned report', subtitle: '', caseId: 'case-delete', blocks: [{ id: 'case-block', type: 'evidence', text: '', evidenceRef: { kind: 'case', id: 'case-delete' } }], createdAt: at, updatedAt: at },
      { id: 'report-keep-owner', title: 'Evidence report', subtitle: '', caseId: 'case-keep', blocks: [{ id: 'artifact-block', type: 'evidence', text: '', evidenceRef: { kind: artifact.kind, id: artifact.id } }], createdAt: at, updatedAt: at }
    ],
    events: [{ id: 'event-one', title: 'Linked event', description: '', notes: '', date: '2026-11-17', precision: 'day', category: '', confidence: 'high', sourceRefs: [{ kind: artifact.kind, id: artifact.id }, { kind: 'case', id: 'case-delete' }], segmentIds: [], caseIds: ['case-delete', 'case-keep'], createdAt: at, updatedAt: at }]
  };

  const withoutCase = removeResearchCase(research, 'case-delete', changedAt);
  assert.deepEqual(withoutCase.cases.map((item) => item.id), ['case-keep']);
  assert.deepEqual(withoutCase.relationships.map((item) => item.id), ['rel-artifact']);
  assert.deepEqual(withoutCase.cases[0].relationshipIds, ['rel-artifact']);
  assert.equal(withoutCase.reports[0].caseId, undefined);
  assert.equal(withoutCase.reports[0].blocks[0].evidenceRef, undefined);
  assert.equal(withoutCase.reports[1].caseId, 'case-keep');
  assert.deepEqual(withoutCase.events[0].caseIds, ['case-keep']);
  assert.deepEqual(withoutCase.events[0].sourceRefs, [{ kind: artifact.kind, id: artifact.id }]);

  const withoutArtifact = removeResearchArtifact(withoutCase, artifact, changedAt);
  assert.deepEqual(withoutArtifact.artifacts, []);
  assert.deepEqual(withoutArtifact.relationships, []);
  assert.deepEqual(withoutArtifact.cases[0].evidenceIds, []);
  assert.deepEqual(withoutArtifact.cases[0].relationshipIds, []);
  assert.equal(withoutArtifact.reports[1].blocks[0].evidenceRef, undefined);
  assert.deepEqual(withoutArtifact.events[0].sourceRefs, []);

  await value.storage.saveResearchWorkspace(value.project.path, withoutArtifact);
  assert.deepEqual((await value.storage.loadProject(value.project.path)).research, withoutArtifact);
});

test('segment labels can be changed without changing their stable internal ID', async (t) => {
  const value = await fixture();
  t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  assert.equal(segmentDisplayLabel(value.segment), value.segment.id);
  const renamed = { ...value.segment, label: 'Primary claim' };
  await value.storage.saveSegment(value.project.path, renamed, 'A note.');
  const loaded = await value.storage.loadProject(value.project.path);
  const persisted = loaded.segments.find((segment) => segment.id === value.segment.id);
  assert.equal(persisted?.label, 'Primary claim');
  assert.equal(segmentDisplayLabel(persisted), 'Primary claim');
  assert.equal(persisted?.id, value.segment.id);
});

test('renaming an automatic single-segment lane also changes its visible segment label', () => {
  const created = createSegment({ segments: [], lanes: [], start: 1, end: 2, transcript: 'A claim.', now: '2026-01-01T00:00:00.000Z' });
  const renamed = renameTimelineLane([created.lane], [created.segment], created.lane.id, 'Primary evidence', '2026-01-02T00:00:00.000Z');
  assert.equal(renamed.lanes[0].name, 'Primary evidence');
  assert.equal(renamed.segments[0].label, 'Primary evidence');
  assert.equal(renamed.segments[0].id, created.segment.id);
  assert.equal(timelineLaneDisplayName(renamed.lanes[0], renamed.segments), 'Primary evidence');
});

test('renaming a shared lane does not overwrite individual segment labels', () => {
  const first = createSegment({ segments: [], lanes: [], start: 1, end: 2, transcript: 'First.' });
  const second = createSegment({ segments: [first.segment], lanes: [first.lane], start: 3, end: 4, transcript: 'Second.' });
  second.segment.laneId = first.lane.id;
  const renamed = renameTimelineLane([first.lane], [first.segment, second.segment], first.lane.id, 'Shared evidence');
  assert.equal(renamed.lanes[0].name, 'Shared evidence');
  assert.equal(renamed.segments[0].label, undefined);
  assert.equal(renamed.segments[1].label, undefined);
});

test('timeline lanes preserve their appearance and provide a broad emoji catalog', () => {
  assert.ok(EMOJI_OPTIONS.length >= 100, `Expected at least 100 unique emoji, received ${EMOJI_OPTIONS.length}`);
  const created = createSegment({ segments: [], lanes: [], start: 1, end: 2, transcript: 'Styled evidence.' });
  assert.equal(created.lane.emoji, DEFAULT_LANE_EMOJI);
  assert.equal(created.lane.color, DEFAULT_LANE_COLOR);
  const styled = { ...created.lane, emoji: '🛰️', color: '#345678' };
  const renamed = renameTimelineLane([styled], [created.segment], styled.id, 'Orbital evidence');
  assert.equal(renamed.lanes[0].emoji, '🛰️');
  assert.equal(renamed.lanes[0].color, '#345678');
});

test('tags are trimmed, Unicode-normalised, and deduplicated without regard to case', () => {
  assert.equal(normaliseTagKey('  SoUrCe  '), 'source');
  assert.equal(normaliseTagKey('ＴＥＳＴ'), 'test');
  assert.deepEqual(uniqueTags([' Source ', 'source', 'SOURCE', ' Evidence ', 'evidence']), ['Source', 'Evidence']);
});

test('provider switching preserves canonical messages and provider sessions', async (t) => {
  const value = await fixture();
  t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const createdAt = new Date().toISOString();
  await appendResearchMessages(value.project.path, value.segment, [
    { id: 'user-1', role: 'user', content: 'Check the source.', createdAt, provider: 'codex-cli', status: 'complete' },
    { id: 'assistant-1', role: 'assistant', content: 'The source needs verification.', createdAt, provider: 'codex-cli', status: 'complete' }
  ], 'codex-cli');
  await setNativeSession(value.project.path, value.segment, {
    provider: 'codex-cli', nativeSessionId: 'native-session-1', createdAt, lastUsedAt: createdAt
  });

  const switched = await setResearchProvider(value.project.path, value.segment, 'openai-api', 'test-model');
  assert.deepEqual(switched.messages.map((message) => message.id), ['user-1', 'assistant-1']);
  assert.equal(switched.conversation.nativeSessions['codex-cli']?.nativeSessionId, 'native-session-1');
  assert.equal(switched.conversation.provider, 'openai-api');

  const reloaded = await readResearchChat(value.project.path, value.segment, 'openai-api');
  assert.equal(reloaded.messages.length, 2);
  const reconstructed = reconstructConversation({
    projectName: value.project.name,
    projectDescription: '',
    projectInstructions: '',
    segment: value.segment,
    notes: 'A note.',
    connectedSegments: []
  }, reloaded.messages);
  assert.match(reconstructed, /Check the source\./);
  assert.match(reconstructed, /The source needs verification\./);
});

test('different segment chats run in parallel and keep independent histories', async (t) => {
  const value = await fixture();
  t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  let active = 0;
  let maximumActive = 0;
  let releaseBoth;
  const bothActive = new Promise((resolve) => { releaseBoth = resolve; });
  const provider = {
    id: 'codex-cli',
    displayName: 'Test provider',
    detect: async () => ({ id: 'codex-cli', displayName: 'Test provider', available: true, configured: true }),
    testConnection: async () => ({ ok: true, message: 'ready' }),
    listModels: async () => [],
    sendMessage: async (request) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      if (active === 2) releaseBoth();
      let timer;
      try {
        await Promise.race([
          bothActive,
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Parallel provider calls did not overlap.')), 5_000); })
        ]);
      } finally { clearTimeout(timer); }
      active -= 1;
      return { content: `Answer for ${request.context.segment.id}` };
    }
  };
  const events = [];
  const service = new AIService(value.storage, { get: async () => undefined }, (event) => events.push(event), [provider]);
  const [first, second] = await Promise.all([
    service.send({ projectPath: value.project.path, segmentId: value.segment.id, provider: 'codex-cli', message: 'First question' }),
    service.send({ projectPath: value.project.path, segmentId: value.secondSegment.id, provider: 'codex-cli', message: 'Second question' })
  ]);
  assert.equal(maximumActive, 2);
  assert.match(first.messages.at(-1)?.content ?? '', new RegExp(value.segment.id));
  assert.match(second.messages.at(-1)?.content ?? '', new RegExp(value.secondSegment.id));
  assert.ok(events.some((event) => event.segmentId === value.segment.id && event.status === 'complete'));
  assert.ok(events.some((event) => event.segmentId === value.secondSegment.id && event.status === 'complete'));
});

test('provider failures remain visible in canonical chat history', async (t) => {
  const value = await fixture();
  t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  const provider = {
    id: 'codex-cli',
    displayName: 'Failing provider',
    detect: async () => ({ id: 'codex-cli', displayName: 'Failing provider', available: true, configured: true }),
    testConnection: async () => ({ ok: true, message: 'ready' }),
    listModels: async () => [],
    sendMessage: async () => { throw new Error('Synthetic provider failure'); }
  };
  const service = new AIService(value.storage, { get: async () => undefined }, () => undefined, [provider]);
  await assert.rejects(service.send({ projectPath: value.project.path, segmentId: value.segment.id, provider: 'codex-cli', message: 'Fail now' }), /Synthetic provider failure/);
  const chat = await readResearchChat(value.project.path, value.segment, 'codex-cli');
  assert.equal(chat.messages.find((message) => message.role === 'user')?.status, 'failed');
  assert.ok(chat.messages.some((message) => message.role === 'system' && message.status === 'failed' && /Synthetic provider failure/.test(message.content)));
});

test('Codex model catalog keeps visible models and their provider default', () => {
  const models = parseCodexModelCatalog({ data: [
    { id: 'visible', model: 'visible', displayName: 'Visible', description: 'Shown model', hidden: false, isDefault: true },
    { id: 'hidden', model: 'hidden', displayName: 'Hidden', hidden: true, isDefault: false },
    { id: 'duplicate', model: 'visible', displayName: 'Duplicate', hidden: false, isDefault: false }
  ] });
  assert.deepEqual(models, [{ id: 'visible', displayName: 'Visible', description: 'Shown model', isDefault: true }]);
});

test('provider default clears a stale model from another CLI', async (t) => {
  const value = await fixture();
  t.after(() => fs.rm(value.root, { recursive: true, force: true }));
  await setResearchProvider(value.project.path, value.segment, 'codex-cli', 'claude-sonnet-4-5');
  let configuredModel = 'not-called';
  const provider = {
    id: 'codex-cli',
    displayName: 'Test provider',
    detect: async () => ({ id: 'codex-cli', displayName: 'Test provider', available: true, configured: true }),
    testConnection: async () => ({ ok: true, message: 'ready' }),
    listModels: async () => [],
    sendMessage: async (request) => { configuredModel = request.config.model; return { content: 'Used the provider default.' }; }
  };
  const service = new AIService(value.storage, { get: async () => undefined }, () => undefined, [provider]);
  const chat = await service.send({ projectPath: value.project.path, segmentId: value.segment.id, provider: 'codex-cli', message: 'Use the default model' });
  assert.equal(configuredModel, undefined);
  assert.equal(chat.conversation.model, undefined);
});

test('Research Chat tolerates a segment becoming durable during initial history loading', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-research-chat-race-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'workspace');
  const storage = new StorageService(path.join(root, 'app-data'));
  await storage.initializeWorkspace(workspace);
  const project = await storage.createProject(workspace, 'Creation race test', '');
  const created = createSegment({ segments: [], lanes: [], start: 2, end: 4, transcript: 'A newly selected range.' });
  project.lanes = [created.lane];
  const service = new AIService(storage, { get: async () => undefined }, () => undefined, []);
  const history = service.history(project.path, created.segment.id);
  setTimeout(() => { void storage.saveSegment(project.path, created.segment, ''); }, 20);
  const chat = await history;
  assert.equal(chat.messages.length, 0);
  assert.equal(chat.conversation.segmentId, created.segment.id);
});

test('new segment UI is exposed only after its queued writes finish', async () => {
  const source = await fs.readFile(path.join(process.cwd(), 'src/components/ProjectView.tsx'), 'utf8');
  const start = source.indexOf('async function persistSelection()');
  const end = source.indexOf('async function updateSegment', start);
  const block = source.slice(start, end);
  assert.ok(block.indexOf('await flushPendingEdits()') < block.indexOf('bundleRef.current=next'));
  assert.ok(block.indexOf('await flushPendingEdits()') < block.indexOf('openResearchChat()'));
});
