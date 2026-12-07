import assert from 'node:assert/strict';

const endpoint = process.env.CLAIMSPAN_CDP_ENDPOINT ?? 'http://127.0.0.1:9223';
const projectName = process.env.CLAIMSPAN_E2E_PROJECT;
const matrixName = process.env.CLAIMSPAN_E2E_MATRIX;
if (!projectName || !matrixName) throw new Error('CLAIMSPAN_E2E_PROJECT and CLAIMSPAN_E2E_MATRIX must name disposable local QA fixtures.');

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
async function targets() { return fetch(`${endpoint}/json/list`).then((response) => response.json()); }
async function waitFor(read, message, timeout = 8_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) { const value = await read(); if (value) return value; await delay(100); }
  throw new Error(`Timed out: ${message}`);
}

async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map(); const events = []; let sequence = 0;
  socket.onmessage = (event) => {
    const value = JSON.parse(event.data);
    if (value.id && pending.has(value.id)) { pending.get(value.id)(value); pending.delete(value.id); }
    else events.push(value);
  };
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const call = (method, params = {}) => new Promise((resolve) => { const id = ++sequence; pending.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const response = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.exception?.description ?? response.result.exceptionDetails.text);
    return response.result?.result?.value;
  };
  await call('Runtime.enable'); await call('Log.enable');
  return { target, socket, call, evaluate, events, close: () => socket.close() };
}

