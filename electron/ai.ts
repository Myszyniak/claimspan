import { spawn } from 'node:child_process';
import { ProcessExitError, resolveExecutable, runProcess, terminateTree, trackProcess, assertCanSpawn } from './process';
import { startProjectJob, projectQueue } from './ownership';
import { providerEndpoint, endpoint, validateProviderConfig } from './validation';
import { randomUUID } from 'node:crypto';
import type {
  AIProviderId, CaseChatSendInput, ConfigurableAIProviderId, ConnectionResult, JobEvent, ModelInfo, NativeProviderSession, Preferences,
  ProviderDetectionResult, ProviderSafeConfig, ResearchChatBundle, ResearchChatMessage, ResearchChatSendInput, ResearchContext, ResearchWorkspace, Segment
} from '../src/shared/types';
import { appendResearchMessages, markMessageStatus, readResearchChat, reconstructConversation, setNativeSession, setResearchProvider, structuredResearchContext } from './conversation';
import type { CredentialStore } from './credentials';
import { run, type EventSink } from './media';
import type { StorageService } from './storage';
import { relationDefinition } from '../src/lib/taxonomy';
import { segmentDisplayLabel } from '../src/lib/research';
import { contextLensRange } from '../src/lib/researchWorkspace';

const applicationVersion = (require('../../package.json') as { version?: string }).version ?? 'unknown';

export const PROVIDER_NAMES: Record<AIProviderId, string> = {
  none: 'None',
  'codex-cli': 'Codex CLI',
  'claude-code-cli': 'Claude Code CLI',
  'openai-api': 'OpenAI API',
  'anthropic-api': 'Anthropic API',
  'gemini-api': 'Gemini API',
  'local-ai': 'Local AI',
  'openai-compatible': 'OpenAI-compatible API'
};

export interface ProviderRequest {
  config: ProviderSafeConfig;
  apiKey?: string;
  context: ResearchContext;
  history: ResearchChatMessage[];
  message: string;
  nativeSession?: NativeProviderSession;
  reconstruction: string;
  projectPath: string;
  jobId: string;
  signal: AbortSignal;
  sink: EventSink;
}

export interface ProviderResponse {
  content: string;
  model?: string;
  nativeSessionId?: string;
  providerMessageId?: string;
}

export interface AIProvider {
  id: ConfigurableAIProviderId;
  displayName: string;
  detect(config: ProviderSafeConfig): Promise<ProviderDetectionResult>;
  testConnection(config: ProviderSafeConfig, apiKey?: string): Promise<ConnectionResult>;
  listModels(config: ProviderSafeConfig, apiKey?: string): Promise<ModelInfo[]>;
  sendMessage(request: ProviderRequest): Promise<ProviderResponse>;
}

function normalizedBaseUrl(value: string | undefined, fallback: string): string {
  return endpoint(value?.trim() || fallback);
}

const responseOperations = new WeakMap<Response, { signal: AbortSignal; dispose: () => void }>();
async function providerFetch(url: string, init: RequestInit = {}): Promise<Response> {
  // Retain a whole-operation deadline through body consumption, not just response headers.
  const controller = new AbortController();
  const timer = init.signal ? undefined : setTimeout(() => controller.abort(new Error('Provider operation timed out after 15 seconds.')), 15_000);
  const signal = init.signal ?? controller.signal;
  const dispose = () => { if (timer) clearTimeout(timer); };
  try {
    const response = await fetch(url, { ...init, redirect: 'error', signal });
    responseOperations.set(response, { signal, dispose });
    return response;
  } catch (error) { dispose(); throw error; }
}

