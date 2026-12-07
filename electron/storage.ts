import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import yauzl from 'yauzl';
import type { EvidenceMatrix, EvidenceMatrixBundle, EvidenceMatrixSummary, MatrixAttachment, MatrixAttachmentImportEntry, MatrixAttachmentKind, MatrixAttachmentPreview, MatrixAttachmentStorage, MatrixProjectSnapshot, Preferences, ProjectBundle, ProjectHistorySnapshot, ProjectRecord, ProjectTaxonomy, ResearchWorkspace, Segment, SegmentLink, SourceRecord, Transcript, WaveformLevels } from '../src/shared/types';
import { pruneUnusedSegmentLanes, linksBySegment, segmentDisplayLabel } from '../src/lib/research';
import { mergeProjectTaxonomies, normaliseProjectTaxonomy } from '../src/lib/taxonomy';
import { normaliseSourceRecord, selectPlaybackSource, WAVEFORM_CACHE_VERSION } from '../src/lib/media';
import { emptyResearchWorkspace, normaliseResearchWorkspace, withMissingResearchSegments } from '../src/lib/researchWorkspace';
import { addAttachmentNode, emptyEvidenceMatrix, freeMatrixNodePosition, matrixProjectReferences, normaliseEvidenceMatrix, removeMatrixGraphItems } from '../src/lib/evidenceMatrix';
import { atomicWrite, readJson, writeJson, readText, documentTransaction, recoverDocuments, ensureDocumentDirectory, moveDocumentPath } from './documents';
import { matrixLock } from './matrixLock';
import { projectQueue, serial, assertProjectAlive, activateProject, invalidateProject, hasActiveProjectJob } from './ownership';
import { validateEvidenceMatrix, validateProject, validateResearchWorkspace, validateSegment, validateLinks, validateTranscript, validateSource, segmentId as checkSegmentId, safePath, portableName, readOptionalText, inside } from './validation';
import { parseMessages } from './conversation';
export { atomicWrite, readJson, writeJson } from './documents';

const DEFAULT_PREFERENCES: Preferences = {
  workspacePath: null,
  theme: 'dark',
  transcriptionModel: 'medium.en',
  transcriptionDevice: 'auto',
  voiceRecordingRetention: 'never',
  autoCreateCodex: false,
  autoCreateResearchChat: false,
  contextLensDefaultEnabled: false,
  contextLensDefaultBeforeSeconds: 90,
  contextLensDefaultAfterSeconds: 45,
  codexPath: 'codex',
  claudePath: 'claude',
  aiProviders: {
    'local-ai': { baseUrl: 'http://127.0.0.1:11434/v1' },
    'codex-cli': { executable: 'codex' },
    'claude-code-cli': { executable: 'claude' },
    'openai-api': { model: 'gpt-4.1-mini' },
    'anthropic-api': { model: 'claude-sonnet-4-5' },
    'gemini-api': { model: 'gemini-2.5-flash' },
    'openai-compatible': { baseUrl: 'http://localhost:11434/v1', model: 'qwen3', preset: 'ollama' }
  },
  clipQuality: 'high',
  recentProjects: [],
  taxonomy: normaliseProjectTaxonomy()
};

const recoveredProjectArtifacts = new Set<string>();
const recoveredWorkspaceImports = new Set<string>();

interface SegmentDeletionMarker {
  version: 1;
  segmentId: string;
  trashName: string;
  project: ProjectRecord;
  links: SegmentLink[];
}

async function removeMatchingEntries(folder: string, matches: (name: string) => boolean): Promise<void> {
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  });
  await Promise.all(entries.filter(entry => matches(entry.name)).map(entry => fs.rm(path.join(folder, entry.name), { recursive: entry.isDirectory(), force: true })));
}

async function recoverDisposableArtifacts(root: string): Promise<void> {
  const key = path.resolve(root);
  if (recoveredProjectArtifacts.has(key)) return;
  await removeMatchingEntries(path.join(root, 'media'), name => /^\.claimspan-import-[0-9a-f-]+\.partial$/i.test(name));
  await removeMatchingEntries(path.join(root, 'cache', 'proxy'), name => /\.partial\.(webm|mp4)$/i.test(name));
  await removeMatchingEntries(path.join(root, 'cache', 'thumbnails'), name => /\.partial\.jpg$/i.test(name));
  await removeMatchingEntries(path.join(root, 'cache', 'transcription'), () => true);
  await removeMatchingEntries(path.join(root, 'cache', 'temp'), () => true);
  await removeMatchingEntries(path.join(root, 'clips'), name => name.endsWith('.partial'));
  const segments = await fs.readdir(path.join(root, 'segments'), { withFileTypes: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  });
  await Promise.all(segments.filter(entry => entry.isDirectory() && /^SEG-\d+$/.test(entry.name)).flatMap(entry => [
    removeMatchingEntries(path.join(root, 'segments', entry.name, 'clips'), name => name.endsWith('.partial')),
    removeMatchingEntries(path.join(root, 'segments', entry.name, 'sources'), name => /^\.claimspan-import-[0-9a-f-]+\.partial$/i.test(name))
  ]));
  recoveredProjectArtifacts.add(key);
}

async function recoverInterruptedImports(workspacePath: string): Promise<void> {
  const key = path.resolve(workspacePath);
  await serial('workspace-recovery:' + key, async () => {
    if (recoveredWorkspaceImports.has(key)) return;
    const projectsRoot = path.join(key, 'projects');
    const entries = await fs.readdir(projectsRoot, { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(projectsRoot, entry.name);
      if (entry.name.startsWith('.import-') || await exists(path.join(candidate, '.importing'))) await fs.rm(candidate, { recursive: true, force: true });
    }
    recoveredWorkspaceImports.add(key);
  });
}

export async function exists(target: string): Promise<boolean> { try { await fs.access(target); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; } }
export async function ensureDir(target: string): Promise<void> { await fs.mkdir(target, { recursive: true }); }

async function sourceIdentity(filePath: string): Promise<{ sizeBytes: number; fingerprint: string }> {
  const stat = await fs.stat(filePath); const sampleSize = Math.min(1024 * 1024, stat.size); const first = Buffer.alloc(sampleSize); const last = Buffer.alloc(sampleSize); const handle = await fs.open(filePath, 'r');
  try { await handle.read(first, 0, sampleSize, 0); await handle.read(last, 0, sampleSize, Math.max(0, stat.size - sampleSize)); } finally { await handle.close(); }
  return { sizeBytes: stat.size, fingerprint: createHash('sha256').update('claimspan-sampled-sha256-v1\0').update(String(stat.size)).update('\0').update(first).update(last).digest('hex') };
}

const MATRIX_ATTACHMENT_TYPES: Record<string, { kind: MatrixAttachmentKind; mimeType: string }> = {
  '.txt': { kind: 'text', mimeType: 'text/plain' }, '.md': { kind: 'text', mimeType: 'text/markdown' }, '.markdown': { kind: 'text', mimeType: 'text/markdown' },
  '.csv': { kind: 'spreadsheet', mimeType: 'text/csv' }, '.tsv': { kind: 'spreadsheet', mimeType: 'text/tab-separated-values' }, '.json': { kind: 'text', mimeType: 'application/json' },
  '.jsonl': { kind: 'text', mimeType: 'application/x-ndjson' }, '.log': { kind: 'text', mimeType: 'text/plain' }, '.yaml': { kind: 'text', mimeType: 'text/yaml' },
  '.yml': { kind: 'text', mimeType: 'text/yaml' }, '.xml': { kind: 'text', mimeType: 'application/xml' }, '.html': { kind: 'text', mimeType: 'text/plain' },
  '.htm': { kind: 'text', mimeType: 'text/plain' }, '.svg': { kind: 'text', mimeType: 'text/plain' }, '.srt': { kind: 'text', mimeType: 'application/x-subrip' },
  '.vtt': { kind: 'text', mimeType: 'text/vtt' }, '.ini': { kind: 'text', mimeType: 'text/plain' }, '.toml': { kind: 'text', mimeType: 'text/plain' },
  '.png': { kind: 'image', mimeType: 'image/png' }, '.jpg': { kind: 'image', mimeType: 'image/jpeg' }, '.jpeg': { kind: 'image', mimeType: 'image/jpeg' },
  '.webp': { kind: 'image', mimeType: 'image/webp' }, '.gif': { kind: 'image', mimeType: 'image/gif' }, '.bmp': { kind: 'image', mimeType: 'image/bmp' },
  '.pdf': { kind: 'pdf', mimeType: 'application/pdf' },
  '.mp4': { kind: 'video', mimeType: 'video/mp4' }, '.m4v': { kind: 'video', mimeType: 'video/mp4' }, '.mov': { kind: 'video', mimeType: 'video/quicktime' },
  '.webm': { kind: 'video', mimeType: 'video/webm' }, '.mkv': { kind: 'video', mimeType: 'video/x-matroska' }, '.avi': { kind: 'video', mimeType: 'video/x-msvideo' },
  '.ogv': { kind: 'video', mimeType: 'video/ogg' },
  '.mp3': { kind: 'audio', mimeType: 'audio/mpeg' }, '.wav': { kind: 'audio', mimeType: 'audio/wav' }, '.m4a': { kind: 'audio', mimeType: 'audio/mp4' },
  '.aac': { kind: 'audio', mimeType: 'audio/aac' }, '.flac': { kind: 'audio', mimeType: 'audio/flac' }, '.ogg': { kind: 'audio', mimeType: 'audio/ogg' },
  '.opus': { kind: 'audio', mimeType: 'audio/ogg' },
  '.xlsx': { kind: 'spreadsheet', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  '.xls': { kind: 'spreadsheet', mimeType: 'application/vnd.ms-excel' }, '.ods': { kind: 'spreadsheet', mimeType: 'application/vnd.oasis.opendocument.spreadsheet' },
  '.doc': { kind: 'binary', mimeType: 'application/msword' }, '.docx': { kind: 'binary', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  '.ppt': { kind: 'binary', mimeType: 'application/vnd.ms-powerpoint' }, '.pptx': { kind: 'binary', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  '.zip': { kind: 'binary', mimeType: 'application/zip' }, '.7z': { kind: 'binary', mimeType: 'application/x-7z-compressed' }, '.rar': { kind: 'binary', mimeType: 'application/vnd.rar' }
};

export function matrixAttachmentType(filePath: string): { kind: MatrixAttachmentKind; mimeType: string } {
  const supported = MATRIX_ATTACHMENT_TYPES[path.extname(filePath).toLocaleLowerCase()];
  return supported ?? { kind: 'binary', mimeType: 'application/octet-stream' };
}

const MATRIX_TEXT_PREVIEW_LIMIT = 4 * 1024 * 1024;
async function readAttachmentPrefix(filePath: string, limit: number): Promise<{ data: Buffer; truncated: boolean }> {
  const stat = await fs.stat(filePath); const length = Math.min(limit, stat.size); const data = Buffer.alloc(length); const handle = await fs.open(filePath, 'r');
  try { if (length) await handle.read(data, 0, length, 0); } finally { await handle.close(); }
  return { data, truncated: stat.size > length };
}

function xmlText(value: string): string {
  return value.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function parseDelimitedTable(value: string, delimiter: string, rowLimit = 500, columnLimit = 100): string[][] {
  const rows: string[][] = []; let row: string[] = []; let field = ''; let quoted = false;
  for (let index = 0; index < value.length && rows.length < rowLimit; index++) {
    const character = value[index];
    if (quoted && character === '"' && value[index + 1] === '"') { field += '"'; index++; continue; }
    if (character === '"') { quoted = !quoted; continue; }
    if (!quoted && character === delimiter) { if (row.length < columnLimit) row.push(field); field = ''; continue; }
    if (!quoted && (character === '\n' || character === '\r')) {
      if (character === '\r' && value[index + 1] === '\n') index++;
      if (row.length < columnLimit) row.push(field); rows.push(row); row = []; field = ''; continue;
    }
    field += character;
  }
  if ((field || row.length) && rows.length < rowLimit) { if (row.length < columnLimit) row.push(field); rows.push(row); }
  return rows;
}

async function readZipEntries(filePath: string, wanted: Set<string>, limit = 12 * 1024 * 1024): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: true }, (openError, zip) => {
      if (openError || !zip) return reject(openError ?? new Error('Unable to read spreadsheet archive.'));
      const values = new Map<string, string>(); let total = 0; let settled = false;
      const finish = (error?: Error) => { if (settled) return; settled = true; if (error) reject(error); else resolve(values); };
      zip.on('error', finish); zip.on('end', () => finish());
      zip.on('entry', (entry) => {
        const name = entry.fileName.replace(/\\/g, '/');
        if (!wanted.has(name)) { zip.readEntry(); return; }
        if (entry.uncompressedSize > limit || total + entry.uncompressedSize > limit) { zip.close(); finish(new Error('Spreadsheet preview data is too large.')); return; }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) { zip.close(); finish(streamError ?? new Error('Unable to read spreadsheet entry.')); return; }
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('error', (error) => { zip.close(); finish(error); });
          stream.on('end', () => { const data = Buffer.concat(chunks); total += data.length; values.set(name, data.toString('utf8')); zip.readEntry(); });
        });
      });
      zip.readEntry();
    });
  });
}

