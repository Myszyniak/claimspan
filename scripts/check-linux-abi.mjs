import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const limits = { GLIBC: '2.35', GLIBCXX: '3.4.29', CXXABI: '1.3.13' };
const newer = (version, max) => {
  const left = version.split('.').map(Number);
  const right = max.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] || 0) - (right[i] || 0);
    if (difference) return difference > 0;
  }
  return false;
};
async function* files(file) {
  const stat = await fs.lstat(file);
  if (stat.isFile()) yield file;
  if (stat.isDirectory()) for (const entry of await fs.readdir(file)) yield* files(path.join(file, entry));
}
const args = process.argv.slice(2);
const checkLoader = args.includes('--ldd');
const roots = args.filter(arg => arg !== '--ldd');
if (!roots.length) throw new Error('Provide the extracted package or one or more ELF files.');
const records = [];
const failures = [];
const readElf = (flag, file) => execFileSync('readelf', [flag, '--wide', file], { encoding: 'utf8' });
for (const root of roots) for await (const file of files(root)) {
  const handle = await fs.open(file);
  const magic = Buffer.alloc(4);
  try { await handle.read(magic, 0, magic.length, 0); } finally { await handle.close(); }
  if (!magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) continue;
  const headers = readElf('-h', file);
  if (!/Machine:.*X86-64/i.test(headers)) failures.push(file + ' is not x86-64');
  const versions = readElf('--version-info', file).split('Version needs section').slice(1).join('');
  const required = {};
  for (const [, family, version] of versions.matchAll(/\bName: (GLIBCXX|GLIBC|CXXABI)_([0-9]+(?:\.[0-9]+)*)\b/g)) {
    if (!required[family] || newer(version, required[family])) required[family] = version;
  }
  for (const [family, version] of Object.entries(required)) {
    if (newer(version, limits[family])) failures.push(file + ' requires ' + family + '_' + version);
  }
  if (/\bName: GLIBC_(ABI_\w+|PRIVATE)\b/.test(versions)) failures.push(file + ' requires a newer or private glibc ABI');
  const dynamic = readElf('-d', file);
  const needed = [...dynamic.matchAll(/\(NEEDED\).*?\[([^\]]+)\]/g)].map(match => match[1]);
  const searchPaths = [...dynamic.matchAll(/\((?:RPATH|RUNPATH)\).*?\[([^\]]+)\]/g)].map(match => match[1]);
  let ldd;
  if (checkLoader && needed.length) {
    try { ldd = execFileSync('ldd', [file], { encoding: 'utf8' }); }
    catch (error) { ldd = String(error.stdout || '') + String(error.stderr || ''); failures.push(file + ' loader exited ' + error.status); }
    if (/\bnot found\b/.test(ldd)) failures.push(file + ' has libraries or versions not found by the loader');
  }
  records.push({ file, required, needed, searchPaths, ldd });
}
if (!records.length) failures.push('No ELF files inspected');
console.log(JSON.stringify({ status: failures.length ? 'FAIL' : 'PASS', limits, failures, files: records }, null, 2));
if (failures.length) process.exitCode = 1;