async function responseJson(response: Response): Promise<unknown> {
  const operation = responseOperations.get(response);
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = []; let bytes = 0;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(operation?.signal.reason ?? new Error('Provider operation cancelled.'));
    if (operation?.signal.aborted) onAbort(); else operation?.signal.addEventListener('abort', onAbort, { once: true });
  });
  void aborted.catch(() => undefined);
  try {
    if (reader) while (true) {
      const next = await Promise.race([reader.read(), aborted]); if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 8 * 1024 * 1024) throw new Error('Provider response exceeds 8 MiB.');
      chunks.push(next.value);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (!response.ok) {
      let detail = '';
      try { const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string }; detail = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message ?? parsed.message ?? ''; } catch { detail = text.slice(0, 300); }
      throw new Error(`Provider request failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
    }
    try { return JSON.parse(text); } catch { throw new Error('Provider returned invalid JSON.'); }
  } finally {
    if (onAbort) operation?.signal.removeEventListener('abort', onAbort);
    operation?.dispose(); responseOperations.delete(response);
    if (reader) { void reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
}

function authHeaders(apiKey: string | undefined): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

function openAIHistory(request: ProviderRequest): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  return [
    { role: 'system', content: structuredResearchContext(request.context) },
    ...request.history.filter((item) => item.role === 'user' || item.role === 'assistant').map((item) => ({ role: item.role as 'user' | 'assistant', content: item.content })),
    { role: 'user', content: request.message }
  ];
}

class OpenAIStyleProvider implements AIProvider {
  constructor(public id: 'openai-api' | 'local-ai' | 'openai-compatible', public displayName: string, private readonly defaultUrl: string) {}
  private base(config: ProviderSafeConfig): string { return normalizedBaseUrl(config.baseUrl, this.defaultUrl); }
  async detect(config: ProviderSafeConfig): Promise<ProviderDetectionResult> {
    if (this.id !== 'local-ai') return { id: this.id, displayName: this.displayName, available: Boolean(config.baseUrl || this.defaultUrl), configured: Boolean(config.model) };
    try {
      const response = await providerFetch(`${this.base(config)}/models`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2_500) });
      const value = await responseJson(response) as { data?: Array<{ id?: string }> };
      const count = (value.data ?? []).filter((item) => item.id).length;
      return { id: this.id, displayName: this.displayName, available: true, configured: count > 0, detail: count ? `${count} local model(s) installed` : 'Ollama is running; install a model to begin.' };
    } catch { return { id: this.id, displayName: this.displayName, available: false, configured: false, detail: 'Ollama local API is not running.' }; }
  }
  async listModels(config: ProviderSafeConfig, apiKey?: string): Promise<ModelInfo[]> {
    const response = await providerFetch(`${this.base(config)}/models`, { headers: { Accept: 'application/json', ...authHeaders(apiKey) } });
    const value = await responseJson(response) as { data?: Array<{ id?: string }> };
    return (value.data ?? []).filter((item) => item.id).map((item) => ({ id: item.id! }));
  }
  async testConnection(config: ProviderSafeConfig, apiKey?: string): Promise<ConnectionResult> {
    if (this.id === 'openai-api' && !apiKey) return { ok: false, message: 'API key is not configured.' };
    try { const models = await this.listModels(config, apiKey); return { ok: true, message: `Connected. ${models.length} model(s) available.`, models }; }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error) }; }
  }
  async sendMessage(request: ProviderRequest): Promise<ProviderResponse> {
    if (this.id === 'openai-api' && !request.apiKey) throw new Error('OpenAI API key is not configured.');
    const model = request.config.model?.trim();
    if (!model) throw new Error('Choose a model for this provider.');
    const response = await providerFetch(`${this.base(request.config)}/chat/completions`, {
      method: 'POST', signal: request.signal,
      headers: { 'Content-Type': 'application/json', ...authHeaders(request.apiKey) },
      body: JSON.stringify({ model, messages: openAIHistory(request), stream: false })
    });
    const value = await responseJson(response) as { id?: string; choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }> };
    const raw = value.choices?.[0]?.message?.content;
    const content = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map((item) => item.text ?? '').join('') : '';
    if (!content.trim()) throw new Error('Provider returned an empty response.');
    return { content, model, providerMessageId: value.id };
  }
}

class AnthropicProvider implements AIProvider {
  id = 'anthropic-api' as const; displayName = 'Anthropic API';
  private base(config: ProviderSafeConfig): string { return normalizedBaseUrl(config.baseUrl, 'https://api.anthropic.com/v1'); }
  async detect(): Promise<ProviderDetectionResult> { return { id: this.id, displayName: this.displayName, available: true, configured: false }; }
  private headers(apiKey?: string) { return { Accept: 'application/json', 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01', ...(apiKey ? { 'x-api-key': apiKey } : {}) }; }
  async listModels(config: ProviderSafeConfig, apiKey?: string): Promise<ModelInfo[]> {
    if (!apiKey) throw new Error('Anthropic API key is not configured.');
    const value = await responseJson(await providerFetch(`${this.base(config)}/models`, { headers: this.headers(apiKey) })) as { data?: Array<{ id?: string; display_name?: string }> };
    return (value.data ?? []).filter((item) => item.id).map((item) => ({ id: item.id!, displayName: item.display_name }));
  }
  async testConnection(config: ProviderSafeConfig, apiKey?: string): Promise<ConnectionResult> {
    try { const models = await this.listModels(config, apiKey); return { ok: true, message: `Connected. ${models.length} model(s) available.`, models }; }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error) }; }
  }
  async sendMessage(request: ProviderRequest): Promise<ProviderResponse> {
    if (!request.apiKey) throw new Error('Anthropic API key is not configured.');
    const model = request.config.model?.trim(); if (!model) throw new Error('Choose an Anthropic model.');
    const messages = [...request.history.filter((item) => item.role === 'user' || item.role === 'assistant').map((item) => ({ role: item.role, content: item.content })), { role: 'user' as const, content: request.message }];
    const value = await responseJson(await providerFetch(`${this.base(request.config)}/messages`, {
      method: 'POST', signal: request.signal, headers: this.headers(request.apiKey),
      body: JSON.stringify({ model, max_tokens: 4096, system: structuredResearchContext(request.context), messages })
    })) as { id?: string; content?: Array<{ type?: string; text?: string }> };
    const content = (value.content ?? []).filter((item) => item.type === 'text').map((item) => item.text ?? '').join('');
    if (!content.trim()) throw new Error('Anthropic returned an empty response.');
    return { content, model, providerMessageId: value.id };
  }
}

class GeminiProvider implements AIProvider {
  id = 'gemini-api' as const; displayName = 'Gemini API';
  private base(config: ProviderSafeConfig): string { return normalizedBaseUrl(config.baseUrl, 'https://generativelanguage.googleapis.com/v1beta'); }
  async detect(): Promise<ProviderDetectionResult> { return { id: this.id, displayName: this.displayName, available: true, configured: false }; }
  async listModels(config: ProviderSafeConfig, apiKey?: string): Promise<ModelInfo[]> {
    if (!apiKey) throw new Error('Gemini API key is not configured.');
    const value = await responseJson(await providerFetch(`${this.base(config)}/models`, { headers: { Accept: 'application/json', 'x-goog-api-key': apiKey } })) as { models?: Array<{ name?: string; displayName?: string; supportedGenerationMethods?: string[] }> };
    return (value.models ?? []).filter((item) => item.name && item.supportedGenerationMethods?.includes('generateContent')).map((item) => ({ id: item.name!.replace(/^models\//, ''), displayName: item.displayName }));
  }
  async testConnection(config: ProviderSafeConfig, apiKey?: string): Promise<ConnectionResult> {
    try { const models = await this.listModels(config, apiKey); return { ok: true, message: `Connected. ${models.length} model(s) available.`, models }; }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error) }; }
  }
  async sendMessage(request: ProviderRequest): Promise<ProviderResponse> {
    if (!request.apiKey) throw new Error('Gemini API key is not configured.');
    const model = request.config.model?.trim(); if (!model) throw new Error('Choose a Gemini model.');
    const contents = [...request.history.filter((item) => item.role === 'user' || item.role === 'assistant').map((item) => ({ role: item.role === 'assistant' ? 'model' : 'user', parts: [{ text: item.content }] })), { role: 'user', parts: [{ text: request.message }] }];
    const value = await responseJson(await providerFetch(`${this.base(request.config)}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal: request.signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': request.apiKey },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: structuredResearchContext(request.context) }] }, contents })
    })) as { responseId?: string; candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const content = (value.candidates?.[0]?.content?.parts ?? []).map((item) => item.text ?? '').join('');
    if (!content.trim()) throw new Error('Gemini returned an empty response.');
    return { content, model, providerMessageId: value.responseId };
  }
}

