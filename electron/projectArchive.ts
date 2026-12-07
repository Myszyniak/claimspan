import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ZipArchive } from 'archiver';
import yauzl from 'yauzl';
import type {
  ClaimspanManifest, ProjectExportEstimate, ProjectExportOptions, ProjectImportPreview, ProjectImportResult,
  ProjectRecord, ProjectTaxonomy, ResearchWorkspace, Segment, SourceRecord
} from '../src/shared/types';
import { normaliseProjectTaxonomy } from '../src/lib/taxonomy';
import type { EventSink } from './media';
import { ensureDir, exists, readJson, writeJson, StorageService } from './storage';
import { projectQueue, serial, activateProject } from './ownership';
import { safePath, portableName, portableComponent, archiveRelative, validateProject, validateResearchWorkspace, validateSegment, validateSource, validateLinks, validateTranscript, record, PROVIDERS, enumeration, text, identifier } from './validation';
import { parseMessages } from './conversation';
import { checkedZipStream } from './zipIntegrity';

type ArchiveEntry = { name: string; source?: string; data?: Buffer; identity?: { size: number; mtimeMs: number; ino: number } };
type ExportPlan = { entries: ArchiveEntry[]; estimate: ProjectExportEstimate; manifest: ClaimspanManifest };
const researchBudget=new WeakMap<ArchiveEntry[],number>();
function reserveResearch(entries:ArchiveEntry[],bytes:number):void {const total=(researchBudget.get(entries)??0)+bytes;if(bytes>128*1024*1024 || total>512*1024*1024)throw new Error('Research documents exceed safe in-memory snapshot limits (128 MiB per file, 512 MiB total).');researchBudget.set(entries,total);}
const activeExports = new Map<string, { cancel: () => void }>();
const SECRET_KEY = /(api.?key|password|secret|authorization|access.?token|refresh.?token|cookie)/i;

function safeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeJson);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key]) => !SECRET_KEY.test(key)).map(([key, item]) => [key, safeJson(item)]));
}

function jsonEntry(name: string, value: unknown): ArchiveEntry {
  return { name, data: Buffer.from(`${JSON.stringify(safeJson(value), null, 2)}\n`) };
}

function normalizedArchiveName(value: string): string {
  const clean = value.split(path.sep).join('/').replace(/^\/+/, '');
  if (!clean || clean.split('/').some((part) => part === '..')) throw new Error('Unsafe archive path.');
  return clean;
}

async function addFile(entries: ArchiveEntry[], name: string, source: string, required = false): Promise<number> {
  if (!(await exists(source))) { if(required)throw new Error('Required export file disappeared: '+source); return 0; }
  const stat = await fs.lstat(source); if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Export requires a regular file: ' + source);
  const research = /\.(json|jsonl|md|srt)$/i.test(name) && !/\/(sources|clips|audio)\//.test(name);
  if (research && stat.size > 128 * 1024 * 1024) throw new Error('Research document exceeds the 128 MiB export limit.');
  if(research)reserveResearch(entries,stat.size);
  entries.push(research ? { name: normalizedArchiveName(name), data: await fs.readFile(source) } : { name: normalizedArchiveName(name), source, identity: { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino } });
  return stat.size;
}

async function addTextIfPresent(entries: ArchiveEntry[], name: string, source: string): Promise<number> {
  if (!(await exists(source))) return 0;
  reserveResearch(entries,(await fs.stat(source)).size);
  const data = await fs.readFile(source);
  entries.push({ name: normalizedArchiveName(name), data });
  return data.byteLength;
}

async function addDirectory(entries: ArchiveEntry[], archiveRoot: string, sourceRoot: string): Promise<number> {
  let bytes = 0;
  const names = new Set<string>();
  for (const entry of await fs.readdir(sourceRoot, { withFileTypes: true }).catch(error => { if(error.code === 'ENOENT')return [];throw error; })) {
    const source = path.join(sourceRoot, entry.name); const target = `${archiveRoot}/${uniqueName(names, entry.name)}`;
    if (entry.isDirectory()) bytes += await addDirectory(entries, target, source); else if (entry.isFile()) bytes += await addFile(entries, target, source, true);
  }
  return bytes;
}

function uniqueName(used: Set<string>, preferred: string): string {
  preferred = portableName(preferred);
  const extension = path.extname(preferred); const base = path.basename(preferred, extension);
  let result = preferred; let index = 2;
  while (used.has(result.toLowerCase())) result = `${base}-${index++}${extension}`;
  used.add(result.toLowerCase()); return result;
}

