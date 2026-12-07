declare module 'archiver' {
  interface ArchiverError extends Error { code?: string }
  interface ArchiverProgress {
    entries: { processed: number; total: number };
    fs: { processedBytes: number; totalBytes: number };
  }
  export class ZipArchive {
    constructor(options?: { zlib?: { level?: number } });
    abort(): this;
    append(source: Buffer, options: { name: string }): this;
    file(source: string, options: { name: string }): this;
    finalize(): Promise<void>;
    pipe<T>(destination: T): T;
    on(event: 'warning' | 'error', listener: (error: ArchiverError) => void): this;
    on(event: 'progress', listener: (progress: ArchiverProgress) => void): this;
    once(event: 'error', listener: (error: ArchiverError) => void): this;
  }
}
