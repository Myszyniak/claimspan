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
    archive: '4fa977a98dd7460df21e8c52c9bf221a924037b965489b9b5b280cea912bb42a',
    ffmpeg: 'd2e3303cafaecbf8a2411381b2871f6c150cd5ca06f3050aaff165e603081fd5',
    ffprobe: '58328c3c084cafc204422ad71ca209c72a43d9abee3814182ff438cd53517659',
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
const metadata = process.platform === 'linux' ? ['BUILD_INFO.txt', 'SHA256SUMS'] : [];
await verify(archive, pinned.archive);
const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-ci-ffmpeg-'));
try {
  execFileSync('tar', ['-xf', archive, '-C', staging, '--', ...tools.map(tool => media[tool]), ...metadata], { stdio: 'inherit' });
  for (const tool of tools) await verify(path.join(staging, media[tool]), pinned[tool]);

  const destination = path.join(root, media.directory);
  await fs.mkdir(destination, { recursive: true });
  for (const tool of tools) {
    const installed = path.join(destination, media[tool]);
    await fs.copyFile(path.join(staging, media[tool]), installed);
    if (process.platform !== 'win32') await fs.chmod(installed, 0o755);
  }
  for (const file of metadata) await fs.copyFile(path.join(staging, file), path.join(destination, file));
  console.log('Verified and installed the pinned FFmpeg and ffprobe for ' + target);
} finally {
  await fs.rm(staging, { recursive: true, force: true });
}