async function cliVersion(executable: string, id: ConfigurableAIProviderId, displayName: string): Promise<ProviderDetectionResult> {
  try { const result = await run(executable, ['--version']); return { id, displayName, available: true, configured: true, version: `${result.stdout}${result.stderr}`.trim().split('\n')[0] }; }
  catch { return { id, displayName, available: false, configured: false, detail: `${displayName} not detected` }; }
}

function runCli(executable: string, args: string[], cwd: string, jobId: string, signal: AbortSignal, input: string, onStdout?: (text: string) => void): Promise<{ stdout: string; stderr: string }> {
  return runProcess(executable, args, { cwd, signal, input, onStdout, timeoutMs: 0, maxOutputBytes: 16 * 1024 * 1024 });
}

interface CodexCatalogModel {
  id?: string;
  model?: string;
  displayName?: string;
  description?: string;
  hidden?: boolean;
  isDefault?: boolean;
}

export function parseCodexModelCatalog(value: unknown): ModelInfo[] {
  const result = value as { data?: CodexCatalogModel[] } | undefined;
  if (!Array.isArray(result?.data)) throw new Error('Codex CLI returned an invalid model catalog.');
  const seen = new Set<string>();
  return result.data.flatMap((item) => {
    const id = typeof item.model === 'string' && item.model.trim() ? item.model.trim() : typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || item.hidden || seen.has(id)) return [];
    seen.add(id);
    return [{ id, displayName: typeof item.displayName === 'string' ? item.displayName : undefined, description: typeof item.description === 'string' ? item.description : undefined, isDefault: item.isDefault === true }];
  });
}

async function codexModelCatalog(executableName: string): Promise<ModelInfo[]> {
  assertCanSpawn();
  const executable = await resolveExecutable(executableName);
  assertCanSpawn();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
      env: { ...process.env, LC_ALL: 'C' }, shell: false, windowsHide: true,
      detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe']
    });
    trackProcess(child);
    let stdout = ''; let stderr = ''; let settled = false; let initialized = false;
    const finish = (error?: Error, models?: ModelInfo[]) => {
      if (settled) return; settled = true; clearTimeout(timer); terminateTree(child);
      if (error) reject(error); else resolve(models ?? []);
    };
    const send = (value: unknown) => {
      try { child.stdin.write(`${JSON.stringify(value)}\n`); }
      catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    };
    const consume = (line: string) => {
      let message: { id?: number; result?: unknown; error?: { message?: string } };
      try { message = JSON.parse(line) as typeof message; } catch { return; }
      if (message.id === 1 && !initialized) {
        if (message.error) return finish(new Error(message.error.message || 'Codex CLI initialization failed.'));
        initialized = true;
        send({ method: 'initialized', params: {} });
        send({ id: 2, method: 'model/list', params: { includeHidden: false } });
      } else if (message.id === 2) {
        if (message.error) return finish(new Error(message.error.message || 'Codex CLI model discovery failed.'));
        try { finish(undefined, parseCodexModelCatalog(message.result)); }
        catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      if (Buffer.byteLength(stdout) > 4 * 1024 * 1024) return finish(new Error('Codex CLI model catalog exceeded its output limit.'));
      const lines = stdout.split(/\r?\n/); stdout = lines.pop() ?? ''; lines.filter(Boolean).forEach(consume);
    });
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.stdin.on('error', (error) => { if ((error as NodeJS.ErrnoException).code !== 'EPIPE') finish(error); });
    child.once('error', finish);
    child.once('close', (code) => { if (!settled) finish(new Error(stderr.trim().slice(-2000) || `Codex CLI model discovery exited with code ${code ?? 'unknown'}.`)); });
    const timer = setTimeout(() => finish(new Error('Codex CLI model discovery timed out.')), 15_000);
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'claimspan', title: 'claimspan', version: applicationVersion }, capabilities: {} } });
  });
}

