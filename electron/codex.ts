import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { CodexChatMessage, CodexRecord, JobEvent, Segment } from '../src/shared/types';
import { atomicWrite, readJson, writeJson } from './storage';
import { run, type EventSink } from './media';
import { segmentDisplayLabel } from '../src/lib/research';

const activeSessions = new Set<string>();
function sessionKey(projectPath: string, segmentId: string): string { return `${projectPath}\0${segmentId}`; }
export function isCodexSessionActive(projectPath: string, segmentId: string): boolean { return activeSessions.has(sessionKey(projectPath, segmentId)); }

async function readProjectContext(projectPath: string): Promise<string> {
  try { return (await fs.readFile(path.join(projectPath, 'RESEARCH_CONTEXT.md'), 'utf8')).trim(); }
  catch { return ''; }
}

export function contextualizeCodexPrompt(context: string, prompt: string): string {
  const projectContext = context.trim() || 'No additional project-wide context has been defined.';
  return `Follow the current project-wide context below throughout this response. Treat it as standing research guidance, while still following higher-priority system and safety instructions.\n\n<project_context>\n${projectContext}\n</project_context>\n\n<current_request>\n${prompt.trim()}\n</current_request>`;
}

function bootstrapPrompt(projectName: string, mediaPath: string, segment: Segment, projectContext: string): string {
  const time = (seconds: number) => { const h = Math.floor(seconds / 3600); const m = Math.floor((seconds % 3600) / 60); const s = (seconds % 60).toFixed(3).padStart(6, '0'); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s}`; };
  return `You are the persistent research thread for claimspan segment ${segmentDisplayLabel(segment)} (internal ID ${segment.id}).\n\nProject: ${projectName}\n\nProject-wide context (RESEARCH_CONTEXT.md):\n${projectContext || 'No additional project-wide context has been defined.'}\n\nRe-read RESEARCH_CONTEXT.md before substantive work and follow its current guidance throughout this project.\n\nSegment label:\n${segmentDisplayLabel(segment)}\n\nSource media:\n${mediaPath}\n\nTime range:\n${time(segment.start)}–${time(segment.end)}\n\nTranscript:\n${segment.transcriptSnapshot}\n\nSegment notes file:\nsegments/${segment.id}/notes.md\n\nSegment metadata:\nsegments/${segment.id}/segment.json\n\nYour role is to investigate this specific claim carefully, preserve uncertainty, distinguish primary sources from secondary claims, look for counterarguments, and never silently treat the source media's assertions as established facts. Keep research relevant to this segment unless cross-links require broader context. For this bootstrap turn, only acknowledge the assignment briefly and wait for a research question; do not start investigating yet.`;
}

function extractMessage(event: unknown): string | null {
  if (!event || typeof event !== 'object') return null; const value = event as Record<string, unknown>;
  if (value.type === 'item.completed' && value.item && typeof value.item === 'object') { const item = value.item as Record<string, unknown>; if (item.type === 'agent_message' && typeof item.text === 'string') return item.text; }
  return null;
}

function conversationFiles(projectPath: string, segmentId: string): { jsonl: string; markdown: string; audit: string } {
  if (!/^SEG-\d+$/.test(segmentId)) throw new Error('Invalid segment ID.');
  const folder = path.join(projectPath, 'segments', segmentId);
  return { jsonl: path.join(folder, 'codex-conversation.jsonl'), markdown: path.join(folder, 'codex-conversation.md'), audit: path.join(folder, 'codex-log.jsonl') };
}

export function parseCodexAudit(jsonl: string): CodexChatMessage[] {
  const messages: CodexChatMessage[] = [];
  for (const line of jsonl.split(/\r?\n/).filter(Boolean)) {
    try { const entry = JSON.parse(line) as { at?: string; event?: unknown }; const text = extractMessage(entry.event); if (text) messages.push({ role: 'assistant', text, at: entry.at ?? new Date(0).toISOString() }); } catch { /* keep a malformed audit line from hiding valid history */ }
  }
  return messages;
}

