import { useEffect, useState } from 'react';
import { CheckCircle2, CircleX, Cpu, FolderOpen, KeyRound, Link2, Plus, RefreshCw, Settings, Tag, Terminal, Trash2, Video } from 'lucide-react';
import type { AIProviderId, CacheReport, ConfigurableAIProviderId, Diagnostics, ModelInfo, Preferences, ProjectAISettings, ProjectRecord, ProjectTaxonomy, ProviderSafeConfig, RelationDefinition, Segment, SegmentLink, SourceRecord, StatusDefinition } from '../shared/types';
import { message } from '../App';
import { normaliseProjectTaxonomy } from '../lib/taxonomy';
import { EmojiPicker } from './EmojiPicker';
import { LocalAIManager } from './LocalAIManager';

const PROVIDERS: Array<{ id: AIProviderId; label: string }> = [
  { id: 'none', label: 'None — AI disabled' }, { id: 'local-ai', label: 'Local AI' }, { id: 'codex-cli', label: 'Codex CLI' }, { id: 'claude-code-cli', label: 'Claude Code CLI' },
  { id: 'openai-api', label: 'OpenAI API' }, { id: 'anthropic-api', label: 'Anthropic API' }, { id: 'gemini-api', label: 'Gemini API' }, { id: 'openai-compatible', label: 'OpenAI-compatible API' }
];
const CONFIGURABLE_PROVIDERS: Array<{ id: ConfigurableAIProviderId; label: string; kind: string; cli?: boolean; defaultUrl?: string }> = [
  { id: 'codex-cli', label: 'Codex CLI', kind: 'Local authenticated command-line tool', cli: true },
  { id: 'claude-code-cli', label: 'Claude Code CLI', kind: 'Local authenticated command-line tool', cli: true },
  { id: 'openai-api', label: 'OpenAI API', kind: 'Cloud API', defaultUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic-api', label: 'Anthropic API', kind: 'Cloud API', defaultUrl: 'https://api.anthropic.com/v1' },
  { id: 'gemini-api', label: 'Gemini API', kind: 'Cloud API', defaultUrl: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'openai-compatible', label: 'OpenAI-compatible API', kind: 'Local or remote compatible server', defaultUrl: 'http://127.0.0.1:11434/v1' }
];

export function SettingsPanel({ preferences, project, source, segments = [], links = [], onChange, onProjectChange, onSourceChange, onClose }: { preferences: Preferences; project?: ProjectRecord; source?: SourceRecord | null; segments?: Segment[]; links?: SegmentLink[]; onChange: (preferences: Preferences) => void; onProjectChange?: (project: ProjectRecord) => void; onSourceChange?: (source: SourceRecord) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(preferences);
  const [projectAI, setProjectAI] = useState<ProjectAISettings>(project?.ai ?? { provider: 'none' });
  const [credentialDrafts, setCredentialDrafts] = useState<Partial<Record<ConfigurableAIProviderId, string>>>({});
  const [credentialStatus, setCredentialStatus] = useState<{ available: boolean; backend: string; reason?: string; configured: Record<ConfigurableAIProviderId, boolean> } | null>(null);
  const [providerStatus, setProviderStatus] = useState<Partial<Record<ConfigurableAIProviderId, string>>>({});
  const [providerModels, setProviderModels] = useState<Partial<Record<ConfigurableAIProviderId, ModelInfo[]>>>({});
  const [taxonomyDraft, setTaxonomyDraft] = useState<ProjectTaxonomy>(() => normaliseProjectTaxonomy(preferences.taxonomy));
  const [taxonomyNotice, setTaxonomyNotice] = useState('');
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [cache, setCache] = useState<CacheReport | null>(null);

  async function refresh(workspacePath = draft.workspacePath) { setBusy(true); try { const [nextDiagnostics, nextCredentials] = await Promise.all([window.claimspanApi.diagnostics(workspacePath, draft.codexPath), window.claimspanApi.credentialStatus()]); setDiagnostics(nextDiagnostics); setCredentialStatus(nextCredentials); } catch (reason) { setStatus(message(reason)); } finally { setBusy(false); } }
  useEffect(() => { void refresh(); void loadModels('codex-cli'); if (project) void window.claimspanApi.getCacheReport(project.path).then(setCache).catch(() => undefined); }, []);

  async function save() {
    if (taxonomyError) {
      setTaxonomyNotice(taxonomyError);
      return;
    }
    try {
      for (const [provider, value] of Object.entries(credentialDrafts) as Array<[ConfigurableAIProviderId, string]>) if (value.trim()) await window.claimspanApi.setCredential(provider, value.trim());
      const taxonomy = normaliseProjectTaxonomy(taxonomyDraft);
      const saved = await window.claimspanApi.savePreferences({
        theme: draft.theme,
        transcriptionModel: draft.transcriptionModel,
        transcriptionDevice: draft.transcriptionDevice,
        voiceRecordingRetention: draft.voiceRecordingRetention,
        autoCreateCodex: draft.autoCreateCodex,
        autoCreateResearchChat: draft.autoCreateResearchChat,
        contextLensDefaultEnabled: draft.contextLensDefaultEnabled,
        contextLensDefaultBeforeSeconds: draft.contextLensDefaultBeforeSeconds,
        contextLensDefaultAfterSeconds: draft.contextLensDefaultAfterSeconds,
        codexPath: draft.codexPath,
        claudePath: draft.claudePath,
        aiProviders: draft.aiProviders,
        clipQuality: draft.clipQuality,
        taxonomy
      });
      onChange(saved);
      setTaxonomyDraft(taxonomy);
      if (project && onProjectChange) {
        const savedProject = await window.claimspanApi.saveProject({ ...project, ai: projectAI });
        onProjectChange(savedProject);
      }
      setStatus('Settings saved');
    } catch (reason) { setStatus(message(reason)); }
  }
  async function changeTheme(theme: Preferences['theme']) {
    const previous = draft.theme;
    setDraft(value => ({ ...value, theme }));
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    try {
      const saved = await window.claimspanApi.savePreferences({ theme });
      onChange(saved);
      setStatus('Theme saved');
    } catch (reason) {
      setDraft(value => ({ ...value, theme: previous }));
      document.documentElement.dataset.theme = previous;
      document.documentElement.style.colorScheme = previous;
      setStatus(message(reason));
    }
  }
  async function changeWorkspace() {
    if (project) { setStatus('Close all project windows before changing the research workspace.'); return; }
    try {
      const workspacePath = await window.claimspanApi.chooseWorkspace();
      if (!workspacePath) return;
      setDraft(value => ({ ...value, workspacePath }));
      onChange(await window.claimspanApi.getPreferences());
      void refresh(workspacePath);
    } catch (reason) { setStatus(message(reason)); }
  }
  async function setupRuntime() { if (!draft.workspacePath) return; setBusy(true); setStatus('Installing the local transcription runtime…'); try { await window.claimspanApi.setupTranscription(draft.workspacePath); setStatus('Local transcription is ready.'); setDiagnostics(await window.claimspanApi.diagnostics(draft.workspacePath, draft.codexPath)); } catch (reason) { setStatus(message(reason)); } finally { setBusy(false); } }
  async function setupCudaRuntime() { if (!draft.workspacePath) return; setBusy(true); setStatus('Checking NVIDIA hardware and installing optional runtime-local CUDA components…'); try { await window.claimspanApi.setupCudaTranscription(draft.workspacePath); setStatus('CUDA acceleration passed real inference health.'); setDiagnostics(await window.claimspanApi.diagnostics(draft.workspacePath, draft.codexPath)); } catch (reason) { setStatus(message(reason)); } finally { setBusy(false); } }
  function updateStatus(index: number, patch: Partial<StatusDefinition>) { setTaxonomyNotice(''); setTaxonomyDraft((value) => ({ ...value, statuses: value.statuses.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item) })); }
  function updateRelation(index: number, patch: Partial<RelationDefinition>) { setTaxonomyNotice(''); setTaxonomyDraft((value) => ({ ...value, relations: value.relations.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item) })); }
  const statusUsage = segments.reduce<Record<string, number>>((counts, segment) => { counts[segment.status] = (counts[segment.status] ?? 0) + 1; return counts; }, {});
  const relationUsage = links.reduce<Record<string, number>>((counts, link) => { counts[link.type] = (counts[link.type] ?? 0) + 1; return counts; }, {});
  const taxonomyError = taxonomyDraft.statuses.some((item) => !item.label.trim() || !item.emoji.trim())
    ? 'Every status needs both a name and an emoji.'
    : taxonomyDraft.relations.some((item) => !item.label.trim()) ? 'Every connection type needs a name.' : '';
  function addStatus() { setTaxonomyNotice(''); setTaxonomyDraft((value) => value.statuses.length >= 200 ? value : ({ ...value, statuses: [...value.statuses, { id: `status-${globalThis.crypto.randomUUID()}`, label: 'New status', emoji: '🏷️', color: '#94602f' }] })); }
  function addRelation() { setTaxonomyNotice(''); setTaxonomyDraft((value) => value.relations.length >= 200 ? value : ({ ...value, relations: [...value.relations, { id: `relation-${globalThis.crypto.randomUUID()}`, label: 'New relation', color: '#94602f' }] })); }
  function removeStatus(index: number) { const item = taxonomyDraft.statuses[index]; const used = statusUsage[item.id] ?? 0; if (!confirm(`Remove “${item.label}” from the global status list?${used ? ` It is used by ${used} segment${used === 1 ? '' : 's'} in this project.` : ''} Existing segments keep the stored value until reassigned.`)) return; setTaxonomyNotice(''); setTaxonomyDraft((value) => ({ ...value, statuses: value.statuses.filter((_, itemIndex) => itemIndex !== index), retiredStatuses: [...(value.retiredStatuses ?? []).filter((entry) => entry.id !== item.id), item] })); }
  function removeRelation(index: number) { const item = taxonomyDraft.relations[index]; const used = relationUsage[item.id] ?? 0; if (!confirm(`Remove “${item.label}” from the global connection list?${used ? ` It is used by ${used} connection${used === 1 ? '' : 's'} in this project.` : ''} Existing connections keep the stored value until reassigned.`)) return; setTaxonomyNotice(''); setTaxonomyDraft((value) => ({ ...value, relations: value.relations.filter((_, itemIndex) => itemIndex !== index), retiredRelations: [...(value.retiredRelations ?? []).filter((entry) => entry.id !== item.id), item] })); }
  function providerConfig(provider: ConfigurableAIProviderId): ProviderSafeConfig { return draft.aiProviders[provider] ?? {}; }
  function clearProviderFeedback(provider: ConfigurableAIProviderId) { setProviderStatus((value) => ({ ...value, [provider]: undefined })); setStatus(''); }
  function updateProvider(provider: ConfigurableAIProviderId, patch: Partial<ProviderSafeConfig>) { clearProviderFeedback(provider); setDraft((value) => ({ ...value, aiProviders: { ...value.aiProviders, [provider]: { ...value.aiProviders[provider], ...patch } } })); }
  async function testProvider(provider: ConfigurableAIProviderId) { setProviderStatus((value) => ({ ...value, [provider]: 'Testing…' })); try { const result = await window.claimspanApi.testAIProvider(provider, providerConfig(provider), credentialDrafts[provider]); setProviderStatus((value) => ({ ...value, [provider]: result.message })); } catch (reason) { setProviderStatus((value) => ({ ...value, [provider]: message(reason) })); } }
  async function loadModels(provider: ConfigurableAIProviderId) { setProviderStatus((value) => ({ ...value, [provider]: 'Loading models…' })); try { const models = await window.claimspanApi.listAIModels(provider, providerConfig(provider), credentialDrafts[provider]); setProviderModels((value) => ({ ...value, [provider]: models })); setProviderStatus((value) => ({ ...value, [provider]: `${models.length} model(s) available.` })); } catch (reason) { setProviderStatus((value) => ({ ...value, [provider]: message(reason) })); } }
  async function removeCredential(provider: ConfigurableAIProviderId) { clearProviderFeedback(provider); await window.claimspanApi.deleteCredential(provider); setCredentialDrafts((value) => ({ ...value, [provider]: '' })); setCredentialStatus(await window.claimspanApi.credentialStatus()); }

  return <div className="modal-backdrop"><section className="modal settings-modal">
    <div className="modal-title"><div><div className="eyebrow"><Settings size={13} /> {project ? 'Application + project' : 'Application'}</div><h2>Settings & Diagnostics</h2></div><button className="icon-button" onClick={onClose}>×</button></div>
    <div className="settings-grid">
      <div className="settings-fields">
        <label>Workspace folder<div className="input-action"><input value={draft.workspacePath ?? ''} readOnly /><button className="button secondary" disabled={Boolean(project)} title={project ? 'Close all project windows before changing workspace' : 'Change workspace'} onClick={() => void changeWorkspace()}><FolderOpen size={15} /> Change</button></div>{project && <small>Close all project windows before changing the workspace.</small>}</label>
        <label>Theme<select value={draft.theme} onChange={(event) => void changeTheme(event.target.value as Preferences['theme'])}><option value="dark">Dark</option><option value="light">Light</option></select><small>Applied and saved immediately across every open window.</small></label>
        <label>Transcription model<select value={draft.transcriptionModel} onChange={(event) => setDraft({ ...draft, transcriptionModel: event.target.value })}><option>tiny.en</option><option>small.en</option><option>medium.en</option><option>large-v3</option><option>tiny</option><option>small</option><option>medium</option></select></label>
        <label>Transcription device<select value={draft.transcriptionDevice} onChange={(event) => setDraft({ ...draft, transcriptionDevice: event.target.value as Preferences['transcriptionDevice'] })}><option value="auto">Auto</option><option value="cuda">CUDA</option><option value="cpu">CPU</option></select></label>
        <label>Voice recording retention<select value={draft.voiceRecordingRetention} onChange={(event) => setDraft({ ...draft, voiceRecordingRetention: event.target.value as Preferences['voiceRecordingRetention'] })}><option value="never">Never retain audio</option><option value="ask">Ask after each recording</option><option value="always">Always retain in segment notes/audio</option></select><small>Voice-to-text always runs locally through the same transcription service.</small></label>
        <label className="switch-row"><span><strong>Open Research Chat for new segments</strong><small>AI remains disabled when the selected provider is None.</small></span><input type="checkbox" checked={draft.autoCreateResearchChat} onChange={(event) => setDraft({ ...draft, autoCreateResearchChat: event.target.checked })} /></label>
        <label className="switch-row"><span><strong>Enable Context Lens for new segments</strong><small>Existing segments keep their individual setting.</small></span><input type="checkbox" checked={draft.contextLensDefaultEnabled} onChange={(event) => setDraft({ ...draft, contextLensDefaultEnabled: event.target.checked })} /></label>
        <div className="context-lens-grid"><label>Default context before (seconds)<input type="number" min="0" max="86400" step="1" value={draft.contextLensDefaultBeforeSeconds} onChange={(event) => setDraft({ ...draft, contextLensDefaultBeforeSeconds: Math.max(0, Number(event.target.value) || 0) })}/></label><label>Default context after (seconds)<input type="number" min="0" max="86400" step="1" value={draft.contextLensDefaultAfterSeconds} onChange={(event) => setDraft({ ...draft, contextLensDefaultAfterSeconds: Math.max(0, Number(event.target.value) || 0) })}/></label></div>
        <label>Default clip quality<select value={draft.clipQuality} onChange={(event) => setDraft({ ...draft, clipQuality: event.target.value as Preferences['clipQuality'] })}><option value="high">High (MPEG-4 qscale 2)</option><option value="balanced">Balanced (MPEG-4 qscale 4)</option><option value="compact">Compact (MPEG-4 qscale 8)</option></select></label>
      </div>
      <div className="diagnostics">
        <div className="diagnostics-title"><h3>Dependency diagnostics</h3><button className="icon-button" onClick={() => void refresh()} title="Refresh"><RefreshCw size={16} className={busy ? 'spin' : ''} /></button></div>
        {diagnostics ? <>{diag('FFmpeg', diagnostics.ffmpeg.ok, diagnostics.ffmpeg.version, <Video size={16} />)}{diag('ffprobe', diagnostics.ffprobe.ok, diagnostics.ffprobe.version, <Video size={16} />)}{diag('Python', diagnostics.python.ok, diagnostics.python.version, <Cpu size={16} />)}{diag('Transcription runtime', diagnostics.python.runtimeReady, diagnostics.python.runtimeReady ? 'Ready — Auto selects the best local backend' : 'Managed runtime setup required', <Cpu size={16} />)}{diag('CUDA', diagnostics.cuda.ok, diagnostics.cuda.version ?? 'Unavailable — CPU fallback will be used', <Cpu size={16} />)}{diag('Codex CLI', diagnostics.codex.ok, diagnostics.codex.version, <Terminal size={16} />)}{diag('Claude Code CLI', diagnostics.claude?.ok ?? false, diagnostics.claude?.version, <Terminal size={16} />)}{diag('Workspace', diagnostics.workspace.ok, diagnostics.workspace.error ?? diagnostics.workspace.path, <FolderOpen size={16} />)}{!diagnostics.python.runtimeReady && <button className="button secondary full" disabled={busy} onClick={() => void setupRuntime()}>Setup / update local transcription</button>}{['win32', 'linux'].includes(window.claimspanApi.platform) && diagnostics.python.runtimeReady && !diagnostics.cuda.ok && <button className="button secondary full" disabled={busy} onClick={() => void setupCudaRuntime()}>Setup optional NVIDIA acceleration</button>}</> : <div className="diagnostics-loading">Checking local tools…</div>}
      </div>
    </div>
    {project && source && <section className="source-media-settings"><div className="taxonomy-heading"><div><h3>Source Media & cache</h3><p>The original remains the master for timestamps, transcription and export. Proxy files are rebuildable playback cache only.</p></div><span className={`proxy-state ${source.proxy?.status ?? 'missing'}`}>{source.proxy?.status ?? 'missing'}</span></div><div className="source-media-settings-grid"><label>Interactive playback<select value={source.playbackMode ?? 'auto'} onChange={async (event) => { const next = await window.claimspanApi.setPlaybackMode(project.path, event.target.value as 'auto' | 'original' | 'proxy'); onSourceChange?.(next); }}><option value="auto">Auto (recommended)</option><option value="original">Original</option><option value="proxy">Proxy</option></select></label><div className="cache-summary"><strong>{cache ? formatCacheBytes(cache.totalBytes) : 'Calculating…'}</strong><span>proxy {formatCacheBytes(cache?.proxyBytes ?? 0)} · waveform {formatCacheBytes(cache?.waveformBytes ?? 0)} · thumbnails {formatCacheBytes(cache?.thumbnailBytes ?? 0)}</span></div></div><div className="button-row"><button className="button secondary compact" onClick={() => void window.claimspanApi.rebuildProxy(project.path)}>Rebuild proxy</button><button className="button secondary compact" onClick={async () => { await window.claimspanApi.rebuildCache(project.path); setStatus('Cache rebuild started'); }}>Rebuild cache</button><button className="button ghost compact" onClick={() => void window.claimspanApi.openCache(project.path)}>Open cache folder</button><button className="button ghost compact danger-text" onClick={async () => { if (!confirm('Clear all rebuildable cache for this project? Original media and research data are not affected.')) return; setCache(await window.claimspanApi.clearCache(project.path)); setStatus('Cache cleared'); }}>Clear cache</button></div></section>}
    <section className="project-taxonomy-settings">
      <div className="taxonomy-heading"><div><h3><Tag size={14}/> Global segment statuses</h3><p>Names, emoji and colors are shared by every project on this computer.</p></div><button className="button secondary compact" disabled={taxonomyDraft.statuses.length >= 200} onClick={addStatus}><Plus size={14}/> Add status</button></div>
      <div className="taxonomy-column-labels status-labels"><span>Emoji</span><span>Status name</span><span>Color</span><span/></div>
      <div className="taxonomy-list status-taxonomy-list">{taxonomyDraft.statuses.map((item, index) => <div className="taxonomy-row status-taxonomy-row" key={item.id}><EmojiPicker value={item.emoji} label={`Choose emoji for ${item.label}`} onChange={(emoji) => updateStatus(index, { emoji })}/><div className="taxonomy-name-field"><input value={item.label} aria-label="Status name" onChange={(event) => updateStatus(index, { label: event.target.value })}/><small>{statusUsage[item.id] ?? 0} segment{(statusUsage[item.id] ?? 0) === 1 ? '' : 's'}</small></div><input className="taxonomy-color-input" type="color" value={item.color} aria-label={`Color for ${item.label}`} onChange={(event) => updateStatus(index, { color: event.target.value })}/><button className="icon-button danger" disabled={taxonomyDraft.statuses.length === 1} title="Remove from the global list; existing segments keep the stored value" onClick={() => removeStatus(index)}><Trash2 size={14}/></button></div>)}</div>
      <div className="taxonomy-heading relation-heading"><div><h3><Link2 size={14}/> Global connection types</h3><p>Link names and arrow colors are shared by every project on this computer.</p></div><button className="button secondary compact" disabled={taxonomyDraft.relations.length >= 200} onClick={addRelation}><Plus size={14}/> Add type</button></div>
      <div className="taxonomy-column-labels relation-labels"><span>Preview</span><span>Connection type</span><span>Color</span><span/></div>
      <div className="taxonomy-list relation-taxonomy-list">{taxonomyDraft.relations.map((item, index) => <div className="taxonomy-row relation-taxonomy-row" key={item.id}><span className="relation-preview" style={{ color: item.color }}>⟶</span><div className="taxonomy-name-field"><input value={item.label} aria-label="Connection type name" onChange={(event) => updateRelation(index, { label: event.target.value })}/><small>{relationUsage[item.id] ?? 0} connection{(relationUsage[item.id] ?? 0) === 1 ? '' : 's'}</small></div><input className="taxonomy-color-input" type="color" value={item.color} aria-label={`Color for ${item.label}`} onChange={(event) => updateRelation(index, { color: event.target.value })}/><button className="icon-button danger" disabled={taxonomyDraft.relations.length === 1} title="Remove from the global list; existing connections keep the stored value" onClick={() => removeRelation(index)}><Trash2 size={14}/></button></div>)}</div>
      {(taxonomyNotice || taxonomyError) && <div className="taxonomy-notice" role="alert">{taxonomyNotice || taxonomyError}</div>}
    </section>
    <section className="ai-provider-settings">
      <div className="taxonomy-heading"><div><h3><KeyRound size={14}/> Research Chat providers</h3><p>AI is optional. API keys are encrypted in the operating-system credential backend and never saved in projects or archives.</p></div></div>
      {project && <label className="project-provider-default">Research Chat provider for <strong>{project.name}</strong><select value={projectAI.provider} onChange={(event) => { setStatus(''); setProviderStatus({}); setProjectAI({ ...projectAI, provider: event.target.value as AIProviderId }); }}>{PROVIDERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select><small>This choice applies to every segment in the project. Existing chat history is preserved when switching.</small></label>}
      <LocalAIManager defaultModel={providerConfig('local-ai').model ?? ''} onDefaultModelChange={(model) => updateProvider('local-ai', { model: model || undefined })}/>
      {credentialStatus && !credentialStatus.available && <div className="warning-box"><strong>Secure credential storage unavailable.</strong><span>{credentialStatus.reason ?? 'API keys cannot be saved until an OS keyring is available.'}</span></div>}
      <div className="provider-cards">{CONFIGURABLE_PROVIDERS.map((definition) => { const config = providerConfig(definition.id); const models = providerModels[definition.id] ?? []; const configured = credentialStatus?.configured[definition.id]; return <article className="provider-card" key={definition.id}><div className="provider-card-head"><div><strong>{definition.label}</strong><small>{definition.kind}</small></div><span className={configured || definition.cli ? 'provider-ready' : 'provider-muted'}>{definition.cli ? 'local CLI' : configured ? 'key saved' : 'not configured'}</span></div>
        {definition.id === 'codex-cli' && <label>Executable<input value={draft.codexPath} onChange={(event) => setDraft({ ...draft, codexPath: event.target.value })}/></label>}
        {definition.id === 'claude-code-cli' && <label>Executable<input value={draft.claudePath} onChange={(event) => setDraft({ ...draft, claudePath: event.target.value })}/></label>}
        {definition.id === 'openai-compatible' && <label>Preset<select value={config.preset ?? 'custom'} onChange={(event) => { const preset = event.target.value as ProviderSafeConfig['preset']; updateProvider(definition.id, { preset, baseUrl: preset === 'ollama' ? 'http://127.0.0.1:11434/v1' : preset === 'lm-studio' ? 'http://127.0.0.1:1234/v1' : config.baseUrl }); }}><option value="ollama">Ollama</option><option value="lm-studio">LM Studio</option><option value="custom">Custom</option></select></label>}
        {!definition.cli && <label>Base URL<input value={config.baseUrl ?? definition.defaultUrl ?? ''} onChange={(event) => updateProvider(definition.id, { baseUrl: event.target.value })}/></label>}
        {definition.id === 'codex-cli' ? <label>Model<select value={models.some((item) => item.id === config.model) ? config.model : ''} onChange={(event) => updateProvider(definition.id, { model: event.target.value || undefined })}><option value="">Provider default{models.find((item) => item.isDefault) ? ` — ${models.find((item) => item.isDefault)?.displayName ?? models.find((item) => item.isDefault)?.id}` : ''}</option>{models.map((item) => <option key={item.id} value={item.id}>{item.displayName ?? item.id}</option>)}</select><small>The catalog comes from the installed Codex CLI. Final access is confirmed when a request succeeds.</small></label> : <label>Model<input list={`models-${definition.id}`} value={config.model ?? ''} onChange={(event) => updateProvider(definition.id, { model: event.target.value })} placeholder="Choose or type a model"/><datalist id={`models-${definition.id}`}>{models.map((item) => <option key={item.id} value={item.id}>{item.displayName}</option>)}</datalist></label>}
        {!definition.cli && <label>API key <small>{configured ? 'saved securely · leave blank to keep' : 'not saved'}</small><input type="password" autoComplete="new-password" value={credentialDrafts[definition.id] ?? ''} disabled={!credentialStatus?.available} onChange={(event) => { clearProviderFeedback(definition.id); setCredentialDrafts((value) => ({ ...value, [definition.id]: event.target.value })); }} placeholder={configured ? '••••••••••••' : 'Enter key'}/></label>}
        <div className="provider-card-actions"><button className="button secondary compact" onClick={() => void testProvider(definition.id)}>Test connection</button><button className="button ghost compact" onClick={() => void loadModels(definition.id)}>Load models</button>{configured && !definition.cli && <button className="button ghost compact danger-text" onClick={() => void removeCredential(definition.id)}>Remove key</button>}</div>{providerStatus[definition.id] && <small className="provider-result">{providerStatus[definition.id]}</small>}
      </article>; })}</div>
    </section>
    {status && <div className="status-line">{status}</div>}
    <div className="modal-actions"><button className="button ghost" onClick={onClose}>Close</button><button className="button primary" disabled={Boolean(taxonomyError)} onClick={() => void save()}>Save settings</button></div>
  </section></div>;
}

function diag(label: string, ok: boolean, detail: string | undefined, icon: React.ReactNode) { return <div className="diagnostic-row"><span className="diagnostic-icon">{icon}</span><span><strong>{label}</strong><small title={detail}>{detail || (ok ? 'Detected' : 'Missing')}</small></span>{ok ? <CheckCircle2 className="ok" size={16} /> : <CircleX className="bad" size={16} />}</div>; }
function formatCacheBytes(bytes: number): string { if (bytes < 1024) return `${bytes} B`; if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`; if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`; return `${(bytes / 1024 ** 3).toFixed(2)} GB`; }
