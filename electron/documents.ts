import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { projectQueue, serial } from './ownership';
import { safePath, inside, record, validateProject } from './validation';

interface Move { from: string; to: string; kind: 'file' | 'directory' }
interface Batch { root: string; writes: Map<string, string>; directories: Set<string>; moves: Move[] }
const batches = new AsyncLocalStorage<Batch>();
const windowsRenameRetryCodes = new Set(['EACCES', 'EBUSY', 'EPERM']);
const pause = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

async function commitAtomicRename(temporary: string, file: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(temporary, file); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      // Windows scanners and indexers can briefly hold a freshly written file.
      // Retrying the same atomic replace preserves both the old and new revision;
      // deleting the destination as a workaround would not.
      if (process.platform !== 'win32' || !windowsRenameRetryCodes.has(code) || attempt >= 7) throw error;
      await pause(10 * 2 ** attempt);
    }
  }
}

export async function readText(file: string): Promise<string> {
  const pending = batches.getStore()?.writes.get(path.resolve(file));
  return pending ?? fs.readFile(file, 'utf8');
}
export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readText(file)) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw new Error('Cannot read ' + file + ': ' + (error instanceof Error ? error.message : String(error)) + '. Original data was preserved.');
  }
}
async function rawAtomic(file: string, data: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = file + '.' + process.pid + '.' + randomUUID() + '.tmp';
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    const existing = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (existing?.isSymbolicLink()) throw new Error('Refusing to overwrite a symbolic link.');
    handle = await fs.open(temporary, 'wx', 0o600);
    await handle.writeFile(data, 'utf8'); await handle.sync(); await handle.close(); handle = undefined;
    await commitAtomicRename(temporary, file);
    // Directory fsync is supported on POSIX. Windows does not expose this operation.
    if (process.platform !== 'win32') { const dir = await fs.open(path.dirname(file), 'r'); try { await dir.sync(); } finally { await dir.close(); } }
  } finally { await handle?.close(); await fs.rm(temporary, { force: true }); }
}
export function atomicWrite(file: string, data: string): Promise<void> {
  const target = path.resolve(file); const batch = batches.getStore();
  if (batch && inside(batch.root, target)) {
    return safePath(batch.root, target).then(() => { batch.writes.set(target, data); });
  }
  return serial('file:' + target, () => rawAtomic(target, data));
}
export const writeJson = (file: string, value: unknown) => atomicWrite(file, JSON.stringify(value, null, 2) + '\n');
interface Journal { version: 1 | 2; writes: Array<{ path: string; data: string }>; directories?: string[]; moves?: Move[] }
const relativePath = (root: string, target: string) => path.relative(root, target).split(path.sep).join('/');

/** Stage directory creation so an Undo restore never creates a destination before its move. */
export async function ensureDocumentDirectory(directory: string): Promise<void> {
  const target = path.resolve(directory); const batch = batches.getStore();
  if (batch && inside(batch.root, target)) {
    await safePath(batch.root, target);
    const existing = await fs.stat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (existing) { if (!existing.isDirectory()) throw new Error('Expected a project directory.'); return; }
    batch.directories.add(target);
  } else await fs.mkdir(target, { recursive: true });
}

/** Moves participate in the same write-ahead revision as the referring documents. */
export async function moveDocumentPath(root: string, from: string, to: string): Promise<void> {
  root = path.resolve(root); from = await safePath(root, from); to = await safePath(root, to);
  const source = await fs.lstat(from);
  if (!source.isFile() && !source.isDirectory()) throw new Error('Only regular files and directories can be moved.');
  const move: Move = { from: relativePath(root, from), to: relativePath(root, to), kind: source.isDirectory() ? 'directory' : 'file' };
  const batch = batches.getStore();
  if (batch?.root === root) batch.moves.push(move);
  else { await validateJournal(root, { version: 2, writes: [], moves: [move], directories: [] }); await replayMove(root, move); }
}

