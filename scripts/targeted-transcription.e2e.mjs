import assert from 'node:assert/strict';
import {startXvfb} from './e2e-platform.mjs';
import { spawn, execFile as execFileCallback } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

const execFile = promisify(execFileCallback);
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const packagedBinary = process.env.CLAIMSPAN_TEST_BINARY && path.resolve(process.env.CLAIMSPAN_TEST_BINARY);
const packagedResources = packagedBinary && path.resolve(process.env.CLAIMSPAN_TEST_RESOURCES || path.join(path.dirname(packagedBinary), 'resources'));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const runId = process.env.CLAIMSPAN_TARGET_RUN_ID || `${stamp}-${Math.random().toString(16).slice(2, 8)}`;
const artifacts = path.join(root, 'artifacts', 'e2e', `final-targeted-${runId}`);
const workspace = path.join(process.env.CLAIMSPAN_TEST_WORKSPACE_ROOT || os.tmpdir(), `claimspan-e2e-final-targeted-${runId}-transcription`);
const runtimeSeed = process.env.CLAIMSPAN_TRANSCRIPTION_RUNTIME_SEED;
const profile = path.join(workspace, 'profile');
const fixture = path.join(artifacts, 'fixtures', 'known-speech.wav');
const knownText = 'This is a controlled claimspan transcription test. The researcher reviews the evidence, checks every timestamp, and saves the final segment. The original source remains unchanged. After restart, the transcript and the research segment must still be available in the project.';
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const logs = [];
await Promise.all([fs.mkdir(profile, { recursive: true }), fs.mkdir(path.dirname(fixture), { recursive: true })]);
if (runtimeSeed) {
  // Reuse only runtime/model bytes, never an old project/profile or app build.
  // Relative venv/model links remain relative to the independent copied tree.
  const seed = path.resolve(runtimeSeed); await fs.access(path.join(seed, 'active.json'));
  await fs.cp(seed, path.join(workspace, '.claimspan', 'runtime', 'transcription'), { recursive: true, verbatimSymlinks: true });
  process.env.HF_HUB_OFFLINE = '1';
}
await fs.writeFile(path.join(workspace, '.claimspan-e2e-marker'), JSON.stringify({ runId, purpose: 'real transcription' }, null, 2));
await execFile('python3', [path.join(root, 'scripts', 'synthesize-speech.py'), fixture, knownText]);
const ffprobe = path.join(packagedResources || root, 'third_party', 'ffmpeg', 'linux-x64', 'ffprobe');
const duration = Number((await execFile(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nk=1:nw=1', fixture])).stdout.trim());
assert.ok(duration >= 10 && duration <= 30, `speech fixture duration ${duration}s is outside 10-30s`);

const dialogPlan = { open: { 'Choose Research Workspace': [[workspace]], 'Add Source Media': [[fixture], [fixture]] }, save: {}, message: {} };
let port;
let electron;
let xvfb;
let pages = [];
let actionCount = 0;

class Page {
  constructor(target) { this.target = target; this.pending = new Map(); this.sequence = 0; this.events = []; }
  async open() { this.socket = new WebSocket(this.target.webSocketDebuggerUrl); this.socket.onmessage = (event) => { const value = JSON.parse(event.data); if (value.id && this.pending.has(value.id)) { this.pending.get(value.id)(value); this.pending.delete(value.id); } else this.events.push(value); }; await new Promise((resolve, reject) => { this.socket.onopen = resolve; this.socket.onerror = reject; }); await this.call('Runtime.enable'); await this.call('Log.enable'); await this.call('Page.enable'); return this; }
  call(method, params = {}) { return new Promise((resolve) => { const id = ++this.sequence; this.pending.set(id, resolve); this.socket.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const response = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.exception?.description ?? response.result.exceptionDetails.text); return response.result?.result?.value; }
  async until(expression, label, timeout = 30_000) { const started = Date.now(); while (Date.now() - started < timeout) { if (await this.eval(expression).catch(() => false)) return; await wait(120); } throw new Error(`Timed out: ${label}`); }
  async click(selector) { await this.eval(`(()=>{const element=document.querySelector(${JSON.stringify(selector)});if(!element)throw new Error('Missing ${selector}');element.click();return true})()`); actionCount++; }
  async text(label, scope = 'document') { await this.eval(`(()=>{const root=${scope};const element=[...root.querySelectorAll('button,summary,[role=tab]')].find(item=>item.textContent.trim().includes(${JSON.stringify(label)}));if(!element)throw new Error('Missing control ${label}');element.click();return true})()`); actionCount++; }
  async fill(selector, value, index = 0) { await this.eval(`(()=>{const element=document.querySelectorAll(${JSON.stringify(selector)})[${index}];if(!element)throw new Error('Missing field ${selector}');const prototype=element instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(element,${JSON.stringify(value)});element.dispatchEvent(new Event('input',{bubbles:true}));element.dispatchEvent(new Event('change',{bubbles:true}));return true})()`); actionCount++; }
  async selectLabel(label, value) { await this.eval(`(()=>{const field=[...document.querySelectorAll('.settings-fields label')].find(item=>item.textContent.trim().startsWith(${JSON.stringify(label)}))?.querySelector('select');if(!field)throw new Error('Missing select ${label}');const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;setter.call(field,${JSON.stringify(value)});field.dispatchEvent(new Event('change',{bubbles:true}));return field.value})()`); actionCount++; }
  async settings() { await this.eval(`(()=>{const element=document.querySelector('[aria-label="Settings"]')||[...document.querySelectorAll('button')].find(item=>(item.title+' '+item.textContent).includes('Settings'));if(!element)throw new Error('Missing Settings control');element.click();return true})()`); actionCount++; }
  async shot(name) { const response = await this.call('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(artifacts, name), Buffer.from(response.result.data, 'base64')); }
  close() { this.socket?.close(); }
}

async function targets() { return fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json()); }
async function findPage(expression, timeout = 30_000) { const started = Date.now(); while (Date.now() - started < timeout) { for (const target of await targets().catch(() => [])) { if (target.type !== 'page') continue; const page = await new Page(target).open(); if (await page.eval(expression).catch(() => false)) { pages.push(page); return page; } page.close(); } await wait(120); } throw new Error('Renderer page not found'); }
async function start() {
  port = 9600 + Math.floor(Math.random() * 150);
  xvfb = await startXvfb();
  const env = { ...process.env, DISPLAY: xvfb.display };
  if (packagedBinary) {
    delete env.CLAIMSPAN_E2E_DIALOGS;
    env.XDG_CONFIG_HOME = path.join(profile, 'config');
    env.XDG_CACHE_HOME = path.join(profile, 'cache');
  } else env.CLAIMSPAN_E2E_DIALOGS = JSON.stringify(dialogPlan);
  const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`];
  if (!packagedBinary) args.unshift('.');
  electron = spawn(packagedBinary || require('electron'), args, {
    cwd: packagedBinary ? workspace : root, env, stdio: ['ignore', 'pipe', 'pipe']
  });
  electron.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  electron.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  return findPage(`document.body.innerText.includes('Choose Research Workspace')||document.body.innerText.includes('Your research')`, 60_000);
}
async function selectNativeFile(title, file) {
  const options = { env: { ...process.env, DISPLAY: xvfb.display }, timeout: 15_000 };
  const { stdout } = await execFile('xdotool', ['search', '--sync', '--onlyvisible', '--name', '^' + title + '$'], options);
  const window = stdout.trim().split('\n').at(-1);
  await execFile('xdotool', ['windowfocus', window, 'key', '--clearmodifiers', 'ctrl+l'], options);
  await execFile('xdotool', ['type', '--clearmodifiers', '--', file], options);
  await execFile('xdotool', ['key', 'Return'], options);
}
async function stop() { for (const page of pages.splice(0)) page.close(); if (electron && !electron.killed) { electron.kill('SIGTERM'); await Promise.race([new Promise((resolve) => electron.once('exit', resolve)), wait(5_000)]); } await xvfb?.stop(); await wait(300); }
async function treeSize(folder) { let bytes = 0; for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) { if (entry.isSymbolicLink()) continue; const target = path.join(folder, entry.name); bytes += entry.isDirectory() ? await treeSize(target) : await fs.stat(target).then((stat) => stat.size).catch(() => 0); } return bytes; }
async function processRows() { const { stdout } = await execFile('ps', ['-eo', 'pid=,ppid=,rss=,%cpu=,args=']); return stdout.trim().split('\n').map((line) => { const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/); return match ? { pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]), cpu: Number(match[4]), command: match[5] } : null; }).filter(Boolean); }
function descendantRows(rows, rootPid) { const ids = new Set([rootPid]); let changed = true; while (changed) { changed = false; for (const row of rows) if (ids.has(row.ppid) && !ids.has(row.pid)) { ids.add(row.pid); changed = true; } } return rows.filter((row) => ids.has(row.pid)); }
async function gpuSnapshot() { try { const [gpu, apps] = await Promise.all([execFile('nvidia-smi', ['--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits']), execFile('nvidia-smi', ['--query-compute-apps=pid,process_name,used_memory', '--format=csv,noheader,nounits'])]); const [utilization, memory] = gpu.stdout.trim().split(',').map((value) => Number(value.trim())); return { utilization, memoryMiB: memory, apps: apps.stdout.trim().split('\n').filter(Boolean) }; } catch (error) { return { utilization: null, memoryMiB: null, apps: [], error: String(error) }; } }
async function monitorUntil(projectPath, page, device, timeout = 360_000) { const transcriptPath = path.join(projectPath, 'transcript', 'transcript.json'); const samples = []; const messages = new Set(); const started = Date.now(); let failure = '';
  while (Date.now() - started < timeout) {
    const rows = descendantRows(await processRows(), electron.pid); const python = rows.filter((row) => row.command.includes(workspace) && /python/i.test(row.command)); const gpu = await gpuSnapshot(); const activity = await page.eval(`document.querySelector('.activity-bar')?.innerText||''`).catch(() => ''); if (activity) messages.add(activity.replace(/\s+/g, ' ').trim()); const toast = await page.eval(`document.querySelector('.toast.error-box')?.innerText||''`).catch(() => ''); if (toast) { failure = toast.trim(); break; }
    samples.push({ elapsedMs: Date.now() - started, device, python, totalCpu: Number(python.reduce((sum, row) => sum + row.cpu, 0).toFixed(1)), totalRssMiB: Number((python.reduce((sum, row) => sum + row.rssKb, 0) / 1024).toFixed(1)), gpu });
    const transcript = await fs.readFile(transcriptPath, 'utf8').then(JSON.parse).catch(() => null); if (transcript?.complete) return { transcript, elapsedMs: Date.now() - started, samples, messages: [...messages], failure: '' };
    await wait(250);
  }
  return { transcript: null, elapsedMs: Date.now() - started, samples, messages: [...messages], failure: failure || 'Timed out waiting for transcription' };
}
function normalWords(value) { return value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean); }
function editDistance(left, right) { const previous = Array.from({ length: right.length + 1 }, (_, index) => index); for (let i = 1; i <= left.length; i++) { let diagonal = previous[0]; previous[0] = i; for (let j = 1; j <= right.length; j++) { const above = previous[j]; previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1)); diagonal = above; } } return previous[right.length]; }
function summarize(run, expected) { if (!run.transcript) return { result: 'FAIL', error: run.failure, elapsedMs: run.elapsedMs, messages: run.messages, samples: run.samples }; const words = run.transcript.words; const actualText = words.map((word) => word.text).join(' '); const expectedWords = normalWords(expected); const actualWords = normalWords(actualText); const timestampsValid = words.length > 0 && words.every((word, index) => Number.isFinite(word.start) && Number.isFinite(word.end) && word.start >= 0 && word.end >= word.start && (index === 0 || word.start >= words[index - 1].start)); const wer = editDistance(expectedWords, actualWords) / expectedWords.length; const inferencePids = new Set(run.samples.flatMap((sample) => sample.python.filter((item) => item.command.includes('/transcribe.py ')).map((item) => item.pid))); const inferenceRows = run.samples.map((sample) => sample.python.filter((item) => inferencePids.has(item.pid) || inferencePids.has(item.ppid))); const pythonPids = [...inferencePids]; const pythonGpu = run.samples.some((sample) => sample.gpu.apps.some((item) => pythonPids.some((pid) => item.startsWith(String(pid) + ',')))); return { result: timestampsValid && words.length > 0 && wer <= 0.65 ? 'PASS' : 'FAIL', elapsedMs: run.elapsedMs, text: actualText, words: words.length, timestampRange: [words[0]?.start, words.at(-1)?.end], timestampsValid, wordErrorRate: Number(wer.toFixed(3)), peakCpu: Math.max(0, ...inferenceRows.map((rows) => rows.reduce((total, item) => total + item.cpu, 0))), peakRamMiB: Math.max(0, ...inferenceRows.map((rows) => Number((rows.reduce((total, item) => total + item.rssKb, 0) / 1024).toFixed(1)))), peakGpu: Math.max(0, ...run.samples.map((sample) => Number(sample.gpu.utilization) || 0)), peakVramMiB: Math.max(0, ...run.samples.map((sample) => Number(sample.gpu.memoryMiB) || 0)), pythonGpu, pythonPids, commands: [...new Set(inferenceRows.flatMap((rows) => rows.map((item) => item.command)))], messages: run.messages, samples: run.samples };
}
async function createProject(home, name) { await home.text('New Project'); await home.fill('.modal input', name); await home.fill('.modal textarea', 'Disposable real transcription release check'); await home.text('Create Project', `document.querySelector('.modal')`); const page = await findPage(`document.querySelector('.project-shell')!==null`, 30_000); await page.text('Add Source Media'); if (packagedBinary) await selectNativeFile('Add Source Media', fixture); await page.until(`document.querySelector('.modal')?.innerText.includes('How should this file be added?')`, 'media choice'); await page.text('Add Source Media', `document.querySelector('.modal')`); await page.until(`document.querySelector('.timeline-frame')!==null`, 'timeline', 60_000); return page; }
async function setTranscriptionSettings(page, model, device) { await page.settings(); await page.until(`document.querySelector('.settings-modal')!==null`, 'settings'); await page.selectLabel('Transcription model', model); await page.selectLabel('Transcription device', device); await page.text('Save settings', `document.querySelector('.settings-modal')`); await page.until(`document.querySelector('.status-line')?.innerText.includes('Settings saved')`, 'settings saved'); await page.text('Close', `document.querySelector('.settings-modal')`); }
async function closeProject(page) { await page.click('.project-header .header-left .icon-button'); await wait(700); }

const report = { runId, artifacts, workspace, profile, executable: packagedBinary || require('electron'), ffprobe, fixture: { path: fixture, duration, knownText }, setup: {}, runtime: {}, cpu: {}, cuda: {}, cleanup: {}, actions: 0 };
let home;
try {
  home = await start();
  if (await home.eval(`document.body.innerText.includes('Choose Research Workspace')`)) {
    await home.text('Choose Folder');
    if (packagedBinary) await selectNativeFile('Choose Research Workspace', workspace);
    await home.until(`document.body.innerText.includes('Your research')`, 'home');
  }
  await home.settings(); await home.until(`document.querySelector('.settings-modal')!==null`, 'settings'); await home.selectLabel('Transcription model', 'tiny.en'); await home.selectLabel('Transcription device', 'cpu');
  await home.until(`document.querySelector('.diagnostics')?.innerText.includes('Transcription runtime')`, 'diagnostics', 60_000);
  const runtimeSetupStarted = Date.now();
  if (!runtimeSeed && await home.eval(`[...document.querySelectorAll('.settings-modal button')].some(button=>button.textContent.includes('Setup / update local transcription'))`)) { await home.text('Setup / update local transcription', `document.querySelector('.settings-modal')`); await home.until(`document.querySelector('.status-line')?.innerText.includes('Local transcription is ready.')`, 'managed runtime ready', 900_000); }
  report.setup.runtimeSeed = runtimeSeed ?? null;
  report.setup.runtimeMs = Date.now() - runtimeSetupStarted;
  await home.text('Save settings', `document.querySelector('.settings-modal')`); await home.until(`document.querySelector('.status-line')?.innerText.includes('Settings saved')`, 'settings saved');
  const active = JSON.parse(await fs.readFile(path.join(workspace, '.claimspan', 'runtime', 'transcription', 'active.json'), 'utf8'));
  const runtimeRoot = path.join(workspace, '.claimspan', 'runtime', 'transcription'); const environment = path.join(runtimeRoot, 'versions', active.version); const python = path.join(environment, 'bin', 'python'); const models = path.join(runtimeRoot, 'models');
  report.runtime = { root: runtimeRoot, environment, models, sizeBytes: await treeSize(runtimeRoot) };
  const versionCode = "import json,platform,av,numpy,ctranslate2,faster_whisper; print(json.dumps({'python':platform.python_version(),'faster_whisper':getattr(faster_whisper,'__version__','unknown'),'ctranslate2':ctranslate2.__version__,'av':av.__version__,'numpy':numpy.__version__,'cuda_devices':ctranslate2.get_cuda_device_count(),'cpu_compute':list(ctranslate2.get_supported_compute_types('cpu')),'cuda_compute':list(ctranslate2.get_supported_compute_types('cuda')) if ctranslate2.get_cuda_device_count() else []}))";
  report.runtime.versions = JSON.parse((await execFile(python, ['-c', versionCode], { env: { ...process.env, HF_HOME: models, HUGGINGFACE_HUB_CACHE: path.join(models, 'hub') }, maxBuffer: 1024 * 1024 })).stdout);
  const modelStarted = Date.now();
  const preloadCode = `from faster_whisper import WhisperModel; WhisperModel('tiny.en',device='cpu',compute_type='int8',download_root=${JSON.stringify(models)})`;
  await execFile(python, ['-c', preloadCode], { env: { ...process.env, HF_HOME: models, HUGGINGFACE_HUB_CACHE: path.join(models, 'hub') }, timeout: 900_000, maxBuffer: 8 * 1024 * 1024 });
  report.setup.modelMs = Date.now() - modelStarted; report.runtime.modelSizeBytes = await treeSize(models);
  await home.text('Close', `document.querySelector('.settings-modal')`);

  let project = await createProject(home, 'CPU Inference'); const cpuPath = path.join(workspace, 'projects', 'cpu-inference');
  await project.click('[aria-label="Start local transcription"]'); const cpuRun = await monitorUntil(cpuPath, project, 'cpu'); report.cpu = summarize(cpuRun, knownText); await fs.writeFile(path.join(artifacts, 'transcription-cpu-samples.json'), JSON.stringify(cpuRun.samples, null, 2)); await project.shot('transcription-cpu.png'); assert.equal(report.cpu.result, 'PASS', report.cpu.error || `CPU WER ${report.cpu.wordErrorRate}`); assert.equal(report.cpu.pythonGpu, false, 'CPU inference appeared in NVIDIA compute process list');
  const ruler = await project.eval(`(()=>{const bounds=document.querySelector('.ruler').getBoundingClientRect();return{x:bounds.left+8,y:bounds.top+bounds.height/2,width:bounds.width}})()`); await project.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: ruler.x, y: ruler.y, button: 'left', buttons: 1, clickCount: 1 }); await project.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ruler.x + Math.min(180, ruler.width - 12), y: ruler.y, button: 'left', buttons: 1 }); await project.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ruler.x + Math.min(180, ruler.width - 12), y: ruler.y, button: 'left', buttons: 0, clickCount: 1 }); actionCount += 3; await project.until(`document.querySelector('.timeline-selection-action')!==null`, 'segment action'); await project.click('.timeline-selection-action'); await project.until(`document.querySelector('.segment')!==null`, 'created segment'); await wait(1000);
  const cpuSegmentFiles = (await fs.readdir(path.join(cpuPath, 'segments'))).filter((name) => name.startsWith('SEG-')); assert.ok(cpuSegmentFiles.length > 0, 'CPU transcript segment was not saved');
  await stop(); home = await start(); await home.until(`document.body.innerText.includes('Your research')`, 'home after restart'); await home.text('CPU Inference'); project = await findPage(`document.querySelector('.project-shell')!==null`); await project.until(`document.querySelector('.transcript-label small')?.textContent!=='—'`, 'persistent transcript'); assert.ok(await project.eval(`document.querySelectorAll('.segment').length>0`), 'segment did not survive restart'); report.cpu.persistence = true; await closeProject(project);

  await setTranscriptionSettings(home, 'tiny.en', 'cuda');
  project = await createProject(home, 'CUDA Inference'); const cudaPath = path.join(workspace, 'projects', 'cuda-inference');
  await project.click('[aria-label="Start local transcription"]'); const cudaRun = await monitorUntil(cudaPath, project, 'cuda'); report.cuda = summarize(cudaRun, knownText); await fs.writeFile(path.join(artifacts, 'transcription-cuda-samples.json'), JSON.stringify(cudaRun.samples, null, 2)); await project.shot('transcription-cuda.png');
  report.cuda.explicitDevice = 'cuda'; report.cuda.hiddenFallback = cudaRun.messages.some((message) => /fallback|retrying on cpu/i.test(message));
  if (report.cuda.result === 'PASS') { assert.equal(report.cuda.hiddenFallback, false, 'CUDA silently fell back to CPU'); assert.equal(report.cuda.pythonGpu, true, 'CUDA inference was not visible in NVIDIA compute processes'); }
} catch (error) {
  report.runnerError = error instanceof Error ? error.stack : String(error);
} finally {
  report.actions = actionCount;
  await stop().catch(() => undefined);
  const remaining = (await processRows()).filter((row) => row.command.includes(workspace) && /python|ffmpeg|ctranslate/i.test(row.command)); report.cleanup.remainingProcesses = remaining;
  const temporary = []; async function scan(folder) { for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) { const target = path.join(folder, entry.name); if (entry.isDirectory()) await scan(target); else if (/\.(partial|tmp)$/i.test(entry.name)) temporary.push(target); } } await scan(workspace); report.cleanup.temporaryFiles = temporary;
  const joinedLogs = logs.join('\n').slice(-2_000_000); report.cleanup.sensitiveLogMatches = [...joinedLogs.matchAll(/(api[_-]?key|authorization|bearer)\s*[:=]\s*\S+/ig)].map((match) => match[0]);
  await fs.writeFile(path.join(artifacts, 'transcription-electron.log'), joinedLogs); await fs.writeFile(path.join(artifacts, 'transcription-results.json'), JSON.stringify(report, null, 2)); await fs.writeFile(path.join(artifacts, 'environment.json'), JSON.stringify({ runId, platform: process.platform, release: os.release(), node: process.version, workspace, profile, display: process.env.DISPLAY, e2eMarker: true }, null, 2));
  await fs.writeFile(path.join(artifacts, 'reproduce.md'), `# Reproduce\n\n- \`npm run test:e2e:transcription-real\`\n- \`npm run test:e2e:transcription-real:cpu\` (the runner always performs the mandatory CPU workflow first)\n- \`npm run test:e2e:transcription-real:cuda\` (the runner then performs explicit CUDA without Auto fallback)\n`);
  await fs.writeFile(path.join(root, 'artifacts', 'e2e', 'latest-final-targeted.json'), JSON.stringify({ runId, artifacts, workspace, profile }, null, 2));
}

console.log(JSON.stringify(report, null, 2));
if (report.runnerError || report.cpu.result !== 'PASS' || (report.runtime.versions?.cuda_devices > 0 && report.cuda.result !== 'PASS') || report.cleanup.remainingProcesses.length || report.cleanup.temporaryFiles.length) process.exitCode = 1;