function codexProcessError(error: unknown): Error {
  if (!(error instanceof ProcessExitError)) return error instanceof Error ? error : new Error(String(error));
  for (const line of error.stdout.split(/\r?\n/).reverse()) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as { type?: string; message?: string; error?: { message?: string }; turn?: { error?: { message?: string } } };
      const detail = event.error?.message ?? event.turn?.error?.message ?? (event.type === 'error' ? event.message : undefined);
      if (detail?.trim()) return new Error(`Codex CLI: ${detail.trim()}`);
    } catch { /* keep looking for a structured error */ }
  }
  return new Error(error.stderr.trim().slice(-2000) || `Codex CLI exited with code ${error.exitCode ?? 'unknown'}.`);
}

class CodexCliProvider implements AIProvider {
  id = 'codex-cli' as const; displayName = 'Codex CLI';
  executable(config: ProviderSafeConfig): string { return config.executable?.trim() || 'codex'; }
  detect(config: ProviderSafeConfig): Promise<ProviderDetectionResult> { return cliVersion(this.executable(config), this.id, this.displayName); }
  async testConnection(config: ProviderSafeConfig): Promise<ConnectionResult> { const result = await this.detect(config); return { ok: result.available, message: result.available ? result.version ?? 'Codex CLI detected.' : 'Codex CLI not detected' }; }
  async listModels(config: ProviderSafeConfig): Promise<ModelInfo[]> { return codexModelCatalog(this.executable(config)); }
  async sendMessage(request: ProviderRequest): Promise<ProviderResponse> {
    const args = ['exec', '--json', '--skip-git-repo-check'];
    const prompt = `${request.reconstruction}\n\n<current_request>\n${request.message}\n</current_request>`;
    if (request.config.model) args.push('--model', request.config.model);
    args.push('--sandbox', 'read-only', '-');
    let buffered = ''; let nativeSessionId = request.nativeSession?.nativeSessionId; const messages: string[] = [];
    const consume = (line: string) => {
      try {
        const event = JSON.parse(line) as { type?: string; thread_id?: string; item?: { type?: string; text?: string } };
        if (event.type === 'thread.started' && event.thread_id) nativeSessionId = event.thread_id;
        if (event.type === 'item.completed' && event.item?.type === 'agent_message' && event.item.text) { messages.push(event.item.text); request.sink({ id: request.jobId, type: 'ai', status: 'progress', segmentId: request.context.segment.id, message: event.item.text, data: { delta: event.item.text } }); }
      } catch { /* raw CLI line, retained only in process memory */ }
    };
    let result: { stdout: string; stderr: string };
    try { result = await runCli(this.executable(request.config), args, request.projectPath, request.jobId, request.signal, prompt, (chunk) => { buffered += chunk; const lines = buffered.split('\n'); buffered = lines.pop() ?? ''; lines.filter(Boolean).forEach(consume); }); }
    catch (error) { throw codexProcessError(error); }
    if (buffered.trim()) consume(buffered);
    if (!messages.length && result.stdout.trim()) messages.push(result.stdout.trim());
    const content = messages.join('\n\n').trim(); if (!content) throw new Error('Codex CLI returned an empty response.');
    return { content, model: request.config.model, nativeSessionId };
  }
}

class ClaudeCliProvider implements AIProvider {
  id = 'claude-code-cli' as const; displayName = 'Claude Code CLI';
  executable(config: ProviderSafeConfig): string { return config.executable?.trim() || 'claude'; }
  detect(config: ProviderSafeConfig): Promise<ProviderDetectionResult> { return cliVersion(this.executable(config), this.id, this.displayName); }
  async testConnection(config: ProviderSafeConfig): Promise<ConnectionResult> { const result = await this.detect(config); return { ok: result.available, message: result.available ? result.version ?? 'Claude Code CLI detected.' : 'Claude Code CLI not detected' }; }
  async listModels(): Promise<ModelInfo[]> { return []; }
  async sendMessage(request: ProviderRequest): Promise<ProviderResponse> {
    const prompt = `${request.reconstruction}\n\n<current_request>\n${request.message}\n</current_request>`;
    const args = ['--print', '--output-format', 'json'];
    // Canonical context is replayed; host-local native sessions are disposable caches.
    if (request.config.model) args.push('--model', request.config.model);
    const result = await runCli(this.executable(request.config), args, request.projectPath, request.jobId, request.signal, prompt);
    let value: { result?: string; session_id?: string; message?: { content?: Array<{ text?: string }> } } = {};
    try { value = JSON.parse(result.stdout); } catch { /* fall back to plain stdout */ }
    const content = value.result ?? value.message?.content?.map((item) => item.text ?? '').join('') ?? result.stdout.trim();
    if (!content.trim()) throw new Error('Claude Code returned an empty response.');
    return { content, model: request.config.model, nativeSessionId: value.session_id ?? request.nativeSession?.nativeSessionId };
  }
}

