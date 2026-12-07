import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { ZipArchive } from 'archiver';
import yauzl from 'yauzl';
import type { EvidenceMatrix, MatrixAttachment, MatrixExportMode, MatrixExportOptions, MatrixExportPreview, MatrixImportResult, ProjectRecord } from '../src/shared/types';
import { matrixDependencies, normaliseEvidenceMatrix, remapMatrixProjects } from '../src/lib/evidenceMatrix';
import { portableName, validateEvidenceMatrix } from './validation';
import { ensureDir, exists, readJson, type StorageService } from './storage';
import { estimateClaimspanExport, exportClaimspanProject, importClaimspanProject, previewClaimspanImport, validateClaimspanArchive } from './projectArchive';
import type { EventSink } from './media';

interface MatrixBundleManifest {
  format: 'claimspan-matrix';
  formatVersion: 1 | 2;
  matrixId: string;
  matrixName: string;
  exportedAt: string;
  createdWith: { application: 'claimspan'; version: string };
  mode: MatrixExportMode;
  projects: Array<{ projectId: string; name: string; archive?: string; bytes?: number; sha256?: string; missing?: boolean }>;
  attachments?: Array<{ attachmentId: string; originalName: string; kind: MatrixAttachment['kind']; sourceStorage: MatrixAttachment['storage']; archive?: string; bytes?: number; sha256?: string; missing?: boolean; externalReferenceOnly?: boolean }>;
  matrix: { file: 'matrix.json'; bytes: number; sha256: string };
}

const MAX_METADATA = 128 * 1024 * 1024;
const MAX_ARCHIVE = 1024 ** 4;
const MAX_TOTAL = 2 * 1024 ** 4;
const SECRET_KEY = /(api[-_]?key|authorization|bearer|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|credential|private[-_]?key|secret)/i;

function digest(data: Buffer): string { return createHash('sha256').update(data).digest('hex'); }
function scrubMatrixMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubMatrixMetadata);
  if (!value || typeof value !== 'object') return value;
  const clean: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) continue;
    clean[key] = scrubMatrixMetadata(item);
  }
  return clean;
}
function portableSourceLink(value: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
  return path.isAbsolute(value) ? path.basename(value) : value;
}
function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (error, zip) => error || !zip ? reject(error ?? new Error('Invalid Matrix bundle.')) : resolve(zip)));
}
function entryStream(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => zip.openReadStream(entry, (error, stream) => error || !stream ? reject(error ?? new Error('Cannot read Matrix bundle entry.')) : resolve(stream)));
}
async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); callback(); } }));
  return hash.digest('hex');
}

export async function estimateMatrixExport(storage: StorageService, workspacePath: string, matrixId: string, mode: MatrixExportMode, applicationVersion: string): Promise<MatrixExportPreview> {
  const bundle = await storage.loadEvidenceMatrix(workspacePath, matrixId);
  let estimatedBytes = Buffer.byteLength(JSON.stringify(bundle.matrix));
  for (const snapshot of bundle.projects) if (snapshot.available) {
    const estimate = await estimateClaimspanExport(snapshot.project.path, { exportType: mode, includeClips: mode === 'portable', includeAttachedSources: true }, applicationVersion);
    estimatedBytes += estimate.bytes;
  }
  const available = bundle.matrix.attachments.filter((item) => !item.missing);
  const included = available.filter((item) => item.storage === 'managed' || mode === 'portable');
  const attachmentBytes = included.reduce((total, item) => total + item.sizeBytes, 0);
  const external = available.filter((item) => item.storage === 'external');
  estimatedBytes += attachmentBytes;
  return {
    matrixName: bundle.matrix.name, projectCount: bundle.matrix.projects.length, nodeCount: bundle.matrix.nodes.length, attachmentCount: bundle.matrix.attachments.length,
    mode, estimatedBytes, attachmentBytes, externalAttachmentCount: external.length, externalAttachmentBytes: external.reduce((total, item) => total + item.sizeBytes, 0),
    missingProjectIds: matrixDependencies(bundle).filter((item) => !item.available).map((item) => item.projectId), missingAttachmentIds: bundle.matrix.attachments.filter((item) => item.missing).map((item) => item.id)
  };
}

