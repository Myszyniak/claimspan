import { useEffect, useRef, useState } from 'react';
import { MessageSquareText, PanelRightClose, Send, Settings, Square } from 'lucide-react';
import type { AIProviderId, ConfigurableAIProviderId, JobEvent, ModelInfo, Preferences, ProviderSafeConfig, ResearchChatBundle, Segment } from '../shared/types';
import { message } from '../App';
import { FormattedMessage } from './FormattedMessage';

import { flushPendingEdits } from '../lib/drafts';
import { segmentDisplayLabel } from '../lib/research';

const PROVIDERS: Array<{ id: AIProviderId; label: string }> = [
  { id: 'none', label: 'None — AI disabled' },
  { id: 'local-ai', label: 'Local AI' },
  { id: 'codex-cli', label: 'Codex CLI' },
  { id: 'claude-code-cli', label: 'Claude Code CLI' },
  { id: 'openai-api', label: 'OpenAI API' },
  { id: 'anthropic-api', label: 'Anthropic API' },
  { id: 'gemini-api', label: 'Gemini API' },
  { id: 'openai-compatible', label: 'OpenAI-compatible API' }
];

interface Props {
  segment: Segment;
  projectPath: string;
  preferences: Preferences;
  projectProvider?: AIProviderId;
  job?: JobEvent;
  onClose: () => void;
  onConfigure: () => void;
  onProviderChange: (provider:AIProviderId) => void;
  onAddMatrix: (value: { messageId: string; text: string; provider: AIProviderId; model?: string }) => void;
}

