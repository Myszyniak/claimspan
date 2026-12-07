import assert from 'node:assert/strict';
import {startXvfb} from './e2e-platform.mjs';
import { createHash } from 'node:crypto';
import { spawn, execFile as execFileCallback } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

const execFile = promisify(execFileCallback);
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const latest = await fs.readFile(path.join(root, 'artifacts', 'e2e', 'latest-final-targeted.json'), 'utf8').then(JSON.parse).catch(() => null);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const runId = process.env.CLAIMSPAN_TARGET_RUN_ID || latest?.runId || `${stamp}-${Math.random().toString(16).slice(2, 8)}`;
const artifacts = path.join(root, 'artifacts', 'e2e', `final-targeted-${runId}`);
const attemptId = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
const workspace = path.join(os.tmpdir(), `claimspan-e2e-final-targeted-${runId}-ffmpeg-kill-${attemptId}`);
const profile = path.join(workspace, 'profile');
const fixture = path.join(artifacts, 'fixtures', 'proxy-kill-4k.mkv');
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const ffmpeg = path.join(root, 'third_party', 'ffmpeg', 'linux-x64', 'ffmpeg');
const ffprobe = path.join(root, 'third_party', 'ffmpeg', 'linux-x64', 'ffprobe');
await Promise.all([fs.mkdir(profile, { recursive: true }), fs.mkdir(path.dirname(fixture), { recursive: true })]);
await fs.writeFile(path.join(workspace, '.claimspan-e2e-marker'), JSON.stringify({ runId, purpose: 'real FFmpeg SIGKILL recovery' }, null, 2));

async function runTool(command, args) { const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] }); let error = ''; child.stderr.on('data', (chunk) => { error = (error + chunk).slice(-20_000); }); const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); }); if (code !== 0) throw new Error(error); }
if (!(await fs.stat(fixture).then((stat) => stat.size > 1_000_000).catch(() => false))) await runTool(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '60', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '35', '-c:a', 'aac', '-b:a', '96k', '-shortest', fixture]);
async function sha256(file) { const hash = createHash('sha256'); const handle = await fs.open(file, 'r'); try { for await (const chunk of handle.createReadStream()) hash.update(chunk); } finally { await handle.close(); } return hash.digest('hex'); }
const originalBefore = { sizeBytes: (await fs.stat(fixture)).size, sha256: await sha256(fixture) };

