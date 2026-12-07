import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-local-ai-e2e-'));
const port = 9237;
const electron = spawn(require('electron'), ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = '';
electron.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-16_384); });
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitFor(read, label, timeout = 15_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try { const value = await read(); if (value) return value; } catch { /* app still starting */ }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}.\n${stderr}`);
}

let socket;
try {
  const target = await waitFor(async () => {
    const values = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
    return values.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
  }, 'claimspan renderer');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0; const pending = new Map(); const errors = [];
  socket.onmessage = (event) => {
    const value = JSON.parse(event.data);
    if (value.id && pending.has(value.id)) { pending.get(value.id)(value); pending.delete(value.id); }
    else if (value.method === 'Runtime.exceptionThrown' || value.method === 'Log.entryAdded' && value.params?.entry?.level === 'error') errors.push(value);
  };
  const call = (method, params = {}) => new Promise((resolve) => { const id = ++sequence; pending.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const response = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.exception?.description ?? response.result.exceptionDetails.text);
    return response.result?.result?.value;
  };
  await call('Runtime.enable'); await call('Log.enable'); await call('Page.enable');
  await waitFor(() => evaluate(`document.body.innerText.includes('Your research')`), 'home screen');
  await evaluate(`(()=>{const button=[...document.querySelectorAll('button')].find((item)=>item.textContent.trim()==='Settings');if(!button)throw new Error('Settings button missing');button.click();return true})()`);
  await waitFor(() => evaluate(`document.querySelector('.local-ai-manager')!==null&&!document.querySelector('.local-ai-manager .diagnostics-loading')`), 'Local AI hardware inspection');
  const result = await evaluate(`(()=>{const panel=document.querySelector('.local-ai-manager');const box=panel.getBoundingClientRect();return {text:panel.innerText,width:box.width,height:box.height,overflow:panel.scrollWidth>panel.clientWidth,providers:[...document.querySelectorAll('.project-provider-default option')].map((item)=>item.textContent)}})()`);
  assert.match(result.text, /Local AI/);
  assert.match(result.text, /Qwen 3 4B/);
  assert.match(result.text, /Ollama (running|stopped|not installed)/i);
  assert.ok(result.width > 500 && result.height > 200, 'Local AI manager must be readable at the default desktop size.');
  assert.equal(result.overflow, false, 'Local AI manager must not overflow horizontally.');
  assert.deepEqual(errors, [], 'Local AI settings emitted renderer errors.');
  await evaluate(`document.querySelector('.local-ai-manager').scrollIntoView({block:'start'});true`);
  await delay(100);
  const screenshot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const screenshotPath = process.env.CLAIMSPAN_LOCAL_AI_SCREENSHOT ?? path.join(os.tmpdir(), 'claimspan-local-ai-settings.png');
  await fs.writeFile(screenshotPath, Buffer.from(screenshot.result.data, 'base64'));
  console.log(JSON.stringify({ result: 'PASS', screenshotPath, width: result.width, height: result.height }, null, 2));
  await evaluate('window.close();true');
} finally {
  socket?.close();
  if (!electron.killed) electron.kill('SIGTERM');
  await fs.rm(profile, { recursive: true, force: true });
}