export async function exportMatrixBundle(storage: StorageService, workspacePath: string, matrixId: string, targetPath: string, options: MatrixExportOptions | MatrixExportMode, applicationVersion: string, sink: EventSink): Promise<string> {
  const resolvedOptions: MatrixExportOptions = typeof options === 'string' ? { mode: options, includeExternalAttachments: false } : options;
  const { mode } = resolvedOptions;
  if (!targetPath.toLowerCase().endsWith('.claimspan-matrix')) targetPath += '.claimspan-matrix';
  const bundle = await storage.loadEvidenceMatrix(workspacePath, matrixId);
  const missing = bundle.projects.filter((item) => !item.available);
  if (mode === 'portable' && missing.length) throw new Error(`Portable Matrix export requires every referenced project. Missing: ${missing.map((item) => item.project.name).join(', ')}.`);
  const missingAttachments = bundle.matrix.attachments.filter((item) => item.missing);
  if (mode === 'portable' && missingAttachments.length) throw new Error(`Portable Matrix export requires every attachment. Missing: ${missingAttachments.map((item) => item.originalName).join(', ')}.`);
  const external = bundle.matrix.attachments.filter((item) => item.storage === 'external' && !item.missing);
  if (mode === 'portable' && external.length && !resolvedOptions.includeExternalAttachments) throw new Error('Portable Matrix export requires explicit approval to include external attachment files.');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-matrix-export-'));
  const partial = `${targetPath}.${randomUUID()}.partial`;
  const jobId = `matrix-export-${randomUUID()}`;
  try {
    sink({ id: jobId, type: 'archive', status: 'started', message: 'Resolving Matrix project dependencies' });
    const projects: MatrixBundleManifest['projects'] = [];
    let index = 0;
    for (const snapshot of bundle.projects) {
      if (!snapshot.available) { projects.push({ projectId: snapshot.project.id, name: snapshot.project.name, missing: true }); continue; }
      const archive = `projects/project-${String(index++).padStart(4, '0')}.claimspan`;
      const file = path.join(temporary, path.basename(archive));
      await exportClaimspanProject(snapshot.project.path, file, { exportType: mode, includeClips: mode === 'portable', includeAttachedSources: true }, applicationVersion, sink);
      const stat = await fs.stat(file);
      projects.push({ projectId: snapshot.project.id, name: snapshot.project.name, archive, bytes: stat.size, sha256: await sha256File(file) });
    }
    const attachments: NonNullable<MatrixBundleManifest['attachments']> = [];
    const attachmentFiles = new Map<string, string>(); let attachmentIndex = 0;
    for (const attachment of bundle.matrix.attachments) {
      const include = !attachment.missing && (attachment.storage === 'managed' || mode === 'portable' && resolvedOptions.includeExternalAttachments);
      if (!include) { attachments.push({ attachmentId: attachment.id, originalName: attachment.originalName, kind: attachment.kind, sourceStorage: attachment.storage, missing: attachment.missing, externalReferenceOnly: attachment.storage === 'external' && !attachment.missing }); continue; }
      const source = await storage.getMatrixAttachmentPath(workspacePath, matrixId, attachment.id);
      const archive = `attachments/attachment-${String(attachmentIndex++).padStart(4, '0')}/${portableName(attachment.originalName)}`;
      const stat = await fs.stat(source); attachments.push({ attachmentId: attachment.id, originalName: attachment.originalName, kind: attachment.kind, sourceStorage: attachment.storage, archive, bytes: stat.size, sha256: await sha256File(source) }); attachmentFiles.set(archive, source);
    }
    const attachmentById = new Map(attachments.map((item) => [item.attachmentId, item]));
    const matrix = scrubMatrixMetadata({
      ...structuredClone(bundle.matrix),
      projects: bundle.matrix.projects.map((item) => ({ ...item, projectPath: '' })),
      attachments: bundle.matrix.attachments.map((item) => {
        const dependency = attachmentById.get(item.id);
        return dependency?.archive
          ? { ...item, storage: 'managed' as const, externalPath: undefined, managedPath: path.posix.join(item.id, portableName(item.originalName)), missing: false }
          : { ...item, storage: 'external' as const, externalPath: undefined, managedPath: undefined, missing: true };
      }),
      nodes: bundle.matrix.nodes.map((item) => ({ ...item, sourceLinks: item.sourceLinks.map(portableSourceLink) }))
    }) as EvidenceMatrix;
    validateEvidenceMatrix(matrix);
    const matrixData = Buffer.from(`${JSON.stringify(matrix, null, 2)}\n`);
    const manifest: MatrixBundleManifest = { format: 'claimspan-matrix', formatVersion: 2, matrixId: matrix.id, matrixName: matrix.name, exportedAt: new Date().toISOString(), createdWith: { application: 'claimspan', version: applicationVersion }, mode, projects, attachments, matrix: { file: 'matrix.json', bytes: matrixData.byteLength, sha256: digest(matrixData) } };
    await ensureDir(path.dirname(targetPath));
    const output = createWriteStream(partial, { flags: 'wx', mode: 0o600 });
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const completed = new Promise<void>((resolve, reject) => { output.once('close', resolve); output.once('error', reject); archive.once('error', reject); });
    archive.pipe(output);
    archive.append(Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`), { name: 'manifest.json' });
    archive.append(matrixData, { name: 'matrix.json' });
    for (const project of projects) if (project.archive) archive.file(path.join(temporary, path.basename(project.archive)), { name: project.archive });
    for (const [archivePath, source] of attachmentFiles) archive.file(source, { name: archivePath });
    await archive.finalize(); await completed;
    await inspectMatrixBundle(partial, temporary + '-validation');
    await fs.rename(partial, targetPath);
    sink({ id: jobId, type: 'archive', status: 'complete', progress: 1, message: 'Matrix bundle exported', data: { targetPath } });
    return targetPath;
  } catch (error) {
    await fs.rm(partial, { force: true });
    sink({ id: jobId, type: 'archive', status: 'failed', message: String(error) });
    throw error;
  } finally { await fs.rm(temporary, { recursive: true, force: true }); await fs.rm(temporary + '-validation', { recursive: true, force: true }); }
}

async function inspectMatrixBundle(file: string, outputRoot: string): Promise<{ manifest: MatrixBundleManifest; matrix: EvidenceMatrix; projects: Map<string, string>; attachments: Map<string, string> }> {
  await fs.rm(outputRoot, { recursive: true, force: true }); await ensureDir(outputRoot);
  const zip = await openZip(file);
  let total = 0; const buffers = new Map<string, Buffer>(); const projects = new Map<string, string>(); const attachments = new Map<string, string>(); const names = new Set<string>();
  try {
    await new Promise<void>((resolve, reject) => {
      let failed = false;
      const fail = (error: unknown) => { if (failed) return; failed = true; zip.close(); reject(error); };
      zip.on('error', fail); zip.on('end', resolve); zip.on('entry', (entry: yauzl.Entry) => {
        void (async () => {
          const name = entry.fileName.replace(/\\/g, '/');
          if (names.has(name) || name.startsWith('/') || name.split('/').some((part) => part === '' || part === '.' || part === '..') || !/^(manifest\.json|matrix\.json|projects\/project-\d{4}\.claimspan|attachments\/attachment-\d{4}\/[^/]+)$/.test(name)) throw new Error('Matrix bundle contains an unexpected or unsafe path.');
          names.add(name); total += entry.uncompressedSize;
          if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || entry.uncompressedSize > (name.endsWith('.claimspan') || name.startsWith('attachments/') ? MAX_ARCHIVE : MAX_METADATA) || total > MAX_TOTAL) throw new Error('Matrix bundle exceeds safe extraction limits.');
          const input = await entryStream(zip, entry);
          if (name.endsWith('.claimspan') || name.startsWith('attachments/')) {
            const target = path.join(outputRoot, name.startsWith('attachments/') ? name.replaceAll('/', '-') : path.basename(name));
            await pipeline(input, createWriteStream(target, { flags: 'wx', mode: 0o600 }));
            if (name.startsWith('attachments/')) attachments.set(name, target); else projects.set(name, target);
          } else {
            const chunks: Buffer[] = []; let bytes = 0;
            for await (const chunk of input) { bytes += chunk.length; if (bytes > MAX_METADATA) throw new Error('Matrix metadata exceeds safe limits.'); chunks.push(Buffer.from(chunk)); }
            buffers.set(name, Buffer.concat(chunks));
          }
          if (!failed) zip.readEntry();
        })().catch(fail);
      });
      zip.readEntry();
    });
    const manifest = JSON.parse(buffers.get('manifest.json')?.toString('utf8') ?? 'null') as MatrixBundleManifest;
    if (!manifest || manifest.format !== 'claimspan-matrix' || ![1, 2].includes(manifest.formatVersion) || manifest.createdWith?.application !== 'claimspan' || !['research', 'portable'].includes(manifest.mode) || !Array.isArray(manifest.projects) || manifest.formatVersion === 2 && !Array.isArray(manifest.attachments)) throw new Error('Unsupported or invalid Matrix bundle manifest.');
    const matrixData = buffers.get('matrix.json'); if (!matrixData || manifest.matrix?.file !== 'matrix.json' || manifest.matrix.bytes !== matrixData.byteLength || manifest.matrix.sha256 !== digest(matrixData)) throw new Error('Matrix metadata checksum mismatch.');
    const matrix = normaliseEvidenceMatrix(JSON.parse(matrixData.toString('utf8')) as EvidenceMatrix); validateEvidenceMatrix(matrix);
    const dependencyIds = new Set<string>();
    for (const project of manifest.projects) {
      if (!project || typeof project.projectId !== 'string' || !project.projectId.trim() || dependencyIds.has(project.projectId)) throw new Error('Matrix bundle contains an invalid or duplicate project dependency.');
      dependencyIds.add(project.projectId);
    }
    const matrixProjectIds = new Set(matrix.projects.map((project) => project.projectId));
    if (matrixProjectIds.size !== dependencyIds.size || [...matrixProjectIds].some((projectId) => !dependencyIds.has(projectId))) throw new Error('Matrix dependency manifest does not match the Matrix project graph.');
    for (const project of manifest.projects) {
      if (project.missing) { if (project.archive) throw new Error('Invalid missing dependency declaration.'); continue; }
      if (!project.archive || !projects.has(project.archive) || !project.sha256 || !Number.isSafeInteger(project.bytes)) throw new Error('Matrix dependency is incomplete.');
      const nested = projects.get(project.archive)!; const stat = await fs.stat(nested);
      if (stat.size !== project.bytes || await sha256File(nested) !== project.sha256) throw new Error('Matrix project dependency checksum mismatch.');
      const projectManifest = await validateClaimspanArchive(nested);
      if (projectManifest.projectId !== project.projectId) throw new Error('Matrix dependency identity does not match its nested project archive.');
    }
    const manifestAttachments = manifest.attachments ?? [];
    const attachmentIds = new Set<string>();
    for (const attachment of manifestAttachments) {
      if (!attachment || typeof attachment.attachmentId !== 'string' || !attachment.attachmentId.trim() || attachmentIds.has(attachment.attachmentId)) throw new Error('Matrix bundle contains an invalid or duplicate attachment dependency.');
      attachmentIds.add(attachment.attachmentId);
      if (!['text','image','pdf','video','audio','spreadsheet','binary'].includes(attachment.kind) || !['external','managed'].includes(attachment.sourceStorage)) throw new Error('Matrix attachment manifest is invalid.');
      if (!attachment.archive) { if (attachment.sha256 !== undefined || attachment.bytes !== undefined) throw new Error('Omitted Matrix attachment has invalid archive metadata.'); continue; }
      if (!attachments.has(attachment.archive) || !attachment.sha256 || !Number.isSafeInteger(attachment.bytes)) throw new Error('Matrix attachment dependency is incomplete.');
      const extracted = attachments.get(attachment.archive)!; const stat = await fs.stat(extracted);
      if (stat.size !== attachment.bytes || await sha256File(extracted) !== attachment.sha256) throw new Error('Matrix attachment checksum mismatch.');
    }
    const matrixAttachmentIds = new Set(matrix.attachments.map((attachment) => attachment.id));
    if (manifest.formatVersion === 2 && (matrixAttachmentIds.size !== attachmentIds.size || [...matrixAttachmentIds].some((attachmentId) => !attachmentIds.has(attachmentId)))) throw new Error('Matrix attachment manifest does not match the Matrix attachment graph.');
    return { manifest, matrix, projects, attachments };
  } catch (error) { await fs.rm(outputRoot, { recursive: true, force: true }); throw error; }
}

export async function importMatrixBundle(storage: StorageService, workspacePath: string, archivePath: string, mode: 'reuse' | 'copy', sink: EventSink): Promise<MatrixImportResult> {
  if (!(await exists(archivePath))) throw new Error('Matrix bundle does not exist.');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-matrix-import-'));
  const jobId = `matrix-import-${randomUUID()}`;
  const createdProjectPaths: string[] = [];
  try {
    sink({ id: jobId, type: 'archive', status: 'started', message: 'Validating Matrix bundle and dependency graph' });
    const inspected = await inspectMatrixBundle(archivePath, temporary);
    const mapped = new Map<string, { id: string; path: string; name: string }>(); const importedProjectIds: string[] = []; const missingProjectIds: string[] = [];
    for (const dependency of inspected.manifest.projects) {
      if (dependency.missing || !dependency.archive) { missingProjectIds.push(dependency.projectId); continue; }
      const nested = inspected.projects.get(dependency.archive)!;
      const preview = await previewClaimspanImport(nested, workspacePath);
      if (preview.duplicateProjectPath && mode === 'reuse') {
        const project = await readJson<ProjectRecord | null>(path.join(preview.duplicateProjectPath, 'project.json'), null);
        if (!project) throw new Error('An existing Matrix dependency has invalid project metadata.');
        mapped.set(dependency.projectId, { id: project.id, path: project.path, name: project.name });
      } else {
        const result = await importClaimspanProject(nested, workspacePath, mode === 'copy' ? 'copy' : 'normal', sink);
        createdProjectPaths.push(result.projectPath);
        const project = (await storage.listProjects(workspacePath)).find((item) => item.id === result.projectId && item.path === result.projectPath);
        if (!project) throw new Error('Imported Matrix dependency could not be indexed.');
        mapped.set(dependency.projectId, { id: project.id, path: project.path, name: project.name }); importedProjectIds.push(project.id);
      }
    }
    const matrix = remapMatrixProjects(inspected.matrix, mapped);
    const includedAttachments = new Map<string, string>(); const missingAttachmentIds: string[] = [];
    for (const attachment of inspected.manifest.attachments ?? []) {
      if (attachment.archive) includedAttachments.set(attachment.attachmentId, inspected.attachments.get(attachment.archive)!);
      else missingAttachmentIds.push(attachment.attachmentId);
    }
    const saved = await storage.installImportedEvidenceMatrix(workspacePath, matrix, includedAttachments);
    sink({ id: jobId, type: 'archive', status: 'complete', progress: 1, message: 'Matrix bundle imported', data: { matrixId: saved.matrix.id } });
    return { matrixId: saved.matrix.id, importedProjectIds, missingProjectIds, missingAttachmentIds };
  } catch (error) {
    const projectsRoot = path.resolve(workspacePath, 'projects');
    for (const projectPath of createdProjectPaths.reverse()) {
      const resolved = path.resolve(projectPath); const relative = path.relative(projectsRoot, resolved);
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) await fs.rm(resolved, { recursive: true, force: true });
    }
    sink({ id: jobId, type: 'archive', status: 'failed', message: String(error) }); throw error;
  }
  finally { await fs.rm(temporary, { recursive: true, force: true }); }
}