async function pageContaining(text) {
  for (const target of await targets()) {
    if (target.type !== 'page') continue;
    const page = await connect(target);
    const found = await page.evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`);
    if (found) return page;
    page.close();
  }
}

async function pageMatching(selector) {
  for (const target of await targets()) {
    if (target.type !== 'page') continue;
    const page = await connect(target);
    const found = await page.evaluate(`document.querySelector(${JSON.stringify(selector)})!==null`);
    if (found) return page;
    page.close();
  }
}

function errorEvents(page) {
  return page.events.filter((event) => event.method === 'Runtime.exceptionThrown' || event.method === 'Log.entryAdded' && event.params?.entry?.level === 'error' || event.method === 'Runtime.consoleAPICalled' && event.params?.type === 'error');
}

async function movePointer(page, from, to, steps = 12, release = false) {
  await page.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
  for (let index = 1; index <= steps; index += 1) {
    const progress = index / steps;
    await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress, button: 'left', buttons: 1 });
    await delay(12);
  }
  if (release) await page.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
}

async function releasePointer(page, point) {
  await page.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1 });
}

async function pressEscape(page) {
  await page.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await page.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
}

let home = await pageContaining('Your research');
if (!home) {
  home = await waitFor(() => pageMatching('.dock-workspace[data-workspace-kind="matrix"]'), 'home or Matrix window');
  await home.evaluate(`(()=>{const button=document.querySelector('[aria-label="Close Evidence Matrix"]');if(!button)throw new Error('Matrix close control missing');button.click();return true})()`);
  await waitFor(() => home.evaluate(`document.body.innerText.includes('Your research')`), 'home window after closing Matrix');
}
await home.evaluate(`(()=>{const button=document.querySelector('[aria-label="Open ${projectName.replaceAll('"', '\\"')}"]');if(!button)throw new Error('Test project is unavailable');button.click();return true})()`);
const project = await waitFor(() => pageMatching('.dock-workspace[data-workspace-kind="project"]'), 'project workspace window');

const geometry = await project.evaluate(`(()=>{const app=document.querySelector('.application-content').getBoundingClientRect();const workspace=document.querySelector('.dock-workspace').getBoundingClientRect();return {app:{w:app.width,h:app.height,bottom:app.bottom},workspace:{w:workspace.width,h:workspace.height,bottom:workspace.bottom},viewport:{w:innerWidth,h:innerHeight,x:screenX,y:screenY}}})()`);
assert.ok(geometry.workspace.h >= geometry.app.h - 60, 'workspace must fill the application content below compact project chrome');
assert.ok(Math.abs(geometry.workspace.bottom - geometry.app.bottom) < 2, 'workspace must reach the bottom of the application content');
assert.ok(geometry.viewport.h > geometry.viewport.w && geometry.viewport.w >= 1000 && geometry.viewport.x === 0 && geometry.viewport.y === 0, 'test window must be on the portrait Samsung test bounds in Chromium logical pixels');

await project.evaluate(`(()=>{if(!document.querySelector('.dock-workspace-menu'))document.querySelector('[aria-label="Workspace layouts"]').click();return true})()`);
await waitFor(() => project.evaluate(`document.querySelector('.dock-workspace-menu')!==null`), 'layout menu before reset');
await project.evaluate(`(()=>{const button=[...document.querySelectorAll('.dock-workspace-menu button')].find((item)=>item.textContent.includes('Reset workspace'));if(!button)throw new Error('Reset layout control missing');button.click();return true})()`);

const panelIds = await project.evaluate(`[...document.querySelectorAll('.dock-panel')].map((panel)=>panel.querySelector('.dock-panel-title')?.textContent.trim())`);
for (const title of ['Media Timeline', 'Media Player', 'Transcript', 'Project Browser', 'Inspector', 'Research Chat']) assert.ok(panelIds.includes(title), `${title} must be mounted in the canonical workspace`);

await delay(120);
const layoutBeforeLiveDrag = await project.evaluate(`(()=>{const key=Object.keys(localStorage).find((item)=>item.startsWith('claimspan:workspace-layout:project:'));return key?localStorage.getItem(key):null})()`);
await project.evaluate(`(()=>{const input=document.querySelector('[aria-label="Search Project Browser"]');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'live-state-sentinel');input.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
const liveDragGeometry = await project.evaluate(`(()=>{const panel=(title)=>[...document.querySelectorAll('.dock-panel')].find((item)=>item.querySelector('.dock-panel-title')?.textContent.trim()===title);const source=panel('Project Browser')?.querySelector('.dock-panel-header')?.getBoundingClientRect();const target=panel('Media Timeline')?.closest('.dock-leaf')?.getBoundingClientRect();const unrelated=panel('Research Chat')?.closest('.dock-leaf')?.getBoundingClientRect();if(!source||!target||!unrelated)throw new Error('Live drag geometry is unavailable');return {from:{x:source.left+source.width/2,y:source.top+source.height/2},to:{x:target.left+target.width/2,y:target.top+48},targetBefore:{width:target.width,height:target.height},unrelatedBefore:{width:unrelated.width,height:unrelated.height}}})()`);
await movePointer(project, liveDragGeometry.from, liveDragGeometry.to);
await waitFor(() => project.evaluate(`document.querySelector('.dock-preview-slot')!==null`), 'live docking preview before release');
const livePreview = await project.evaluate(`(()=>{const slot=document.querySelector('.dock-preview-slot').getBoundingClientRect();const timeline=[...document.querySelectorAll('.dock-panel')].find((item)=>item.querySelector('.dock-panel-title')?.textContent.trim()==='Media Timeline')?.closest('.dock-leaf')?.getBoundingClientRect();const unrelated=[...document.querySelectorAll('.dock-panel')].find((item)=>item.querySelector('.dock-panel-title')?.textContent.trim()==='Research Chat')?.closest('.dock-leaf')?.getBoundingClientRect();const key=Object.keys(localStorage).find((item)=>item.startsWith('claimspan:workspace-layout:project:'));return {active:document.querySelector('.dock-workspace').classList.contains('dock-live-reflow'),slot:{width:slot.width,height:slot.height},timeline:{width:timeline.width,height:timeline.height},unrelated:{width:unrelated.width,height:unrelated.height},stored:key?localStorage.getItem(key):null,oldOverlay:document.querySelector('.dock-drop-overlay,.dock-drop-zone')!==null,parked:document.querySelector('.dock-drag-parking .project-browser-panel')!==null}})()`);
assert.equal(livePreview.active, true, 'workspace must enter live-reflow mode before pointer release');
assert.equal(livePreview.oldOverlay, false, 'the five-zone overlay must not return');
assert.equal(livePreview.parked, true, 'the functional panel DOM must remain mounted while its preview moves');
assert.ok(livePreview.slot.height >= 250, 'real layout space must open for Project Browser');
assert.ok(livePreview.timeline.height < liveDragGeometry.targetBefore.height, 'Timeline must surrender space before drop');
assert.ok(Math.abs(livePreview.unrelated.height - liveDragGeometry.unrelatedBefore.height) < 2, 'unrelated Research Chat geometry must remain stable');
assert.equal(livePreview.stored, layoutBeforeLiveDrag, 'temporary pointer previews must not overwrite persistence');
await releasePointer(project, liveDragGeometry.to);
await waitFor(() => project.evaluate(`document.querySelector('.dock-preview-slot')===null`), 'committed live docking layout');
assert.equal(await project.evaluate(`document.querySelector('[aria-label="Search Project Browser"]')?.value`), 'live-state-sentinel', 'dock commit must preserve Project Browser local state');
await delay(120);
assert.notEqual(await project.evaluate(`(()=>{const key=Object.keys(localStorage).find((item)=>item.startsWith('claimspan:workspace-layout:project:'));return key?localStorage.getItem(key):null})()`), layoutBeforeLiveDrag, 'accepted drop must persist only after release');

const cancelBefore = await project.evaluate(`(()=>{const key=Object.keys(localStorage).find((item)=>item.startsWith('claimspan:workspace-layout:project:'));return key?localStorage.getItem(key):null})()`);
const cancelGeometry = await project.evaluate(`(()=>{const panel=(title)=>[...document.querySelectorAll('.dock-panel')].find((item)=>item.querySelector('.dock-panel-title')?.textContent.trim()===title);const source=panel('Inspector')?.querySelector('.dock-panel-header')?.getBoundingClientRect();const target=panel('Media Timeline')?.closest('.dock-leaf')?.getBoundingClientRect();if(!source||!target)throw new Error('Escape drag geometry is unavailable');return {from:{x:source.left+source.width/2,y:source.top+source.height/2},to:{x:target.left+target.width/2,y:target.bottom-45}}})()`);
await movePointer(project, cancelGeometry.from, cancelGeometry.to);
await waitFor(() => project.evaluate(`document.querySelector('.dock-preview-slot')!==null`), 'preview before Escape');
await pressEscape(project); await releasePointer(project, cancelGeometry.to); await delay(120);
assert.equal(await project.evaluate(`document.querySelector('.dock-preview-slot')===null&&!document.querySelector('.dock-workspace').classList.contains('dock-live-reflow')`), true, 'Escape must cancel the drag cleanly');
assert.equal(await project.evaluate(`(()=>{const key=Object.keys(localStorage).find((item)=>item.startsWith('claimspan:workspace-layout:project:'));return key?localStorage.getItem(key):null})()`), cancelBefore, 'Escape must restore the exact committed layout');

await project.evaluate(`(()=>{const button=[...document.querySelectorAll('.project-header button')].find((item)=>item.textContent.trim()==='Generate report');if(!button)throw new Error('Generate report header action missing');button.click();return true})()`);
await waitFor(() => project.evaluate(`document.querySelector('.report-generator-workspace')!==null`), 'standalone report generator');
assert.equal(await project.evaluate(`document.querySelector('.report-generator-workspace h2')?.textContent.trim()`), 'Generate Report');
assert.equal(await project.evaluate(`document.querySelector('.report-generator-workspace nav')===null`), true, 'report generation must not remain a Research Workspace tab');
await project.evaluate(`document.querySelector('[aria-label="Close Generate Report"]').click();true`);

await project.evaluate(`(()=>{const tab=[...document.querySelectorAll('[role="tab"]')].find((item)=>item.textContent.trim()==='Research Workspace');if(!tab)throw new Error('Research workspace tab missing');tab.click();return true})()`);
assert.equal(await project.evaluate(`document.querySelector('.research-cases-workspace nav')===null`), true, 'Project Evidence must not remain in Research Workspace navigation');
assert.equal(await project.evaluate(`document.querySelector('.research-cases-workspace')?.innerText.includes('Research Cases')`), true, 'Research Workspace must retain Research Cases');
await project.evaluate(`(()=>{document.querySelector('[aria-label="Minimize Research Workspace"]').click();return true})()`);
await project.evaluate(`(()=>{[...document.querySelectorAll('.dock-minimized-bar button')].find((item)=>item.textContent.includes('Research Workspace')).click();return true})()`);
assert.equal(await project.evaluate(`document.querySelector('.research-cases-workspace')!==null`), true, 'minimize and restore must preserve Research Workspace state');
const researchTargets = new Set((await targets()).filter((target) => target.url === 'about:blank').map((target) => target.id));
await project.evaluate(`(()=>{document.querySelector('[aria-label="Detach Research Workspace"]').click();return true})()`);
const detachedResearchTarget = await waitFor(async () => (await targets()).find((target) => target.url === 'about:blank' && !researchTargets.has(target.id)), 'detached Research Workspace');
const detachedResearch = await connect(detachedResearchTarget);
assert.equal(await detachedResearch.evaluate(`document.querySelector('.research-cases-workspace')!==null`), true, 'native detachment must preserve local Research Workspace state');
await detachedResearch.evaluate('window.close();true'); detachedResearch.close();
await waitFor(() => project.evaluate(`document.querySelector('[aria-label="Detach Research Workspace"]')!==null`), 'Research Workspace restored after native close');
assert.equal(await project.evaluate(`document.querySelector('.research-cases-workspace')!==null`), true, 'redocking must preserve local Research Workspace state');

await project.evaluate(`(()=>{if(!document.querySelector('.dock-workspace-menu'))document.querySelector('[aria-label="Workspace layouts"]').click();return true})()`);
await waitFor(() => project.evaluate(`document.querySelector('.dock-workspace-menu')!==null`), 'layout preset menu');
const builtInLayoutLabels = await project.evaluate(`[...document.querySelectorAll('.dock-workspace-menu>button')].map((button)=>button.textContent.trim())`);
assert.ok(builtInLayoutLabels.includes('Default'), 'the Default layout must remain available');
for (const removed of ['Transcription', 'Investigation', 'Evidence Matrix', 'Dual-monitor']) assert.equal(builtInLayoutLabels.includes(removed), false, `${removed} built-in layout must be removed`);
await project.evaluate(`(()=>{[...document.querySelectorAll('.dock-workspace-menu button')].find((button)=>button.textContent.trim()==='Default').click();return true})()`);

await project.evaluate(`(()=>{const button=document.querySelector('[aria-label="Detach Media Timeline"]');if(!button)throw new Error('Timeline detach control missing');button.click();return true})()`);
const detachedTimelineTarget = await waitFor(async () => (await targets()).find((target) => target.url === 'about:blank'), 'detached native Timeline window');
const detachedTimeline = await connect(detachedTimelineTarget);
assert.equal(await detachedTimeline.evaluate(`document.body.innerText.includes('SOURCE VIDEO + AUDIO')`), true, 'detached Timeline must render the real synchronized panel');
assert.equal(await detachedTimeline.evaluate(`document.querySelector('.detached-panel-root .timeline-frame')!==null`), true);
await detachedTimeline.evaluate('window.close();true'); detachedTimeline.close();
await waitFor(() => project.evaluate(`document.querySelector('[aria-label="Detach Media Timeline"]')!==null`), 'Timeline restored after native close');

await project.evaluate(`(()=>{const tab=[...document.querySelectorAll('[role="tab"]')].find((item)=>item.textContent.trim()==='Transcript');if(tab)tab.click();const button=document.querySelector('[aria-label="Float Transcript"]');if(!button)throw new Error('Transcript float control missing');button.click();return true})()`);
assert.equal(await project.evaluate(`document.querySelector('.dock-floating-panel .dock-panel-title')?.textContent.includes('Transcript')===true`), true, 'Transcript must float inside the workspace even before transcription exists');
await project.evaluate(`(()=>{const button=document.querySelector('.dock-floating-panel [aria-label="Minimize Transcript"]');button.click();return true})()`);
assert.equal(await project.evaluate(`[...document.querySelectorAll('.dock-minimized-bar button')].some((item)=>item.textContent.includes('Transcript'))`), true);
await project.evaluate(`(()=>{[...document.querySelectorAll('.dock-minimized-bar button')].find((item)=>item.textContent.includes('Transcript')).click();return true})()`);
assert.equal(await project.evaluate(`document.querySelector('.dock-floating-panel .dock-panel-title')?.textContent.includes('Transcript')===true`), true, 'minimized floating panel must restore to floating mode');

await project.evaluate(`(()=>{const button=document.querySelector('.dock-floating-panel [aria-label="Maximize Transcript"]');if(!button)throw new Error('Transcript maximize control missing');button.click();return true})()`);
assert.equal(await project.evaluate(`document.querySelector('.dock-panel.workspace-maximized')?.getBoundingClientRect().height===innerHeight`), true, 'maximized panel must fill the application viewport');
await project.evaluate(`(()=>{document.querySelector('[aria-label="Restore Transcript"]').click();return true})()`);

const storedProjectLayout = await project.evaluate(`(()=>{const key=Object.keys(localStorage).find((item)=>item.startsWith('claimspan:workspace-layout:project:'));return key?localStorage.getItem(key):null})()`);
assert.equal(typeof storedProjectLayout, 'string', 'project layout must auto-save to versioned renderer storage');

await home.evaluate(`(()=>{const button=document.querySelector('[aria-label="Open Evidence Matrix ${matrixName.replaceAll('"', '\\"')}"]');if(!button)throw new Error('Test Matrix is unavailable');button.click();return true})()`);
await waitFor(() => home.evaluate(`document.querySelector('.matrix-workspace')!==null`), 'Evidence Matrix workspace');
const matrixGeometry = await home.evaluate(`(()=>{const workspace=document.querySelector('.matrix-workspace').getBoundingClientRect();const main=document.querySelector('.matrix-main').getBoundingClientRect();const panel=document.querySelector('.dock-panel-body').getBoundingClientRect();return {workspace:{height:workspace.height,bottom:workspace.bottom},main:{height:main.height,bottom:main.bottom},panel:{height:panel.height,bottom:panel.bottom}}})()`);
assert.ok(matrixGeometry.workspace.height >= matrixGeometry.panel.height - 1, 'Matrix must fill its dock panel');
assert.ok(matrixGeometry.main.height > matrixGeometry.workspace.height * .7, 'Matrix main row must use the flexible remainder instead of half the screen');
assert.ok(Math.abs(matrixGeometry.main.bottom - matrixGeometry.workspace.bottom) < 2, 'Matrix Canvas must reach the workspace bottom');

await home.evaluate(`(()=>{const button=document.querySelector('[aria-label^="Detach Evidence Matrix"]');if(!button)throw new Error('Matrix detach control missing');button.click();return true})()`);
const detachedMatrixTarget = await waitFor(async () => (await targets()).find((target) => target.url === 'about:blank'), 'detached native Matrix window');
const detachedMatrix = await connect(detachedMatrixTarget);
assert.equal(await detachedMatrix.evaluate(`document.querySelector('.matrix-workspace')!==null`), true, 'detached Matrix must use the real Canvas implementation');
const detachedGeometry = await detachedMatrix.evaluate(`(()=>{const root=document.querySelector('.detached-panel-root').getBoundingClientRect();const matrix=document.querySelector('.matrix-workspace').getBoundingClientRect();return {root:root.height,matrix:matrix.height}})()`);
assert.ok(detachedGeometry.matrix >= detachedGeometry.root - 28, 'detached Matrix must fill its native window');
await detachedMatrix.evaluate('window.close();true'); detachedMatrix.close();
await waitFor(() => home.evaluate(`document.querySelector('[aria-label^="Detach Evidence Matrix"]')!==null`), 'Matrix restored after native close');

assert.deepEqual(errorEvents(project), [], 'project workspace emitted renderer errors');
assert.deepEqual(errorEvents(home), [], 'Matrix workspace emitted renderer errors');
project.close(); home.close();
console.log(JSON.stringify({ result: 'PASS', geometry, matrixGeometry, panelIds, project: projectName, matrix: matrixName }, null, 2));
