import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

if (process.platform !== 'linux') {
  throw new Error('The Windows VM orchestrator must run on the Linux host.');
}

const root = path.resolve(import.meta.dirname, '..');
const domain = process.env.CLAIMSPAN_WINDOWS_VM ?? 'win11';
const guestSource = process.env.CLAIMSPAN_WINDOWS_SOURCE ?? 'Z:\\claimspan';
const hostLog = path.join(root, 'release', 'windows', 'vm-build.log');

function virsh(args, options = {}) {
  const result = spawnSync('virsh', args, { encoding: 'utf8', stdio: options.inherit ? 'inherit' : 'pipe' });
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(result.stderr?.trim() || result.stdout?.trim() || `virsh ${args.join(' ')} failed.`);
  }
  return result;
}

function agent(payload, allowFailure = false) {
  const result = virsh(['qemu-agent-command', domain, JSON.stringify(payload)], { allowFailure });
  if (result.status !== 0) return undefined;
  const parsed = JSON.parse(result.stdout);
  if (parsed.error && !allowFailure) throw new Error(JSON.stringify(parsed.error));
  return parsed.return;
}

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitForAgent(timeoutMilliseconds = 180_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMilliseconds) {
    const ping = agent({ execute: 'guest-ping' }, true);
    if (ping !== undefined) return;
    await wait(2_000);
  }
  throw new Error(`QEMU Guest Agent did not become ready within ${timeoutMilliseconds / 1000} seconds.`);
}

function printNewLog(offset) {
  if (!existsSync(hostLog)) return offset;
  const content = readFileSync(hostLog, 'utf8');
  if (content.length > offset) process.stdout.write(content.slice(offset));
  return content.length;
}

const state = virsh(['domstate', domain]).stdout.trim();
if (state !== 'running') {
  console.log(`Starting Windows VM ${domain}...`);
  virsh(['start', domain], { inherit: true });
}
await waitForAgent();
console.log('QEMU Guest Agent is ready.');

const serviceCommand = "Set-Service -Name VirtioFsSvc -StartupType Automatic; Start-Service -Name VirtioFsSvc -ErrorAction SilentlyContinue; if (-not (Test-Path -LiteralPath '" + guestSource.replaceAll("'", "''") + "\\package.json')) { throw 'The shared claimspan source is unavailable.' }";
const serviceRun = agent({
  execute: 'guest-exec',
  arguments: {
    path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    arg: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', serviceCommand],
    'capture-output': true,
  },
});
for (;;) {
  const status = agent({ execute: 'guest-exec-status', arguments: { pid: serviceRun.pid } });
  if (status.exited) {
    if (status.exitcode !== 0) {
      const error = status['err-data'] ? Buffer.from(status['err-data'], 'base64').toString('utf8') : 'Unable to prepare VirtIO-FS.';
      throw new Error(error);
    }
    break;
  }
  await wait(500);
}

const guestScript = `${guestSource}\\scripts\\windows-vm-build.ps1`;
const guestLog = `${guestSource}\\release\\windows\\vm-build.log`;
rmSync(hostLog, { force: true });
console.log(`Running ${guestScript}...`);
const launched = agent({
  execute: 'guest-exec',
  arguments: {
    path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    arg: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', guestScript, '-Source', guestSource, '-LogPath', guestLog],
    'capture-output': false,
  },
});

let logOffset = 0;
for (;;) {
  logOffset = printNewLog(logOffset);
  const status = agent({ execute: 'guest-exec-status', arguments: { pid: launched.pid } });
  if (status.exited) {
    await wait(500);
    printNewLog(logOffset);
    if (status.exitcode !== 0) {
      throw new Error(`Native Windows build failed with exit code ${status.exitcode}. The VM remains running for diagnosis. See ${hostLog}.`);
    }
    break;
  }
  await wait(2_000);
}

const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const output = path.join(root, 'release', 'windows', pkg.version);
const names = [
  `claimspan-windows-${pkg.version}-x64-setup.exe`,
  `claimspan-windows-${pkg.version}-x64-portable.exe`,
  'SHA256SUMS.windows',
  'vm-build-result.json',
];
for (const name of names) {
  const file = path.join(output, name);
  if (!existsSync(file) || statSync(file).size === 0) throw new Error(`Expected Windows artifact is missing: ${file}`);
}

console.log(`Windows build completed: ${output}`);
console.log(readFileSync(path.join(output, 'SHA256SUMS.windows'), 'utf8').trim());
// A successful shutdown can remove the guest agent before libvirt receives
// its reply, so disappearance here is the expected terminal condition.
agent({ execute: 'guest-shutdown', arguments: { mode: 'powerdown' } }, true);
console.log(`Shutdown requested for ${domain}.`);
