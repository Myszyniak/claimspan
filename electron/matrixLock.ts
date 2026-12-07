import net from 'node:net';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { serial } from './ownership';

const leases = new AsyncLocalStorage<ReadonlySet<string>>();

/** Kernel-owned lease: released even on SIGKILL, with no stale disk lock to steal.
 * Linux abstract sockets and Windows named pipes are local IPC, not TCP listeners.
 * The lease covers the entire read/validate/write/managed-file transaction.
 */
export async function matrixLock<T>(file: string, work: () => Promise<T>): Promise<T> {
  const canonical = path.join(await fs.realpath(path.dirname(file)), path.basename(file));
  const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  return serial('matrix:' + key, async () => {
    if (leases.getStore()?.has(key)) return work();
    const hash = createHash('sha256').update(key).digest('hex');
    const address = process.platform === 'win32' ? '\\\\.\\pipe\\claimspan-matrix-' + hash : '\0claimspan-matrix-' + hash;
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
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || Date.now() >= deadline) throw new Error('Evidence Matrix is busy in another process; no changes were written.', { cause: error });
        await new Promise(resolve => setTimeout(resolve, 40));
      }
    }
    try { return await leases.run(new Set([...(leases.getStore() ?? []), key]), work); }
    finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });
}
