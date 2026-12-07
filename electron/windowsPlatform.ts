import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import windowsManifest from '../src/shared/windowsTargets.json';

export type WindowsTargetKey = keyof typeof windowsManifest.targets;

export function windowsTarget(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}` as WindowsTargetKey;
  return key in windowsManifest.targets ? { key, ...windowsManifest.targets[key] } : null;
}

export interface PeInfo { format: 'pe32+'; architecture: 'x86_64' }

/** Parses the DOS, PE and COFF headers only; it never executes the binary. */
export function inspectPeX64(file: string): PeInfo {
  const data = readFileSync(file);
  if (data.length < 0x40 || data.readUInt16LE(0) !== 0x5a4d) throw new Error('Expected a Windows PE executable.');
  const pe = data.readUInt32LE(0x3c);
  if (pe < 0x40 || pe + 26 > data.length || data.readUInt32LE(pe) !== 0x00004550) throw new Error('Invalid PE signature.');
  if (data.readUInt16LE(pe + 4) !== 0x8664) throw new Error('Expected a PE x86-64 executable.');
  if (data.readUInt16LE(pe + 24) !== 0x20b) throw new Error('Expected a PE32+ executable.');
  return { format: 'pe32+', architecture: 'x86_64' };
}

export function windowsResourceCandidates(relative: string, resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath): string[] {
  return [
    resourcesPath ? path.join(resourcesPath, relative) : '',
    path.resolve(__dirname, '..', relative),
    path.resolve(__dirname, '..', '..', relative)
  ].filter(Boolean);
}

export function findWindowsResource(relative: string, resourcesPath?: string): string | null {
  return windowsResourceCandidates(relative, resourcesPath).find(candidate => existsSync(candidate)) ?? null;
}

export { windowsManifest };