function columnIndex(reference: string): number {
  const letters = reference.match(/^[A-Z]+/i)?.[0]?.toUpperCase() ?? 'A'; let result = 0;
  for (const letter of letters) result = result * 26 + letter.charCodeAt(0) - 64;
  return Math.max(0, result - 1);
}

async function previewSpreadsheet(filePath: string): Promise<Pick<MatrixAttachmentPreview, 'table' | 'sheetName' | 'truncated' | 'warning'>> {
  const extension = path.extname(filePath).toLocaleLowerCase();
  if (extension === '.csv' || extension === '.tsv') {
    const prefix = await readAttachmentPrefix(filePath, MATRIX_TEXT_PREVIEW_LIMIT);
    return { table: parseDelimitedTable(prefix.data.toString('utf8'), extension === '.tsv' ? '\t' : ','), sheetName: path.basename(filePath), truncated: prefix.truncated };
  }
  if (extension === '.xlsx') {
    const entries = await readZipEntries(filePath, new Set(['xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml', 'xl/workbook.xml']));
    const sheet = entries.get('xl/worksheets/sheet1.xml'); if (!sheet) throw new Error('The workbook has no readable first worksheet.');
    const shared = [...(entries.get('xl/sharedStrings.xml') ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((match) => xmlText(match[1]));
    const rows: string[][] = [];
    for (const rowMatch of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row: string[] = [];
      for (const cell of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const reference = /\br="([^"]+)"/.exec(cell[1])?.[1] ?? 'A1'; const type = /\bt="([^"]+)"/.exec(cell[1])?.[1];
        const raw = /<v>([\s\S]*?)<\/v>/.exec(cell[2])?.[1] ?? /<is>([\s\S]*?)<\/is>/.exec(cell[2])?.[1] ?? '';
        const value = type === 's' ? shared[Number(raw)] ?? '' : xmlText(raw); const column = columnIndex(reference);
        if (column < 100) row[column] = value;
      }
      rows.push(Array.from({ length: Math.min(100, Math.max(0, row.length)) }, (_, index) => row[index] ?? ''));
      if (rows.length >= 500) break;
    }
    const sheetName = /<sheet\b[^>]*\bname="([^"]+)"/.exec(entries.get('xl/workbook.xml') ?? '')?.[1];
    return { table: rows, sheetName: sheetName ? xmlText(sheetName) : 'Sheet 1', truncated: rows.length >= 500 };
  }
  if (extension === '.ods') {
    const content = (await readZipEntries(filePath, new Set(['content.xml']))).get('content.xml');
    if (!content) throw new Error('The ODS document has no readable spreadsheet content.');
    const table = /<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/.exec(content); if (!table) throw new Error('The ODS document has no readable worksheet.');
    const rows: string[][] = [];
    for (const rowMatch of table[2].matchAll(/<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/g)) {
      const row: string[] = [];
      for (const cell of rowMatch[1].matchAll(/<table:table-cell\b([^>]*)>([\s\S]*?)<\/table:table-cell>|<table:table-cell\b([^>]*)\/>/g)) {
        const attributes = cell[1] ?? cell[3] ?? ''; const body = cell[2] ?? ''; const repeated = Math.max(1, Math.min(100, Number(/table:number-columns-repeated="(\d+)"/.exec(attributes)?.[1] ?? 1)));
        const textValue = [...body.matchAll(/<text:p\b[^>]*>([\s\S]*?)<\/text:p>/g)].map((match) => xmlText(match[1])).join('\n');
        const value = textValue || xmlText(/office:(?:string-)?value="([^"]*)"/.exec(attributes)?.[1] ?? '');
        for (let index = 0; index < repeated && row.length < 100; index++) row.push(value);
      }
      rows.push(row); if (rows.length >= 500) break;
    }
    const sheetName = /table:name="([^"]+)"/.exec(table[1])?.[1];
    return { table: rows, sheetName: sheetName ? xmlText(sheetName) : 'Sheet 1', truncated: rows.length >= 500 };
  }
  const prefix = await readAttachmentPrefix(filePath, 4096);
  return { table: [], sheetName: path.basename(filePath), warning: extension === '.xls' ? 'Legacy XLS is stored safely, but this build cannot decode its binary cells. Convert it to XLSX, CSV, or TSV for an in-app table preview.' : 'This spreadsheet is stored safely, but its cells cannot be decoded in this build.', truncated: prefix.truncated };
}

async function previewAttachmentFile(filePath: string, attachment: MatrixAttachment): Promise<MatrixAttachmentPreview> {
  const available = { ...attachment, missing: false };
  if (attachment.kind === 'text') { const prefix = await readAttachmentPrefix(filePath, MATRIX_TEXT_PREVIEW_LIMIT); return { attachment: available, text: prefix.data.toString('utf8'), truncated: prefix.truncated }; }
  if (attachment.kind === 'spreadsheet') return { attachment: available, ...(await previewSpreadsheet(filePath)) };
  if (attachment.kind === 'binary') { const prefix = await readAttachmentPrefix(filePath, 4096); return { attachment: available, hexPreview: prefix.data.toString('hex').match(/.{1,32}/g)?.join('\n') ?? '', truncated: prefix.truncated, warning: 'This file type has no safe embedded renderer. claimspan shows metadata and a read-only byte preview without executing file content.' }; }
  if (attachment.kind === 'pdf') {
    const prefix = await readAttachmentPrefix(filePath, 8 * 1024 * 1024); const source = prefix.data.toString('latin1');
    if (!/^%PDF-\d\.\d(?:\r?\n|\r)/.test(source.slice(0, 16))) throw new Error('The PDF header is corrupt or unsupported.');
    const counts = [...source.matchAll(/\/Count\s+(\d+)/g)].map((match) => Number(match[1])).filter(Number.isSafeInteger);
    return { attachment: available, url: pathToFileURL(filePath).href, pdfPageCount: counts.length ? Math.max(...counts) : undefined };
  }
  return { attachment: available, url: pathToFileURL(filePath).href };
}

