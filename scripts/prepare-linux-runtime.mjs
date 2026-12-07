import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('The Linux bootstrap requires x86-64.');
const { uv, runtimeDirectory } = JSON.parse(await fs.readFile(new URL('../src/shared/linuxTargets.json', import.meta.url), 'utf8'));
const destination = new URL('../' + runtimeDirectory + '/', import.meta.url);
const digest = data => createHash('sha256').update(data).digest('hex');
const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-linux-uv-'));
try {
  const url = 'https://github.com/astral-sh/uv/releases/download/' + uv.version + '/' + uv.archive;
  const archive = path.join(staging, uv.archive);
  if (process.env.CLAIMSPAN_LINUX_UV_ARCHIVE) {
    await fs.copyFile(process.env.CLAIMSPAN_LINUX_UV_ARCHIVE, archive);
  } else {
    execFileSync('curl', ['--fail', '--location', '--retry', '3', '--proto', '=https', url, '--output', archive], { stdio: 'inherit' });
  }
  if (digest(await fs.readFile(archive)) !== uv.sha256) throw new Error('SHA-256 mismatch for ' + uv.archive);
  execFileSync('tar', ['-xzf', archive, '-C', staging, '--strip-components=1', 'uv-x86_64-unknown-linux-gnu/uv']);
  const binary = await fs.readFile(path.join(staging, 'uv'));
  await fs.mkdir(destination, { recursive: true });
  await fs.writeFile(new URL('uv', destination), binary, { mode: 0o755 });
  await fs.chmod(new URL('uv', destination), 0o755);
  await fs.writeFile(new URL('SHA256SUMS', destination), digest(binary) + '  uv\n');
  await fs.writeFile(new URL('BUILD_INFO.txt', destination), 'uv ' + uv.version + ' Linux x86-64\n' + url + '\nSHA-256 ' + uv.sha256 + '\n');
} finally {
  await fs.rm(staging, { recursive: true, force: true });
}
