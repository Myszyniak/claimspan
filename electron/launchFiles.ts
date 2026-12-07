import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLAIMSPAN_EXTENSION = '.claimspan';
const MAX_LAUNCH_FILES = 16;

function argumentPath(argument: string, workingDirectory: string): string | null {
  if (!argument || argument.includes('\0')) return null;
  let candidate: string;
  if (argument.startsWith('file:')) {
    try { candidate = fileURLToPath(argument); }
    catch { return null; }
  } else {
    if (!argument.toLocaleLowerCase('en-US').endsWith(CLAIMSPAN_EXTENSION)) return null;
    candidate = path.isAbsolute(argument) ? argument : path.resolve(workingDirectory, argument);
  }
  return candidate.toLocaleLowerCase('en-US').endsWith(CLAIMSPAN_EXTENSION) ? candidate : null;
}

/** Resolve only existing, regular claimspan archives supplied by the OS launcher. */
export async function claimspanLaunchFiles(arguments_: readonly string[], workingDirectory: string): Promise<string[]> {
  const candidates = arguments_.map(argument => argumentPath(argument, workingDirectory)).filter((value): value is string => Boolean(value));
  if (candidates.length > MAX_LAUNCH_FILES) throw new Error(`At most ${MAX_LAUNCH_FILES} claimspan projects can be opened at once.`);
  const files: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const canonical = await fs.realpath(candidate);
    const info = await fs.stat(canonical);
    if (!info.isFile()) throw new Error(`Not a claimspan project file: ${candidate}`);
    const key = process.platform === 'win32' ? canonical.toLocaleLowerCase('en-US') : canonical;
    if (!seen.has(key)) { seen.add(key); files.push(canonical); }
  }
  return files;
}