async function replayMove(root: string, move: Move): Promise<void> {
  const from = await safePath(root, path.resolve(root, move.from)), to = await safePath(root, path.resolve(root, move.to));
  const stat = async (file: string) => fs.lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  const source = await stat(from), target = await stat(to);
  if (source && target) throw new Error('Recovery move has conflicting source and destination; both preserved.');
  const present = source ?? target;
  if (!present || (move.kind === 'directory' ? !present.isDirectory() : !present.isFile())) throw new Error('Recovery move source/destination is missing or has the wrong type.');
  if (source) { await fs.mkdir(path.dirname(to), { recursive: true }); await commitAtomicRename(from, to); }
  if (process.platform !== 'win32') for (const directory of new Set([path.dirname(from), path.dirname(to)])) {
    const handle = await fs.open(directory, 'r'); try { await handle.sync(); } finally { await handle.close(); }
  }
}
async function boundedDocuments<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(8, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  });
  // Never release the project queue while sibling writes are still in flight.
  const settled = await Promise.allSettled(workers);
  const failure = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected');
  if (failure) throw failure.reason;
}
async function validateJournal(root: string, journal: Journal): Promise<void> {
  if (![1, 2].includes(journal.version) || !Array.isArray(journal.writes) || journal.writes.length > 100_000) throw new Error('Invalid recovery journal.');
  const validPath = (value: unknown): string => {
    if (typeof value !== 'string' || !value || path.isAbsolute(value) || /^[a-z]:/i.test(value) || value.includes('\\') || value.split('/').some(x => !x || x === '..' || x === '.' || x === '.pending')) throw new Error('Unsafe recovery path.');
    return path.resolve(root, value);
  };
  if (journal.version === 1 && (journal.moves !== undefined || journal.directories !== undefined)) throw new Error('Invalid legacy recovery journal.');
  const moves = journal.moves ?? [], directories = journal.directories ?? [];
  if (!Array.isArray(moves) || moves.length > 100_000 || !Array.isArray(directories) || directories.length > 500_000) throw new Error('Invalid recovery operations.');
  const identity = (target: string) => process.platform === 'win32' ? target.toLowerCase() : target;
  const movedFrom = new Set<string>(), movedTo = new Set<string>();
  for (const move of moves) {
    record(move);
    const from = validPath(move.from), to = validPath(move.to);
    if (!['file','directory'].includes(move.kind) || inside(from, to) || inside(to, from) || movedFrom.has(identity(from)) || movedTo.has(identity(to))) throw new Error('Conflicting recovery moves.');
    movedFrom.add(identity(from)); movedTo.add(identity(to));
    await safePath(root, from); await safePath(root, to);
    const stat = async (file: string) => fs.lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    const source = await stat(from), target = await stat(to), present = source ?? target;
    if (source && target) throw new Error('Recovery move has conflicting source and destination; both preserved.');
    if (!present || (move.kind === 'directory' ? !present.isDirectory() : !present.isFile())) throw new Error('Recovery move source/destination is missing or has the wrong type.');
  }
  if ([...movedFrom].some(from => movedTo.has(from))) throw new Error('Chained recovery moves are not supported.');
  // Preflight paths inside a not-yet-restored directory against the original tree,
  // including symlinks, before any operation is allowed to change that tree.
  const checkProjected = async (target: string) => {
    await safePath(root, target);
    for (const move of moves) {
      const destination = path.resolve(root, move.to);
      if (inside(destination, target)) await safePath(root, path.resolve(root, move.from, path.relative(destination, target)));
      if (inside(path.resolve(root, move.from), target)) throw new Error('Recovery writes target a moved-away path.');
    }
  };
  for (const directory of directories) await checkProjected(validPath(directory));
  const targets = new Set<string>();
  for (const entry of journal.writes) {
    record(entry);
    if (typeof entry.data !== 'string') throw new Error('Unsafe recovery document.');
    const target = validPath(entry.path);
    if (targets.has(identity(target))) throw new Error('Duplicate recovery document.');
    targets.add(identity(target)); await checkProjected(target);
  }
}
async function replay(root: string, journal: Journal): Promise<void> {
  await validateJournal(root, journal);
  for (const move of journal.moves ?? []) await replayMove(root, move);
  for (const directory of journal.directories ?? []) await fs.mkdir(await safePath(root, path.resolve(root, directory)), { recursive: true });
  await boundedDocuments(journal.writes, async entry => rawAtomic(await safePath(root, path.resolve(root, entry.path)), entry.data));
}
export function recoverDocuments(root: string): Promise<void> {
  return projectQueue(root, () => recoverDocumentsUnlocked(root));
}
async function recoverDocumentsUnlocked(root: string): Promise<void> {
  // Reject a future/corrupt project before replaying even an old, otherwise valid journal.
  const project = await readJson<unknown>(await safePath(root, path.join(root, 'project.json')), null);
  if (project !== null) validateProject(project);
  const directory = await safePath(root, path.join(root, '.pending'));
  let entries: string[];
  try { entries = await fs.readdir(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  for (const name of entries.sort()) {
    if (!/^[0-9a-f-]+\.json$/.test(name)) continue;
    const file = await safePath(root, path.join(directory, name));
    if ((await fs.stat(file)).size > 256 * 1024 * 1024) throw new Error('Recovery journal exceeds safe size.');
    const journal = await readJson<Journal | null>(file, null); if (!journal) throw new Error('Missing recovery journal.');
    await replay(root, journal); await fs.unlink(file);
  }
}
/** Write-ahead recovery: either the old documents remain or the complete new revision is replayed. */
export function documentTransaction<T>(root: string, work: () => Promise<T>): Promise<T> {
  root = path.resolve(root);
  if (batches.getStore()?.root === root) return work();
  return projectQueue(root, async () => {
    await recoverDocuments(root);
    const batch: Batch = { root, writes: new Map(), directories: new Set(), moves: [] };
    const result = await batches.run(batch, work);
    if (!batch.writes.size && !batch.moves.length && !batch.directories.size) return result;
    const directory = await safePath(root, path.join(root, '.pending'));
    const journalPath = path.join(directory, randomUUID() + '.json');
    const journal: Journal = { version: 2, writes: [...batch.writes].map(([file, data]) => ({ path: relativePath(root, file), data })), moves: batch.moves, directories: [...batch.directories].map(directory => relativePath(root, directory)) };
    await validateJournal(root, journal);
    await rawAtomic(journalPath, JSON.stringify(journal));
    await replay(root, journal);
    await fs.unlink(journalPath);
    return result;
  });
}