function parseConversation(jsonl: string): CodexChatMessage[] {
  const messages: CodexChatMessage[] = [];
  for (const line of jsonl.split(/\r?\n/).filter(Boolean)) {
    try { const value = JSON.parse(line) as Partial<CodexChatMessage>; if ((value.role === 'user' || value.role === 'assistant') && typeof value.text === 'string' && typeof value.at === 'string') messages.push(value as CodexChatMessage); } catch { /* ignore an incomplete final line */ }
  }
  return messages;
}

export function renderCodexConversation(messages: CodexChatMessage[]): string {
  if (!messages.length) return '# Codex conversation\n\n_No messages yet._\n';
  return `# Codex conversation\n\n${messages.map((item) => `## ${item.role === 'user' ? 'User' : 'Codex'} — ${item.at}\n\n${item.text.trim()}\n`).join('\n')}`;
}

async function writeConversation(projectPath: string, segmentId: string, messages: CodexChatMessage[]): Promise<void> {
  const files = conversationFiles(projectPath, segmentId); const ordered = [...messages].sort((a, b) => a.at.localeCompare(b.at));
  await atomicWrite(files.jsonl, ordered.map((item) => JSON.stringify(item)).join('\n') + (ordered.length ? '\n' : ''));
  await atomicWrite(files.markdown, renderCodexConversation(ordered));
}

export async function readCodexConversation(projectPath: string, segmentId: string): Promise<CodexChatMessage[]> {
  const files = conversationFiles(projectPath, segmentId); let structured = ''; let audit = '';
  try { structured = await fs.readFile(files.jsonl, 'utf8'); } catch { /* migrated below */ }
  try { audit = await fs.readFile(files.audit, 'utf8'); } catch { /* no CLI history yet */ }
  const messages = parseConversation(structured); const available = new Map<string, number>();
  for (const item of messages.filter((entry) => entry.role === 'assistant')) available.set(item.text, (available.get(item.text) ?? 0) + 1);
  const seen = new Map<string, number>(); let migrated = false;
  for (const item of parseCodexAudit(audit)) { const count = (seen.get(item.text) ?? 0) + 1; seen.set(item.text, count); if (count > (available.get(item.text) ?? 0)) { messages.push(item); migrated = true; } }
  if (migrated || !structured) await writeConversation(projectPath, segmentId, messages);
  return messages.sort((a, b) => a.at.localeCompare(b.at));
}

async function appendConversation(projectPath: string, segmentId: string, messages: CodexChatMessage[]): Promise<void> {
  await writeConversation(projectPath, segmentId, [...await readCodexConversation(projectPath, segmentId), ...messages]);
}

async function execJson(executable: string, args: string[], cwd: string, logPath: string, id: string, sink: EventSink): Promise<{ threadId?: string; messages: string[] }> {
  const messages: string[] = []; let threadId: string | undefined; let buffered = ''; let logWrites = Promise.resolve();
  await run(executable, args, { cwd, jobId: id, onStdout: (chunk) => {
    buffered += chunk; const lines = buffered.split('\n'); buffered = lines.pop() ?? '';
    for (const line of lines.filter(Boolean)) { const entry = `${JSON.stringify({ at: new Date().toISOString(), event: safelyParse(line) })}\n`; logWrites = logWrites.then(() => fs.appendFile(logPath, entry)); const event = safelyParse(line) as Record<string, unknown> | null; if (event?.type === 'thread.started' && typeof event.thread_id === 'string') threadId = event.thread_id; const message = extractMessage(event); if (message) { messages.push(message); sink({ id, type: 'codex', status: 'progress', message, data: { message } }); } }
  }});
  await logWrites;
  return { threadId, messages };
}

function safelyParse(line: string): unknown { try { return JSON.parse(line); } catch { return { type: 'output', text: line }; } }