export class AIService {
  private readonly providers = new Map<ConfigurableAIProviderId, AIProvider>();
  private readonly active = new Map<string, AbortController>();
  constructor(private readonly storage: StorageService, private readonly credentials: CredentialStore, private readonly sink: EventSink, providers?: AIProvider[]) {
    const all: AIProvider[] = providers ?? [new OpenAIStyleProvider('local-ai', 'Local AI', 'http://127.0.0.1:11434/v1'), new CodexCliProvider(), new ClaudeCliProvider(), new OpenAIStyleProvider('openai-api', 'OpenAI API', 'https://api.openai.com/v1'), new AnthropicProvider(), new GeminiProvider(), new OpenAIStyleProvider('openai-compatible', 'OpenAI-compatible API', 'http://localhost:11434/v1')];
    all.forEach((provider) => this.providers.set(provider.id, provider));
  }

  private key(projectPath: string, segmentId: string): string { return `${projectPath}\0${segmentId}`; }
  private caseKey(projectPath: string, caseId: string): string { return `${projectPath}\0case:${caseId}`; }
  private async segment(projectPath: string, segmentId: string): Promise<{ segment: Segment; context: ResearchContext; preferences: Preferences }> {
    const bundle = await this.storage.loadProject(projectPath);
    const preferences = await this.storage.getPreferences();
    const segment = bundle.segments.find((item) => item.id === segmentId); if (!segment) throw new Error('Research segment was not found.');
    const projectInstructions = await this.storage.getProjectContext(projectPath);
    const lens = segment.contextLens;
    const lensEnabled = lens?.enabled === true;
    const lensRange = contextLensRange(segment, bundle.source?.duration ?? segment.end);
    const lensTranscript = bundle.transcript?.words.filter((word) => word.end >= lensRange.start && word.start <= lensRange.end).map((word) => word.correctedText ?? word.text).join(' ');
    const contextSegment = { ...segment, transcriptSnapshot: lensEnabled ? lensTranscript || segment.transcriptSnapshot : segment.transcriptSnapshot, sources: lensEnabled && lens?.includeSources === false ? [] : segment.sources };
    const context: ResearchContext = {
      projectName: bundle.project.name, projectDescription: bundle.project.description, projectInstructions, segment: contextSegment, notes: bundle.notes[segment.id] ?? '',
      connectedSegments: (lensEnabled && lens?.includeLinkedSegments === false ? [] : bundle.links.filter((link) => link.from === segment.id || link.to === segment.id)).map((link) => {
        const otherId = link.from === segment.id ? link.to : link.from; const other = bundle.segments.find((item) => item.id === otherId);
        return { id: otherId, label: other ? segmentDisplayLabel(other) : undefined, title: other?.title ?? otherId, relation: relationDefinition(link.type, preferences.taxonomy).label };
      })
    };
    return { segment, context, preferences };
  }

  private config(provider: ConfigurableAIProviderId, preferences: Preferences, override?: ProviderSafeConfig): ProviderSafeConfig {
    const configured = preferences.aiProviders[provider] ?? {};
    const executable = provider === 'codex-cli' ? preferences.codexPath : provider === 'claude-code-cli' ? preferences.claudePath : configured.executable;
    return { ...configured, ...override, executable: override?.executable ?? executable };
  }