async function buildPlan(projectPath: string, options: ProjectExportOptions, applicationVersion: string, taxonomy?: ProjectTaxonomy): Promise<ExportPlan> {
  const project = await readJson<ProjectRecord | null>(path.join(projectPath, 'project.json'), null);
  if (!project) throw new Error('This folder does not contain a claimspan project.');
  validateProject(project);
  await validateProjectTree(projectPath, false);
  const entries: ArchiveEntry[] = [];
  let bytes = 0; let sourceMediaBytes = 0; let voiceNotes = false;
  const projectCopy = { ...project, path: '', version: 3 as const, taxonomy: normaliseProjectTaxonomy(taxonomy ?? project.taxonomy), ai: project.ai ? { provider: project.ai.provider, model: project.ai.model } : undefined };
  entries.push(jsonEntry('project/project.json', projectCopy));
  bytes += entries.at(-1)!.data!.byteLength;
  bytes += await addTextIfPresent(entries, 'project/RESEARCH_CONTEXT.md', path.join(projectPath, 'RESEARCH_CONTEXT.md'));
  bytes += await addFile(entries, 'project/links.json', path.join(projectPath, 'links.json'), true);
  const research = await readJson<ResearchWorkspace | null>(path.join(projectPath, 'research.json'), null);
  if (research) { validateResearchWorkspace(research); bytes += await addFile(entries, 'project/research.json', path.join(projectPath, 'research.json'), true); }
  bytes += await addFile(entries, 'project/transcript/transcript.json', path.join(projectPath, 'transcript', 'transcript.json'));
  bytes += await addFile(entries, 'project/transcript/transcript.srt', path.join(projectPath, 'transcript', 'transcript.srt'));

  const source = await readJson<SourceRecord | null>(path.join(projectPath, 'media', 'source.json'), null);
  if (source) {
    const includeMedia = options.exportType === 'portable';
    if (includeMedia && (!source.path || !(await exists(source.path)))) throw new Error('Portable export needs the original media. Relink it or choose research-only export.');
    const archiveFilename = uniqueName(new Set(['source.json']), source.originalFilename || path.basename(source.path || source.originalPath || 'source-media'));
    const sourceCopy: SourceRecord = {
      ...source, originalPath: source.originalFilename || path.basename(source.originalPath || source.path || archiveFilename),
      originalFilename: source.originalFilename || archiveFilename, path: includeMedia ? `media/${archiveFilename}` : '', url: '', exists: includeMedia,
      thumbnails: [], thumbnailFrames: [], waveformReady: false, playbackActive: 'original', playbackUrl: '', proxy: { path: '', url: '', status: 'missing' }
    };
    entries.push(jsonEntry('project/media/source.json', sourceCopy)); bytes += entries.at(-1)!.data!.byteLength;
    if (includeMedia) { sourceMediaBytes = await addFile(entries, `project/media/${archiveFilename}`, source.path, true); bytes += sourceMediaBytes; }
  }

  const segmentsRoot = path.join(projectPath, 'segments');
  const segmentEntries = await fs.readdir(segmentsRoot, { withFileTypes: true });
  for (const directory of segmentEntries.filter((item) => item.isDirectory() && /^SEG-\d+$/.test(item.name))) {
    const root = path.join(segmentsRoot, directory.name); const prefix = `project/segments/${directory.name}`;
    const segment = await readJson<Segment | null>(path.join(root, 'segment.json'), null); if (!segment) throw new Error('Segment metadata missing during export.');
    validateSegment(segment, directory.name);
    const sourceNames = new Set<string>(); const clipNames = new Set<string>();
    const segmentCopy: Segment = {
      ...segment, codex: { cwd: '', status: 'disabled' },
      sources: await Promise.all(segment.sources.map(async (item) => {
        if (item.kind !== 'file') return item;
        if (!options.includeAttachedSources || !item.value) return { ...item, value: '', linked: true };
        if (!(await exists(item.value))) throw new Error('Attached evidence is unavailable: ' + item.label);
        const filename = uniqueName(sourceNames, path.basename(item.value));
        bytes += await addFile(entries, `${prefix}/sources/${filename}`, item.value, true);
        return { ...item, value: `segments/${directory.name}/sources/${filename}`, linked: false };
      })),
      clips: await Promise.all(segment.clips.map(async (clip) => {
        if (!options.includeClips || !clip.path) return { ...clip, path: '' };
        if (!(await exists(clip.path))) throw new Error('Exported clip is unavailable: ' + clip.filename);
        const filename = uniqueName(clipNames, clip.filename || path.basename(clip.path));
        bytes += await addFile(entries, `${prefix}/clips/${filename}`, clip.path, true);
        return { ...clip, filename, path: `segments/${directory.name}/clips/${filename}` };
      }))
    };
    entries.push(jsonEntry(`${prefix}/segment.json`, segmentCopy)); bytes += entries.at(-1)!.data!.byteLength;
    entries.push(jsonEntry(`${prefix}/sources.json`, segmentCopy.sources)); bytes += entries.at(-1)!.data!.byteLength;
    entries.push(jsonEntry(`${prefix}/clips.json`, segmentCopy.clips)); bytes += entries.at(-1)!.data!.byteLength;
    if (!(await exists(path.join(root,'notes.md')))) throw new Error('Required segment notes are missing.');
    for (const filename of ['notes.md', 'transcript.md', 'links.json', 'README.md']) bytes += await addFile(entries, `${prefix}/${filename}`, path.join(root, filename), filename === 'notes.md');
    for (const filename of ['conversation.json', 'messages.jsonl', 'provider.json', 'conversation.md']) {
      const source = path.join(root, 'conversation', filename);
      if (!(await exists(source))) continue;
      if (filename === 'conversation.json' || filename === 'provider.json') {
        const metadata = await readJson<Record<string, unknown>>(source, {});
        entries.push(jsonEntry(prefix + '/conversation/' + filename, { ...metadata, nativeSessions: {} }));
        bytes += entries.at(-1)!.data!.byteLength;
      } else bytes += await addFile(entries, prefix + '/conversation/' + filename, source, true);
    }
    const voiceBytes = await addDirectory(entries, `${prefix}/notes/audio`, path.join(root, 'notes', 'audio')); bytes += voiceBytes; voiceNotes ||= voiceBytes > 0;
    const legacyCodex = await readJson<unknown | null>(path.join(root, 'codex.json'), null);
    if (legacyCodex) { entries.push(jsonEntry(`${prefix}/legacy-codex.json`, legacyCodex)); bytes += entries.at(-1)!.data!.byteLength; }
  }

  if (options.includeClips) {
    const globalClips = await fs.readdir(path.join(projectPath, 'clips'), { withFileTypes: true });
    for (const file of globalClips.filter((item) => item.isFile())) bytes += await addFile(entries, `project/clips/${portableName(file.name, true)}`, path.join(projectPath, 'clips', file.name), true);
  }
  const manifest: ClaimspanManifest = {
    format: 'claimspan', formatVersion: 1, projectId: project.id, projectName: project.name, createdAt: project.createdAt, exportedAt: new Date().toISOString(),
    createdWith: { application: 'claimspan', version: applicationVersion }, exportType: options.exportType,
    includes: { sourceVideo: options.exportType === 'portable' && sourceMediaBytes > 0 && source?.mediaType !== 'audio', sourceMedia: options.exportType === 'portable' && sourceMediaBytes > 0, clips: options.includeClips, attachedSources: options.includeAttachedSources, voiceNotes },
    estimatedSize: bytes
  };
  if(entries.reduce((sum,x)=>sum+(x.data?.byteLength??0),0)>512*1024*1024)throw new Error('Research snapshot exceeds 512 MiB. Split this research project before export; media remains streamed.');
  entries.unshift(jsonEntry('manifest.json', manifest)); bytes += entries[0].data!.byteLength;
  return { entries, estimate: { bytes, fileCount: entries.length, sourceVideoBytes: sourceMediaBytes, sourceMediaBytes }, manifest };
}