function segmentTime(seconds: number): string {
  const h = Math.floor(seconds / 3600); const m = Math.floor((seconds % 3600) / 60); const s = (seconds % 60).toFixed(3).padStart(6, '0');
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s}`;
}

export class StorageService {
  constructor(private readonly appDataPath: string) {}
  private async assertProject(root: string): Promise<ProjectRecord> {
    assertProjectAlive(root);
    const file = await safePath(root, path.join(root, 'project.json'));
    const project = await readJson<ProjectRecord | null>(file, null);
    if (!project) throw new Error('This project is missing or has been deleted.');
    validateProject(project); return project;
  }
  async loadProject(root: string): Promise<ProjectBundle> {
    return projectQueue(root, async () => {
      // Schema is checked before recovery/migration can write anything.
      const project = await readJson<ProjectRecord | null>(await safePath(root, path.join(root, 'project.json')), null);
      if (!project) throw new Error('This folder does not contain a claimspan project.');
      validateProject(project); activateProject(root);
      await recoverDisposableArtifacts(root);
      await recoverDocuments(root);
      await this.recoverSegmentDeletions(root);
      return documentTransaction(root, () => this.loadProjectUnlocked(root));
    });
  }
  async saveProject(project: ProjectRecord): Promise<ProjectRecord> {
    const value = structuredClone(project); validateProject(value);
    return documentTransaction(value.path, async () => { const stored = await this.assertProject(value.path); if (stored.id !== value.id) throw new Error('Project identity mismatch.'); return this.saveProjectUnlocked(value); });
  }
  async saveSegment(root: string, segment: Segment, notes?: string): Promise<Segment> {
    const value = structuredClone(segment); validateSegment(value);
    return documentTransaction(root, async () => {
      await this.assertProject(root);
      await this.validateSegmentReferences(root,value);
      const folder = await safePath(root, path.join(root, 'segments', value.id));
      if (await exists(folder)) {
        const previous = await readJson<Segment | null>(path.join(folder, 'segment.json'), null);
        if (!previous) throw new Error('Segment metadata is missing. Recover the existing segment instead of replacing it.');
        validateSegment(previous, value.id);
        await readOptionalText(path.join(folder, 'notes.md'));
      } else {
        const trash = await fs.readdir(await safePath(root, path.join(root, '.trash'))).catch(error => { if (error.code === 'ENOENT') return [] as string[]; throw error; });
        if (trash.some(name => name.startsWith(value.id + '-'))) throw new Error('This segment was deleted. Use undo instead of recreating its ID.');
      }
      return this.saveSegmentUnlocked(root, value, notes);
    });
  }
  private async validateSegmentReferences(root:string,segment:Segment):Promise<void> {
    for(const source of segment.sources) if(source.kind==='file' && source.value && !source.linked) await safePath(root,source.value);
    for(const clip of segment.clips) if(clip.path) {
      const relative=path.relative(root,clip.path).split(path.sep);
      if(!(relative[0]==='clips' || relative[0]==='segments' && /^SEG-\d+$/.test(relative[1]??'') && relative[2]==='clips'))throw new Error('Clip must belong to a project clip directory.');
      await safePath(root,clip.path);
    }
  }
  async saveNotes(root: string, id: string, notes: string): Promise<void> {
    checkSegmentId(id);
    return documentTransaction(root, async () => {
      await this.assertProject(root);
      const folder = await safePath(root, path.join(root, 'segments', id));
      const segment = await readJson<Segment | null>(path.join(folder, 'segment.json'), null);
      if (!segment) throw new Error('Segment was deleted or is unavailable.');
      validateSegment(segment, id); await atomicWrite(path.join(folder, 'notes.md'), notes);
    });
  }
  async saveLinks(root: string, links: SegmentLink[]): Promise<void> {
    const value = structuredClone(links); validateLinks(value);
    return documentTransaction(root, async () => {
      await this.assertProject(root);
      for (const id of new Set(value.flatMap(link => [link.from, link.to]))) {
        const segment = await readJson<Segment | null>(await safePath(root, path.join(root, 'segments', id, 'segment.json')), null);
        if (!segment) throw new Error(`Cannot save a live link to missing or deleted segment ${id}.`);
        validateSegment(segment, id);
      }
      return this.saveLinksUnlocked(root, value);
    });
  }
  private async activeSegmentIds(root: string): Promise<Set<string>> {
    const entries = await fs.readdir(await safePath(root, path.join(root, 'segments')), { withFileTypes: true });
    const ids = new Set<string>();
    for (const entry of entries) if (entry.isDirectory() && /^SEG-\d+$/.test(entry.name)) {
      const segment = await readJson<Segment | null>(await safePath(root, path.join(root, 'segments', entry.name, 'segment.json')), null);
      if (segment) { validateSegment(segment, entry.name); ids.add(entry.name); }
    }
    return ids;
  }
  async saveResearchWorkspace(root: string, research: ResearchWorkspace): Promise<ResearchWorkspace> {
    const value = structuredClone(research); validateResearchWorkspace(value);
    return documentTransaction(root, async () => { await this.assertProject(root); const next = withMissingResearchSegments(value, await this.activeSegmentIds(root)); await writeJson(await safePath(root, path.join(root, 'research.json')), next); return next; });
  }
  async saveTranscript(root: string, transcript: Transcript, origin: 'manual' | 'inference' = 'manual'): Promise<void> {
    const value = structuredClone(transcript); validateTranscript(value);
    return documentTransaction(root, async () => {
      await this.assertProject(root);
      const target = await safePath(root, path.join(root, 'transcript', 'transcript.json'));
      if (await exists(target)) await atomicWrite(await safePath(root, path.join(root, '.recovery', 'transcript-' + randomUUID() + '.json')), await readText(target));
      // Manual research takes ownership from any inference that started against
      // an older transcript, including a worker that ignores cancellation.
      if (origin === 'manual') invalidateProject(root);
      await writeJson(target, value);
    });
  }
  async deleteTranscript(root: string): Promise<boolean> {
    return projectQueue(root, async () => {
      await this.assertProject(root);
      // An earlier failed save may still own a durable transcript write. Apply
      // it before deletion so a later reopen cannot replay it over this choice.
      await recoverDocuments(root);
      const target = await safePath(root, path.join(root, 'transcript', 'transcript.json'));
      if (!(await exists(target))) return false;
      // Commit the recovery copy before removing the live document. Deletion is
      // intentionally outside documentTransaction because its journal contains
      // writes, not unlink operations.
      await atomicWrite(await safePath(root, path.join(root, '.recovery', 'transcript-' + randomUUID() + '.json')), await readText(target));
      // Prevent an older transcription worker from restoring the transcript
      // after the user deliberately removed it.
      invalidateProject(root);
      await fs.rm(target, { force: true });
      return true;
    });
  }
  async saveProjectContext(root: string, context: string): Promise<void> {
    return documentTransaction(root, async () => { await this.assertProject(root); await atomicWrite(await safePath(root, path.join(root, 'RESEARCH_CONTEXT.md')), context.trimEnd() ? context.trimEnd() + '\n' : ''); });
  }
  async trashSegment(root: string, id: string): Promise<void> {
    checkSegmentId(id);
    return documentTransaction(root, async () => {
      const project = await this.assertProject(root); invalidateProject(root);
      const source = await safePath(root, path.join(root, 'segments', id));
      if (!(await exists(source))) throw new Error('Segment was deleted or is unavailable.');
      const segment = await readJson<Segment | null>(path.join(source, 'segment.json'), null);
      if (!segment) throw new Error('Segment metadata is missing.');
      validateSegment(segment, id);
      const remaining: Segment[] = [];
      for (const entry of await fs.readdir(await safePath(root, path.join(root, 'segments')), { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^SEG-\d+$/.test(entry.name) || entry.name === id) continue;
        const value = await readJson<Segment | null>(path.join(root, 'segments', entry.name, 'segment.json'), null);
        if (value) { validateSegment(value, entry.name); remaining.push(value); }
      }
      const links = await readJson<SegmentLink[]>(await safePath(root, path.join(root, 'links.json')), []);
      validateLinks(links);
      const nextLinks = links.filter(link => link.from !== id && link.to !== id);
      const nextProject: ProjectRecord = {
        ...project,
        lanes: pruneUnusedSegmentLanes(project.lanes, remaining),
        updatedAt: new Date().toISOString(),
        uiState: { ...project.uiState, selectedSegmentId: project.uiState.selectedSegmentId === id ? undefined : project.uiState.selectedSegmentId }
      };
      const researchPath = await safePath(root, path.join(root, 'research.json'));
      const research = normaliseResearchWorkspace(await readJson<ResearchWorkspace | null>(researchPath, null)); validateResearchWorkspace(research);
      await this.moveSegmentToTrashUnlocked(root, id);
      await writeJson(path.join(root, 'project.json'), nextProject);
      await this.saveLinksUnlocked(root, nextLinks, new Set([id]));
      await writeJson(researchPath, withMissingResearchSegments(research, new Set(remaining.map(segment => segment.id))));
    });
  }
  async restoreProjectHistory(root: string, snapshot: ProjectHistorySnapshot): Promise<ProjectBundle> {
    const value = structuredClone(snapshot); validateProject(value.project); value.segments.forEach(segment => validateSegment(segment)); validateLinks(value.links);
    const ids = new Set(value.segments.map(segment => segment.id));
    if (value.links.some(link => !ids.has(link.from) || !ids.has(link.to))) throw new Error('History links reference a missing segment.');
    return projectQueue(root, async () => { await this.assertProject(root); for(const segment of value.segments)await this.validateSegmentReferences(root,segment); invalidateProject(root); await documentTransaction(root, () => this.restoreProjectHistoryUnlocked(root, value)); return this.loadProject(root); });
  }
  async deleteProject(workspace: string, root: string): Promise<void> {
    return projectQueue(root, async () => { await this.deleteProjectUnlocked(workspace, root); invalidateProject(root, true); });
  }

  private get preferencesPath(): string { return path.join(this.appDataPath, 'preferences.json'); }

  private async legacyWorkspaceTaxonomies(workspacePath: string): Promise<ProjectTaxonomy[]> {
    const root = path.join(workspacePath, 'projects');
    const taxonomies: ProjectTaxonomy[] = [];
    try {
      for (const entry of await fs.readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
        const project = await readJson<ProjectRecord | null>(path.join(root, entry.name, 'project.json'), null);
        if (project?.taxonomy) taxonomies.push(project.taxonomy);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return taxonomies;
  }

  private async writeSegmentArtifacts(folder: string, segment: Segment, links?: SegmentLink[], onlyMissing = false): Promise<void> {
    const writeText = async (name: string, value: string) => { const target = path.join(folder, name); if (!onlyMissing || !(await exists(target))) await atomicWrite(target, value); };
    const writeData = async (name: string, value: unknown) => { const target = path.join(folder, name); if (!onlyMissing || !(await exists(target))) await writeJson(target, value); };
    for(const relative of ['sources','clips','conversation','notes/audio'])await ensureDocumentDirectory(await safePath(folder,path.join(folder,relative)));
    await writeText('transcript.md', `# Transcript excerpt\n\nTime: ${segmentTime(segment.start)}–${segmentTime(segment.end)}\n\n${segment.transcriptSnapshot || '_No transcript text was captured for this range._'}\n`);
    await writeData('sources.json', segment.sources); await writeData('clips.json', segment.clips);
    if (links) await writeData('links.json', links);
    await writeText('README.md', `# ${segmentDisplayLabel(segment)} (${segment.id}) — ${segment.title}\n\nThis folder contains all portable data for this research segment. The directory name and \`${segment.id}\` remain the permanent internal identity.\n\n- \`segment.json\` — visible label, title, time range, status, tags, and manifest\n- \`transcript.md\` — complete transcript excerpt for the selected range\n- \`notes.md\` — research notes\n- \`sources.json\` and \`sources/\` — source manifest and copied files\n- \`clips.json\` and \`clips/\` — exported clip manifest and new segment clips\n- \`links.json\` — relationships to other segments\n- \`conversation/conversation.json\` — provider-neutral Research Chat metadata\n- \`conversation/messages.jsonl\` — canonical portable Research Chat history\n- \`conversation/provider.json\` — safe provider and native-session metadata (never credentials)\n\nLegacy \`codex*.json\` and logs may remain after a non-destructive migration.\n`);
  }

  async getPreferences(): Promise<Preferences> {
    const saved = await readJson<Partial<Preferences>>(this.preferencesPath, {});
    let taxonomy = normaliseProjectTaxonomy(saved.taxonomy);
    let taxonomyMigrationVersion = saved.taxonomyMigrationVersion;
    if (taxonomyMigrationVersion !== 1 && saved.workspacePath) {
      taxonomy = mergeProjectTaxonomies(taxonomy, ...(await this.legacyWorkspaceTaxonomies(saved.workspacePath)));
      taxonomyMigrationVersion = 1;
      await writeJson(this.preferencesPath, { ...DEFAULT_PREFERENCES, ...saved, taxonomy, taxonomyMigrationVersion, aiProviders: { ...DEFAULT_PREFERENCES.aiProviders, ...(saved.aiProviders ?? {}) } });
    }
    return { ...DEFAULT_PREFERENCES, ...saved, taxonomy, taxonomyMigrationVersion, aiProviders: { ...DEFAULT_PREFERENCES.aiProviders, ...(saved.aiProviders ?? {}) } };
  }

  async savePreferences(patch: Partial<Preferences>): Promise<Preferences> {
    const copy = structuredClone(patch);
    if (copy.taxonomy) { copy.taxonomy = normaliseProjectTaxonomy(copy.taxonomy); copy.taxonomyMigrationVersion = 1; }
    return serial('preferences:' + this.preferencesPath, async () => {
      const current = await this.getPreferences(); const next = { ...current, ...copy };
      await writeJson(this.preferencesPath, next); return next;
    });
  }

  async initializeWorkspace(workspacePath: string): Promise<void> {
    const applicationRoot = path.join(workspacePath, '.claimspan');
    const legacyRoot = path.join(workspacePath, '.research-timeline');
    if (!(await exists(applicationRoot)) && await exists(legacyRoot)) await fs.rename(legacyRoot, applicationRoot);
    await ensureDir(path.join(applicationRoot, 'runtime'));
    await ensureDir(path.join(applicationRoot, 'models'));
    await ensureDir(path.join(workspacePath, 'projects'));
    await recoverInterruptedImports(workspacePath);
    const descriptor = path.join(applicationRoot, 'workspace.json');
    const workspace = await readJson<Record<string, unknown>>(descriptor, { version: 1, createdAt: new Date().toISOString() });
    await writeJson(descriptor, { ...workspace, application: 'claimspan' });
    // Overlapping callers (Settings diagnostics, project list, Matrix load)
    // must not reopen or unlink each other's probes. Windows may also keep a
    // just-unlinked name delete-pending after the operation has returned.
    const probe = path.join(applicationRoot, `.write-test-${process.pid}-${randomUUID()}`);
    const handle = await fs.open(probe, 'wx');
    try { await handle.writeFile('ok'); }
    finally {
      try { await handle.close(); }
      finally { await fs.unlink(probe); }
    }
  }

  async listProjects(workspacePath: string): Promise<ProjectRecord[]> {
    await this.initializeWorkspace(workspacePath);
    const root = path.join(workspacePath, 'projects');
    await ensureDir(root);
    const entries = await fs.readdir(root, { withFileTypes: true });
    const projects = await Promise.all(entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map(async (entry) => {
      const projectPath = path.join(root, entry.name);
      if(await exists(path.join(projectPath,'.importing')))return null;
      const record = await readJson<ProjectRecord | null>(path.join(projectPath, 'project.json'), null);
      return record ? { ...record, path: projectPath } : null;
    }));
    return projects.filter((item): item is ProjectRecord => Boolean(item)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private async matricesRoot(workspacePath: string): Promise<string> {
    await this.initializeWorkspace(workspacePath);
    const root = await safePath(workspacePath, path.join(workspacePath, '.claimspan', 'matrices'));
    await ensureDir(root);
    return root;
  }

  private async matrixFile(workspacePath: string, matrixId: string): Promise<string> {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(matrixId)) throw new Error('Invalid Evidence Matrix ID.');
    return safePath(await this.matricesRoot(workspacePath), path.join(await this.matricesRoot(workspacePath), `${matrixId}.json`));
  }

  private async matrixAttachmentsRoot(workspacePath: string, matrixId: string): Promise<string> {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(matrixId)) throw new Error('Invalid Evidence Matrix ID.');
    const root = await safePath(workspacePath, path.join(workspacePath, '.claimspan', 'matrix-attachments', matrixId));
    return root;
  }

  private async matrixAttachmentPath(workspacePath: string, matrixId: string, attachment: MatrixAttachment): Promise<string | null> {
    if (attachment.storage === 'external') return attachment.externalPath && path.isAbsolute(attachment.externalPath) ? attachment.externalPath : null;
    if (!attachment.managedPath) return null;
    const root = await this.matrixAttachmentsRoot(workspacePath, matrixId);
    return safePath(root, path.join(root, ...attachment.managedPath.split('/')));
  }

  private async refreshMatrixAttachments(workspacePath: string, matrix: EvidenceMatrix): Promise<EvidenceMatrix> {
    const attachments = await Promise.all(matrix.attachments.map(async (attachment) => {
      try {
        const file = await this.matrixAttachmentPath(workspacePath, matrix.id, attachment);
        if (!file) return { ...attachment, missing: true };
        const stat = await fs.stat(file);
        return { ...attachment, missing: !stat.isFile() };
      } catch { return { ...attachment, missing: true }; }
    }));
    return { ...matrix, attachments };
  }

  async addMatrixAttachments(workspacePath: string, matrixId: string, entries: MatrixAttachmentImportEntry[], storageMode: MatrixAttachmentStorage): Promise<EvidenceMatrixBundle> {
    if (!entries.length) return this.loadEvidenceMatrix(workspacePath, matrixId);
    const file = await this.matrixFile(workspacePath, matrixId);
    return this.matrixTransaction(workspacePath, matrixId, file, async () => {
      const raw = await readJson<EvidenceMatrix | null>(file, null); if (!raw) throw new Error('Evidence Matrix was not found.');
      let matrix = normaliseEvidenceMatrix(raw); const now = new Date().toISOString();
      try {
        for (const entry of entries) {
          const sourcePath = await fs.realpath(entry.path); const stat = await fs.stat(sourcePath);
          if (!stat.isFile()) throw new Error('Only regular files can be attached to an Evidence Matrix.');
          const detected = matrixAttachmentType(sourcePath); const identity = await sourceIdentity(sourcePath); const id = `attachment-${randomUUID()}`;
          const originalName = path.basename(sourcePath); const attachment: MatrixAttachment = {
            id, kind: detected.kind, storage: storageMode, originalName, mimeType: detected.mimeType, sizeBytes: identity.sizeBytes,
            modifiedAt: stat.mtime.toISOString(), fingerprint: identity.fingerprint, missing: false, createdAt: now, updatedAt: now
          };
          if (storageMode === 'external') attachment.externalPath = sourcePath;
          else {
            const root = await this.matrixAttachmentsRoot(workspacePath, matrix.id); await ensureDir(root);
            const folder = await safePath(root, path.join(root, id));
            await this.stageMatrixAssetCleanup(file, [{ path: id, directory: true }]);
            await fs.mkdir(folder, { recursive: false });
            const filename = portableName(originalName); const target = await safePath(folder, path.join(folder, filename)); const partial = await safePath(folder, path.join(folder, `.${filename}.${randomUUID()}.partial`));
            try { await fs.copyFile(sourcePath, partial); await fs.rename(partial, target); } catch (error) { await fs.rm(partial, { force: true }); throw error; }
            attachment.managedPath = path.posix.join(id, filename);
          }
          matrix = { ...matrix, attachments: [...matrix.attachments, attachment] };
          matrix = addAttachmentNode(matrix, attachment, freeMatrixNodePosition(matrix, { x: entry.x, y: entry.y }, 320, 210));
        }
        matrix.updatedAt = now; matrix.revision = (matrix.revision ?? 0) + 1; validateEvidenceMatrix(matrix);
        await atomicWrite(file, JSON.stringify(matrix, null, 2) + '\n');
      } catch (error) {
        await this.recoverMatrixAssets(workspacePath, matrixId, file);
        throw error;
      }
      return this.loadEvidenceMatrix(workspacePath, matrixId);
    });
  }

  async previewMatrixAttachment(workspacePath: string, matrixId: string, attachmentId: string): Promise<MatrixAttachmentPreview> {
    const raw = await readJson<EvidenceMatrix | null>(await this.matrixFile(workspacePath, matrixId), null); if (!raw) throw new Error('Evidence Matrix was not found.');
    const matrix = normaliseEvidenceMatrix(raw); const attachment = matrix.attachments.find((item) => item.id === attachmentId); if (!attachment) throw new Error('Matrix attachment was not found.');
    try {
      const file = await this.matrixAttachmentPath(workspacePath, matrixId, attachment); if (!file) return { attachment: { ...attachment, missing: true }, error: 'The attachment file is unavailable.' };
      const stat = await fs.stat(file); if (!stat.isFile()) throw new Error('The attachment is not a regular file.');
      return await previewAttachmentFile(file, attachment);
    } catch (error) { return { attachment: { ...attachment, missing: true }, error: error instanceof Error ? error.message : String(error) }; }
  }

  async getMatrixAttachmentPath(workspacePath: string, matrixId: string, attachmentId: string): Promise<string> {
    const raw = await readJson<EvidenceMatrix | null>(await this.matrixFile(workspacePath, matrixId), null); if (!raw) throw new Error('Evidence Matrix was not found.');
    const matrix = normaliseEvidenceMatrix(raw); const attachment = matrix.attachments.find((item) => item.id === attachmentId); if (!attachment) throw new Error('Matrix attachment was not found.');
    const file = await this.matrixAttachmentPath(workspacePath, matrixId, attachment); if (!file) throw new Error('The attachment file is unavailable.');
    const stat = await fs.stat(file); if (!stat.isFile()) throw new Error('The attachment file is missing.');
    return file;
  }

  async relocateMatrixAttachment(workspacePath: string, matrixId: string, attachmentId: string, selectedPath: string): Promise<EvidenceMatrixBundle> {
    const file = await this.matrixFile(workspacePath, matrixId);
    return this.matrixTransaction(workspacePath, matrixId, file, async () => {
      const raw = await readJson<EvidenceMatrix | null>(file, null); if (!raw) throw new Error('Evidence Matrix was not found.');
      const matrix = normaliseEvidenceMatrix(raw); const index = matrix.attachments.findIndex((item) => item.id === attachmentId); if (index < 0) throw new Error('Matrix attachment was not found.');
      const canonical = await fs.realpath(selectedPath); const stat = await fs.stat(canonical); if (!stat.isFile()) throw new Error('Only regular files can be attached.');
      const detected = matrixAttachmentType(canonical); const previous = matrix.attachments[index]; if (detected.kind !== previous.kind) throw new Error(`Choose another ${previous.kind} file for this attachment.`);
      const identity = await sourceIdentity(canonical); let replacement: string | undefined; let oldManaged: string | null = null;
      try {
        let updated: MatrixAttachment;
        if (previous.storage === 'managed') {
          oldManaged = await this.matrixAttachmentPath(workspacePath, matrixId, previous);
          const root = await this.matrixAttachmentsRoot(workspacePath, matrixId); const folder = await safePath(root, path.join(root, attachmentId)); await ensureDir(folder);
          const replacementName = `${randomUUID().slice(0, 8)}-${portableName(path.basename(canonical))}`; replacement = await safePath(folder, path.join(folder, replacementName)); const partial = await safePath(folder, path.join(folder, `.${replacementName}.partial`));
          await this.stageMatrixAssetCleanup(file, [...(previous.managedPath ? [previous.managedPath] : []), path.posix.join(attachmentId, replacementName), path.posix.join(attachmentId, `.${replacementName}.partial`)].map(path => ({ path, directory: false })));
          try { await fs.copyFile(canonical, partial); await fs.rename(partial, replacement); } catch (error) { await fs.rm(partial, { force: true }); throw error; }
          updated = { ...previous, storage: 'managed', externalPath: undefined, managedPath: path.posix.join(attachmentId, replacementName), originalName: path.basename(canonical), mimeType: detected.mimeType, sizeBytes: identity.sizeBytes, modifiedAt: stat.mtime.toISOString(), fingerprint: identity.fingerprint, missing: false, updatedAt: new Date().toISOString() };
        } else updated = { ...previous, storage: 'external', externalPath: canonical, managedPath: undefined, originalName: path.basename(canonical), mimeType: detected.mimeType, sizeBytes: identity.sizeBytes, modifiedAt: stat.mtime.toISOString(), fingerprint: identity.fingerprint, missing: false, updatedAt: new Date().toISOString() };
        matrix.attachments[index] = updated; matrix.updatedAt = updated.updatedAt; matrix.revision = (matrix.revision ?? 0) + 1; validateEvidenceMatrix(matrix); await atomicWrite(file, JSON.stringify(matrix, null, 2) + '\n');
        if (replacement && oldManaged && oldManaged !== replacement) await fs.rm(oldManaged, { force: true });
      } catch (error) { await this.recoverMatrixAssets(workspacePath, matrixId, file); throw error; }
      return this.loadEvidenceMatrix(workspacePath, matrixId);
    });
  }

  async removeMatrixAttachment(workspacePath: string, matrixId: string, attachmentId: string): Promise<EvidenceMatrixBundle> {
    const file = await this.matrixFile(workspacePath, matrixId); let managedFolder: string | undefined;
    return this.matrixTransaction(workspacePath, matrixId, file, async () => {
      const raw = await readJson<EvidenceMatrix | null>(file, null); if (!raw) throw new Error('Evidence Matrix was not found.');
      const matrix = normaliseEvidenceMatrix(raw); const attachment = matrix.attachments.find((item) => item.id === attachmentId); if (!attachment) throw new Error('Matrix attachment was not found.');
      if (attachment.storage === 'managed') managedFolder = await safePath(await this.matrixAttachmentsRoot(workspacePath, matrixId), path.join(await this.matrixAttachmentsRoot(workspacePath, matrixId), attachmentId));
      const removedNodes = new Set(matrix.nodes.filter((node) => node.attachmentId === attachmentId || node.source?.attachmentId === attachmentId).map((node) => node.id));
      const next: EvidenceMatrix = { ...removeMatrixGraphItems(matrix, { nodeIds: removedNodes }), attachments: matrix.attachments.filter((item) => item.id !== attachmentId), updatedAt: new Date().toISOString(), revision: (matrix.revision ?? 0) + 1 };
      if (managedFolder) await this.stageMatrixAssetCleanup(file, [{ path: attachmentId, directory: true }]);
      validateEvidenceMatrix(next); await atomicWrite(file, JSON.stringify(next, null, 2) + '\n');
      if (managedFolder) await fs.rm(managedFolder, { recursive: true, force: true });
      return this.loadEvidenceMatrix(workspacePath, matrixId);
    });
  }

  async installImportedEvidenceMatrix(workspacePath: string, matrix: EvidenceMatrix, includedFiles: Map<string, string>): Promise<EvidenceMatrixBundle> {
    const file = await this.matrixFile(workspacePath, matrix.id);
    return this.matrixTransaction(workspacePath, matrix.id, file, async () => {
    if (await exists(file)) throw new Error('An Evidence Matrix with this ID already exists.');
    const root = await this.matrixAttachmentsRoot(workspacePath, matrix.id); const value = normaliseEvidenceMatrix(structuredClone(matrix));
    value.revision = 0;
    try {
      for (let index = 0; index < value.attachments.length; index++) {
        const attachment = value.attachments[index]; const source = includedFiles.get(attachment.id);
        if (!source) { value.attachments[index] = { ...attachment, storage: 'external', externalPath: undefined, managedPath: undefined, missing: true, updatedAt: new Date().toISOString() }; continue; }
        const folder = await safePath(root, path.join(root, attachment.id));
        if (await exists(folder)) throw new Error('Unregistered attachment directory already exists; preserved for recovery.');
        await this.stageMatrixAssetCleanup(file, [{ path: attachment.id, directory: true }]);
        await ensureDir(folder); const filename = portableName(attachment.originalName); const target = await safePath(folder, path.join(folder, filename)); const partial = await safePath(folder, path.join(folder, `.${filename}.${randomUUID()}.partial`));
        try { await fs.copyFile(source, partial); await fs.rename(partial, target); } catch (error) { await fs.rm(partial, { force: true }); throw error; }
        value.attachments[index] = { ...attachment, storage: 'managed', externalPath: undefined, managedPath: path.posix.join(attachment.id, filename), missing: false, updatedAt: new Date().toISOString() };
      }
      validateEvidenceMatrix(value); await atomicWrite(file, JSON.stringify(value, null, 2) + '\n');
    } catch (error) { await this.recoverMatrixAssets(workspacePath, matrix.id, file); throw error; }
    return this.loadEvidenceMatrix(workspacePath, value.id);
    });
  }

  async listEvidenceMatrices(workspacePath: string): Promise<EvidenceMatrixSummary[]> {
    const root = await this.matricesRoot(workspacePath);
    const entries = await fs.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !/^[A-Za-z0-9_-]+\.json\.assets-pending$/.test(entry.name)) continue;
      const id = entry.name.slice(0, -'.json.assets-pending'.length);
      await this.matrixTransaction(workspacePath, id, await this.matrixFile(workspacePath, id), async () => undefined);
    }
    const matrices = await Promise.all(entries.filter((entry) => entry.isFile() && /^[A-Za-z0-9_-]+\.json$/.test(entry.name)).map(async (entry) => {
      try {
        const value = normaliseEvidenceMatrix(await readJson<EvidenceMatrix>(path.join(root, entry.name), emptyEvidenceMatrix()));
        validateEvidenceMatrix(value);
        return { id: value.id, name: value.name, description: value.description, scope: value.scope, projectCount: value.projects.length, attachmentCount: value.attachments.length, nodeCount: value.nodes.length, updatedAt: value.updatedAt } satisfies EvidenceMatrixSummary;
      } catch { return null; }
    }));
    return matrices.filter((item): item is EvidenceMatrixSummary => Boolean(item)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createEvidenceMatrix(workspacePath: string, name: string, description: string): Promise<EvidenceMatrixBundle> {
    const matrix = emptyEvidenceMatrix(name, description);
    validateEvidenceMatrix(matrix);
    const file = await this.matrixFile(workspacePath, matrix.id);
    await atomicWrite(file, JSON.stringify(matrix, null, 2) + '\n');
    return { matrix, projects: [] };
  }

  private async loadMatrixProjectSnapshot(project: ProjectRecord): Promise<MatrixProjectSnapshot> {
    try {
      // Matrix -> project is the lock order; read the entire source revision after recovery.
      return await projectQueue(project.path, async () => {
      await recoverDocuments(project.path);
      const current = await readJson<ProjectRecord | null>(await safePath(project.path, path.join(project.path, 'project.json')), null);
      if (!current) throw new Error('The referenced project is no longer present.');
      validateProject(current);
      if (current.id !== project.id) throw new Error('The referenced project identity changed.');
      const research = normaliseResearchWorkspace(await readJson<ResearchWorkspace | null>(path.join(project.path, 'research.json'), null));
      validateResearchWorkspace(research);
      const transcript = await readJson<Transcript | null>(path.join(project.path, 'transcript', 'transcript.json'), null);
      if (transcript) validateTranscript(transcript);
      const entries = await fs.readdir(path.join(project.path, 'segments'), { withFileTypes: true }).catch(() => []);
      const segments: Segment[] = []; const notes: Record<string, string> = {}; const chatMessages: MatrixProjectSnapshot['chatMessages'] = [];
      for (let offset = 0; offset < entries.length; offset += 24) {
        const loaded = await Promise.all(entries.slice(offset, offset + 24).filter((entry) => entry.isDirectory() && /^SEG-\d+$/.test(entry.name)).map(async (entry) => {
          const segment = await readJson<Segment | null>(path.join(project.path, 'segments', entry.name, 'segment.json'), null);
          if (!segment) return null; validateSegment(segment, entry.name);
          const messages = await readOptionalText(path.join(project.path, 'segments', entry.name, 'conversation', 'messages.jsonl')).then((raw) => raw ? parseMessages(raw) : []).catch(() => []);
          return { segment, note: await readOptionalText(path.join(project.path, 'segments', entry.name, 'notes.md')), messages };
        }));
        for (const item of loaded) if (item) { segments.push(item.segment); notes[item.segment.id] = item.note; chatMessages.push(...item.messages.map((message) => ({ segmentId: item.segment.id, message }))); }
      }
      return { project: { id: current.id, name: current.name, description: current.description, updatedAt: current.updatedAt, path: project.path }, available: true, segments, notes, chatMessages, transcript, cases: research.cases, artifacts: research.artifacts, events: research.events };
      });
    } catch (error) {
      return { project: { id: project.id, name: project.name, description: project.description, updatedAt: project.updatedAt, path: project.path }, available: false, missingReason: String(error), segments: [], notes: {}, chatMessages: [], transcript: null, cases: [], artifacts: [], events: [] };
    }
  }

  async loadEvidenceMatrix(workspacePath: string, matrixId: string): Promise<EvidenceMatrixBundle> {
    const file = await this.matrixFile(workspacePath, matrixId);
    return this.matrixTransaction(workspacePath, matrixId, file, () => this.loadEvidenceMatrixLocked(workspacePath, matrixId, file));
  }

  private async loadEvidenceMatrixLocked(workspacePath: string, matrixId: string, file: string): Promise<EvidenceMatrixBundle> {
    const raw = await readJson<EvidenceMatrix | null>(file, null);
    if (!raw) throw new Error('Evidence Matrix was not found.');
    const matrix = await this.refreshMatrixAttachments(workspacePath, normaliseEvidenceMatrix(raw)); validateEvidenceMatrix(matrix);
    const available = await this.listProjects(workspacePath);
    matrix.projects = matrixProjectReferences(matrix.scope, available, matrix.projects);
    const byId = new Map(available.map((project) => [project.id, project]));
    const projects: MatrixProjectSnapshot[] = [];
    const hydratedReferences = [];
    for (const reference of matrix.projects) {
      const project = byId.get(reference.projectId);
      if (!project) {
        projects.push({ project: { id: reference.projectId, name: reference.name, description: '', updatedAt: reference.snapshotUpdatedAt ?? reference.addedAt, path: '' }, available: false, missingReason: 'The referenced project is not present in this workspace.', segments: [], notes: {}, chatMessages: [], transcript: null, cases: [], artifacts: [], events: [] });
        hydratedReferences.push({ ...reference, projectPath: '' });
      } else {
        const snapshot = await this.loadMatrixProjectSnapshot(project);
        projects.push(snapshot);
        hydratedReferences.push({ ...reference, projectPath: project.path, name: snapshot.project.name, snapshotUpdatedAt: snapshot.project.updatedAt });
      }
    }
    return { matrix: { ...matrix, projects: hydratedReferences }, projects };
  }

  async saveEvidenceMatrix(workspacePath: string, matrix: EvidenceMatrix): Promise<EvidenceMatrixBundle> {
    const value = normaliseEvidenceMatrix(structuredClone(matrix)); validateEvidenceMatrix(value);
    const file = await this.matrixFile(workspacePath, value.id);
    return this.matrixTransaction(workspacePath, value.id, file, async () => {
    const stored = await readJson<EvidenceMatrix | null>(file, null);
    if (!stored) throw new Error('Evidence Matrix was not found.');
    validateEvidenceMatrix(normaliseEvidenceMatrix(stored));
    if ((value.revision ?? 0) !== (stored.revision ?? 0)) throw new Error('Evidence Matrix revision conflict: another operation changed this Matrix. Your unsaved draft was not written over the newer evidence.');
    value.revision = (stored.revision ?? 0) + 1;
    const trustedAttachments = normaliseEvidenceMatrix(stored).attachments;
    const trustedIds = new Set(trustedAttachments.map((item) => item.id));
    if (value.nodes.some((node) => node.attachmentId && !trustedIds.has(node.attachmentId) || node.source?.attachmentId && !trustedIds.has(node.source.attachmentId))) throw new Error('Matrix node references an unapproved attachment.');
    value.attachments = trustedAttachments;
    const workspaceProjects = await this.listProjects(workspacePath);
    if (value.scope.kind === 'workspace' && !value.scope.includeFutureProjects && value.scope.projectIds.length === 0 && value.projects.length > 0) value.scope = { ...value.scope, projectIds: value.projects.map((reference) => reference.projectId) };
    value.projects = matrixProjectReferences(value.scope, workspaceProjects, value.projects);
    value.updatedAt = new Date().toISOString();
    validateEvidenceMatrix(value);
    await atomicWrite(file, JSON.stringify(value, null, 2) + '\n');
    return this.loadEvidenceMatrix(workspacePath, value.id);
    });
  }

  async deleteEvidenceMatrix(workspacePath: string, matrixId: string): Promise<void> {
    const file = await this.matrixFile(workspacePath, matrixId);
    const attachments = await this.matrixAttachmentsRoot(workspacePath, matrixId);
    await this.matrixTransaction(workspacePath, matrixId, file, async () => {
      const raw = await readJson<EvidenceMatrix | null>(file, null);
      if (raw) {
        validateEvidenceMatrix(normaliseEvidenceMatrix(raw));
        await this.stageMatrixAssetCleanup(file, (raw.attachments ?? []).filter(item => item.storage === 'managed').map(item => ({ path: item.id, directory: true })));
      }
      await fs.rm(file, { force: true }); await fs.rm(attachments, { recursive: true, force: true });
      await this.recoverMatrixAssets(workspacePath, matrixId, file);
    });
  }

  private async stageMatrixAssetCleanup(file: string, entries: Array<{ path: string; directory: boolean }>): Promise<void> {
    const journal = file + '.assets-pending';
    const pending = await readJson<Array<{ path: string; directory: boolean }>>(journal, []);
    await writeJson(journal, [...pending, ...entries]);
  }

  private async recoverMatrixAssets(workspacePath: string, matrixId: string, file: string): Promise<void> {
    const journal = file + '.assets-pending';
    const pending = await readJson<Array<{ path: string; directory: boolean }> | null>(journal, null);
    if (!pending) return;
    if (!Array.isArray(pending) || pending.length > 100_000) throw new Error('Invalid Matrix asset recovery journal.');
    const raw = await readJson<EvidenceMatrix | null>(file, null);
    if (raw) validateEvidenceMatrix(normaliseEvidenceMatrix(raw));
    const root = await this.matrixAttachmentsRoot(workspacePath, matrixId);
    // Only exact paths recorded by an import/removal/replacement may be reclaimed.
    // Unregistered legacy files are never scanned or removed. Validate the ENTIRE
    // journal before any mutation and retain every path in the committed registry.
    const targets = await Promise.all(pending.map(async entry => {
      if (!entry || typeof entry.path !== 'string' || typeof entry.directory !== 'boolean' || entry.path.includes('\\') || !/^[A-Za-z0-9_-]{1,160}(\/[^/]+)?$/.test(entry.path) || entry.path.split('/').some(part => part === '.' || part === '..') || entry.directory !== !entry.path.includes('/')) throw new Error('Unsafe Matrix asset recovery path.');
      return { ...entry, target: await safePath(root, path.join(root, entry.path)) };
    }));
    const kept = (raw?.attachments ?? []).filter(item => item.storage === 'managed' && item.managedPath).map(item => item.managedPath!);
    for (const entry of targets) {
      if (kept.some(file => file === entry.path || entry.directory && file.startsWith(entry.path + '/'))) continue;
      await fs.rm(entry.target, { recursive: entry.directory, force: true });
    }
    await fs.rm(journal, { force: true });
    await fs.rmdir(root).catch(error => { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; });
  }

  private matrixTransaction<T>(workspacePath: string, matrixId: string, file: string, work: () => Promise<T>): Promise<T> {
    return matrixLock(file, async () => { await this.recoverMatrixAssets(workspacePath, matrixId, file); return work(); });
  }

  private async deleteProjectUnlocked(workspacePath: string, projectPath: string): Promise<void> {
    await this.initializeWorkspace(workspacePath);
    const projectsRoot = path.resolve(workspacePath, 'projects');
    const candidate = path.resolve(projectPath);
    if (path.dirname(candidate) !== projectsRoot) throw new Error('Refusing to delete a folder outside this workspace project list.');

    const [projectsRootReal, candidateStat, candidateReal] = await Promise.all([
      fs.realpath(projectsRoot),
      fs.lstat(candidate).catch(() => null),
      fs.realpath(candidate).catch(() => null)
    ]);
    if (!candidateStat?.isDirectory() || candidateStat.isSymbolicLink() || !candidateReal || path.dirname(candidateReal) !== projectsRootReal) {
      throw new Error('Refusing to delete an invalid or linked project folder.');
    }
    const project = await readJson<ProjectRecord | null>(path.join(candidate, 'project.json'), null);
    if (!project?.id) throw new Error('This folder does not contain a valid claimspan project.');

    invalidateProject(candidate, true);
    await fs.rm(candidate, { recursive: true, force: false });
    const preferences = await this.getPreferences();
    await this.savePreferences({ recentProjects: preferences.recentProjects.filter((item) => path.resolve(item) !== candidate) });
  }

  private slugify(name: string): string { return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'research-project'; }

  async createProject(workspacePath: string, name: string, description: string): Promise<ProjectRecord> {
    const base = this.slugify(name);
    let slug = base;
    let suffix = 2;
    await ensureDir(path.join(workspacePath, 'projects'));
    if (!/^(?!con$|prn$|aux$|nul$|com[0-9]$|lpt[0-9]$)/i.test(slug)) slug = 'project-' + slug;
    while (true) { try { await fs.mkdir(path.join(workspacePath, 'projects', slug)); break; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; slug = `${base}-${suffix++}`; } }
    const projectPath = path.join(workspacePath, 'projects', slug); activateProject(projectPath);
    for (const folder of ['media', 'transcript', 'segments', 'clips', 'cache/proxy', 'cache/waveform', 'cache/thumbnails', 'cache/transcription', 'cache/media-index', 'cache/temp', 'exports', '.trash']) await ensureDir(path.join(projectPath, folder));
    const now = new Date().toISOString();
    const project: ProjectRecord = {
      version: 3, id: randomUUID(), name: name.trim(), slug, description: description.trim(), createdAt: now, updatedAt: now, path: projectPath,
      lanes: [], ai: { provider: 'none' }, uiState: { zoom: 18, scrollLeft: 0, playhead: 0, expandedTranscript: false }
    };
    await writeJson(path.join(projectPath, 'project.json'), project);
    await writeJson(path.join(projectPath, 'links.json'), []);
    await writeJson(path.join(projectPath, 'research.json'), emptyResearchWorkspace());
    await atomicWrite(path.join(projectPath, 'RESEARCH_CONTEXT.md'), '');
    const prefs = await this.getPreferences();
    await this.savePreferences({ recentProjects: [projectPath, ...prefs.recentProjects.filter((item) => item !== projectPath)].slice(0, 12) });
    return project;
  }

  private async loadProjectUnlocked(projectPath: string): Promise<ProjectBundle> {
    const project = await readJson<ProjectRecord | null>(path.join(projectPath, 'project.json'), null);
    if (!project) throw new Error('This folder does not contain a claimspan project.');
    validateProject(project);
    project.path = projectPath;
    const warnings: string[] = []; const reservedSegmentIds: string[] = []; let researchWarning = false;
    let source = await readJson<SourceRecord | null>(await safePath(projectPath,path.join(projectPath, 'media', 'source.json')), null);
    if (source) {
      validateSource(source);
      try {
      const available = Boolean(source.path) && await exists(source.path);
      source = normaliseSourceRecord({ ...source, originalFilename: source.originalFilename ?? path.basename(source.originalPath || source.path || 'source-media'), exists: available, url: available ? pathToFileURL(source.path).href : '' });
      if (!available) warnings.push('Source Media is missing or unavailable. Relink it to restore playback and media processing; research data remains available.');
      if (available) {
        const previousProxyStatus = source.proxy?.status;
        const identity = await sourceIdentity(source.path);
        const changed = Boolean(source.fingerprint && source.fingerprint !== identity.fingerprint);
        if (changed) {
          warnings.push('Source Media changed since it was imported. Disposable caches were invalidated; verify existing time-based research against the current file.');
          invalidateProject(projectPath);
          for (const folder of ['proxy', 'waveform', 'thumbnails', 'transcription', 'media-index', 'temp']) await fs.rm(await safePath(projectPath,path.join(projectPath, 'cache', folder)), { recursive: true, force: true });
          await fs.rm(path.join(projectPath, 'cache', 'waveform.json'), { force: true });
          for (const folder of ['proxy', 'waveform', 'thumbnails', 'transcription', 'media-index', 'temp']) await ensureDir(path.join(projectPath, 'cache', folder));
        }
        const proxyExists = !changed && await (await import('./media')).usableProxy(projectPath,{...source,...identity});
        const activeProxy = source.proxy?.status === 'building' && hasActiveProjectJob(projectPath, 'proxy');
        const interruptedProxy = source.proxy?.status === 'building' && !activeProxy;
        const legacyProxy = Boolean(source.proxy?.path && source.proxy.profileVersion !== 2);
        const proxyStatus: NonNullable<SourceRecord['proxy']>['status'] = changed || legacyProxy ? 'stale' : proxyExists ? 'ready' : activeProxy ? 'building' : source.proxy?.status === 'ready' || interruptedProxy ? 'failed' : source.proxy?.status ?? 'missing';
        const proxy = { ...(source.proxy ?? { path: '', url: '' }), status: proxyStatus ?? 'missing', sourceFingerprint: source.proxy?.sourceFingerprint, ...(interruptedProxy && !proxyExists ? { error: 'Proxy creation was interrupted. Rebuild the disposable proxy.' } : {}) };
        const active = selectPlaybackSource({ ...source, proxy }, source.playbackMode ?? 'auto', proxy.status === 'ready');
        source = normaliseSourceRecord({ ...source, ...identity, proxy, playbackActive: active, playbackUrl: active === 'proxy' ? proxy.url : source.url, waveformReady: changed ? false : source.waveformReady, thumbnails: changed ? [] : source.thumbnails, thumbnailFrames: changed ? [] : source.thumbnailFrames });
        if (changed || legacyProxy || interruptedProxy || previousProxyStatus === 'ready' && !proxyExists) await writeJson(path.join(projectPath, 'media', 'source.json'), source);
      }
      } catch (error) { warnings.push('Source media unavailable: ' + String(error)); source = normaliseSourceRecord({ ...source, exists: false, url: '', playbackActive: 'original', playbackUrl: '' }); }
    }
    const transcript = await readJson<Transcript | null>(await safePath(projectPath,path.join(projectPath, 'transcript', 'transcript.json')), null);
    const cacheJson = async <T>(file: string, fallback: T): Promise<T> => { try { return await readJson(file, fallback); } catch { return fallback; } };
    const waveform = await cacheJson<number[]>(path.join(projectPath, 'cache', 'waveform.json'), []);
    const waveformLevels: WaveformLevels = {
      overview: await cacheJson<number[]>(path.join(projectPath, 'cache', 'waveform', 'overview.json'), waveform),
      medium: await cacheJson<number[]>(path.join(projectPath, 'cache', 'waveform', 'medium.json'), waveform),
      detail: await cacheJson<number[]>(path.join(projectPath, 'cache', 'waveform', 'detail.json'), waveform)
    };
    const waveformMetadata = await cacheJson<{ version?: number; fingerprint?: string; duration?: number; sizes?: Record<string, number> } | null>(path.join(projectPath, 'cache', 'waveform', 'metadata.json'), null);
    const validWaveform = source && waveformMetadata?.version === WAVEFORM_CACHE_VERSION && waveformMetadata.fingerprint === source.fingerprint && waveformMetadata.duration === source.duration
      && Object.entries(waveformLevels).every(([key, values]) => Array.isArray(values) && values.length <= 192_000 && values.length === waveformMetadata.sizes?.[key] && values.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1));
    if (!validWaveform) {
      waveformLevels.overview = []; waveformLevels.medium = []; waveformLevels.detail = [];
      if (source?.waveformReady) { source = { ...source, waveformReady: false }; await writeJson(path.join(projectPath, 'media', 'source.json'), source); }
    }
    if (transcript) validateTranscript(transcript);
    const links = await readJson<SegmentLink[]>(await safePath(projectPath,path.join(projectPath, 'links.json')), []); validateLinks(links);
    const researchPath = await safePath(projectPath, path.join(projectPath, 'research.json'));
    const rawResearch = await readJson<ResearchWorkspace | null>(researchPath, null);
    let research = normaliseResearchWorkspace(rawResearch);
    validateResearchWorkspace(research);
    if (!rawResearch) await writeJson(researchPath, research);
    const segmentsRoot = path.join(projectPath, 'segments');
    await ensureDir(segmentsRoot);
    const entries = await fs.readdir(segmentsRoot, { withFileTypes: true });
    const segments: Segment[] = [];
    const notes: Record<string, string> = {};
    const orderedEntries = entries.filter((item) => item.isDirectory() && item.name.startsWith('SEG-')).sort((a, b) => a.name.localeCompare(b.name));
    reservedSegmentIds.push(...orderedEntries.map(entry => entry.name));
    for (let offset = 0; offset < orderedEntries.length; offset += 16) {
      const loaded = await Promise.all(orderedEntries.slice(offset, offset + 16).map(async entry => {
      const folder = await safePath(projectPath, path.join(segmentsRoot, entry.name));
      try {
      const segment = await readJson<Segment | null>(path.join(folder, 'segment.json'), null);
      if (!segment) throw new Error('Missing segment metadata.');
      validateSegment(segment, entry.name);
      segment.codex = await readJson(await safePath(projectPath,path.join(folder, 'codex.json')), segment.codex ?? { cwd: projectPath, status: 'disabled' }); validateSegment(segment,entry.name); await this.validateSegmentReferences(projectPath,segment);
      return { segment, note: await readOptionalText(await safePath(projectPath, path.join(folder, 'notes.md'))) };
      } catch (error) { researchWarning = true; warnings.push(entry.name + ': ' + String(error)); return null; }
      }));
      for (const item of loaded) if (item) { segments.push(item.segment); notes[item.segment.id] = item.note; }
    }
    for (const name of await fs.readdir(path.join(projectPath, '.trash')).catch(error => { if (error.code === 'ENOENT') return [] as string[]; throw error; })) { const id = name.match(/^(SEG-\d+)-/)?.[1]; if (id) reservedSegmentIds.push(id); }
    research = withMissingResearchSegments(research, new Set(segments.map(segment => segment.id)));
    if (JSON.stringify(rawResearch?.missingSegmentIds) !== JSON.stringify(research.missingSegmentIds)) await writeJson(researchPath, research);
    if (research.missingSegmentIds?.length) warnings.push(`Missing research source segments: ${research.missingSegmentIds.join(', ')}. Historical references and quotations were preserved; Undo can restore deleted sources.`);
    const lanes = researchWarning ? project.lanes : pruneUnusedSegmentLanes(project.lanes, segments);
    const ai = project.ai ?? { provider: segments.some((segment) => Boolean(segment.codex.threadId)) ? 'codex-cli' as const : 'none' as const };
    const projectNeedsMigration = project.version !== 3 || !project.ai;
    if (!researchWarning && (lanes !== project.lanes || projectNeedsMigration)) {
      const backup = await safePath(projectPath, path.join(projectPath, '.recovery', 'project-v' + project.version + '.json'));
      if (!(await exists(backup))) await atomicWrite(backup, await readText(path.join(projectPath, 'project.json'))); project.version = 3; project.lanes = lanes; project.ai = ai; await writeJson(path.join(projectPath, 'project.json'), project); }
    // Source availability is a view, not a reason to rewrite research while opening.
    if (!researchWarning) {
      const connected = linksBySegment(links);
      for (let offset = 0; offset < segments.length; offset += 16) {
        await Promise.all(segments.slice(offset, offset + 16).map(async segment => this.writeSegmentArtifacts(await safePath(projectPath, path.join(segmentsRoot, segment.id)), segment, connected.get(segment.id) ?? [], true)));
      }
    }
    return { project, source, transcript, waveform: waveformLevels.overview, waveformLevels, links, segments, notes, research, warnings, reservedSegmentIds };
  }

  private async saveProjectUnlocked(project: ProjectRecord): Promise<ProjectRecord> {
    const updated = { ...project, updatedAt: new Date().toISOString() };
    await writeJson(path.join(project.path, 'project.json'), updated);
    return updated;
  }

  private async restoreTrashedFile(projectPath: string, target: string): Promise<boolean> {
    const resolvedTarget = path.resolve(target);
    const projectRoot = path.resolve(projectPath);
    const relative = path.relative(projectRoot, resolvedTarget);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return false;
    if (await exists(resolvedTarget)) return true;
    const trash = path.join(projectPath, '.trash');
    const prefix = `${path.basename(resolvedTarget)}-`;
    const entries = await fs.readdir(trash, { withFileTypes: true }).catch(error => { if(error.code === 'ENOENT')return [];throw error; });
    const match = entries.filter((entry) => entry.isFile() && entry.name.startsWith(prefix)).sort((a, b) => a.name.localeCompare(b.name)).at(-1);
    if (!match) return false;
    await moveDocumentPath(projectPath, path.join(trash, match.name), resolvedTarget);
    return true;
  }

  private async restoreTrashedSegment(projectPath: string, segmentId: string): Promise<boolean> {
    const target = path.join(projectPath, 'segments', segmentId);
    if (await exists(target)) return true;
    const trash = path.join(projectPath, '.trash');
    const entries = await fs.readdir(trash, { withFileTypes: true }).catch(error => { if(error.code === 'ENOENT')return [];throw error; });
    const prefix = `${segmentId}-`;
    const match = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix)).sort((a, b) => a.name.localeCompare(b.name)).at(-1);
    if (!match) return false;
    await moveDocumentPath(projectPath, path.join(trash, match.name), target);
    return true;
  }

  private async moveSegmentToTrashUnlocked(projectPath: string, segmentId: string, trashName = segmentId + '-' + Date.now() + '-' + randomUUID()): Promise<void> {
    const source = await safePath(projectPath, path.join(projectPath, 'segments', segmentId));
    if (!(await exists(source))) return;
    const trash = await safePath(projectPath, path.join(projectPath, '.trash'));
    const target = await safePath(projectPath, path.join(trash, trashName));
    if (await exists(target)) throw new Error('Segment trash destination already exists.');
    await moveDocumentPath(projectPath, source, target);
  }

  private async recoverSegmentDeletions(projectPath: string): Promise<void> {
    const directory = await safePath(projectPath, path.join(projectPath, '.deletions'));
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries.filter(item => item.isFile() && /^[0-9a-f-]+\.json$/i.test(item.name)).sort((left, right) => left.name.localeCompare(right.name))) {
      const markerPath = await safePath(projectPath, path.join(directory, entry.name));
      const marker = await readJson<SegmentDeletionMarker | null>(markerPath, null);
      if (!marker || marker.version !== 1) throw new Error('Invalid interrupted segment deletion marker.');
      checkSegmentId(marker.segmentId);
      if (!new RegExp(`^${marker.segmentId}-\\d+-[0-9a-f-]+$`, 'i').test(marker.trashName)) throw new Error('Invalid segment deletion destination.');
      validateProject(marker.project);
      validateLinks(marker.links);
      const stored = await this.assertProject(projectPath);
      if (marker.project.id !== stored.id) throw new Error('Interrupted segment deletion belongs to another project.');
      const active = await safePath(projectPath, path.join(projectPath, 'segments', marker.segmentId));
      const trashed = await safePath(projectPath, path.join(projectPath, '.trash', marker.trashName));
      if (await exists(active) && await exists(trashed)) throw new Error('Interrupted segment deletion has conflicting active and trashed copies.');
      if (await exists(active)) await this.moveSegmentToTrashUnlocked(projectPath, marker.segmentId, marker.trashName);
      await documentTransaction(projectPath, async () => {
        await writeJson(path.join(projectPath, 'project.json'), { ...marker.project, path: projectPath });
        await this.saveLinksUnlocked(projectPath, marker.links);
        const researchPath = await safePath(projectPath, path.join(projectPath, 'research.json'));
        const research = normaliseResearchWorkspace(await readJson<ResearchWorkspace | null>(researchPath, null)); validateResearchWorkspace(research);
        await writeJson(researchPath, withMissingResearchSegments(research, await this.activeSegmentIds(projectPath)));
      });
      await fs.unlink(markerPath);
    }
  }

  private async restoreProjectHistoryUnlocked(projectPath: string, snapshot: ProjectHistorySnapshot): Promise<void> {
    const storedProject = await readJson<ProjectRecord | null>(path.join(projectPath, 'project.json'), null);
    if (!storedProject || storedProject.id !== snapshot.project.id) throw new Error('History snapshot does not belong to this project.');
    const desired = new Map<string, Segment>();
    for (const segment of snapshot.segments) {
      if (!/^SEG-\d+$/.test(segment.id) || desired.has(segment.id)) throw new Error('History snapshot contains an invalid segment identifier.');
      desired.set(segment.id, segment);
    }

    const segmentsRoot = path.join(projectPath, 'segments');
    await ensureDir(segmentsRoot);
    const active = await fs.readdir(segmentsRoot, { withFileTypes: true });
    for (const entry of active) {
      if (entry.isDirectory() && /^SEG-\d+$/.test(entry.name) && !desired.has(entry.name)) await this.moveSegmentToTrashUnlocked(projectPath, entry.name);
    }

    for (const segment of snapshot.segments) {
      const folder = path.join(segmentsRoot, segment.id);
      await this.restoreTrashedSegment(projectPath, segment.id);
      const restored = { ...segment, codex: { ...segment.codex, cwd: projectPath } };
      for (const clip of restored.clips) await this.restoreTrashedFile(projectPath, clip.path);
      await writeJson(path.join(folder, 'segment.json'), restored);
      await writeJson(path.join(folder, 'codex.json'), restored.codex);
      await this.writeSegmentArtifacts(folder, restored, snapshot.links.filter(link => link.from === restored.id || link.to === restored.id));
      await atomicWrite(path.join(folder, 'notes.md'), snapshot.notes[segment.id] ?? '');
    }

    const project = { ...snapshot.project, path: projectPath, updatedAt: new Date().toISOString() };
    await writeJson(path.join(projectPath, 'project.json'), project);
    // Every desired segment projection is already staged above. Do not enumerate
    // the old on-disk tree or reload until the complete journal has committed.
    await writeJson(path.join(projectPath, 'links.json'), snapshot.links);
    const researchPath = await safePath(projectPath, path.join(projectPath, 'research.json'));
    const research = normaliseResearchWorkspace(await readJson<ResearchWorkspace | null>(researchPath, null)); validateResearchWorkspace(research);
    await writeJson(researchPath, withMissingResearchSegments(research, new Set(desired.keys())));
  }

  async getProjectContext(projectPath: string): Promise<string> {
    await this.assertProject(projectPath);
    return readOptionalText(await safePath(projectPath, path.join(projectPath, 'RESEARCH_CONTEXT.md')));
  }

  private async saveSegmentUnlocked(projectPath: string, segment: Segment, notes?: string): Promise<Segment> {
    const folder = path.join(projectPath, 'segments', segment.id);
    await ensureDir(path.join(folder, 'sources'));
    const updated = { ...segment, codex: { ...segment.codex, cwd: projectPath }, updatedAt: new Date().toISOString() };
    await writeJson(path.join(folder, 'segment.json'), updated);
    await writeJson(path.join(folder, 'codex.json'), updated.codex);
    const links = await readJson<SegmentLink[]>(await safePath(projectPath,path.join(projectPath, 'links.json')), []); await this.writeSegmentArtifacts(folder, updated, links.filter(link => link.from === updated.id || link.to === updated.id));
    if (!(await exists(path.join(folder, 'notes.md')))) await atomicWrite(path.join(folder, 'notes.md'), notes ?? '');
    else if (notes !== undefined) await atomicWrite(path.join(folder, 'notes.md'), notes);
    return updated;
  }

  private async saveLinksUnlocked(projectPath: string, links: SegmentLink[], removedIds: ReadonlySet<string> = new Set()): Promise<void> {
    const previous = await readJson<SegmentLink[]>(path.join(projectPath, 'links.json'), []);
    validateLinks(previous);
    await writeJson(path.join(projectPath, 'links.json'), links);
    const root = path.join(projectPath, 'segments');
    const connected = linksBySegment(links), old = linksBySegment(previous);
    const affected = [...new Set([...old.keys(), ...connected.keys()])].filter(id => !removedIds.has(id) && JSON.stringify(old.get(id) ?? []) !== JSON.stringify(connected.get(id) ?? []));
    // A small edit updates only its endpoints, not every segment in the project.
    // The canonical graph and changed projections remain one journaled revision.
    for (let offset = 0; offset < affected.length; offset += 32) {
      await Promise.all(affected.slice(offset, offset + 32).map(async id => {
        const folder = await safePath(projectPath, path.join(root, id));
        if (await exists(folder)) await writeJson(path.join(folder, 'links.json'), connected.get(id) ?? []);
      }));
    }
  }
  async attachSource(projectPath: string, segmentId: string, sourcePath: string, copy: boolean): Promise<{ value: string; label: string }> {
    checkSegmentId(segmentId); return projectQueue(projectPath,async()=>{ await this.assertProject(projectPath);
    validateSegment(await readJson(await safePath(projectPath,path.join(projectPath,'segments',segmentId,'segment.json')),null),segmentId);
    const label = path.basename(sourcePath);
    if (!copy) return { value: sourcePath, label };
    const sourceRoot = await safePath(projectPath, path.join(projectPath, 'segments', segmentId, 'sources'));
    await ensureDir(sourceRoot);
    const staged = await safePath(projectPath, path.join(sourceRoot, `.claimspan-import-${randomUUID()}.partial`));
    try {
      const before = await fs.stat(sourcePath);
      if (!before.isFile()) throw new Error('Attached evidence must be a regular file.');
      await fs.copyFile(sourcePath, staged, (await import('node:fs')).constants.COPYFILE_EXCL);
      const after = await fs.stat(sourcePath);
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) throw new Error('Attached evidence changed while it was being copied. Attach it again.');
      const preferred = portableName(label); const extension = path.extname(preferred); const basename = path.basename(preferred, extension);
      for (let index = 1; index <= 10_000; index++) {
        const destination = await safePath(projectPath, path.join(sourceRoot, index === 1 ? preferred : `${basename}-${index}${extension}`));
        if (await exists(destination)) continue;
        await fs.rename(staged, destination);
        return { value: destination, label };
      }
      throw new Error('No available evidence filename could be allocated.');
    } finally { await fs.rm(staged, { force: true }).catch(() => undefined); }
    });
  }

  async previewSegmentAttachment(projectPath: string, segmentId: string, sourceId: string): Promise<MatrixAttachmentPreview> {
    checkSegmentId(segmentId); await this.assertProject(projectPath);
    const segment = await readJson<Segment | null>(await safePath(projectPath, path.join(projectPath, 'segments', segmentId, 'segment.json')), null); validateSegment(segment, segmentId);
    const source = segment.sources.find((item) => item.id === sourceId && item.kind === 'file'); if (!source) throw new Error('Segment attachment was not found.');
    const projectRoot = await fs.realpath(projectPath);
    const directory = await safePath(projectPath, path.join(projectPath, 'segments', segmentId, 'sources'));
    const file = await fs.realpath(source.value);
    const root = await fs.realpath(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const expectedRoot = path.join(projectRoot, 'segments', segmentId, 'sources');
    // Keep the resolved directory in the same project-owned slot, including through an alias.
    if (!root || path.relative(expectedRoot, root) !== '' || !file.startsWith(root + path.sep)) {
      throw new Error('Only managed files from this segment can be previewed inside claimspan.');
    }
    const stat = await fs.stat(file); if (!stat.isFile()) throw new Error('The segment attachment is missing.');
    const detected = matrixAttachmentType(file); const identity = await sourceIdentity(file); const timestamp = stat.mtime.toISOString();
    const attachment: MatrixAttachment = { id: source.id, kind: detected.kind, storage: 'managed', originalName: source.label || path.basename(file), mimeType: detected.mimeType, sizeBytes: identity.sizeBytes, modifiedAt: timestamp, fingerprint: identity.fingerprint, managedPath: path.basename(file), missing: false, createdAt: timestamp, updatedAt: timestamp };
    return previewAttachmentFile(file, attachment);
  }
}
