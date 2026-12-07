import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Linux distribution builds require Linux x86-64.');
// FPM creates package metadata and the AppArmor resource after afterPack.
process.umask(0o022);
const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.resolve(process.env.CLAIMSPAN_LINUX_OUTPUT || path.join(root, 'release'));
const { version } = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const run = (binary, args, options = {}) => execFileSync(binary, args, { cwd: root, stdio: 'inherit', ...options });
const node = process.execPath;
run(node, ['scripts/prepare-ci-ffmpeg.mjs']);
run(node, ['scripts/prepare-linux-runtime.mjs']);
run('npm', ['run', 'compliance:notices']);
run('npm', ['run', 'build']);
run(node, ['node_modules/electron-builder/cli.js', '--config', 'build/electron-builder.cjs',
  '--config.directories.output=' + output, '--linux', '--x64', '--publish', 'never']);
const unpacked = path.join(output, 'linux-unpacked');
const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-portable-'));
const bundle = 'claimspan-' + version + '-linux-x64-portable';
const portable = path.join(staging, bundle);
try {
  await fs.mkdir(portable);
  await fs.cp(unpacked, path.join(portable, 'app'), { recursive: true,
    filter: file => !['chrome-sandbox', 'app-update.yml', 'package-type', 'apparmor-profile'].includes(path.basename(file)) });
  await fs.copyFile(path.join(root, 'build/portable-launch.sh'), path.join(portable, 'launch.sh'));
  run('cc', ['-O2', '-Wall', '-Wextra', '-Werror', '-march=x86-64', '-mtune=generic',
    '-fno-pie', '-no-pie', 'build/portable-launcher.c', '-o', path.join(portable, 'claimspan')]);
  await fs.chmod(path.join(portable, 'claimspan'), 0o755);
  const proof = await fs.open(path.join(output, 'linux-elf-abi.json'), 'w');
  try {
    run(node, ['scripts/check-linux-abi.mjs', unpacked, path.join(portable, 'claimspan')], { stdio: ['ignore', proof.fd, 'inherit'] });
  } finally { await proof.close(); }
  run('tar', ['--sort=name', '--numeric-owner', '--owner=0', '--group=0', '-czf',
    path.join(output, bundle + '.tar.gz'), '-C', staging, bundle]);
} finally {
  await fs.rm(staging, { recursive: true, force: true });
}