export async function estimateClaimspanExport(projectPath: string, options: ProjectExportOptions, applicationVersion: string, taxonomy?: ProjectTaxonomy): Promise<ProjectExportEstimate> {
  return projectQueue(projectPath, async () => (await buildPlan(projectPath, options, applicationVersion, taxonomy)).estimate);
}

export function cancelClaimspanExport(jobId: string): boolean {
  const active = activeExports.get(jobId); if (!active) return false; active.cancel(); return true;
}

export async function exportClaimspanProject(projectPath: string, targetPath: string, options: ProjectExportOptions, applicationVersion: string, sink: EventSink, taxonomy?: ProjectTaxonomy): Promise<string> {
  if (!targetPath.toLowerCase().endsWith('.claimspan')) targetPath += '.claimspan';
  return serial('export:' + path.resolve(targetPath), async () => {
    const partial = targetPath + '.' + randomUUID() + '.partial'; const jobId = 'archive-export-' + randomUUID();
    const plan = await projectQueue(projectPath, () => buildPlan(projectPath, options, applicationVersion, taxonomy));
    await ensureDir(path.dirname(targetPath));
    const output = createWriteStream(partial, { flags: 'wx', mode: 0o600 }); const archive = new ZipArchive({ zlib: { level: 6 } });
    let cancelled = false;
    const emit: EventSink = event => sink({ ...event, projectPath });
    const closed = new Promise<void>(resolve => output.once('close', resolve));
    const completed = new Promise<void>((resolve, reject) => {
      output.once('close', resolve); output.once('error', reject); archive.once('error', reject);
      archive.on('warning', reject); // Missing required snapshot inputs are never success.
    });
    // Attach rejection handling before the job is exposed to a synchronous
    // cancellation callback from the event sink.
    const completion = completed.then(() => ({ error: null as unknown }), error => ({ error }));
    activeExports.set(jobId, { cancel: () => { cancelled = true; archive.abort(); output.destroy(new Error('Export cancelled')); } });
    try {
      archive.pipe(output);
      for (const entry of plan.entries) entry.source ? archive.file(entry.source, { name: entry.name }) : archive.append(entry.data!, { name: entry.name });
      emit({ id: jobId, type: 'archive', status: 'started', message: 'Exporting a consistent research snapshot' });
      await archive.finalize(); const result = await completion; if (result.error) throw result.error;
      if (cancelled) throw new Error('Export cancelled');
      for (const entry of plan.entries.filter(item => item.source)) {
        const stat = await fs.stat(entry.source!);
        if (!entry.identity || stat.size !== entry.identity.size || stat.mtimeMs !== entry.identity.mtimeMs || stat.ino !== entry.identity.ino) throw new Error('Evidence changed during export; no archive was replaced.');
      }
      await validateClaimspanArchive(partial, LARGE_ARCHIVE_LIMITS);
      await fs.rename(partial, targetPath);
      emit({ id: jobId, type: 'archive', status: 'complete', progress: 1, data: { targetPath } }); return targetPath;
    } catch (error) {
      archive.abort(); output.destroy(); await closed; await fs.rm(partial, { force: true });
      const failure = cancelled ? new Error('Export cancelled.') : error;
      emit({ id: jobId, type: 'archive', status: cancelled ? 'cancelled' : 'failed', message: String(failure) }); throw failure;
    } finally { activeExports.delete(jobId); }
  });
}

