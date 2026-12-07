import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveExecutable, runProcess } from './process';
import type { JobEvent, LocalAIGpuInfo, LocalAIHardware, LocalAIModelCompatibility, LocalAIModelInfo, LocalAIStatus } from '../src/shared/types';

const GIB = 1024 ** 3;
const OLLAMA_ORIGIN = 'http://127.0.0.1:11434';

interface CatalogEntry {
  id: string;
  displayName: string;
  description: string;
  estimatedDownloadBytes: number;
  minMemoryBytes: number;
  recommendedMemoryBytes: number;
  minVramBytes?: number;
  sourceUrl: string;
  licenseLabel: string;
}

export const LOCAL_AI_MODEL_CATALOG: readonly CatalogEntry[] = [
  {
    id: 'qwen3:4b', displayName: 'Qwen 3 4B', description: 'Compact multilingual model suitable for notes, classification, and short research questions.',
    estimatedDownloadBytes: 2.6 * GIB, minMemoryBytes: 8 * GIB, recommendedMemoryBytes: 12 * GIB, minVramBytes: 4 * GIB,
    sourceUrl: 'https://ollama.com/library/qwen3:4b', licenseLabel: 'Apache 2.0'
  },
  {
    id: 'gemma3:4b', displayName: 'Gemma 3 4B', description: 'Compact general-purpose model with strong summarisation and multilingual support.',
    estimatedDownloadBytes: 3.3 * GIB, minMemoryBytes: 8 * GIB, recommendedMemoryBytes: 12 * GIB, minVramBytes: 4 * GIB,
    sourceUrl: 'https://ollama.com/library/gemma3:4b', licenseLabel: 'Gemma Terms'
  },
  {
    id: 'qwen3:8b', displayName: 'Qwen 3 8B', description: 'Balanced local research model for longer analysis and more demanding reasoning.',
    estimatedDownloadBytes: 5.2 * GIB, minMemoryBytes: 12 * GIB, recommendedMemoryBytes: 16 * GIB, minVramBytes: 6 * GIB,
    sourceUrl: 'https://ollama.com/library/qwen3:8b', licenseLabel: 'Apache 2.0'
  },
  {
    id: 'gpt-oss:20b', displayName: 'gpt-oss 20B', description: 'Large reasoning model for capable hardware; considerably slower on CPU-only systems.',
    estimatedDownloadBytes: 14 * GIB, minMemoryBytes: 24 * GIB, recommendedMemoryBytes: 32 * GIB, minVramBytes: 12 * GIB,
    sourceUrl: 'https://ollama.com/library/gpt-oss:20b', licenseLabel: 'Apache 2.0'
  }
] as const;

interface OllamaModelRecord {
  name: string;
  size: number;
  parameterSize?: string;
  quantization?: string;
}

function safeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function parseOllamaModelList(value: unknown): OllamaModelRecord[] {
  const input = value as { models?: Array<{ name?: unknown; model?: unknown; size?: unknown; details?: { parameter_size?: unknown; quantization_level?: unknown } }> };
  if (!Array.isArray(input?.models)) throw new Error('Ollama returned an invalid model list.');
  const seen = new Set<string>();
  return input.models.flatMap((item) => {
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : typeof item.model === 'string' ? item.model.trim() : '';
    const size = safeNumber(item.size);
    if (!name || name.length > 200 || size === undefined || seen.has(name)) return [];
    seen.add(name);
    return [{
      name, size,
      parameterSize: typeof item.details?.parameter_size === 'string' ? item.details.parameter_size : undefined,
      quantization: typeof item.details?.quantization_level === 'string' ? item.details.quantization_level : undefined
    }];
  });
}