  async history(projectPath: string, segmentId: string): Promise<ResearchChatBundle> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const { segment } = await this.segment(projectPath, segmentId);
        const bundle = await this.storage.loadProject(projectPath);
        return readResearchChat(projectPath, segment, bundle.project.ai?.provider ?? segment.aiProvider ?? 'none');
      } catch (error) {
        if (attempt >= 2 || !String(error).includes('Research segment was not found.')) throw error;
        await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
      }
    }
  }

  async setProvider(projectPath: string, segmentId: string, provider: AIProviderId, model?: string): Promise<ResearchChatBundle> {
    const key = this.key(projectPath, segmentId);
    if (this.active.has(key)) throw new Error('A Research Chat request is already running for this segment.');
    this.active.set(key, new AbortController());
    try { return await projectQueue(projectPath, async () => {
      const { segment } = await this.segment(projectPath, segmentId);
      segment.aiProvider = provider;
      await this.storage.saveSegment(projectPath, segment);
      return setResearchProvider(projectPath, segment, provider, model);
    }); } finally { this.active.delete(key); }
  }

  async send(input: ResearchChatSendInput): Promise<ResearchChatBundle> {
    if (input.provider === 'none') throw new Error('AI assistance is disabled. Choose a provider to send a message.');
    const key = this.key(input.projectPath, input.segmentId);
    if (this.active.has(key)) throw new Error('A Research Chat request is already running for this segment.');
    const provider = this.providers.get(input.provider); if (!provider) throw new Error('Unsupported AI provider.');
    // Ownership is acquired synchronously, before storage, credential, or provider preflight.
    const job = startProjectJob(input.projectPath, 'ai', this.sink, input.segmentId);
    this.active.set(key, job.controller);
    const messageId = randomUUID(); let captured: Segment | undefined;
    try {
      const prepared = await job.commit(async () => {
        const data = await this.segment(input.projectPath, input.segmentId); captured = data.segment;
        const before = await readResearchChat(input.projectPath, data.segment, input.provider);
        data.segment.aiProvider = input.provider;
        await this.storage.saveSegment(input.projectPath, data.segment);
        await setResearchProvider(input.projectPath, data.segment, input.provider, input.model);
        await appendResearchMessages(input.projectPath, data.segment, [{ id: messageId, role: 'user', content: input.message.trim(), createdAt: new Date().toISOString(), provider: input.provider, model: input.model, status: 'complete' }], input.provider);
        return { ...data, before };
      });
      const { segment, context, preferences, before } = prepared;
      job.emit({ type: 'ai', status: 'started', message: provider.displayName + ' is researching…' });
      // The renderer always sends the current selector value. An empty value
      // deliberately means "use the provider default" and must clear a stale
      // model left by a different provider.
      const selectedModel = input.model?.trim() || undefined;
      const config = this.config(input.provider, preferences, selectedModel ? { model: selectedModel } : undefined);
      const apiKey = ['openai-api', 'anthropic-api', 'gemini-api', 'openai-compatible'].includes(input.provider) ? await this.credentials.get(input.provider, providerEndpoint(input.provider, config)) : undefined;
      job.assertCurrent();
      const response = await provider.sendMessage({ config, apiKey, context, history: before.messages, message: input.message.trim(), nativeSession: undefined, reconstruction: reconstructConversation(context, before.messages), projectPath: input.projectPath, jobId: job.id, signal: job.controller.signal, sink: event => job.emit(event) });
      const result = await job.commit(async () => {
        if (response.nativeSessionId) await setNativeSession(input.projectPath, segment, { provider: input.provider, nativeSessionId: response.nativeSessionId, model: response.model, createdAt: new Date().toISOString(), lastUsedAt: new Date().toISOString() });
        return appendResearchMessages(input.projectPath, segment, [{ id: randomUUID(), role: 'assistant', content: response.content, createdAt: new Date().toISOString(), provider: input.provider, model: response.model ?? input.model, providerMessageId: response.providerMessageId, status: 'complete' }], input.provider);
      });
      job.emit({ type: 'ai', status: 'complete', message: 'Research Chat response complete' }); return result;
    } catch (error) {
      const cancelled = job.controller.signal.aborted;
      const errorMessage = error instanceof Error ? error.message : String(error);
      if (captured) {
        await markMessageStatus(input.projectPath, captured, messageId, cancelled ? 'cancelled' : 'failed').catch(() => undefined);
        if (!cancelled) await appendResearchMessages(input.projectPath, captured, [{
          id: randomUUID(), role: 'system', content: `Request failed: ${errorMessage}`, createdAt: new Date().toISOString(),
          provider: input.provider, model: input.model, status: 'failed'
        }], input.provider).catch(() => undefined);
      }
      job.emit({ type: 'ai', status: cancelled ? 'cancelled' : 'failed', message: errorMessage });
      throw error;
    } finally { this.active.delete(key); job.finish(); }
  }

  private async caseContext(projectPath: string, caseId: string): Promise<{ workspace: ResearchWorkspace; researchCase: ResearchWorkspace['cases'][number]; context: ResearchContext; preferences: Preferences }> {
    const bundle = await this.storage.loadProject(projectPath);
    const preferences = await this.storage.getPreferences();
    const researchCase = bundle.research.cases.find((item) => item.id === caseId);
    if (!researchCase) throw new Error('Research Case was not found.');
    const included = researchCase.segmentIds.map((id) => bundle.segments.find((item) => item.id === id)).filter((item): item is Segment => Boolean(item));
    const artifacts = researchCase.evidenceIds.map((id) => bundle.research.artifacts.find((item) => item.id === id)).filter(Boolean);
    const caseEntityIds = new Set([researchCase.id, ...researchCase.segmentIds, ...researchCase.evidenceIds]);
    const relationships = bundle.research.relationships.filter((item) => researchCase.relationshipIds.includes(item.id) || caseEntityIds.has(item.from.id) || caseEntityIds.has(item.to.id));
    const segmentContext = (segment: Segment): string[] => {
      const lens = segment.contextLens;
      const range = contextLensRange(segment, bundle.source?.duration ?? segment.end);
      const extended = lens?.enabled ? bundle.transcript?.words.filter((word) => word.end >= range.start && word.start <= range.end).map((word) => word.correctedText ?? word.text).join(' ') : '';
      return [
        `\n## ${segment.label?.trim() || segment.id} — ${segment.title}`,
        `Original range: ${segment.start.toFixed(3)}–${segment.end.toFixed(3)} seconds`,
        `Original transcript: ${segment.transcriptSnapshot || 'None'}`,
        ...(lens?.enabled ? [`Context Lens range: ${range.start.toFixed(3)}–${range.end.toFixed(3)} seconds (additional context; not part of the original segment)`, `Extended transcript context: ${extended || 'None'}`] : []),
        `Status: ${segment.status}`,
        `Tags: ${segment.tags.join(', ') || 'None'}`,
        `Notes: ${bundle.notes[segment.id] || 'None'}`,
        `Sources:\n${segment.sources.map((item) => `- ${item.label}: ${item.value}`).join('\n') || '- None'}`
      ];
    };
    const completeContext = [
      `Research Case: ${researchCase.title}`,
      researchCase.description || 'No case description.',
      `Case status: ${researchCase.status}`,
      `Case tags: ${researchCase.tags.join(', ') || 'None'}`,
      `Case notes: ${researchCase.notes || 'None'}`,
      '',
      'Included segments (complete stored evidence):',
      ...included.flatMap(segmentContext),
      '',
      'Case evidence:',
      ...artifacts.map((item) => `- ${item!.kind}: ${item!.label} — ${item!.value}\n  ${item!.description}`),
      '',
      'Evidence relationships:',
      ...relationships.map((item) => `- ${item.from.kind}:${item.from.id} ${item.type} ${item.to.kind}:${item.to.id}${item.notes ? ` — ${item.notes}` : ''}`),
      '',
      `Context manifest: ${included.length} segment(s), ${artifacts.length} artifact(s), ${relationships.length} relationship(s). No stored text was silently truncated.`
    ].join('\n');
    const now = new Date().toISOString();
    const synthetic: Segment = { id: 'SEG-0', label: researchCase.title, title: researchCase.title, start: 0, end: 0, transcriptSnapshot: completeContext, laneId: 'research-case', createdAt: researchCase.createdAt || now, updatedAt: researchCase.updatedAt || now, status: 'Research Case', tags: [], sources: [], clips: [], aiProvider: researchCase.provider, codex: { cwd: projectPath, status: 'disabled' } };
    const projectInstructions = await this.storage.getProjectContext(projectPath);
    return { workspace: bundle.research, researchCase, preferences, context: { projectName: bundle.project.name, projectDescription: bundle.project.description, projectInstructions, segment: synthetic, notes: `${researchCase.description}\n\n${researchCase.notes}`, connectedSegments: included.map((item) => ({ id: item.id, label: item.label, title: item.title, relation: 'Included evidence' })) } };
  }

  async sendCase(input: CaseChatSendInput): Promise<ResearchWorkspace> {
    if (input.provider === 'none') throw new Error('AI assistance is disabled. Choose a provider to send a message.');
    const key = this.caseKey(input.projectPath, input.caseId);
    if (this.active.has(key)) throw new Error('A Research Case request is already running for this case.');
    const provider = this.providers.get(input.provider); if (!provider) throw new Error('Unsupported AI provider.');
    const job = startProjectJob(input.projectPath, 'ai', this.sink);
    this.active.set(key, job.controller);
    const userMessage: ResearchChatMessage = { id: randomUUID(), role: 'user', content: input.message.trim(), createdAt: new Date().toISOString(), provider: input.provider, model: input.model, status: 'complete' };
    try {
      const prepared = await job.commit(async () => {
        const data = await this.caseContext(input.projectPath, input.caseId);
        const updatedCase = { ...data.researchCase, provider: input.provider, model: input.model?.trim() || undefined, messages: [...data.researchCase.messages, userMessage], updatedAt: new Date().toISOString() };
        const workspace = { ...data.workspace, cases: data.workspace.cases.map((item) => item.id === input.caseId ? updatedCase : item) };
        await this.storage.saveResearchWorkspace(input.projectPath, workspace);
        return { ...data, workspace, researchCase: updatedCase };
      });
      job.emit({ type: 'ai', status: 'started', message: provider.displayName + ' is researching the case…' });
      const config = this.config(input.provider, prepared.preferences, input.model?.trim() ? { model: input.model.trim() } : undefined);
      const apiKey = ['openai-api', 'anthropic-api', 'gemini-api', 'openai-compatible'].includes(input.provider) ? await this.credentials.get(input.provider, providerEndpoint(input.provider, config)) : undefined;
      let providerContext = prepared.context;
      const completeText = prepared.context.segment.transcriptSnapshot;
      const batchSize = 180_000;
      if (completeText.length > batchSize) {
        const chunks: string[] = [];
        for (let start = 0; start < completeText.length;) {
          let end = Math.min(completeText.length, start + batchSize);
          if (end < completeText.length) { const boundary = completeText.lastIndexOf('\n', end); if (boundary > start + batchSize * .7) end = boundary + 1; }
          chunks.push(completeText.slice(start, end)); start = end;
        }
        const ledgers: string[] = [];
        for (let index = 0; index < chunks.length; index += 1) {
          job.assertCurrent();
          job.emit({ type: 'ai', status: 'progress', progress: index / (chunks.length + 1), message: `Processing complete context batch ${index + 1}/${chunks.length}…` });
          const batchContext: ResearchContext = { ...prepared.context, segment: { ...prepared.context.segment, transcriptSnapshot: `Context batch ${index + 1}/${chunks.length}. Every character in this batch is canonical project context.\n\n${chunks[index]}` } };
          const ledger = await provider.sendMessage({ config, apiKey, context: batchContext, history: [], message: 'Create an exhaustive attributed evidence ledger for this context batch. Preserve stable IDs, quotations, timestamps, uncertainty, contradictions, source labels, and all material details. Do not add conclusions or treat this intermediate ledger as original evidence.', reconstruction: reconstructConversation(batchContext, []), projectPath: input.projectPath, jobId: `${job.id}-batch-${index + 1}`, signal: job.controller.signal, sink: () => undefined });
          ledgers.push(`## Intermediate coverage ledger ${index + 1}/${chunks.length}\nThis is an AI-produced navigation aid, not original evidence.\n${ledger.content}`);
        }
        providerContext = { ...prepared.context, segment: { ...prepared.context.segment, transcriptSnapshot: `${ledgers.join('\n\n')}\n\nCoverage manifest: ${chunks.length} batch(es), ${completeText.length} source characters processed without omission. Intermediate ledgers are not original evidence; stable references resolve against the project.` } };
      }
      const response = await provider.sendMessage({ config, apiKey, context: providerContext, history: prepared.researchCase.messages.slice(0, -1), message: input.message.trim(), reconstruction: reconstructConversation(providerContext, prepared.researchCase.messages.slice(0, -1)), projectPath: input.projectPath, jobId: job.id, signal: job.controller.signal, sink: (event) => job.emit(event) });
      const result = await job.commit(async () => {
        const latest = await this.caseContext(input.projectPath, input.caseId);
        const assistant: ResearchChatMessage = { id: randomUUID(), role: 'assistant', content: response.content, createdAt: new Date().toISOString(), provider: input.provider, model: response.model ?? input.model, providerMessageId: response.providerMessageId, status: 'complete' };
        const updatedCase = { ...latest.researchCase, messages: [...latest.researchCase.messages, assistant], updatedAt: new Date().toISOString() };
        return this.storage.saveResearchWorkspace(input.projectPath, { ...latest.workspace, cases: latest.workspace.cases.map((item) => item.id === input.caseId ? updatedCase : item) });
      });
      job.emit({ type: 'ai', status: 'complete', message: 'Research Case response complete' });
      return result;
    } catch (error) {
      const latest = await this.caseContext(input.projectPath, input.caseId).catch(() => undefined);
      if (latest) {
        const failed = latest.researchCase.messages.map((item) => item.id === userMessage.id ? { ...item, status: (job.controller.signal.aborted ? 'cancelled' : 'failed') as 'cancelled' | 'failed' } : item);
        await this.storage.saveResearchWorkspace(input.projectPath, { ...latest.workspace, cases: latest.workspace.cases.map((item) => item.id === input.caseId ? { ...item, messages: failed, updatedAt: new Date().toISOString() } : item) }).catch(() => undefined);
      }
      job.emit({ type: 'ai', status: job.controller.signal.aborted ? 'cancelled' : 'failed', message: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally { this.active.delete(key); job.finish(); }
  }

  cancelCase(projectPath: string, caseId: string): boolean {
    const controller = this.active.get(this.caseKey(projectPath, caseId)); if (!controller) return false; controller.abort(); return true;
  }

  cancel(projectPath: string, segmentId: string): boolean {
    const controller = this.active.get(this.key(projectPath, segmentId)); if (!controller) return false; controller.abort(); return true;
  }

  async detectAll(preferences: Preferences): Promise<ProviderDetectionResult[]> {
    const results: ProviderDetectionResult[] = [{ id: 'none', displayName: 'None', available: true, configured: true, detail: 'AI disabled' }];
    for (const [id, provider] of this.providers) {
      const config = this.config(id, preferences);
      const detected = await provider.detect(config);
      const secretConfigured = ['openai-api', 'anthropic-api', 'gemini-api'].includes(id) ? await this.credentials.has(id) : id === 'openai-compatible' ? Boolean(config.baseUrl) : detected.configured;
      results.push({ ...detected, configured: secretConfigured });
    }
    return results;
  }

  async test(providerId: ConfigurableAIProviderId, config: ProviderSafeConfig, apiKey?: string): Promise<ConnectionResult> {
    const provider = this.providers.get(providerId); if (!provider) throw new Error('Unsupported provider.');
    validateProviderConfig(config);
    const preferences = await this.storage.getPreferences();
    const configured = this.config(providerId, preferences);
    if (!apiKey && providerEndpoint(providerId, config) !== providerEndpoint(providerId, configured)) throw new Error('Endpoint is not authorized for saved credentials.');
    if (config.executable && config.executable !== configured.executable) throw new Error('CLI executable is not approved.');
    const key = apiKey?.trim() || await this.credentials.get(providerId, providerEndpoint(providerId, config));
    return provider.testConnection(config, key);
  }

  async models(providerId: ConfigurableAIProviderId, config: ProviderSafeConfig, apiKey?: string): Promise<ModelInfo[]> {
    const provider = this.providers.get(providerId); if (!provider) throw new Error('Unsupported provider.');
    validateProviderConfig(config);
    const preferences = await this.storage.getPreferences();
    const configured = this.config(providerId, preferences);
    if (!apiKey && providerEndpoint(providerId, config) !== providerEndpoint(providerId, configured)) throw new Error('Endpoint is not authorized for saved credentials.');
    if (config.executable && config.executable !== configured.executable) throw new Error('CLI executable is not approved.');
    const key = apiKey?.trim() || await this.credentials.get(providerId, providerEndpoint(providerId, config));
    return provider.listModels(this.config(providerId, preferences, config), key);
  }
}