export interface ArchiveLimits { manifestBytes: number; entries: number; entryBytes: number; totalBytes: number }
export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = { manifestBytes: 1024 * 1024, entries: 100_000, entryBytes: 64 * 1024 ** 3, totalBytes: 128 * 1024 ** 3 };
export const LARGE_ARCHIVE_LIMITS: ArchiveLimits = { ...DEFAULT_ARCHIVE_LIMITS, entries: 500_000, entryBytes: 1024 ** 4, totalBytes: 2 * 1024 ** 4 };
function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true }, (error, zip) => error || !zip ? reject(error ?? new Error('Invalid archive.')) : resolve(zip)));
}
async function entryInput(archive: FileHandle, archiveSize: number, entry: yauzl.Entry): Promise<{ source: Readable; inflater?: ReturnType<typeof createInflateRaw> }> {
  if (!Number.isSafeInteger(entry.relativeOffsetOfLocalHeader) || entry.relativeOffsetOfLocalHeader < 0 || !Number.isSafeInteger(entry.compressedSize) || entry.compressedSize < 0) throw new Error('Invalid ZIP entry offsets.');
  const header = Buffer.alloc(30);
  const { bytesRead } = await archive.read(header, 0, header.length, entry.relativeOffsetOfLocalHeader);
  if (bytesRead !== header.length) throw new Error('Truncated ZIP local header.');
  if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('Invalid ZIP local header.');
  const flags = header.readUInt16LE(6), method = header.readUInt16LE(8);
  if ((flags & 1) !== 0 || method !== entry.compressionMethod || (method !== 0 && method !== 8)) throw new Error('Unsupported ZIP entry encoding.');
  const dataStart = entry.relativeOffsetOfLocalHeader + header.length + header.readUInt16LE(26) + header.readUInt16LE(28);
  const dataEnd = dataStart + entry.compressedSize;
  if (!Number.isSafeInteger(dataStart) || !Number.isSafeInteger(dataEnd) || dataStart < 0 || dataEnd > archiveSize) throw new Error('ZIP entry data exceeds archive bounds.');
  if (entry.compressedSize === 0) return { source: Readable.from([]) };
  const compressed = createReadStream('', { fd: archive.fd, autoClose: false, start: dataStart, end: dataEnd - 1 });
  return method === 0 ? { source: compressed } : { source: compressed, inflater: createInflateRaw() };
}
async function visitZip(file: string, limits: ArchiveLimits, visitor: (zip: yauzl.ZipFile, entry: yauzl.Entry, archive: FileHandle, archiveSize: number) => Promise<void>, signal?: AbortSignal): Promise<{ names: Set<string>; bytes: number }> {
  const archive = await fs.open(file, 'r');
  let zip: yauzl.ZipFile | undefined;
  try {
    zip = await openZip(file);
    const activeZip = zip;
    const archiveSize = (await archive.stat()).size;
    if (archiveSize !== (activeZip as yauzl.ZipFile & { fileSize?: number }).fileSize) throw new Error('Archive changed while it was being opened.');
    const names = new Set<string>(); const folded = new Map<string, string>(); let bytes = 0, count = 0, researchBytes = 0;
    await new Promise<void>((resolve, reject) => {
      let failed = false;
      const fail = (error: unknown) => { if (failed) return; failed = true; reject(error); zip?.close(); };
      const cancel = () => fail(new Error('Archive operation cancelled.'));
      signal?.addEventListener('abort', cancel, { once: true });
      activeZip.on('error', fail);
      activeZip.on('end', () => { signal?.removeEventListener('abort', cancel); resolve(); });
      activeZip.on('entry', (entry: yauzl.Entry) => {
        void (async () => {
          if (failed || signal?.aborted) throw new Error('Archive operation cancelled.');
          const name = entry.fileName.replace(/\/$/, '');
          archiveRelative(name);
          if (name !== 'manifest.json' && name !== 'project' && !name.startsWith('project/')) throw new Error('Unexpected archive root.');
          if (name.split('/').some(part => part.startsWith('.')) || /^(project\/(runtime|cache|exports))(\/|$)/.test(name)) throw new Error('Archive contains private/runtime state.');
          if (names.has(entry.fileName)) throw new Error('Duplicate archive entry.');
          const pieces = name.split('/');
          for (let i = 1; i <= pieces.length; i++) {
            const prefix = pieces.slice(0, i).join('/'), key = prefix.normalize('NFC').toLowerCase();
            if (folded.has(key) && folded.get(key) !== prefix) throw new Error('Case/Unicode collision in archive.');
            folded.set(key, prefix);
          }
          names.add(entry.fileName); count++; bytes += entry.uncompressedSize;
          if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || count > limits.entries || entry.uncompressedSize > limits.entryBytes || !Number.isSafeInteger(bytes) || bytes > limits.totalBytes) throw new Error('Archive exceeds safe extraction limits. Use the explicit large-project confirmation if appropriate.');
          const research=/\.(json|jsonl|md|srt)$/i.test(name)&&!/\/(sources|clips|audio)\//.test(name)&&(!name.startsWith('project/media/')||name==='project/media/source.json');
          if(research){researchBytes+=entry.uncompressedSize;if(entry.uncompressedSize>128*1024*1024||researchBytes>512*1024*1024)throw new Error('Research documents exceed safe memory limits (128 MiB per file, 512 MiB total).');}
          const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (mode && mode !== 0o100000 && mode !== 0o040000) throw new Error('Archive symbolic links and special files are not allowed.');
          if (name === 'manifest.json' && entry.uncompressedSize > limits.manifestBytes) throw new Error('Archive manifest exceeds safe size.');
          if ((entry.generalPurposeBitFlag & 1) !== 0) throw new Error('Encrypted archives are not supported.');
          await visitor(activeZip, entry, archive, archiveSize);
          if (!failed) activeZip.readEntry();
        })().catch(fail);
      });
      if (signal?.aborted) cancel(); else activeZip.readEntry();
    });
    return { names, bytes };
  } finally {
    zip?.close();
    await archive.close().catch(error => { if ((error as NodeJS.ErrnoException).code !== 'EBADF') throw error; });
  }
}
async function entryBuffer(archive: FileHandle, archiveSize: number, entry: yauzl.Entry, limit: number, signal?: AbortSignal): Promise<Buffer> {
  const chunks: Buffer[] = []; const checked = checkedZipStream(entry.uncompressedSize, entry.crc32, limit, signal);
  checked.on('data', chunk => chunks.push(Buffer.from(chunk)));
  const input = await entryInput(archive, archiveSize, entry);
  if (input.inflater) await pipeline(input.source, input.inflater, checked, { signal });
  else await pipeline(input.source, checked, { signal });
  return Buffer.concat(chunks);
}
async function inspectArchive(file: string, limits = DEFAULT_ARCHIVE_LIMITS, signal?: AbortSignal): Promise<{ manifest: ClaimspanManifest; names: Set<string>; bytes: number }> {
  let manifest: ClaimspanManifest | undefined;
  const summary = await visitZip(file, limits, async (_zip, entry, archive, archiveSize) => {
    if (entry.fileName === 'manifest.json') manifest = JSON.parse((await entryBuffer(archive, archiveSize, entry, limits.manifestBytes, signal)).toString('utf8')) as ClaimspanManifest;
  }, signal);
  if (!manifest) throw new Error('Archive does not contain manifest.json.');
  const m = record(manifest, 'manifest');
  if (m.format !== 'claimspan' || m.formatVersion !== 1) throw new Error('Unsupported or newer claimspan project format.');
  if (typeof m.projectId !== 'string' || typeof m.projectName !== 'string' || !summary.names.has('project/project.json')) throw new Error('Archive metadata is incomplete.');
  record(m.includes, 'manifest includes');
  identifier(m.projectId,'manifest project ID');text(m.projectName,'manifest name',1000,false);enumeration(m.exportType,['research','portable'],'export type');
  const created=record(m.createdWith,'createdWith');if(created.application!=='claimspan')throw new Error('Invalid manifest application.');text(created.version,'application version',100);
  for(const key of ['sourceVideo','clips','attachedSources'])if(typeof m.includes[key]!=='boolean')throw new Error('Invalid manifest inclusion flags.');
  for(const key of ['sourceMedia','voiceNotes'])if(m.includes[key]!==undefined && typeof m.includes[key]!=='boolean')throw new Error('Invalid manifest inclusion flags.');
  if ((m.includes.sourceMedia || m.includes.sourceVideo) && ![...summary.names].some(name => name.startsWith('project/media/') && name !== 'project/media/source.json' && !name.endsWith('/'))) throw new Error('Archive declares missing source media.');
  return { ...summary, manifest };
}
export async function validateClaimspanArchive(file: string, limits = DEFAULT_ARCHIVE_LIMITS): Promise<ClaimspanManifest> {
  return (await inspectArchive(file, limits)).manifest;
}