export function localAICompatibility(hardware: LocalAIHardware, entry: Pick<CatalogEntry, 'estimatedDownloadBytes' | 'minMemoryBytes' | 'recommendedMemoryBytes' | 'minVramBytes'>, installed = false): { compatibility: LocalAIModelCompatibility; reason: string } {
  if (!installed && hardware.freeDiskBytes !== undefined && hardware.freeDiskBytes < entry.estimatedDownloadBytes * 1.15) {
    return { compatibility: 'insufficient-disk', reason: 'Not enough free disk space for the download and installation overhead.' };
  }
  if (hardware.totalMemoryBytes < entry.minMemoryBytes) {
    return { compatibility: 'limited', reason: `Likely too large for ${formatBytes(hardware.totalMemoryBytes)} system memory; a smaller model is recommended.` };
  }
  const accelerated = Boolean(hardware.gpu?.vramBytes && entry.minVramBytes && hardware.gpu.vramBytes >= entry.minVramBytes);
  if (hardware.totalMemoryBytes >= entry.recommendedMemoryBytes) {
    return { compatibility: 'recommended', reason: accelerated ? 'Recommended; compatible GPU memory was detected.' : 'Recommended for available system memory; CPU fallback remains available.' };
  }
  return { compatibility: 'supported', reason: accelerated ? 'Supported with compatible GPU acceleration.' : 'Supported, but long contexts or CPU-only inference may be slow.' };
}

function formatBytes(bytes: number): string {
  return bytes >= GIB ? `${(bytes / GIB).toFixed(bytes >= 10 * GIB ? 0 : 1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

async function withLocalResponse<T>(url: string, init: RequestInit, timeoutMs: number, consume: (response: Response, signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Local AI service timed out.')), timeoutMs);
  const abort = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) abort(); else init.signal?.addEventListener('abort', abort, { once: true });
  let response: Response | undefined;
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal: controller.signal });
    controller.signal.throwIfAborted();
    const result = await consume(response, controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer); init.signal?.removeEventListener('abort', abort);
    // Includes malformed/oversized streams and consumers that fail before reading.
    controller.abort();
    if (response?.body) void response.body.cancel().catch(() => undefined);
  }
}

async function responseText(response: Response, limit = 1024 * 1024): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength; if (size > limit) throw new Error('Local AI response exceeded its size limit.');
      chunks.push(next.value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { void reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

async function jsonResponse(response: Response): Promise<unknown> {
  const text = await responseText(response);
  if (!response.ok) {
    let detail = text.slice(0, 500);
    try { const parsed = JSON.parse(text) as { error?: string }; detail = parsed.error ?? detail; } catch { /* use bounded raw response */ }
    throw new Error(`Ollama request failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
  }
  try { return JSON.parse(text); } catch { throw new Error('Ollama returned invalid JSON.'); }
}

