import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import net from 'node:net';
import { realpathSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import type { JobEvent } from '../src/shared/types';

const queues = new Map<string, Promise<unknown>>();
const held = new AsyncLocalStorage<ReadonlySet<string>>();
const projectLeases = new AsyncLocalStorage<ReadonlySet<string>>();

function projectIdentity(root: string): string {
  // Resolve before registering the queue: drainWrites must see the operation
  // immediately, not race an asynchronous realpath awaiting registration.
  let current = path.resolve(root); const missing: string[] = [];
  for (;;) {
    try {
      const canonical = path.join(realpathSync.native(current), ...missing);
      return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
    } catch (error) {
      // Keep deletion/missing-project checks inside the same queue identity.
      // Permission errors and invalid parent paths must not be hidden.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(current) === current) throw error;
      missing.unshift(path.basename(current)); current = path.dirname(current);
    }
  }
}

async function withProjectLease<T>(key: string, work: () => Promise<T>): Promise<T> {
  if (projectLeases.getStore()?.has(key)) return work();
  // Same-host kernel lease, like Matrix storage: a killed process cannot leave
  // a stale disk lock. Profiles/users sharing one workspace must not replay
  // each other's live journals. This is not a multi-host network-filesystem lock.
  const hash = createHash('sha256').update(key).digest('hex');
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\claimspan-project-' + hash : '\0claimspan-project-' + hash;
  const deadline = Date.now() + 30_000;
  let server: net.Server;
  for (;;) {
    server = net.createServer(socket => socket.destroy());
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(address, () => { server.removeListener('error', reject); resolve(); });
      });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || Date.now() >= deadline) throw new Error('Project is busy in another process; no changes were written.', { cause: error });
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }
  try { return await projectLeases.run(new Set([...(projectLeases.getStore() ?? []), key]), work); }
  finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

/** FIFO, re-entrant within one operation. A failed operation never poisons its successor. */
export function serial<T>(key: string, work: () => Promise<T>): Promise<T> {
  if (held.getStore()?.has(key)) return work();
  const previous = queues.get(key) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(() => held.run(new Set([...(held.getStore() ?? []), key]), work));
  queues.set(key, result);
  void result.finally(() => { if (queues.get(key) === result) queues.delete(key); }).catch(() => undefined);
  return result;
}
export function projectQueue<T>(root: string, work: () => Promise<T>): Promise<T> {
  const key = projectIdentity(root);
  return serial('project:' + key, () => withProjectLease(key, work));
}
export async function drainWrites(): Promise<void> { while (queues.size) await Promise.allSettled([...queues.values()]); }
export async function drainProjectWrites(root: string): Promise<void> {
  const key = 'project:' + projectIdentity(root);
  while (queues.has(key)) await Promise.allSettled([queues.get(key)!]);
}

interface State { generation: number; deleted: boolean; jobs: Set<ProjectJob> }
const states = new Map<string, State>();
function state(root: string): State {
  const key = path.resolve(root);
  let value = states.get(key);
  if (!value) { value = { generation: 0, deleted: false, jobs: new Set() }; states.set(key, value); }
  return value;
}
export function activateProject(root: string): void { state(root).deleted = false; }
export function assertProjectAlive(root: string): void { if (state(root).deleted) throw new Error('Project is closed or deleted. Reopen it before editing.'); }
export function invalidateProject(root: string, deleted = false): void {
  const value = state(root); value.generation++; value.deleted = deleted;
  for (const job of value.jobs) job.controller.abort(new Error('Project/source changed; obsolete work was cancelled.'));
}
export function cancelProjectJob(root: string, id: string): boolean {
  const job = [...state(root).jobs].find(item => item.id === id);
  if (!job) return false;
  job.controller.abort(); return true;
}
export function cancelOwnedJob(id: string): boolean { for (const value of states.values()) for (const job of value.jobs) if (job.id === id) { job.controller.abort(); return true; } return false; }
export function cancelAllJobs(): void { for (const value of states.values()) for (const job of value.jobs) job.controller.abort(); }
export function hasActiveProjectJob(root: string, type: JobEvent['type']): boolean {
  return [...state(root).jobs].some((job) => !job.controller.signal.aborted && job.id.startsWith(type + '-'));
}
export interface ProjectJob {
  id: string; projectPath: string; generation: number; controller: AbortController;
  assertCurrent(): void;
  commit<T>(work: () => Promise<T>): Promise<T>;
  emit(event: Omit<JobEvent, 'id'>): void;
  finish(): void;
}
export function startProjectJob(root: string, type: JobEvent['type'], sink: (event: JobEvent) => void, segmentId?: string): ProjectJob {
  const projectPath = path.resolve(root); const value = state(projectPath); assertProjectAlive(projectPath);
  const generation = value.generation; const controller = new AbortController();
  const job: ProjectJob = {
    id: type + '-' + randomUUID(), projectPath, generation, controller,
    assertCurrent() { if (controller.signal.aborted || value.deleted || value.generation !== generation) throw new Error('Operation cancelled: obsolete project/source generation.'); },
    commit(work) { return projectQueue(projectPath, async () => { job.assertCurrent(); return work(); }); },
    emit(event) { if (event.status === 'complete' && (value.generation !== generation || value.deleted || controller.signal.aborted)) return; sink({ ...event, id: job.id, projectPath, generation, segmentId: event.segmentId ?? segmentId }); },
    finish() { value.jobs.delete(job); }
  };
  value.jobs.add(job); return job;
}