const dialogPlan = { open: { 'Choose Research Workspace': [[workspace]], 'Add Source Media': [[fixture]] }, save: {}, message: {} };
let port, electron, xvfb; let pages = []; const logs = []; let actions = 0;
class Page {
  constructor(target) { this.target = target; this.pending = new Map(); this.sequence = 0; }
  async open() { this.socket = new WebSocket(this.target.webSocketDebuggerUrl); this.socket.onmessage = (event) => { const value = JSON.parse(event.data); if (value.id && this.pending.has(value.id)) { this.pending.get(value.id)(value); this.pending.delete(value.id); } }; await new Promise((resolve, reject) => { this.socket.onopen = resolve; this.socket.onerror = reject; }); await this.call('Runtime.enable'); await this.call('Page.enable'); return this; }
  call(method, params = {}) { return new Promise((resolve) => { const id = ++this.sequence; this.pending.set(id, resolve); this.socket.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const response = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.exception?.description ?? response.result.exceptionDetails.text); return response.result?.result?.value; }
  async until(expression, label, timeout = 30_000) { const started = Date.now(); while (Date.now() - started < timeout) { if (await this.eval(expression).catch(() => false)) return; await wait(100); } throw new Error(`Timed out: ${label}`); }
  async text(label, scope = 'document') { await this.eval(`(()=>{const root=${scope};const element=[...root.querySelectorAll('button,summary,[role=tab]')].find(item=>item.textContent.trim().includes(${JSON.stringify(label)}));if(!element)throw new Error('Missing control ${label}');element.click();return true})()`); actions++; }
  async fill(selector, value, index = 0) { await this.eval(`(()=>{const element=document.querySelectorAll(${JSON.stringify(selector)})[${index}];if(!element)throw new Error('Missing field ${selector}');const prototype=element instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(element,${JSON.stringify(value)});element.dispatchEvent(new Event('input',{bubbles:true}));element.dispatchEvent(new Event('change',{bubbles:true}));return true})()`); actions++; }
  async shot(name) { const response = await this.call('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(artifacts, name), Buffer.from(response.result.data, 'base64')); }
  close() { this.socket?.close(); }
}
async function targets() { return fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json()); }
async function findPage(expression, timeout = 30_000) { const started = Date.now(); while (Date.now() - started < timeout) { for (const target of await targets().catch(() => [])) { if (target.type !== 'page') continue; const page = await new Page(target).open(); if (await page.eval(expression).catch(() => false)) { pages.push(page); return page; } page.close(); } await wait(100); } throw new Error('Renderer page not found'); }
async function start() { port = 9750 + Math.floor(Math.random() * 100); xvfb = await startXvfb(); electron = spawn(require('electron'), ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`], { cwd: root, env: { ...process.env, DISPLAY: xvfb.display, CLAIMSPAN_E2E_DIALOGS: JSON.stringify(dialogPlan) }, stdio: ['ignore', 'pipe', 'pipe'] }); electron.stdout.on('data', (chunk) => logs.push(chunk.toString())); electron.stderr.on('data', (chunk) => logs.push(chunk.toString())); return findPage(`document.body.innerText.includes('Choose Research Workspace')||document.body.innerText.includes('Your research')`, 60_000); }
async function stop() { for (const page of pages.splice(0)) page.close(); if (electron && !electron.killed) { electron.kill('SIGTERM'); await Promise.race([new Promise((resolve) => electron.once('exit', resolve)), wait(5_000)]); } await xvfb?.stop(); await wait(300); }
async function processRows() { const { stdout } = await execFile('ps', ['-eo', 'pid=,ppid=,rss=,%cpu=,args=']); return stdout.trim().split('\n').map((line) => { const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/); return match ? { pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]), cpu: Number(match[4]), command: match[5] } : null; }).filter(Boolean); }
function descendants(rows, rootPid) { const ids = new Set([rootPid]); let changed = true; while (changed) { changed = false; for (const row of rows) if (ids.has(row.ppid) && !ids.has(row.pid)) { ids.add(row.pid); changed = true; } } return rows.filter((row) => ids.has(row.pid)); }
async function partials(projectPath) { const folder = path.join(projectPath, 'cache', 'proxy'); return (await fs.readdir(folder).catch(() => [])).filter((name) => name.includes('.partial')).map((name) => path.join(folder, name)); }

const projectPath = path.join(workspace, 'projects', 'ffmpeg-kill-recovery');
const sourcePath = path.join(projectPath, 'media', 'source.json');
const result = { runId, artifacts, workspace, profile, fixture, originalBefore, kill: {}, recovery: {}, finalProxy: {}, cleanup: {}, actions: 0 };
let home, project;
try {
  home = await start(); if (await home.eval(`document.body.innerText.includes('Choose Research Workspace')`)) { await home.text('Choose Folder'); await home.until(`document.body.innerText.includes('Your research')`, 'home'); }
  await home.text('New Project'); await home.fill('.modal input', 'FFmpeg Kill Recovery'); await home.fill('.modal textarea', 'Disposable forced proxy interruption test'); await home.text('Create Project', `document.querySelector('.modal')`); project = await findPage(`document.querySelector('.project-shell')!==null`); await project.text('Add Source Media'); await project.until(`document.querySelector('.modal')?.innerText.includes('How should this file be added?')`, 'media choice'); await project.text('Add Source Media', `document.querySelector('.modal')`);
  const buildingStarted = Date.now(); let source, child, partial;
  while (Date.now() - buildingStarted < 120_000) {
    source = await fs.readFile(sourcePath, 'utf8').then(JSON.parse).catch(() => null); const rows = descendants(await processRows(), electron.pid); child = rows.find((row) => /ffmpeg(?:\s|$)/.test(row.command) && row.command.includes('playback-v2-') && row.command.includes('.partial.mp4')); const candidates = await partials(projectPath); partial = candidates.find(async (file) => (await fs.stat(file)).size > 0) ?? candidates[0];
    if (source?.proxy?.status === 'building' && child && partial && await fs.stat(partial).then((stat) => stat.size > 0).catch(() => false)) break; await wait(100);
  }
  assert.equal(source?.proxy?.status, 'building', 'proxy did not enter building'); assert.ok(child?.pid, 'owned proxy FFmpeg PID not found'); assert.ok(partial, 'proxy partial not found'); const partialStat = await fs.stat(partial); assert.ok(partialStat.size > 0, 'proxy partial is empty');
  result.kill = { pid: child.pid, command: child.command, partial, partialBytesBeforeKill: partialStat.size, metadataBeforeKill: source, signal: 'SIGKILL', killedAt: new Date().toISOString() };
  process.kill(child.pid, 'SIGKILL');
  const killedAt = Date.now(); while (Date.now() - killedAt < 30_000) { source = await fs.readFile(sourcePath, 'utf8').then(JSON.parse).catch(() => null); if (source?.proxy?.status === 'failed') break; await wait(100); }
  result.kill.metadataAfterKill = source; result.kill.uiMessage = await project.eval(`document.querySelector('.toast.error-box')?.innerText||''`); result.kill.partialExistsAfterHandler = await fs.stat(partial).then(() => true).catch(() => false); result.kill.appAlive = await project.eval(`Boolean(document.querySelector('.project-shell'))`); await project.shot('ffmpeg-kill-error.png');
  assert.equal(source.proxy.status, 'failed', 'proxy remained building after SIGKILL'); assert.equal(source.playbackActive, 'original'); assert.equal(result.kill.partialExistsAfterHandler, false, 'partial survived failure handler'); assert.equal(result.kill.appAlive, true, 'application crashed after FFmpeg kill'); assert.match(result.kill.uiMessage, /interrupted before completion/i, 'interruption message is not actionable');
  result.kill.orphansAfterKill = (await processRows()).filter((row) => row.command.includes(projectPath) && /ffmpeg/.test(row.command)); assert.equal(result.kill.orphansAfterKill.length, 0, 'orphan FFmpeg remained after kill');

  await stop(); home = await start(); await home.until(`document.body.innerText.includes('Your research')`, 'home after restart'); await home.text('FFmpeg Kill Recovery'); project = await findPage(`document.querySelector('.project-shell')!==null`); await project.until(`document.querySelector('.timeline-frame')!==null`, 'project reopened'); source = JSON.parse(await fs.readFile(sourcePath, 'utf8')); result.recovery = { metadataAfterRestart: source, partialsAfterRestart: await partials(projectPath), sourceExists: await fs.stat(source.path).then((stat) => stat.isFile()).catch(() => false) };
  assert.notEqual(source.proxy.status, 'building'); assert.equal(result.recovery.partialsAfterRestart.length, 0); assert.equal(result.recovery.sourceExists, true);
  const failedProxyPath = source.proxy?.path; await project.text('Build proxy'); const retryStarted = Date.now(); let retryObserved = false; while (Date.now() - retryStarted < 300_000) { source = JSON.parse(await fs.readFile(sourcePath, 'utf8')); if (source.proxy?.status === 'building' || source.proxy?.path !== failedProxyPath) retryObserved = true; if (source.proxy?.status === 'ready') break; if (retryObserved && source.proxy?.status === 'failed') throw new Error(source.proxy.error); await wait(200); }
  assert.equal(retryObserved, true, 'proxy retry never started');
  assert.equal(source.proxy.status, 'ready', 'proxy retry did not complete'); const probe = JSON.parse((await execFile(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', source.proxy.path])).stdout); const video = probe.streams.find((stream) => stream.codec_type === 'video'); const audio = probe.streams.find((stream) => stream.codec_type === 'audio'); const originalAfter = { sizeBytes: (await fs.stat(fixture)).size, sha256: await sha256(fixture) }; result.finalProxy = { retryMs: Date.now() - retryStarted, metadata: source.proxy, bytes: (await fs.stat(source.proxy.path)).size, video: { codec: video?.codec_name, width: video?.width, height: video?.height }, audio: { codec: audio?.codec_name }, originalAfter };
  assert.equal(video.codec_name, 'h264'); assert.ok(video.width <= 854 && video.height <= 480); assert.equal(audio.codec_name, 'aac'); assert.deepEqual(originalAfter, originalBefore); await project.shot('ffmpeg-recovery-ready.png');
} catch (error) { result.runnerError = error instanceof Error ? error.stack : String(error); }
finally {
  result.actions = actions; await stop().catch(() => undefined); result.cleanup.orphans = (await processRows()).filter((row) => row.command.includes(workspace) && /ffmpeg/.test(row.command)); result.cleanup.partials = await partials(projectPath); await fs.writeFile(path.join(artifacts, 'ffmpeg-kill.log'), JSON.stringify(result, null, 2)); await fs.writeFile(path.join(artifacts, 'ffmpeg-electron.log'), logs.join('\n').slice(-1_000_000)); await fs.writeFile(path.join(artifacts, 'ffmpeg-kill-result.json'), JSON.stringify(result, null, 2));
}
console.log(JSON.stringify(result, null, 2));
if (result.runnerError || result.cleanup.orphans.length || result.cleanup.partials.length) process.exitCode = 1;
