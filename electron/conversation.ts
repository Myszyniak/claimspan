import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AIProviderId, NativeProviderSession, ResearchChatBundle, ResearchChatMessage, ResearchContext, ResearchConversation, Segment } from '../src/shared/types';
import { atomicWrite, ensureDir, exists, readJson, writeJson } from './storage';
import { documentTransaction, readText } from './documents';
import { assertProjectAlive } from './ownership';
import { safePath, validateProject, validateSegment, enumeration, PROVIDERS, record, text, readOptionalText } from './validation';
import { segmentDisplayLabel } from '../src/lib/research';

function validateSegmentId(segmentId: string): void {
  if (!/^SEG-\d+$/.test(segmentId)) throw new Error('Invalid segment ID.');
}

export function conversationPaths(projectPath: string, segmentId: string) {
  validateSegmentId(segmentId);
  const root = path.join(projectPath, 'segments', segmentId, 'conversation');
  return {
    root,
    conversation: path.join(root, 'conversation.json'),
    messages: path.join(root, 'messages.jsonl'),
    provider: path.join(root, 'provider.json'),
    markdown: path.join(root, 'conversation.md')
  };
}

export function parseMessages(jsonl: string): ResearchChatMessage[] {
  return jsonl.split(/\r?\n/).filter(Boolean).map(line => {
    const value = record(JSON.parse(line), 'conversation message');
    for (const key of ['id','createdAt','content']) text(value[key], key, 8_000_000, false);
    enumeration(value.role, ['user','assistant','system'], 'message role'); enumeration(value.provider, PROVIDERS, 'provider');
    return value as ResearchChatMessage;
  });
}
async function conversationTransaction<T>(root: string, segment: Segment, work: () => Promise<T>): Promise<T> {
  validateSegment(segment);
  return documentTransaction(root, async () => {
    assertProjectAlive(root);
    validateProject(await readJson(await safePath(root,path.join(root,'project.json')),null));
    validateSegment(await readJson(await safePath(root,path.join(root,'segments',segment.id,'segment.json')),null),segment.id);
    for(const file of Object.values(conversationPaths(root,segment.id))) await safePath(root,file);
    return work();
  });
}
export function readResearchChat(projectPath: string, segment: Segment, defaultProvider: AIProviderId = 'none'): Promise<ResearchChatBundle> {
  return conversationTransaction(projectPath,segment,()=>readResearchChatUnlocked(projectPath,segment,defaultProvider));
}
export function appendResearchMessages(projectPath: string, segment: Segment, additions: ResearchChatMessage[], defaultProvider: AIProviderId = 'none'): Promise<ResearchChatBundle> {
  parseMessages(additions.map(x=>JSON.stringify(x)).join('\n'));
  return conversationTransaction(projectPath,segment,()=>appendResearchMessagesUnlocked(projectPath,segment,additions,defaultProvider));
}
export function setResearchProvider(projectPath: string, segment: Segment, provider: AIProviderId, model?: string): Promise<ResearchChatBundle> {
  enumeration(provider,PROVIDERS,'provider');
  return conversationTransaction(projectPath,segment,()=>setResearchProviderUnlocked(projectPath,segment,provider,model));
}
export function setNativeSession(projectPath: string, segment: Segment, session: NativeProviderSession): Promise<ResearchChatBundle> {
  return conversationTransaction(projectPath,segment,()=>setNativeSessionUnlocked(projectPath,segment,session));
}
export function markMessageStatus(projectPath: string, segment: Segment, id: string, status: 'failed'|'cancelled'): Promise<void> {
  return conversationTransaction(projectPath,segment,async()=>{
    const bundle=await readResearchChatUnlocked(projectPath,segment);
    const message=bundle.messages.find(x=>x.id===id); if(!message)return;
    message.status=status; await writeBundle(projectPath,segment.id,bundle.conversation,bundle.messages);
  });
}

function legacyMessages(jsonl: string): Array<{ role: 'user' | 'assistant'; text: string; at: string }> {
  const messages: Array<{ role: 'user' | 'assistant'; text: string; at: string }> = [];
  for (const line of jsonl.split(/\r?\n/).filter(Boolean)) {
    try {
      const value = JSON.parse(line) as { role?: string; text?: string; at?: string };
      if ((value.role === 'user' || value.role === 'assistant') && typeof value.text === 'string') messages.push({ role: value.role, text: value.text, at: value.at ?? new Date(0).toISOString() });
    } catch (error) { throw new Error('Corrupt legacy conversation. Original data was preserved: '+String(error)); }
  }
  return messages;
}

