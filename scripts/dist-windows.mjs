import { spawnSync } from 'node:child_process';
import path from 'node:path';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('Windows packages must be built natively on Windows x64.');
}

const root = path.resolve(import.meta.dirname, '..');
function runNode(script, args = []) {
  const result = spawnSync(process.execPath, [path.join(root, script), ...args], {
    cwd: root,
    env: { ...process.env, CLAIMSPAN_BUILD_TARGET: 'win32-x64' },
    stdio: 'inherit',
    shell: false
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

runNode('scripts/verify-windows-preflight.mjs');
runNode('scripts/generate-third-party-notices.mjs');
runNode('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.electron.json']);
runNode('node_modules/vite/bin/vite.js', ['build']);
runNode('node_modules/electron-builder/cli.js', [
  '--config', 'build/electron-builder.cjs', '--win', 'nsis', 'portable', '--x64', '--publish', 'never'
]);
