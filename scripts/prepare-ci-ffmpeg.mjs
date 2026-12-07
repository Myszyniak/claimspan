import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = process.platform + '-' + process.arch;
const mediaTargets = JSON.parse(await fs.readFile(path.join(root, 'src/shared/mediaTargets.json'), 'utf8'));
const pinned = {
  'linux-x64': {
    archive: 'f6ffaa16d09b8807a002ffc1bf7885b38cb0ff416a100f5853ceef1dbf2fe362',
    ffmpeg: 'beaa9af50d6d23e79bfac586957f788d1c7ca4f5dc8dc54f09321ad37075524b',
    ffprobe: '1d80f1db000a0339099c7903364ef83b411a29d563d84bbdcd262b18f7f082f3',
  },
  'win32-x64': {
    archive: '2eef514a1e85a61fb4f778ef2a2b59ec746c69512553b488bb61d2ef7bb62635',
    ffmpeg: 'e684c6db11ec94f892ca395950f2f56ea1d53959dbb08acbdbdf0b326ff544ef',
    ffprobe: '0437271fa709da2f93f2bb939a8ae6fdfa3ead3f8efb854b93e4bff59766180c',
  },
}[target];
if (!pinned || !mediaTargets[target]) throw new Error('Unsupported CI media target ' + target);

async function verify(file, expected) {
  if (!(await fs.lstat(file)).isFile()) throw new Error('Expected a regular file at ' + file);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error('SHA-256 mismatch for ' + file);
}

const media = mediaTargets[target];
const archive = path.join(root, 'third_party/ffmpeg/ci', target + '.tar.xz');
const tools = ['ffmpeg', 'ffprobe'];
await verify(archive, pinned.archive);
const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-ci-ffmpeg-'));
try {
  execFileSync('tar', ['-xf', archive, '-C', staging, '--', ...tools.map(tool => media[tool])], { stdio: 'inherit' });
  for (const tool of tools) await verify(path.join(staging, media[tool]), pinned[tool]);

  const destination = path.join(root, media.directory);
  await fs.mkdir(destination, { recursive: true });
  for (const tool of tools) {
    const installed = path.join(destination, media[tool]);
    await fs.copyFile(path.join(staging, media[tool]), installed);
    if (process.platform !== 'win32') await fs.chmod(installed, 0o755);
  }
  console.log('Verified and installed the pinned FFmpeg and ffprobe for ' + target);
} finally {
  await fs.rm(staging, { recursive: true, force: true });
}