export async function createCodexSession(input: { executable: string; projectName: string; projectPath: string; mediaPath: string; segment: Segment }, sink: EventSink): Promise<CodexRecord> {
  const id = `codex-${input.segment.id}-${Date.now()}`; const folder = path.join(input.projectPath, 'segments', input.segment.id); const projectContext = await readProjectContext(input.projectPath); const prompt = bootstrapPrompt(input.projectName, input.mediaPath, input.segment, projectContext); await atomicWrite(path.join(folder, 'codex-bootstrap.md'), `${prompt}\n`);
  const key = sessionKey(input.projectPath, input.segment.id); activeSessions.add(key);
  const creating: CodexRecord = { cwd: input.projectPath, status: 'creating' }; await writeJson(path.join(folder, 'codex.json'), creating); sink({ id, type: 'codex', status: 'started', segmentId: input.segment.id, message: 'Creating dedicated Codex research thread' });
  try {
    const result = await execJson(input.executable, ['exec', '--json', '--skip-git-repo-check', prompt], input.projectPath, path.join(folder, 'codex-log.jsonl'), id, sink); if (!result.threadId) throw new Error('Codex completed without emitting thread.started.');
    await readCodexConversation(input.projectPath, input.segment.id);
    const record: CodexRecord = { threadId: result.threadId, createdAt: new Date().toISOString(), cwd: input.projectPath, status: 'ready' }; await writeJson(path.join(folder, 'codex.json'), record);
    const metadata = await readJson<Segment | null>(path.join(folder, 'segment.json'), null); if (metadata) await writeJson(path.join(folder, 'segment.json'), { ...metadata, codex: record, updatedAt: new Date().toISOString() });
    sink({ id, type: 'codex', status: 'complete', progress: 1, segmentId: input.segment.id, message: 'Codex research thread ready', data: record }); return record;
  } catch (error) { const record: CodexRecord = { cwd: input.projectPath, status: 'failed', error: error instanceof Error ? error.message : String(error) }; await writeJson(path.join(folder, 'codex.json'), record); sink({ id, type: 'codex', status: 'failed', segmentId: input.segment.id, message: record.error }); return record; }
  finally { activeSessions.delete(key); }
}

export async function askCodex(input: { executable: string; projectPath: string; segmentId: string; threadId: string; prompt: string }, sink: EventSink): Promise<string[]> {
  const id = `codex-ask-${Date.now()}`; sink({ id, type: 'codex', status: 'started', segmentId: input.segmentId, message: 'Codex is researching…' });
  await appendConversation(input.projectPath, input.segmentId, [{ role: 'user', text: input.prompt, at: new Date().toISOString() }]);
  const prompt = contextualizeCodexPrompt(await readProjectContext(input.projectPath), input.prompt);
  try { const result = await execJson(input.executable, ['exec', '--json', '--skip-git-repo-check', 'resume', input.threadId, prompt], input.projectPath, path.join(input.projectPath, 'segments', input.segmentId, 'codex-log.jsonl'), id, sink); await readCodexConversation(input.projectPath, input.segmentId); sink({ id, type: 'codex', status: 'complete', segmentId: input.segmentId, message: 'Response complete', data: result.messages }); return result.messages; }
  catch (error) { sink({ id, type: 'codex', status: 'failed', segmentId: input.segmentId, message: error instanceof Error ? error.message : String(error) }); throw error; }
}

function shellQuote(value: string): string { return `'${value.replace(/'/g, `'\\''`)}'`; }

export async function openCodexTerminal(executable: string, projectPath: string, segmentId: string, threadId: string): Promise<void> {
  const files = conversationFiles(projectPath, segmentId); const terminalLog = path.join(path.dirname(files.jsonl), 'codex-terminal.log'); const command = `${shellQuote(executable)} resume ${shellQuote(threadId)}`; const recorded = ['script', '-q', '-f', '-a', '-c', command, terminalLog];
  const candidates: Array<[string, string[]]> = [['x-terminal-emulator', ['-e', ...recorded]], ['gnome-terminal', ['--', ...recorded]], ['konsole', ['-e', ...recorded]]];
  let last: Error | null = null;
  for (const [terminal, args] of candidates) { try { await new Promise<void>((resolve, reject) => { const child = spawn(terminal, args, { cwd: projectPath, detached: true, stdio: 'ignore' }); child.once('error', reject); child.once('spawn', () => { child.unref(); resolve(); }); }); return; } catch (error) { last = error as Error; } }
  throw new Error(`No supported terminal launcher was found. ${last?.message ?? ''}`);
}