export function CodexPanel({ segment, projectPath, preferences, projectProvider, job, onClose, onConfigure, onProviderChange, onAddMatrix }: Props) {
  const [question, setQuestion] = useState('');
  const [chat, setChat] = useState<ResearchChatBundle | null>(null);
  const [provider, setProvider] = useState<AIProviderId>(projectProvider ?? segment.aiProvider ?? 'none');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelNotice, setModelNotice] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [matrixContext, setMatrixContext] = useState<{ x: number; y: number; messageId: string; text: string; provider: AIProviderId; model?: string }>();
  const mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[projectPath,segment.id]);
  const requestActive=useRef(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    setError(''); setHistoryLoading(true); setChat(null);
    void window.claimspanApi.getResearchChat(projectPath, segment.id)
      .then((bundle) => {
        if (!active) return;
        setChat(bundle);
        const nextProvider = projectProvider ?? bundle.conversation.provider ?? segment.aiProvider ?? 'none';
        setProvider(nextProvider);
        setModel(bundle.conversation.provider === nextProvider ? bundle.conversation.model ?? configuredModel(nextProvider, preferences) : configuredModel(nextProvider, preferences));
      })
      .catch((reason) => { if (active) setError(message(reason)); })
      .finally(() => { if (active) setHistoryLoading(false); });
    return () => { active = false; };
  }, [projectPath, segment.id]);

  const jobRunning = job?.status === 'started' || job?.status === 'progress';
  const running = asking || jobRunning;

  useEffect(() => {
    if (!projectProvider || running || projectProvider === provider) return;
    setError(''); setProvider(projectProvider); setModel(configuredModel(projectProvider, preferences));
  }, [projectProvider, preferences, provider, running]);

  useEffect(() => {
    let active = true;
    setModels([]); setModelNotice('');
    if (provider !== 'codex-cli' && provider !== 'local-ai') { setModelsLoading(false); return () => { active = false; }; }
    setModelsLoading(true);
    void window.claimspanApi.listAIModels(provider, providerConfig(provider, preferences))
      .then(async (catalog) => {
        if (!active) return;
        setModels(catalog);
        setModel((current) => catalog.some((item) => item.id === current) ? current : '');
      })
      .catch((reason) => { if (active) setModelNotice(`Model catalog unavailable: ${message(reason)}${provider === 'codex-cli' ? ' Provider default remains usable.' : ''}`); })
      .finally(() => { if (active) setModelsLoading(false); });
    return () => { active = false; };
  }, [provider, preferences.codexPath, preferences.aiProviders['local-ai']?.baseUrl, projectPath, segment.id]);

  useEffect(() => {
    const catalogProvider = provider === 'codex-cli' || provider === 'local-ai';
    const stored = chat?.conversation.provider === provider ? chat.conversation.model : undefined;
    if (!catalogProvider || !stored || !models.length || models.some((item) => item.id === stored) || running || requestActive.current) return;
    requestActive.current = true; setModel('');
    void window.claimspanApi.setResearchProvider(projectPath, segment.id, provider)
      .then((response) => { if (mounted.current) setChat(response); })
      .catch((reason) => { if (mounted.current) setError(message(reason)); })
      .finally(() => { requestActive.current = false; });
  }, [chat?.conversation.model, chat?.conversation.provider, models, provider, projectPath, running, segment.id]);

  useEffect(() => {
    if (!job || job.segmentId !== segment.id) return;
    if (jobRunning) { setAsking(true); return; }
    setAsking(false);
    if (job.status === 'failed' || job.status === 'cancelled') setError(job.message || (job.status === 'cancelled' ? 'Research request cancelled.' : 'Research request failed.'));
    if (job.status === 'complete') setError('');
    if (['complete', 'failed', 'cancelled'].includes(job.status)) void window.claimspanApi.getResearchChat(projectPath, segment.id).then((bundle) => { if (mounted.current) setChat(bundle); }).catch((reason) => { if (mounted.current) setError(message(reason)); });
  }, [job?.id, job?.status, job?.message, jobRunning, projectPath, segment.id]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [chat?.messages.length, asking]);

  async function changeProvider(next:AIProviderId) {
    if(requestActive.current || running)return;requestActive.current=true;setHistoryLoading(true);setError('');
    const nextModel=configuredModel(next,preferences);
    try {
      await flushPendingEdits();
      const response=await window.claimspanApi.setResearchProvider(projectPath,segment.id,next,nextModel||undefined);
      if(mounted.current){setChat(response);setProvider(next);setModel(nextModel);onProviderChange(next);}
    }catch(reason){if(mounted.current)setError(message(reason));}
    finally{requestActive.current=false;if(mounted.current)setHistoryLoading(false);}
  }

  async function changeModel(next: string) {
    if (requestActive.current || running || provider === 'none') return;
    requestActive.current = true; setConfiguring(true); setModel(next); setError('');
    try {
      await flushPendingEdits();
      const response = await window.claimspanApi.setResearchProvider(projectPath, segment.id, provider, next || undefined);
      if (mounted.current) setChat(response);
    } catch (reason) { if (mounted.current) setError(message(reason)); }
    finally { requestActive.current = false; if (mounted.current) setConfiguring(false); }
  }

  async function ask() {
    const prompt = question.trim();
    if (!prompt || provider === 'none' || requestActive.current || running || configuring || historyLoading) return;
    requestActive.current=true;
    setQuestion(''); setAsking(true); setError('');
    const optimistic = { id: `pending-${Date.now()}`, role: 'user' as const, content: prompt, createdAt: new Date().toISOString(), provider, model: model || undefined, status: 'complete' as const };
    setChat((current) => current ? { ...current, messages: [...current.messages, optimistic] } : current);
    try { await flushPendingEdits(); const response=await window.claimspanApi.sendResearchMessage({ projectPath, segmentId: segment.id, provider, model: model.trim() || undefined, message: prompt });if(mounted.current)setChat(response); }
    catch (reason) {
      if(!mounted.current)return;setError(message(reason));
      setChat(await window.claimspanApi.getResearchChat(projectPath, segment.id).catch(() => chat));
    } finally { requestActive.current=false;if(mounted.current)setAsking(false); }
  }

  async function cancel() {
    await window.claimspanApi.cancelResearchMessage(projectPath, segment.id);
  }

  const nativeSession = chat?.conversation.nativeSessions[provider];
  const providerLabel = PROVIDERS.find((item) => item.id === provider)?.label ?? provider;
  const defaultModel = models.find((item) => item.isDefault);
  const selectedModel = models.find((item) => item.id === model);
  return <aside className="codex-panel research-chat-panel">
    <div className="codex-panel-head"><div><MessageSquareText size={16}/><span><strong>Research Chat</strong><small title={`Permanent internal ID: ${segment.id}`}>{segmentDisplayLabel(segment)}</small></span></div><div className="codex-panel-head-actions"><span className={`codex-state ${running ? 'creating' : provider === 'none' ? 'disabled' : 'ready'}`}>{running ? 'running' : provider === 'none' ? 'off' : 'ready'}</span><button className="icon-button" title="Close Research Chat" onClick={onClose}><PanelRightClose size={17}/></button></div></div>
    <div className="codex-panel-body">
      <div className="research-provider-controls">
        <label>Provider<select value={provider} disabled={running || historyLoading || configuring} onChange={(event) => void changeProvider(event.target.value as AIProviderId)}>{PROVIDERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        {(provider === 'codex-cli' || provider === 'local-ai') && <label>{provider === 'local-ai' ? 'Local model' : 'Codex model'}<select value={models.some((item) => item.id === model) ? model : ''} disabled={running || modelsLoading || historyLoading || configuring} onChange={(event) => void changeModel(event.target.value)}><option value="">{modelsLoading ? `Loading ${provider === 'local-ai' ? 'local models' : 'Codex catalog'}…` : provider === 'local-ai' ? models.length ? 'Choose an installed model' : 'No local model installed' : `Provider default${defaultModel ? ` — ${defaultModel.displayName ?? defaultModel.id}` : ''}`}</option>{models.map((item) => <option key={item.id} value={item.id}>{item.displayName ?? item.id}</option>)}</select><small>{provider === 'local-ai' ? selectedModel?.description ?? 'Install and manage private models in Configure providers.' : selectedModel?.description ?? (defaultModel ? `Default: ${defaultModel.description ?? defaultModel.displayName ?? defaultModel.id}` : 'Uses the model configured by the installed Codex CLI.')}</small></label>}
        {provider !== 'none' && provider !== 'codex-cli' && provider !== 'local-ai' && <label>Model<input value={model} disabled={running} onChange={(event) => { setError(''); setModel(event.target.value); }} placeholder="Provider default"/></label>}
        <button className="button ghost compact" onClick={onConfigure}><Settings size={14}/> Configure providers</button>
      </div>
      {modelNotice && <div className="warning-box compact"><span>{modelNotice}</span></div>}
      {provider === 'none' ? <div className="codex-panel-empty"><MessageSquareText size={28}/><h3>AI assistance is optional</h3><p>Your segments, notes, transcript, links, search, clips, and archives work without an AI provider. Choose one above when you want help.</p><button className="button secondary" onClick={onConfigure}><Settings size={15}/> Open provider settings</button></div> : <>
        <div className="codex-panel-meta"><div className="thread-id"><span>{providerLabel}{nativeSession ? ` · native session ${nativeSession.nativeSessionId.slice(0, 12)}…` : ' · claimspan-owned history'}</span></div></div>
        {historyLoading ? <p className="section-empty codex-loading">Loading saved conversation…</p> : <div className="codex-messages">{chat?.messages.length ? chat.messages.map((item) => <div key={item.id} className={`${item.role} ${item.status}`} onContextMenu={(event) => { if (item.role !== 'assistant') return; const selection = window.getSelection(); const text = selection?.toString() ?? ''; if (!text.trim() || !event.currentTarget.contains(selection?.anchorNode ?? null) || !event.currentTarget.contains(selection?.focusNode ?? null)) return; event.preventDefault(); setMatrixContext({ x: event.clientX, y: event.clientY, messageId: item.id, text, provider: item.provider, model: item.model }); }}><small>{item.role === 'user' ? 'You' : item.role === 'system' ? 'claimspan' : PROVIDERS.find((value) => value.id === item.provider)?.label ?? item.provider} · {new Date(item.createdAt).toLocaleString()}{item.model ? ` · ${item.model}` : ''}{item.status && item.status !== 'complete' ? ` · ${item.status}` : ''}</small><FormattedMessage content={item.content}/></div>) : <p className="section-empty">No messages yet. claimspan saves every question and answer in this segment folder.</p>}<div ref={endRef}/></div>}
        {jobRunning && <div className="research-chat-progress"><span className="spinner"/><span>{job?.message || `${providerLabel} is researching…`}</span></div>}
        <div className="codex-composer"><textarea value={question} disabled={running} onChange={(event) => { setError(''); setQuestion(event.target.value); }} placeholder={running ? 'This segment request is still running…' : 'Ask about this segment…'} onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void ask(); }}/><div><small>Ctrl+Enter to send</small>{running ? <button className="button secondary compact" onClick={() => void cancel()}><Square size={12}/> Cancel</button> : <button className="button primary compact" disabled={!question.trim() || configuring || historyLoading} onClick={() => void ask()}><Send size={14}/> Send</button>}</div></div>
      </>}
      {error && <div className="error-box small">{error}</div>}
    </div>
    {matrixContext && <div className="context-menu" style={{ left: matrixContext.x, top: matrixContext.y }}><button onClick={() => { onAddMatrix(matrixContext); setMatrixContext(undefined); window.getSelection()?.removeAllRanges(); }}>Add to Evidence Matrix</button><button onClick={() => setMatrixContext(undefined)}>Cancel</button></div>}
  </aside>;
}

function configuredModel(provider: AIProviderId, preferences: Preferences): string {
  return provider === 'none' ? '' : preferences.aiProviders[provider]?.model ?? '';
}

function providerConfig(provider: ConfigurableAIProviderId, preferences: Preferences): ProviderSafeConfig {
  const configured = preferences.aiProviders[provider] ?? {};
  return provider === 'codex-cli' ? { ...configured, executable: preferences.codexPath }
    : provider === 'claude-code-cli' ? { ...configured, executable: preferences.claudePath } : configured;
}
