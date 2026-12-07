import { useEffect, useState } from 'react';
import { Cpu, Download, HardDrive, Play, RefreshCw, Square, Trash2 } from 'lucide-react';
import type { JobEvent, LocalAIModelInfo, LocalAIStatus } from '../shared/types';
import { message } from '../App';

interface Props {
  defaultModel: string;
  onDefaultModelChange: (modelId: string) => void;
}

export function LocalAIManager({ defaultModel, onDefaultModelChange }: Props) {
  const [status, setStatus] = useState<LocalAIStatus>();
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState('');
  const [error, setError] = useState('');
  const [job, setJob] = useState<JobEvent>();

  async function refresh(clearError = true) {
    setLoading(true); if (clearError) setError('');
    try {
      const next = await window.claimspanApi.getLocalAIStatus();
      setStatus(next);
      if (defaultModel && !next.models.some((item) => item.installed && item.id === defaultModel)) onDefaultModelChange('');
    } catch (reason) { setError(message(reason)); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    void refresh();
    return window.claimspanApi.onJob((event) => {
      const data = event.data as { kind?: string; modelId?: string } | undefined;
      if (event.type !== 'runtime' || data?.kind !== 'local-ai-model') return;
      setJob(event);
      if (event.status === 'complete') {
        if (!defaultModel && data.modelId) onDefaultModelChange(data.modelId);
        void refresh();
      } else if (event.status === 'failed' || event.status === 'cancelled') {
        if (event.status === 'failed') setError(event.message ?? 'Local model installation failed.');
        void refresh(false);
      }
    });
  }, [defaultModel]);

  async function startRuntime() {
    setAction('starting'); setError('');
    try { setStatus(await window.claimspanApi.startLocalAIRuntime()); }
    catch (reason) { setError(message(reason)); }
    finally { setAction(''); }
  }

  async function install(model: LocalAIModelInfo) {
    setError('');
    try {
      const jobId = await window.claimspanApi.installLocalAIModel(model.id);
      if (jobId) setJob({ id: jobId, type: 'runtime', status: 'started', progress: 0, message: `Downloading ${model.displayName ?? model.id}…`, data: { kind: 'local-ai-model', modelId: model.id } });
    } catch (reason) { setError(message(reason)); }
  }

  async function remove(model: LocalAIModelInfo) {
    setAction(`delete:${model.id}`); setError('');
    try {
      const next = await window.claimspanApi.deleteLocalAIModel(model.id); setStatus(next);
      if (defaultModel === model.id && !next.models.some((item) => item.installed && item.id === model.id)) onDefaultModelChange('');
    } catch (reason) { setError(message(reason)); }
    finally { setAction(''); }
  }

  const active = job?.status === 'started' || job?.status === 'progress';
  const activeModelId = (job?.data as { modelId?: string } | undefined)?.modelId;
  const installed = status?.models.filter((item) => item.installed) ?? [];
  return <article className="local-ai-manager">
    <div className="local-ai-head">
      <div><strong><Cpu size={15}/> Local AI</strong><small>Private models through the Ollama runtime. Prompts and project context stay on this computer.</small></div>
      <button className="icon-button" disabled={loading} title="Refresh Local AI status" onClick={() => void refresh()}><RefreshCw size={15} className={loading ? 'spin' : ''}/></button>
    </div>

    {status && <>
      <div className="local-ai-runtime">
        <span className={`local-ai-state ${status.runtimeRunning ? 'ready' : status.runtimeInstalled ? 'stopped' : 'missing'}`}>{status.runtimeRunning ? 'Ollama running' : status.runtimeInstalled ? 'Ollama stopped' : 'Ollama not installed'}</span>
        {status.runtimeVersion && <small>{status.runtimeVersion}</small>}
        {!status.runtimeInstalled && <button className="button secondary compact" onClick={() => void window.claimspanApi.openLocalAIRuntimePage()}><Download size={13}/> Get Ollama</button>}
        {status.runtimeInstalled && !status.runtimeRunning && <button className="button secondary compact" disabled={action === 'starting'} onClick={() => void startRuntime()}><Play size={13}/> {action === 'starting' ? 'Starting…' : 'Start runtime'}</button>}
      </div>
      <div className="local-ai-hardware">
        <span><Cpu size={13}/><strong>{status.hardware.logicalCpuCount}</strong> logical CPU · {status.hardware.arch}</span>
        <span><HardDrive size={13}/><strong>{formatBytes(status.hardware.totalMemoryBytes)}</strong> RAM</span>
        <span><HardDrive size={13}/><strong>{status.hardware.freeDiskBytes === undefined ? 'unknown' : formatBytes(status.hardware.freeDiskBytes)}</strong> free</span>
        {status.hardware.gpus.length ? status.hardware.gpus.map((gpu, index) => <span key={`${gpu.vendor}-${gpu.name}-${index}`} title={`${gpu.name}${gpu.driver ? ` · driver ${gpu.driver}` : ''}`}><Cpu size={13}/><strong>{gpu.name}</strong>{gpu.vramBytes ? ` · ${formatBytes(gpu.vramBytes)} VRAM` : ''}</span>) : <span><Cpu size={13}/><strong>CPU only</strong></span>}
      </div>
      {status.hardware.notices.length > 0 && <small className="local-ai-notice">{status.hardware.notices.join(' ')}</small>}

      <label className="local-ai-default">Default local model<select value={installed.some((item) => item.id === defaultModel) ? defaultModel : ''} disabled={!installed.length} onChange={(event) => onDefaultModelChange(event.target.value)}><option value="">{installed.length ? 'Choose an installed model' : 'Install a model below'}</option>{installed.map((model) => <option key={model.id} value={model.id}>{model.displayName ?? model.id}{model.parameterSize ? ` · ${model.parameterSize}` : ''}</option>)}</select></label>

      <div className="local-ai-models">{status.models.map((model) => {
        const modelActive = active && activeModelId === model.id;
        return <div className={`local-ai-model ${model.compatibility}`} key={model.id}>
          <div className="local-ai-model-copy"><div><strong>{model.displayName ?? model.id}</strong><span className={`local-ai-compat ${model.compatibility}`}>{compatibilityLabel(model)}</span></div><small>{model.description}</small><small>{model.installed ? `${formatBytes(model.installedSizeBytes ?? model.estimatedDownloadBytes)} installed${model.quantization ? ` · ${model.quantization}` : ''}` : `≈ ${formatBytes(model.estimatedDownloadBytes)} download · ${formatBytes(model.recommendedMemoryBytes)} RAM recommended`} · {model.licenseLabel}</small><small>{model.compatibilityReason}</small></div>
          <div className="local-ai-model-actions">
            <button className="button ghost compact" onClick={() => void window.claimspanApi.open(model.sourceUrl)}>Details</button>
            {model.installed ? <button className="icon-button danger" title="Delete local model" disabled={Boolean(action) || active} onClick={() => void remove(model)}><Trash2 size={14}/></button> : <button className="button secondary compact" disabled={!status.runtimeRunning || active || model.compatibility === 'insufficient-disk'} onClick={() => void install(model)}><Download size={13}/> Install</button>}
          </div>
          {modelActive && <div className="local-ai-progress"><span style={{ width: `${Math.round((job?.progress ?? 0) * 100)}%` }}/><small>{job?.message ?? 'Downloading…'} · {Math.round((job?.progress ?? 0) * 100)}%</small><button className="icon-button" title="Cancel download" onClick={() => void window.claimspanApi.cancelLocalAIModelInstall(job!.id)}><Square size={11}/></button></div>}
        </div>;
      })}</div>
    </>}
    {loading && !status && <div className="diagnostics-loading">Inspecting local hardware and runtime…</div>}
    {error && <div className="error-box small">{error}</div>}
  </article>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(bytes >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
}

function compatibilityLabel(model: LocalAIModelInfo): string {
  if (model.installed) return 'installed';
  return model.compatibility === 'recommended' ? 'recommended' : model.compatibility === 'supported' ? 'supported' : model.compatibility === 'limited' ? 'may be slow' : 'disk full';
}
