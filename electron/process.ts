import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

const owned = new Map<ChildProcess, Promise<void>>();
const terminating = new Map<ChildProcess, Promise<void>>();
let shuttingDown = false;
export function assertCanSpawn(): void { if (shuttingDown) throw new Error('Application is shutting down; no new subprocess may start.'); }
export function resumeProcesses(): void { shuttingDown = false; }
/** Probes and protocol catalog servers belong to this application. Deliberately
 * opened user terminals and shared Ollama daemons are not registered here. */
export function trackProcess(child: ChildProcess): void {
  const done = new Promise<void>(resolve => {
    const finish = () => { owned.delete(child); resolve(); };
    child.once('close', finish); child.once('error', finish);
  });
  owned.set(child, done);
  if (shuttingDown) void terminateTree(child);
}
export async function shutdownProcesses(): Promise<void> {
  shuttingDown = true;
  const pending = [...owned.entries()];
  const stop = pending.map(([child]) => terminateTree(child));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all([...pending.map(([, done]) => done), ...stop, ...terminating.values()]),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Owned subprocesses did not stop; application shutdown was cancelled.')), 10_000); })
    ]);
  } catch (error) { shuttingDown = false; throw error; }
  finally { if (timer) clearTimeout(timer); }
}

export interface ProcessOptions {
  cwd?: string; signal?: AbortSignal; input?: string | Uint8Array;
  timeoutMs?: number; maxOutputBytes?: number; env?: NodeJS.ProcessEnv;
  onStdout?: (text: string) => void; onStderr?: (text: string) => void;
  onBinary?: (chunk: Buffer) => void; collectStdout?: boolean;
}

export class ProcessExitError extends Error {
  constructor(public readonly exitCode: number | null, public readonly stdout: string, public readonly stderr: string, public readonly signal: NodeJS.Signals | null = null) {
    super(stderr.trim().slice(-2000) || (signal ? `Process terminated by ${signal}` : `Process exited with code ${exitCode ?? 'unknown'}`));
    this.name = 'ProcessExitError';
  }
}
export async function resolveExecutable(command: string): Promise<string> {
  if (!command || /[\0\r\n]/.test(command)) throw new Error('Invalid executable.');
  const searchDirectories = (process.env.PATH ?? '').split(path.delimiter);
  const candidates = path.isAbsolute(command) ? [command] : command.includes('/') || command.includes('\\')
    ? [] : searchDirectories.flatMap(dir => process.platform === 'win32'
      ? [path.join(dir, command), path.join(dir, command + '.exe')] : [path.join(dir, command)]);
  for (const file of candidates) {
    // Never turn a renderer-configured argument into a shell command on Windows.
    if (process.platform === 'win32' && !/\.exe$/i.test(file)) continue;
    try {
      const invocationPath = path.resolve(file);
      await fs.access(invocationPath, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
      if (!(await fs.stat(invocationPath)).isFile()) continue;
      // Validate that the final symlink target exists, but preserve the path used
      // to invoke it. Python discovers a virtual environment from argv[0];
      // replacing venv/bin/python with its /usr/bin realpath silently escapes the
      // venv and makes pip hit PEP 668's externally-managed-system guard.
      await fs.realpath(invocationPath);
      return invocationPath;
    } catch { /* next PATH entry */ }
  }
  throw new Error('Executable unavailable: ' + command + '. Configure a native executable (Windows .cmd/.bat wrappers are not executed).');
}
export function terminateTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (!pid) return Promise.resolve();
  const existing = terminating.get(child); if (existing) return existing;
  const operation = new Promise<void>(resolve => {
  if (process.platform === 'win32') {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const killer = spawn(taskkill, ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', shell: false });
    killer.once('error', () => { child.kill(); resolve(); });
    killer.once('close', () => resolve());
  } else {
    try { process.kill(-pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
    const timer = setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ } resolve(); }, 1500);
    child.once('close', () => {
      try { process.kill(-pid, 0); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') { clearTimeout(timer); resolve(); }
      }
    });
  }
  });
  terminating.set(child, operation);
  void operation.finally(() => { terminating.delete(child); });
  return operation;
}
/** Short probes default to 15s; long media/research operations explicitly use timeoutMs: 0. */
export async function runProcess(command: string, args: string[], options: ProcessOptions = {}): Promise<{ stdout: string; stderr: string }> {
  assertCanSpawn();
  options.signal?.throwIfAborted();
  const executable = await resolveExecutable(command);
  assertCanSpawn();
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: options.cwd, env: options.env ?? { ...process.env, LC_ALL: 'C' }, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    trackProcess(child);
    let stdout = ''; let stderr = ''; let outputBytes = 0; let failure: Error | undefined;
    const stop = (error: Error) => { if (!failure) { failure = error; terminateTree(child); } };
    const abort = () => stop(new DOMException('Operation cancelled', 'AbortError'));
    options.signal?.addEventListener('abort', abort, { once: true });
    const timeout = options.timeoutMs ?? 15_000;
    const timer = timeout > 0 ? setTimeout(() => stop(new Error('External operation timed out.')), timeout) : undefined;
    const max = options.maxOutputBytes ?? 8 * 1024 * 1024;
    const accept = (chunk: Buffer, out: boolean) => {
      if (failure) return;
      if (!out || options.collectStdout !== false) outputBytes += chunk.length;
      if (outputBytes > max) { stop(new Error('External operation exceeded its output limit.')); return; }
      try {
        if (out) { options.onBinary?.(chunk); const value = chunk.toString(); if (options.collectStdout !== false) stdout += value; options.onStdout?.(value); }
        else { const value = chunk.toString(); stderr += value; options.onStderr?.(value); }
      } catch (error) { stop(error instanceof Error ? error : new Error(String(error))); }
    };
    child.stdout.on('data', (data: Buffer) => accept(data, true));
    child.stderr.on('data', (data: Buffer) => accept(data, false));
    child.stdin.on('error', error => { if ((error as NodeJS.ErrnoException).code !== 'EPIPE') stop(error); });
    child.stdin.end(options.input);
    const cleanup = () => { if (timer) clearTimeout(timer); options.signal?.removeEventListener('abort', abort); };
    child.once('error', error => { cleanup(); reject(error); });
    child.once('close', (code, signal) => { cleanup(); if (failure) reject(failure); else if (code === 0) resolve({ stdout, stderr }); else reject(new ProcessExitError(code, stdout, stderr, signal)); });
    if (options.signal?.aborted) abort();
  });
}