export async function validateProjectTree(root: string, archive: boolean, manifest?: ClaimspanManifest): Promise<void> {
  let metadataBytes=0;
  const read = async (relative: string) => {
    const file = await safePath(root, path.join(root, relative));
    if (!(await exists(file))) return null;
    const size=(await fs.stat(file)).size;metadataBytes+=size;if(metadataBytes>512*1024*1024)throw new Error('Project metadata exceeds safe memory limits.');
    if (size > 128 * 1024 * 1024) throw new Error('Research JSON exceeds safe size.');
    return readJson<any>(file, null);
  };
  const project = await read('project.json'); validateProject(project);
  if (manifest && (project.id !== manifest.projectId || project.name !== manifest.projectName)) throw new Error('Manifest/project identity mismatch.');
  const links = await read('links.json'); if (links) validateLinks(links);
  const research = await read('research.json'); if (research) validateResearchWorkspace(research);
  const transcript = await read('transcript/transcript.json'); if (transcript) validateTranscript(transcript);
  const source = await read('media/source.json');
  if (manifest && Boolean(source?.path) !== Boolean(manifest.includes.sourceMedia ?? manifest.includes.sourceVideo)) throw new Error('Source metadata does not match the archive manifest.');
  if (source) {
    validateSource(source);
    if (archive && source.path) {
      const relative = archiveRelative(source.path);
      if (!relative.startsWith('media/') || !(await exists(await safePath(root, path.join(root, relative))))) throw new Error('Invalid archive-owned source media reference.');
    }
  }
  const segmentsRoot = await safePath(root, path.join(root, 'segments'));
  const entries = await fs.readdir(segmentsRoot, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^SEG-\d{1,12}$/.test(entry.name)) throw new Error('Invalid segment directory.');
    const prefix = 'segments/' + entry.name + '/';
    const segment = await read(prefix + 'segment.json'); validateSegment(segment, entry.name);
    for (const item of segment.sources) if (item.kind === 'file' && item.value) {
      if (archive) {
        const relative = archiveRelative(item.value);
        if (!relative.startsWith(prefix + 'sources/')) throw new Error('Attachment reference escapes its segment.');
        if (!item.linked && !(await exists(await safePath(root, path.join(root, relative))))) throw new Error('Bundled attachment is missing.');
      } else if (!item.linked) await safePath(root, item.value);
    }
    for (const clip of segment.clips) if (clip.path) {
      if (archive) {
        const relative = archiveRelative(clip.path);
        if (!relative.startsWith(prefix + 'clips/') && !relative.startsWith('clips/')) throw new Error('Clip reference escapes the project.');
      } else await safePath(root, clip.path);
    }
    for(const projection of ['sources.json','clips.json','links.json','codex.json','legacy-codex.json','conversation/provider.json']) {
      const value=await read(prefix+projection);
      if(value===null)continue;
      if(projection==='sources.json') validateSegment({...segment,sources:value},entry.name);
      else if(projection==='clips.json')validateSegment({...segment,clips:value},entry.name);
      else if(projection==='links.json')validateLinks(value);
      else if(projection==='conversation/provider.json'){record(value);enumeration(value.provider,PROVIDERS,'provider');if(value.model!==undefined)text(value.model,'model',200);}
      else record(value,'legacy metadata');
      if(archive && (projection==='sources.json' || projection==='clips.json')) {
        const canonical=projection==='sources.json'?segment.sources:segment.clips;
        if(JSON.stringify(value)!==JSON.stringify(canonical))throw new Error('Attachment/clip projection differs from validated metadata.');
      }
    }
    const conversation = await read(prefix + 'conversation/conversation.json');
    if (conversation) {
      if (conversation.version !== 1 || conversation.segmentId !== segment.id) throw new Error('Invalid conversation metadata.');
      enumeration(conversation.provider, PROVIDERS, 'chat provider');
      record(conversation.nativeSessions,'native session cache');
      for(const [provider,session] of Object.entries(conversation.nativeSessions)) {enumeration(provider,PROVIDERS,'cached provider');const value=record(session);enumeration(value.provider,PROVIDERS,'cached provider');text(value.nativeSessionId,'native session ID',1000,false);}
    }
    for(const filename of ['codex-conversation.jsonl','codex-log.jsonl']) {
      const file=await safePath(root,path.join(root,prefix,filename));if(await exists(file)) {
        if((await fs.stat(file)).size>128*1024*1024)throw new Error('Legacy chat exceeds safe size.');
        for(const line of (await fs.readFile(file,'utf8')).split(/\r?\n/).filter(Boolean))record(JSON.parse(line),'legacy chat record');
      }
    }
    const messagesPath = await safePath(root, path.join(root, prefix, 'conversation/messages.jsonl'));
    if (await exists(messagesPath)) {
      if ((await fs.stat(messagesPath)).size > 128 * 1024 * 1024) throw new Error('Conversation exceeds safe size.');
      parseMessages(await fs.readFile(messagesPath,'utf8'));
    }
  }
}
async function extract(file: string, root: string, limits: ArchiveLimits, signal: AbortSignal): Promise<void> {
  await visitZip(file, limits, async (_zip, entry, archive, archiveSize) => {
    const target = await safePath(root, path.join(root, entry.fileName));
    if (entry.fileName.endsWith('/')) { await ensureDir(target); return; }
    await ensureDir(path.dirname(target));
    const input = await entryInput(archive, archiveSize, entry);
    const checked = checkedZipStream(entry.uncompressedSize, entry.crc32, limits.entryBytes, signal);
    const output = createWriteStream(target, { flags: 'wx', mode: 0o600 });
    if (input.inflater) await pipeline(input.source, input.inflater, checked, output, { signal });
    else await pipeline(input.source, checked, output, { signal });
  }, signal);
}
function slugify(name: string): string {
  const slug = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'imported-project';
  return portableComponent(slug) ? slug : 'project-' + slug;
}
async function availableDestination(workspace: string, name: string, reserve = false): Promise<string> {
  const base = slugify(name); await ensureDir(path.join(workspace, 'projects'));
  for (let n = 1; ; n++) {
    const candidate = await safePath(workspace, path.join(workspace, 'projects', base + (n === 1 ? '' : '-' + n)));
    if (!reserve) { if (!(await exists(candidate))) return candidate; }
    else { try { await fs.mkdir(candidate); return candidate; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; } }
  }
}
export async function previewClaimspanImport(archivePath: string, workspacePath: string, limits = DEFAULT_ARCHIVE_LIMITS): Promise<ProjectImportPreview> {
  const { manifest, bytes } = await inspectArchive(archivePath, limits); const projectsRoot = await safePath(workspacePath, path.join(workspacePath, 'projects')); await ensureDir(projectsRoot);
  let duplicateProjectPath: string | undefined;
  for (const entry of await fs.readdir(projectsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const candidate = await safePath(workspacePath, path.join(projectsRoot, entry.name));
    const project = await readJson<ProjectRecord | null>(path.join(candidate, 'project.json'), null);
    if (project?.id === manifest.projectId) { duplicateProjectPath = candidate; break; }
  }
  return { archivePath, manifest, inflatedBytes: bytes, sourceVideoIncluded: Boolean(manifest.includes.sourceMedia ?? manifest.includes.sourceVideo), sourceMediaIncluded: Boolean(manifest.includes.sourceMedia ?? manifest.includes.sourceVideo), destinationPath: await availableDestination(workspacePath, manifest.projectName), duplicateProjectPath };
}
async function rewriteImportedPaths(root: string, copy: boolean): Promise<ProjectRecord> {
  const project = (await readJson<ProjectRecord | null>(path.join(root, 'project.json'), null))!; validateProject(project);
  project.path = root; if (copy) project.id = randomUUID(); if (project.ai) delete project.ai.baseUrl;
  const source = await readJson<SourceRecord | null>(path.join(root, 'media', 'source.json'), null);
  if (source) {
    const mediaPath = source.path ? await safePath(root, path.join(root, archiveRelative(source.path))) : '';
    await writeJson(path.join(root, 'media', 'source.json'), { ...source, path: mediaPath, originalPath: source.originalFilename || path.basename(source.originalPath), exists: !!mediaPath, url: mediaPath ? pathToFileURL(mediaPath).href : '', playbackActive: 'original', playbackUrl: mediaPath ? pathToFileURL(mediaPath).href : '', proxy: { path: '', url: '', status: 'missing' }, thumbnails: [], thumbnailFrames: [], waveformReady: false });
  }
  for (const entry of await fs.readdir(path.join(root, 'segments'), { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
    const folder = path.join(root, 'segments', entry.name), file = path.join(folder, 'segment.json');
    const segment = (await readJson<Segment | null>(file, null))!; validateSegment(segment, entry.name);
    segment.codex = { cwd: root, status: 'disabled' };
    segment.sources = segment.sources.map(item => item.kind === 'file' ? { ...item, value: item.value.includes('/') ? path.join(root, archiveRelative(item.value)) : '', linked: item.linked || !item.value.includes('/') } : item);
    segment.clips = segment.clips.map(clip => ({ ...clip, path: clip.path.includes('/') ? path.join(root, archiveRelative(clip.path)) : '' }));
    await writeJson(file, segment); await writeJson(path.join(folder, 'codex.json'), segment.codex); await writeJson(path.join(folder, 'sources.json'), segment.sources); await writeJson(path.join(folder, 'clips.json'), segment.clips);
    for (const name of ['conversation.json', 'provider.json']) {
      const p = path.join(folder, 'conversation', name); const value = await readJson<Record<string, unknown> | null>(p, null);
      if (value) await writeJson(p, { ...value, nativeSessions: {} });
    }
  }
  for (const folder of ['media', 'transcript', 'segments', 'clips', 'exports', '.trash', 'cache']) await ensureDir(await safePath(root, path.join(root, folder)));
  await writeJson(path.join(root, 'project.json'), project); return project;
}
export async function importClaimspanProject(archivePath: string, workspacePath: string, mode: 'normal' | 'copy', sink: EventSink, options: { limits?: ArchiveLimits; signal?: AbortSignal } = {}): Promise<ProjectImportResult> {
  const limits = options.limits ?? DEFAULT_ARCHIVE_LIMITS;
  const controller = new AbortController(); const jobId = 'archive-import-' + randomUUID();
  const abort = () => controller.abort(); options.signal?.addEventListener('abort', abort, { once: true }); if (options.signal?.aborted) abort();
  activeExports.set(jobId, { cancel: abort });
  let temporary: string | undefined, destination: string | undefined;
  sink({ id: jobId, type: 'archive', status: 'started', message: 'Validating project archive' });
  try {
    const inspection = await inspectArchive(archivePath, limits, controller.signal);
    await ensureDir(path.join(workspacePath, 'projects'));
    const disk = await fs.statfs(workspacePath);
    if (inspection.bytes * 2 + 64 * 1024 * 1024 > disk.bavail * disk.bsize) throw new Error('Insufficient free space for safe staged import.');
    temporary = await fs.mkdtemp(path.join(workspacePath, 'projects', '.import-'));
    await extract(archivePath, temporary, limits, controller.signal);
    const extracted = path.join(temporary, 'project');
    await validateProjectTree(extracted, true, inspection.manifest);
    return await serial('import:' + path.resolve(workspacePath), async () => {
      controller.signal.throwIfAborted();
      const preview = await previewClaimspanImport(archivePath, workspacePath, limits);
      if (preview.duplicateProjectPath && mode === 'normal') throw new Error('This project already exists in this workspace.');
      // mkdir is the ownership acquisition. Cleanup never targets another operation's folder.
      destination = await availableDestination(workspacePath, inspection.manifest.projectName, true);
      await fs.writeFile(path.join(destination,'.importing'),jobId,{flag:'wx'});
      for (const child of await fs.readdir(extracted)) {
        controller.signal.throwIfAborted();
        await fs.cp(path.join(extracted, child), path.join(destination, child), { recursive: true, force: false, errorOnExist: true });
      }
      controller.signal.throwIfAborted();
      const importedAsCopy = mode === 'copy' || !!preview.duplicateProjectPath;
      const project = await rewriteImportedPaths(destination, importedAsCopy);
      controller.signal.throwIfAborted();
      await fs.unlink(path.join(destination,'.importing'));activateProject(destination);
      sink({ id: jobId, type: 'archive', status: 'complete', progress: 1, data: { projectPath: destination } });
      return { projectPath: destination, projectId: project.id, importedAsCopy };
    });
  } catch (error) {
    if (destination) await fs.rm(destination, { recursive: true, force: true });
    sink({ id: jobId, type: 'archive', status: controller.signal.aborted ? 'cancelled' : 'failed', message: String(error) }); throw error;
  } finally {
    if (temporary) await fs.rm(temporary, { recursive: true, force: true });
    options.signal?.removeEventListener('abort', abort); activeExports.delete(jobId);
  }
}