async function findOllamaExecutable(): Promise<string | undefined> {
  const candidates = process.platform === 'win32'
    ? ['ollama', ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe')] : [])]
    : ['ollama', '/usr/local/bin/ollama', '/usr/bin/ollama'];
  for (const candidate of candidates) {
    try { return await resolveExecutable(candidate); } catch { /* continue */ }
  }
  return undefined;
}

async function nvidiaGpus(): Promise<LocalAIGpuInfo[]> {
  try {
    const result = await runProcess('nvidia-smi', ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'], { timeoutMs: 4_000, maxOutputBytes: 16_384 });
    return result.stdout.trim().split(/\r?\n/).flatMap((line) => {
      const [name, memory, driver] = line.split(',').map((item) => item.trim());
      const mib = Number(memory);
      return name ? [{ vendor: 'nvidia' as const, name, vramBytes: Number.isFinite(mib) ? Math.round(mib * 1024 ** 2) : undefined, driver }] : [];
    });
  } catch { return []; }
}

async function linuxGpus(): Promise<LocalAIGpuInfo[]> {
  const result: LocalAIGpuInfo[] = [];
  try {
    const entries = await fs.readdir('/sys/class/drm', { withFileTypes: true });
    for (const entry of entries.filter((item) => /^card\d+$/.test(item.name))) {
      const root = path.join('/sys/class/drm', entry.name, 'device');
      const vendorCode = (await fs.readFile(path.join(root, 'vendor'), 'utf8').catch(() => '')).trim().toLowerCase();
      const vendor = vendorCode === '0x10de' ? 'nvidia' : vendorCode === '0x1002' ? 'amd' : vendorCode === '0x8086' ? 'intel' : 'other';
      if (vendor === 'other') continue;
      const deviceCode = (await fs.readFile(path.join(root, 'device'), 'utf8').catch(() => '')).trim();
      const rawVram = Number((await fs.readFile(path.join(root, 'mem_info_vram_total'), 'utf8').catch(() => '')).trim());
      const label = vendor === 'nvidia' ? 'NVIDIA' : vendor === 'amd' ? 'AMD' : 'Intel';
      result.push({ vendor, name: `${label} GPU${deviceCode ? ` (${deviceCode})` : ''}`, vramBytes: Number.isFinite(rawVram) && rawVram > 0 ? rawVram : undefined });
    }
  } catch { /* no DRM hardware inventory */ }
  return result;
}

async function windowsGpus(): Promise<LocalAIGpuInfo[]> {
  try {
    const script = "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion | ConvertTo-Json -Compress";
    const result = await runProcess('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 6_000, maxOutputBytes: 65_536 });
    const parsed = JSON.parse(result.stdout) as { Name?: unknown; AdapterRAM?: unknown; DriverVersion?: unknown } | Array<{ Name?: unknown; AdapterRAM?: unknown; DriverVersion?: unknown }>;
    return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((value) => {
      const name = typeof value.Name === 'string' ? value.Name : '';
      if (!name) return [];
      const lower = name.toLowerCase();
      const vendor: LocalAIGpuInfo['vendor'] = lower.includes('nvidia') ? 'nvidia' : lower.includes('amd') || lower.includes('radeon') ? 'amd' : lower.includes('intel') ? 'intel' : 'other';
      return [{ vendor, name, vramBytes: safeNumber(value.AdapterRAM), driver: typeof value.DriverVersion === 'string' ? value.DriverVersion : undefined }];
    });
  } catch { return []; }
}

export function mergeGpuInventories(nvidia: LocalAIGpuInfo[], platformGpus: LocalAIGpuInfo[]): LocalAIGpuInfo[] {
  return [...nvidia, ...platformGpus.filter((item) => item.vendor !== 'nvidia' || nvidia.length === 0)]
    .filter((item, index, values) => values.findIndex((other) => other.vendor === item.vendor && other.name.toLocaleLowerCase() === item.name.toLocaleLowerCase()) === index)
    .sort((left, right) => (right.vramBytes ?? 0) - (left.vramBytes ?? 0));
}

export async function inspectLocalAIHardware(): Promise<LocalAIHardware> {
  const cpus = os.cpus();
  const notices: string[] = [];
  let freeDiskBytes: number | undefined;
  try { const stat = await fs.statfs(os.homedir()); freeDiskBytes = stat.bavail * stat.bsize; } catch { notices.push('Free disk space could not be measured.'); }
  const [nvidia, platformGpus] = await Promise.all([nvidiaGpus(), process.platform === 'linux' ? linuxGpus() : windowsGpus()]);
  const gpus = mergeGpuInventories(nvidia, platformGpus);
  const gpu = gpus[0];
  if (!gpus.length) notices.push('No supported GPU inventory was detected; local models can still use the CPU.');
  else if (gpus.every((item) => !item.vramBytes)) notices.push('GPU detected, but dedicated memory could not be measured; compatibility uses system memory.');
  return {
    platform: process.platform === 'win32' ? 'win32' : 'linux', arch: os.arch(), cpu: cpus[0]?.model?.trim() || 'Unknown CPU', logicalCpuCount: cpus.length,
    totalMemoryBytes: os.totalmem(), freeMemoryBytes: os.freemem(), freeDiskBytes, gpus, gpu, notices
  };
}

function buildCatalog(hardware: LocalAIHardware, installed: OllamaModelRecord[]): LocalAIModelInfo[] {
  const installedByName = new Map(installed.map((item) => [item.name, item]));
  const known = LOCAL_AI_MODEL_CATALOG.map((entry) => {
    const local = installedByName.get(entry.id);
    const assessment = localAICompatibility(hardware, entry, Boolean(local));
    return { ...entry, installed: Boolean(local), installedSizeBytes: local?.size, parameterSize: local?.parameterSize, quantization: local?.quantization, compatibility: assessment.compatibility, compatibilityReason: assessment.reason } satisfies LocalAIModelInfo;
  });
  const knownNames = new Set(known.map((item) => item.id));
  const other: LocalAIModelInfo[] = installed.filter((item) => !knownNames.has(item.name)).map((item) => ({
    id: item.name, displayName: item.name, description: 'Model already installed in the local Ollama library.', estimatedDownloadBytes: item.size,
    minMemoryBytes: item.size, recommendedMemoryBytes: Math.ceil(item.size * 1.5), installed: true, installedSizeBytes: item.size,
    parameterSize: item.parameterSize, quantization: item.quantization, compatibility: 'supported', compatibilityReason: 'Already installed locally.',
    sourceUrl: `https://ollama.com/library/${encodeURIComponent(item.name)}`, licenseLabel: 'Review model source'
  }));
  return [...known, ...other];
}

export class LocalAIService {
  private readonly active = new Map<string, { controller: AbortController; modelId: string }>();
  constructor(private readonly sink: (event: JobEvent) => void) {}

  private emit(jobId: string, modelId: string, status: JobEvent['status'], message: string, progress?: number, data?: Record<string, unknown>): void {
    this.sink({ id: jobId, type: 'runtime', status, message, progress, data: { kind: 'local-ai-model', modelId, ...data } });
  }

  private async apiState(signal?: AbortSignal): Promise<{ running: boolean; version?: string; installed: OllamaModelRecord[] }> {
    try {
      const [versionValue, modelValue] = await Promise.all([
        withLocalResponse(`${OLLAMA_ORIGIN}/api/version`, { signal }, 3_000, jsonResponse),
        withLocalResponse(`${OLLAMA_ORIGIN}/api/tags`, { signal }, 3_000, jsonResponse)
      ]);
      const version = typeof (versionValue as { version?: unknown }).version === 'string' ? (versionValue as { version: string }).version : undefined;
      return { running: true, version, installed: parseOllamaModelList(modelValue) };
    } catch { signal?.throwIfAborted(); return { running: false, installed: [] }; }
  }

  async status(): Promise<LocalAIStatus> {
    const [hardware, executable, api] = await Promise.all([inspectLocalAIHardware(), findOllamaExecutable(), this.apiState()]);
    let version = api.version;
    if (!version && executable) {
      try { version = (await runProcess(executable, ['--version'], { timeoutMs: 5_000, maxOutputBytes: 16_384 })).stdout.trim().split(/\r?\n/)[0]; } catch { /* installed state remains useful */ }
    }
    return {
      runtime: 'ollama', endpoint: `${OLLAMA_ORIGIN}/v1`, runtimeInstalled: Boolean(executable || api.running), runtimeRunning: api.running,
      runtimeVersion: version, hardware, models: buildCatalog(hardware, api.installed)
    };
  }

  async startRuntime(): Promise<LocalAIStatus> {
    const before = await this.status();
    if (before.runtimeRunning) return before;
    const executable = await findOllamaExecutable();
    if (!executable) throw new Error('Ollama is not installed. Use “Get Ollama”, complete its official installer, then refresh.');
    const child = spawn(executable, ['serve'], { detached: true, windowsHide: true, shell: false, stdio: 'ignore' });
    // Discovery and process creation are separate OS operations: the binary
    // can disappear or become inaccessible between them. Own that error before
    // unref so it rejects the UI request instead of becoming an uncaught event.
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', resolve);
    });
    child.unref();
    for (let attempt = 0; attempt < 24; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const state = await this.apiState();
      if (state.running) return this.status();
    }
    throw new Error('Ollama was started but its local API did not become ready. Check the Ollama logs and GPU driver.');
  }

  async model(modelId: string): Promise<LocalAIModelInfo> {
    const value = (await this.status()).models.find((item) => item.id === modelId);
    if (!value) throw new Error('This model is not present in the claimspan catalog or local Ollama library.');
    return value;
  }

  startInstall(modelId: string): string {
    const entry = LOCAL_AI_MODEL_CATALOG.find((item) => item.id === modelId);
    if (!entry) throw new Error('Only models from the reviewed claimspan catalog can be downloaded.');
    if ([...this.active.values()].some((item) => item.modelId === modelId)) throw new Error('This model download is already running.');
    const jobId = `local-ai-${randomUUID()}`;
    const controller = new AbortController();
    this.active.set(jobId, { controller, modelId });
    this.emit(jobId, modelId, 'started', `Downloading ${entry.displayName}…`, 0);
    void this.pull(jobId, entry, controller.signal).then(() => {
      this.active.delete(jobId);
      this.emit(jobId, modelId, 'complete', `${entry.displayName} is installed and ready.`, 1);
    }, (error) => {
      this.active.delete(jobId);
      const cancelled = controller.signal.aborted;
      this.emit(jobId, modelId, cancelled ? 'cancelled' : 'failed', cancelled ? 'Model download cancelled.' : error instanceof Error ? error.message : String(error));
    });
    return jobId;
  }

  private async pull(jobId: string, entry: CatalogEntry, signal: AbortSignal): Promise<void> {
    const runtime = await this.apiState(signal);
    if (!runtime.running) throw new Error('Start the Ollama runtime before downloading a model.');
    await withLocalResponse(`${OLLAMA_ORIGIN}/api/pull`, {
      method: 'POST', signal, headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({ model: entry.id, stream: true })
    }, 0x7fffffff, async (response, operationSignal) => {
    if (!response.ok) throw new Error(`Ollama rejected the model download (HTTP ${response.status}): ${(await responseText(response, 16_384)).slice(0, 500)}`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Ollama returned no download stream.');
    let buffered = ''; let complete = false; let lastProgress = 0;
    const decoder = new TextDecoder();
    const consume = (line: string) => {
      if (!line.trim()) return;
      let value: { status?: unknown; total?: unknown; completed?: unknown; error?: unknown };
      try { value = JSON.parse(line) as typeof value; } catch { throw new Error('Ollama returned an invalid download progress event.'); }
      if (typeof value.error === 'string' && value.error) throw new Error(value.error);
      const total = safeNumber(value.total); const completed = safeNumber(value.completed);
      const progress = total && completed !== undefined ? Math.max(0, Math.min(1, completed / total)) : lastProgress;
      lastProgress = progress;
      const status = typeof value.status === 'string' ? value.status : 'Downloading model';
      this.emit(jobId, entry.id, 'progress', status, progress, { total, completed });
      if (status === 'success') complete = true;
    };
    try {
      while (true) {
        operationSignal.throwIfAborted();
        const next = await reader.read(); if (next.done) break;
        operationSignal.throwIfAborted();
        buffered += decoder.decode(next.value, { stream: true });
        if (Buffer.byteLength(buffered) > 1024 * 1024) throw new Error('Ollama progress output exceeded its size limit.');
        const lines = buffered.split(/\r?\n/); buffered = lines.pop() ?? '';
        lines.forEach(consume);
      }
      buffered += decoder.decode();
      if (buffered.trim()) consume(buffered);
    } finally { void reader.cancel().catch(() => undefined); reader.releaseLock(); }
    operationSignal.throwIfAborted();
    if (!complete) throw new Error('Ollama closed the download stream before confirming installation.');
    });
  }

  cancel(jobId: string): boolean {
    const job = this.active.get(jobId); if (!job) return false; job.controller.abort(); return true;
  }

  async deleteModel(modelId: string): Promise<LocalAIStatus> {
    if ([...this.active.values()].some((item) => item.modelId === modelId)) throw new Error('Cancel the active model download before deleting it.');
    await withLocalResponse(`${OLLAMA_ORIGIN}/api/delete`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: modelId }) }, 30_000, async response => {
      const text = await responseText(response, 16_384);
      if (!response.ok) throw new Error(`Ollama could not delete the model (HTTP ${response.status}): ${text.slice(0, 500)}`);
    });
    return this.status();
  }
}