function legacyAuditMessages(jsonl: string): Array<{ role: 'assistant'; text: string; at: string }> {
  const messages: Array<{ role: 'assistant'; text: string; at: string }> = [];
  for (const line of jsonl.split(/\r?\n/).filter(Boolean)) {
    try {
      const value = JSON.parse(line) as { at?: string; event?: { type?: string; item?: { type?: string; text?: string } } };
      if (value.event?.type === 'item.completed' && value.event.item?.type === 'agent_message' && value.event.item.text) messages.push({ role: 'assistant', text: value.event.item.text, at: value.at ?? new Date(0).toISOString() });
    } catch (error) { throw new Error('Corrupt legacy audit log. Original data was preserved: '+String(error)); }
  }
  return messages;
}

function renderConversation(messages: ResearchChatMessage[]): string {
  if (!messages.length) return '# Research Chat\n\n_No messages yet._\n';
  return `# Research Chat\n\n${messages.map((item) => `## ${item.role === 'user' ? 'User' : item.role === 'assistant' ? 'Assistant' : 'System'} — ${item.createdAt}\n\n${item.content.trim()}\n\nProvider: ${item.provider}${item.model ? ` · ${item.model}` : ''}\n`).join('\n')}`;
}

async function writeBundle(projectPath: string, segmentId: string, conversation: ResearchConversation, messages: ResearchChatMessage[]): Promise<void> {
  const files = conversationPaths(projectPath, segmentId);
  await ensureDir(files.root);
  const ordered = [...messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  await writeJson(files.conversation, conversation);
  await writeJson(files.provider, { provider: conversation.provider, model: conversation.model, nativeSessions: conversation.nativeSessions });
  await atomicWrite(files.messages, ordered.map((item) => JSON.stringify(item)).join('\n') + (ordered.length ? '\n' : ''));
  await atomicWrite(files.markdown, renderConversation(ordered));
}

async function migrateLegacyCodex(projectPath: string, segment: Segment, provider: AIProviderId): Promise<ResearchChatBundle | null> {
  const folder = path.join(projectPath, 'segments', segment.id);
  const legacyStructured = path.join(folder, 'codex-conversation.jsonl');
  const legacyAudit = path.join(folder, 'codex-log.jsonl');
  const legacyRecord = await readJson<{ threadId?: string; createdAt?: string } | null>(await safePath(projectPath,path.join(folder, 'codex.json')), null);
  let structured = ''; let audit = '';
  structured = await readOptionalText(await safePath(projectPath,legacyStructured));
  audit = await readOptionalText(await safePath(projectPath,legacyAudit));
  if (!structured && !audit && !legacyRecord?.threadId) return null;
  const raw = legacyMessages(structured);
  const assistantCounts = new Map<string, number>();
  for (const item of raw.filter((entry) => entry.role === 'assistant')) assistantCounts.set(item.text, (assistantCounts.get(item.text) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const item of legacyAuditMessages(audit)) {
    const count = (seen.get(item.text) ?? 0) + 1; seen.set(item.text, count);
    if (count > (assistantCounts.get(item.text) ?? 0)) raw.push(item);
  }
  const now = new Date().toISOString();
  const createdAt = legacyRecord?.createdAt ?? raw[0]?.at ?? segment.createdAt ?? now;
  const conversation: ResearchConversation = { version: 1, segmentId: segment.id, provider: legacyRecord?.threadId ? 'codex-cli' : provider, createdAt, updatedAt: now, nativeSessions: {} };
  if (legacyRecord?.threadId) conversation.nativeSessions['codex-cli'] = { provider: 'codex-cli', nativeSessionId: legacyRecord.threadId, createdAt, lastUsedAt: now };
  const messages = raw.sort((a, b) => a.at.localeCompare(b.at)).map((item) => ({ id: randomUUID(), role: item.role, content: item.text, createdAt: item.at, provider: 'codex-cli' as const, status: 'complete' as const }));
  await writeBundle(projectPath, segment.id, conversation, messages);
  return { conversation, messages };
}

async function readResearchChatUnlocked(projectPath: string, segment: Segment, defaultProvider: AIProviderId = 'none'): Promise<ResearchChatBundle> {
  const files = conversationPaths(projectPath, segment.id);
  const existing = await readJson<ResearchConversation | null>(files.conversation, null);
  if (existing) { if (existing.version !== 1 || existing.segmentId !== segment.id) throw new Error('Invalid conversation identity/schema.'); enumeration(existing.provider, PROVIDERS, 'provider'); record(existing.nativeSessions); }
  if (!existing) {
    const migrated = await migrateLegacyCodex(projectPath, segment, defaultProvider);
    if (migrated) return migrated;
  }
  let messagesText = '';
  try { messagesText = await readText(files.messages); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const messages = parseMessages(messagesText);
  const now = new Date().toISOString();
  const conversation = existing ?? { version: 1, segmentId: segment.id, provider: segment.aiProvider ?? defaultProvider, createdAt: now, updatedAt: now, nativeSessions: {} };
  if (!existing || !(await exists(files.provider)) || !(await exists(files.markdown))) await writeBundle(projectPath, segment.id, conversation, messages);
  return { conversation, messages };
}

async function appendResearchMessagesUnlocked(projectPath: string, segment: Segment, additions: ResearchChatMessage[], defaultProvider: AIProviderId = 'none'): Promise<ResearchChatBundle> {
  const bundle = await readResearchChat(projectPath, segment, defaultProvider);
  const known = new Set(bundle.messages.map((item) => item.id));
  const messages = [...bundle.messages, ...additions.filter((item) => !known.has(item.id))];
  const conversation = { ...bundle.conversation, updatedAt: new Date().toISOString() };
  await writeBundle(projectPath, segment.id, conversation, messages);
  return { conversation, messages };
}

async function setResearchProviderUnlocked(projectPath: string, segment: Segment, provider: AIProviderId, model?: string): Promise<ResearchChatBundle> {
  const bundle = await readResearchChat(projectPath, segment, provider);
  const conversation = { ...bundle.conversation, provider, model: model || undefined, nativeSessions: { ...bundle.conversation.nativeSessions }, updatedAt: new Date().toISOString() };
  await writeBundle(projectPath, segment.id, conversation, bundle.messages);
  return { conversation, messages: bundle.messages };
}

async function setNativeSessionUnlocked(projectPath: string, segment: Segment, session: NativeProviderSession): Promise<ResearchChatBundle> {
  const bundle = await readResearchChat(projectPath, segment, session.provider);
  const conversation = { ...bundle.conversation, provider: session.provider, model: session.model ?? bundle.conversation.model, nativeSessions: { ...bundle.conversation.nativeSessions, [session.provider]: session }, updatedAt: new Date().toISOString() };
  await writeBundle(projectPath, segment.id, conversation, bundle.messages);
  return { conversation, messages: bundle.messages };
}

export function structuredResearchContext(context: ResearchContext): string {
  const time = (seconds: number) => { const h = Math.floor(seconds / 3600); const m = Math.floor((seconds % 3600) / 60); const s = (seconds % 60).toFixed(3).padStart(6, '0'); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s}`; };
  const sources = context.segment.sources.length ? context.segment.sources.map((item) => `- ${item.label}: ${item.value}`).join('\n') : '- None recorded';
  const connected = context.connectedSegments.length ? context.connectedSegments.map((item) => `- ${item.relation}: ${item.label?.trim() || item.id} (internal ID ${item.id}) — ${item.title}`).join('\n') : '- None';
  return `You are assisting with research for claimspan segment ${segmentDisplayLabel(context.segment)} (internal ID ${context.segment.id}).

Project:
${context.projectName}

Project description:
${context.projectDescription || 'Not provided'}

Project research instructions:
${context.projectInstructions || 'No additional instructions.'}

Segment title:
${context.segment.title}

Segment label:
${segmentDisplayLabel(context.segment)}

Time range:
${time(context.segment.start)}–${time(context.segment.end)}

Transcript:
${context.segment.transcriptSnapshot || 'No transcript excerpt.'}

Current status:
${context.segment.status}

Current notes:
${context.notes || 'No notes yet.'}

Known sources:
${sources}

Connected segments:
${connected}

Investigate this claim carefully. Separate primary sources from secondary reporting, preserve uncertainty, document counterarguments, and do not assume the original video's claims are true.`;
}

export function reconstructConversation(context: ResearchContext, messages: ResearchChatMessage[]): string {
  const history = messages.length ? messages.map((item) => `${item.role.toUpperCase()} [${item.createdAt}] (${item.provider}${item.model ? `/${item.model}` : ''}):\n${item.content}`).join('\n\n') : 'No previous Research Chat messages.';
  return `${structuredResearchContext(context)}

The following provider-independent Research Chat history belongs to claimspan. Continue from it without pretending that a native provider session still exists:

<research_chat_history>
${history}
</research_chat_history>`;
}
