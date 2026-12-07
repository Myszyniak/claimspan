import assert from 'node:assert/strict';
import {startXvfb} from './e2e-platform.mjs';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const binary = path.resolve(process.argv[2] || path.join(root, 'release', 'linux-unpacked', 'claimspan'));
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const output = path.join(root, 'artifacts', 'e2e', `release-smoke-${runId}`);
const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-release-smoke-'));
const profile = path.join(isolatedHome, 'profile');
await fs.mkdir(output, { recursive: true }); await fs.mkdir(profile, { recursive: true });
await fs.access(binary);

const port = 9700 + Math.floor(Math.random() * 200); const logs = [];
const xvfb = process.env.DISPLAY || process.env.WAYLAND_DISPLAY ? null : await startXvfb({screen:'1280x800x24'});
const env = { ...process.env, XDG_CONFIG_HOME: path.join(isolatedHome, 'config') };
if (xvfb) env.DISPLAY = xvfb.display;
const app = spawn(binary, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`], { cwd: isolatedHome, env, stdio: ['ignore', 'pipe', 'pipe'] });
app.stdout.on('data', (chunk) => logs.push(chunk.toString())); app.stderr.on('data', (chunk) => logs.push(chunk.toString()));

let socket; const pending = new Map(); let sequence = 0; const events = [];
async function command(method, params = {}) { return new Promise((resolve) => { const id = ++sequence; pending.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); }); }
async function evaluate(expression) { const response = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.text); return response.result?.result?.value; }
try {
  const deadline = Date.now() + 20_000; let target;
  while (Date.now() < deadline) { const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((value) => value.json()).catch(() => []); target = targets.find((item) => item.type === 'page'); if (target) break; await new Promise((resolve) => setTimeout(resolve, 100)); }
  assert.ok(target, 'packaged renderer target did not start');
  socket = new WebSocket(target.webSocketDebuggerUrl); socket.onmessage = (event) => { const value = JSON.parse(event.data); if (value.id && pending.has(value.id)) { pending.get(value.id)(value); pending.delete(value.id); } else events.push(value); };
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; }); await command('Runtime.enable'); await command('Log.enable'); await command('Page.enable');
  const uiDeadline = Date.now() + 15_000; while (Date.now() < uiDeadline && !(await evaluate(`document.body.innerText.includes('Choose Research Workspace')`))) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await evaluate(`document.body.innerText.includes('Choose Research Workspace')`), true);
  assert.equal(await evaluate(`location.protocol`), 'file:'); assert.equal(await evaluate(`document.title`), 'claimspan');
  const errors = events.filter((event) => event.method === 'Runtime.exceptionThrown' || event.method === 'Log.entryAdded' && event.params?.entry?.level === 'error'); assert.deepEqual(errors, []);
  const result = { runId, status: 'PASS', binary, isolatedHome, protocol: 'file:', title: 'claimspan', rendererErrors: 0,
    session: xvfb ? 'Xvfb' : process.env.XDG_SESSION_TYPE || 'unknown' };
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ ...result, artifacts: output }, null, 2));
} finally {
  socket?.close(); if (!app.killed) app.kill('SIGTERM'); await xvfb?.stop(); await fs.writeFile(path.join(output, 'electron.log'), logs.join(''));
}
