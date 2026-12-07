import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, safeStorage, screen, session, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { IpcAuthority, authorizeSender, validateRequest } from './ipcAuthority';
import { providerEndpoint, safePath, inside, webUrl } from './validation';
import { drainProjectWrites, drainWrites, invalidateProject, serial, hasActiveProjectJob } from './ownership';
import { shutdownProcesses, resumeProcesses } from './process';
import { atomicWrite } from './documents';
import type { CaseChatSendInput, ConfigurableAIProviderId, Diagnostics, EvidenceMatrix, JobEvent, MatrixAttachmentImportEntry, MatrixAttachmentStorage, MatrixExportMode, MatrixExportOptions, PlaybackMode, Preferences, ProjectExportOptions, ProjectHistorySnapshot, ProjectRecord, ProviderSafeConfig, ResearchChatSendInput, ResearchWorkspace, Segment, SegmentLink, SourceRecord, Transcript } from '../src/shared/types';
import { StorageService, exists, readJson } from './storage';
import { buildProxy, cacheReport, cancelJob, clearCache, deleteClip, exportClip, ffmpegPath, ffprobePath, fingerprintMedia, generateThumbnails, generateWaveform, inspectMedia, run, setPlaybackMode, reportPlaybackFailure } from './media';
import { shouldUseProxy } from '../src/lib/media';
import { cancelTranscription, importEmbeddedSubtitle, importSubtitle, setupCudaRuntime, setupRuntime, transcribe, transcribeVoiceNote, transcriptionRuntimeReady } from './transcription';
import { transcriptionRuntime } from './transcriptionRuntime';
import { askCodex, createCodexSession, isCodexSessionActive, openCodexTerminal, readCodexConversation } from './codex';
import { mergeProjectTaxonomies, relationDefinition, statusDefinition } from '../src/lib/taxonomy';
import { AIService } from './ai';
import { CredentialStore } from './credentials';
import { readResearchChat } from './conversation';
import { LARGE_ARCHIVE_LIMITS, cancelClaimspanExport, estimateClaimspanExport, exportClaimspanProject, importClaimspanProject, previewClaimspanImport } from './projectArchive';
import type { ApplicationMenuSection, FileMenuCommand } from '../src/shared/menu';
import { ProjectWindowIndex } from './projectWindowIndex';
import { claimspanLaunchFiles } from './launchFiles';
import { segmentDisplayLabel } from '../src/lib/research';
import { exportEvidenceReportPdf } from './report';
import { estimateMatrixExport, exportMatrixBundle, importMatrixBundle } from './matrixArchive';
import { parseE2eWindowBounds, safeDetachedWindowBounds } from './windowBounds';
import { LocalAIService } from './localAI';

const flushReplies = new Map<string, { sender: WebContents; complete(ok: boolean, error: string): void }>();
let storage: StorageService;
let credentials: CredentialStore;
let ai: AIService;
let localAI: LocalAIService;
interface ManagedWindow {
  browser: BrowserWindow;
  authority: IpcAuthority;
  projectPath?: string;
  startupArchivePath?: string;
  startupSegmentId?: string;
  closing: boolean;
  closeApproved: boolean;
  flushing?: Promise<void>;
}
const windows = new Map<number, ManagedWindow>();
const projectWindows = new ProjectWindowIndex();
const largeArchives = new Set<string>();
const pendingLaunchRequests: Array<{ commandLine: string[]; workingDirectory: string }> = [];
let quitPending = false;
let quitApproved = false;

type E2EDialogPlan = { open?: Record<string, string[][]>; save?: Record<string, string[]>; message?: Record<string, number[]> };
const e2eDialogPlan: E2EDialogPlan | undefined = !app.isPackaged && process.env.CLAIMSPAN_E2E_DIALOGS
  ? JSON.parse(process.env.CLAIMSPAN_E2E_DIALOGS) as E2EDialogPlan
  : undefined;
function e2eOpenDialog(browser: BrowserWindow, options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  const selected = options.title && e2eDialogPlan?.open?.[options.title]?.shift();
  if (selected) return Promise.resolve({ canceled: false, filePaths: selected });
  return dialog.showOpenDialog(browser, options);
}
function e2eSaveDialog(browser: BrowserWindow, options: Electron.SaveDialogOptions): Promise<Electron.SaveDialogReturnValue> {
  const selected = options.title && e2eDialogPlan?.save?.[options.title]?.shift();
  if (selected) return Promise.resolve({ canceled: false, filePath: selected });
  return dialog.showSaveDialog(browser, options);
}
function e2eMessageBox(browser: BrowserWindow, options: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  const selected = e2eDialogPlan?.message?.[options.message]?.shift();
  if (selected !== undefined) return Promise.resolve({ response: selected, checkboxChecked: false });
  return dialog.showMessageBox(browser, options);
}

async function collectRegularFiles(inputs: string[], limit = 10_000): Promise<string[]> {
  const files: string[] = []; const pending = [...inputs];
  while (pending.length) {
    const candidate = pending.shift()!; const stat = await fs.lstat(candidate);
    if (stat.isSymbolicLink()) continue;
    if (stat.isFile()) { files.push(await fs.realpath(candidate)); if (files.length > limit) throw new Error(`A maximum of ${limit.toLocaleString()} files can be added at once.`); continue; }
    if (!stat.isDirectory()) continue;
    const entries = await fs.readdir(candidate, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) if (!entry.isSymbolicLink()) pending.push(path.join(candidate, entry.name));
  }
  return files;
}
function broadcastPreferences(preferences: Preferences): void {
  for (const state of windows.values()) if (!state.browser.isDestroyed()) state.browser.webContents.send('preferences:changed', preferences);
}
const rendererUrl = !app.isPackaged && process.env.VITE_DEV_SERVER_URL === 'http://127.0.0.1:5173' ? 'http://127.0.0.1:5173/' : pathToFileURL(path.join(__dirname, '../../dist/index.html')).href;
const ownsInstance = app.requestSingleInstanceLock();
if (!ownsInstance) app.quit();

const appDataRoot = app.getPath('appData');
const legacyUserDataPaths = [path.join(appDataRoot, 'Research Timeline'), path.join(appDataRoot, 'research-timeline')];
app.setName('claimspan');

app.on('second-instance', (_event, commandLine, workingDirectory) => {
  if (quitPending || quitApproved) return;
  const request = { commandLine: [...commandLine], workingDirectory: workingDirectory || process.cwd() };
  if (app.isReady() && storage) void openLaunchRequest(request, true);
  else pendingLaunchRequests.push(request);
});

async function migrateLegacyUserData(): Promise<void> {
  if (!app.isPackaged && process.env.CLAIMSPAN_E2E_DIALOGS) return;
  const target = app.getPath('userData');
  if (await exists(path.join(target, 'preferences.json'))) return;
  for (const legacy of legacyUserDataPaths) {
    if (!(await exists(path.join(legacy, 'preferences.json')))) continue;
    await fs.mkdir(target, { recursive: true });
    await fs.cp(legacy, target, { recursive: true, force: false, errorOnExist: false });
    return;
  }
}

function stateForContents(contents: WebContents): ManagedWindow {
  const browser = BrowserWindow.fromWebContents(contents);
  const state = browser ? windows.get(browser.id) : undefined;
  if (!state || state.browser.isDestroyed()) throw new Error('IPC sender is not a managed claimspan window.');
  return state;
}

function stateForEvent(event: IpcMainInvokeEvent): ManagedWindow { return stateForContents(event.sender); }
function ownerWindow(event: IpcMainInvokeEvent): BrowserWindow { return stateForEvent(event).browser; }
function isManagedContents(contents: WebContents | null): boolean {
  if (!contents) return false;
  const browser = BrowserWindow.fromWebContents(contents);
  return Boolean(browser && windows.has(browser.id));
}

function assertWorkspaceChangeAllowed(): void {
  const openProjectWindows = [...windows.values()].filter(state => state.projectPath && !state.browser.isDestroyed());
  if (openProjectWindows.length) throw new Error('Close all project windows before changing the research workspace.');
}

function windowEvents(state: ManagedWindow): (event: JobEvent) => void {
  return event => {
    if (state.browser.isDestroyed()) return;
    if (event.status === 'started' || event.status === 'progress') state.authority.jobs.add(event.id);
    else state.authority.jobs.delete(event.id);
    state.browser.webContents.send('job:event', event);
  };
}

function sendProjectEvent(event: JobEvent): void {
  const windowId = event.projectPath && projectWindows.get(event.projectPath);
  const state = typeof windowId === 'number' ? windows.get(windowId) : undefined;
  if (state) windowEvents(state)(event);
}

function sendGlobalEvent(event: JobEvent): void {
  for (const state of windows.values()) windowEvents(state)(event);
}

function flushWindow(state: ManagedWindow): Promise<void> {
  if (state.browser.isDestroyed() || state.closeApproved) return Promise.resolve();
  if (state.flushing) return state.flushing;
  const sender = state.browser.webContents;
  const token = randomUUID();
  state.flushing = new Promise<void>((resolve, reject) => {
    const complete = (ok: boolean, error: string) => {
      clearTimeout(timer);
      flushReplies.delete(token);
      if (ok) resolve();
      else reject(new Error(error));
    };
    const timer = setTimeout(() => complete(false, 'Save confirmation timed out. Recovery drafts were retained.'), 30_000);
    flushReplies.set(token, { sender, complete });
    sender.send('app:flush', token);
  }).finally(() => { state.flushing = undefined; });
  return state.flushing;
}

function resumeWindow(state: ManagedWindow): void {
  state.closeApproved = false;
  if (!state.browser.isDestroyed()) state.browser.webContents.send('app:flush-resume');
}

async function prepareWindowClose(state: ManagedWindow): Promise<void> {
  if (state.projectPath) {
    invalidateProject(state.projectPath);
    await drainProjectWrites(state.projectPath);
  }
  state.closeApproved = true;
}

async function createWindow(projectPath?: string, preparedAuthority?: IpcAuthority, startupArchivePath?: string, startupSegmentId?: string): Promise<BrowserWindow> {
  const windowAuthority = preparedAuthority ?? new IpcAuthority();
  const windowPreferences = await storage.getPreferences();
  if (!preparedAuthority) {
    if (windowPreferences.workspacePath) {
      await windowAuthority.setWorkspace(windowPreferences.workspacePath);
      if (projectPath) await windowAuthority.grantProject(projectPath);
    }
  }
  const canonicalProject = projectPath ? await fs.realpath(projectPath) : undefined;
  const canonicalArchive = startupArchivePath ? await windowAuthority.grantFile(startupArchivePath) : undefined;
  if (quitPending || quitApproved) throw new Error('claimspan is closing.');
  const e2eWindowBounds = app.isPackaged ? undefined : parseE2eWindowBounds(process.env.CLAIMSPAN_E2E_WINDOW_BOUNDS);
  const browser = new BrowserWindow({
    width: 1540, height: 980, minWidth: e2eWindowBounds ? Math.min(1060, e2eWindowBounds.width) : 1060, minHeight: e2eWindowBounds ? Math.min(680, e2eWindowBounds.height) : 680, backgroundColor: windowPreferences.theme === 'light' ? '#fcfbf8' : '#20232a', title: 'claimspan', autoHideMenuBar: true,
    ...e2eWindowBounds,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), additionalArguments: [`--claimspan-theme=${windowPreferences.theme}`], contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  browser.setMenuBarVisibility(false);
  const state: ManagedWindow = { browser, authority: windowAuthority, projectPath: canonicalProject, startupArchivePath: canonicalArchive, startupSegmentId, closing: false, closeApproved: false };
  windows.set(browser.id, state);
  if (canonicalProject) projectWindows.register(canonicalProject, browser.id);
  browser.on('close', event => {
    if (state.closeApproved) return;
    event.preventDefault();
    if (state.closing || quitPending) return;
    state.closing = true;
    void flushWindow(state).then(async () => {
      if (quitPending) return;
      await prepareWindowClose(state);
      if (!browser.isDestroyed()) browser.close();
    }).catch(error => {
      if (quitPending || browser.isDestroyed()) return;
      resumeWindow(state);
      void e2eMessageBox(browser, { type: 'error', message: 'Changes could not be saved. The window remains open.', detail: String(error) });
    }).finally(() => { state.closing = false; });
  });
  browser.on('closed', () => {
    windows.delete(browser.id);
    if (state.projectPath) projectWindows.release(state.projectPath, browser.id);
  });
  browser.on('enter-full-screen', () => browser.webContents.send('window:fullscreen-changed', true));
  browser.on('leave-full-screen', () => browser.webContents.send('window:fullscreen-changed', false));
  browser.webContents.setWindowOpenHandler((details) => {
    const panelWindow = details.url === 'about:blank' && details.frameName.startsWith('claimspan-panel-');
    if (!panelWindow) return { action: 'deny' };
    const requested = details.features.split(',').reduce<Record<string, number>>((result, feature) => {
      const [key, raw] = feature.split('='); const value = Number(raw);
      if (['left', 'top', 'width', 'height'].includes(key) && Number.isFinite(value)) result[key] = value;
      return result;
    }, {});
    const bounds = safeDetachedWindowBounds(
      { x: requested.left, y: requested.top, width: requested.width, height: requested.height },
      screen.getAllDisplays().map((display) => display.workArea),
      screen.getPrimaryDisplay().workArea
    );
    return { action: 'allow', overrideBrowserWindowOptions: {
      ...bounds, minWidth: 320, minHeight: 220, title: 'claimspan panel', autoHideMenuBar: true, parent: browser,
      backgroundColor: windowPreferences.theme === 'light' ? '#f6ecdb' : '#20232a',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, javascript: true, webSecurity: true }
    } };
  });
  browser.webContents.on('did-create-window', (child) => {
    child.setMenuBarVisibility(false);
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (event) => event.preventDefault());
    child.webContents.on('will-attach-webview', (event) => event.preventDefault());
  });
  browser.webContents.on('will-navigate', (event) => event.preventDefault());
  await browser.loadURL(rendererUrl);
  return browser;
}

async function openLaunchRequest(request: { commandLine: readonly string[]; workingDirectory: string }, openBlankWhenEmpty: boolean): Promise<void> {
  try {
    const archives = await claimspanLaunchFiles(request.commandLine, request.workingDirectory);
    if (!archives.length) { if (openBlankWhenEmpty) await createWindow(); return; }
    for (const archive of archives) await createWindow(undefined, undefined, archive);
  } catch (error) {
    dialog.showErrorBox('Could not open claimspan project', error instanceof Error ? error.message : String(error));
    if (openBlankWhenEmpty) await createWindow();
  }
}

async function openProjectWindow(projectPath: string, segmentId?: string): Promise<void> {
  const canonical = await fs.realpath(projectPath);
  await serial(`window:${canonical}`, async () => {
    const existingId = projectWindows.get(canonical);
    const existing = existingId === undefined ? undefined : windows.get(existingId)?.browser;
    if (existing && !existing.isDestroyed()) { if (existing.isMinimized()) existing.restore(); existing.show(); existing.focus(); if (segmentId) existing.webContents.send('project:navigate-segment', segmentId); return; }
    if (existingId !== undefined) projectWindows.release(canonical, existingId);
    const preferences = await storage.getPreferences();
    if (!preferences.workspacePath) throw new Error('Choose a research workspace before opening a project.');
    const windowAuthority = new IpcAuthority(canonical);
    await windowAuthority.setWorkspace(preferences.workspacePath);
    await windowAuthority.grantProject(canonical);
    await createWindow(canonical, windowAuthority, undefined, segmentId);
  });
}

function sendFileCommand(command: FileMenuCommand, windowId?: number): void {
  const id = windowId ?? BrowserWindow.getFocusedWindow()?.id;
  const browser = id === undefined ? undefined : windows.get(id)?.browser;
  if (browser && !browser.isDestroyed()) browser.webContents.send('menu:file-command', command);
}

function installApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    { label: 'File', submenu: [
      { label: 'Save', accelerator: 'CmdOrCtrl+S', click: (_item, window) => sendFileCommand('save', window?.id) },
      { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: (_item, window) => sendFileCommand('save-as', window?.id) },
      { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: (_item, window) => sendFileCommand('open-project', window?.id) },
      { type: 'separator' },
      { label: 'Import', submenu: [
        { label: 'Source Media…', click: (_item, window) => sendFileCommand('import-media', window?.id) },
        { label: 'Transcript (SRT/VTT)…', click: (_item, window) => sendFileCommand('import-transcript', window?.id) },
        { label: 'Project Archive…', click: (_item, window) => sendFileCommand('import-project', window?.id) }
      ] },
      { label: 'Export Project…', click: (_item, window) => sendFileCommand('export-project', window?.id) },
      { type: 'separator' },
      { role: 'close', label: 'Close Window' },
      { role: 'quit', label: 'Quit claimspan' }
    ] },
    { label: 'Edit', role: 'editMenu' },
    { label: 'View', role: 'viewMenu' },
    { label: 'Window', role: 'windowMenu' },
    { label: 'Help', role: 'help', submenu: [] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function previewApprovedProjectArchive(state: ManagedWindow, archivePath: string, workspacePath: string) {
  const grantExisting = async (preview: Awaited<ReturnType<typeof previewClaimspanImport>>) => {
    if (preview.duplicateProjectPath) await state.authority.grantProject(preview.duplicateProjectPath);
    return preview;
  };
  try { return await grantExisting(await previewClaimspanImport(archivePath, workspacePath)); }
  catch (error) {
    if (!String(error).includes('exceeds safe extraction limits')) throw error;
    const response = await dialog.showMessageBox(state.browser, {
      type: 'warning', buttons: ['Cancel', 'Allow large project'], defaultId: 0, cancelId: 0,
      message: 'This archive exceeds normal import limits.',
      detail: 'Extended limits permit up to 500,000 entries, 1 TiB per file and 2 TiB total. The same schema, integrity, path and free-space checks still apply.'
    });
    if (response.response !== 1) throw error;
    const preview = await previewClaimspanImport(archivePath, workspacePath, LARGE_ARCHIVE_LIMITS);
    largeArchives.add(archivePath);
    return grantExisting(preview);
  }
}

function registerIpc(): void {
  const handle = (name: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) => {
    ipcMain.handle(name, async (event, ...args) => {
      const state = stateForEvent(event);
      authorizeSender(event.sender, event.senderFrame, state.browser.webContents, state.browser.webContents.mainFrame, event.senderFrame?.url ?? '', rendererUrl);
      validateRequest(name,args);
      if (['media:import','video:import'].includes(name) && !state.authority.knowsFile(args[1])) {
        const answer=await dialog.showMessageBox(state.browser,{type:'question',buttons:['Cancel','Use this media'],defaultId:0,cancelId:0,message:'Allow claimspan to read this dropped media file?',detail:args[1]});
        if(answer.response!==1)throw new Error('Media access cancelled.');
        args[1]=await state.authority.grantFile(args[1]);
      }
      await state.authority.authorize(name, args, await storage.getPreferences());
      return handler(event, ...args);
    });
  };
  handle('app:flush-complete', (event, token: string, ok: boolean, error: string) => {
    const reply = flushReplies.get(token);
    if (reply?.sender !== event.sender) throw new Error('Unknown save acknowledgement.');
    reply.complete(ok, error);
  });
  handle('preferences:get', () => storage.getPreferences());
  handle('preferences:save', async (_event, patch: Partial<Preferences>) => {
    const previous = await storage.getPreferences();
    const changedExecutables = ['codexPath','claudePath'].some(key => key in patch && patch[key as keyof Preferences] !== previous[key as keyof Preferences]);
    const changedEndpoints = Object.entries(patch.aiProviders ?? {}).some(([id, config]) => providerEndpoint(id as ConfigurableAIProviderId, config!) !== providerEndpoint(id as ConfigurableAIProviderId, previous.aiProviders[id as ConfigurableAIProviderId] ?? {}) || config?.executable !== previous.aiProviders[id as ConfigurableAIProviderId]?.executable);
    if (changedExecutables || changedEndpoints) {
      const answer = await dialog.showMessageBox(ownerWindow(_event), { type: 'warning', buttons: ['Cancel','Approve configuration'], defaultId: 0, cancelId: 0, message: 'Allow these AI integration settings?', detail: JSON.stringify({ codexPath: patch.codexPath, claudePath: patch.claudePath, providers: patch.aiProviders }, null, 2) + '\nExecutables can run programs on this computer. API endpoints receive research you explicitly send. Existing credentials remain bound to their original endpoint.' });
      if (answer.response !== 1) throw new Error('Integration configuration was not approved.');
    }
    const saved = await storage.savePreferences(patch);
    broadcastPreferences(saved);
    return saved;
  });
  handle('workspace:choose', async (_event) => { assertWorkspaceChangeAllowed(); const result = await e2eOpenDialog(ownerWindow(_event), { title: 'Choose Research Workspace', properties: ['openDirectory', 'createDirectory'] }); if (result.canceled || !result.filePaths[0]) return null; const workspacePath = await stateForEvent(_event).authority.setWorkspace(result.filePaths[0]); await storage.initializeWorkspace(workspacePath); await storage.savePreferences({ workspacePath }); return workspacePath; });
  handle('workspace:use', async (_event, workspacePath: string) => { assertWorkspaceChangeAllowed(); const approved = await stateForEvent(_event).authority.setWorkspace(workspacePath); await storage.initializeWorkspace(approved); await storage.savePreferences({ workspacePath: approved }); return approved; });
  handle('app:quit', () => app.quit());
  handle('window:state', (_event) => {
    const state = stateForEvent(_event);
    return { projectPath: state.projectPath ?? null, archivePath: state.startupArchivePath ?? null, segmentId: state.startupSegmentId ?? null };
  });
  handle('window:open-project', async (_event, projectPath: string, segmentId?: string) => { await openProjectWindow(projectPath, segmentId); return true; });
  handle('window:close', (_event) => { ownerWindow(_event).close(); return true; });
  handle('window:fullscreen', (_event, enabled: boolean) => { const browser = ownerWindow(_event); if (browser.isDestroyed()) return false; browser.setFullScreen(enabled); return enabled; });
  handle('menu:popup', (_event, section: ApplicationMenuSection) => {
    const browser = ownerWindow(_event);
    const item = Menu.getApplicationMenu()?.items.find((candidate) => candidate.label === section);
    if (!item?.submenu) throw new Error(`Application menu section is unavailable: ${section}`);
    item.submenu.popup({ window: browser });
    return true;
  });
  handle('projects:list', async (_event, workspacePath: string) => { const projects = await storage.listProjects(workspacePath); for (const project of projects) await stateForEvent(_event).authority.grantProject(project.path); return projects; });
  handle('project:create', async (_event, workspacePath: string, name: string, description: string) => { const project = await storage.createProject(workspacePath, name, description); await stateForEvent(_event).authority.grantProject(project.path); return project; });
  handle('project:delete', async (_event, workspacePath: string, projectPath: string) => {
    const canonical = await fs.realpath(projectPath);
    return serial(`window:${canonical}`, async () => {
      if (projectWindows.get(canonical) !== undefined) throw new Error('Close the project window before deleting it.');
      return storage.deleteProject(workspacePath, projectPath);
    });
  });
  handle('project:load', async (_event, projectPath: string) => {
    const bundle = await storage.loadProject(projectPath);
    for (const segment of bundle.segments) {
      if (segment.codex.status === 'creating' && !isCodexSessionActive(projectPath, segment.id)) {
        segment.codex = { cwd: projectPath, status: 'failed', error: 'Legacy Codex session creation was interrupted.' };
        await storage.saveSegment(projectPath, segment);
      }
    }
    if (bundle.source?.exists) {
      const sink = windowEvents(stateForEvent(_event));
      if (!bundle.source.waveformReady && !hasActiveProjectJob(projectPath, 'waveform')) void generateWaveform(projectPath, bundle.source, sink).catch(() => undefined);
      if (bundle.source.proxy?.status === 'stale' && bundle.source.proxy.profileVersion !== 2) void buildProxy(projectPath, bundle.source, sink).catch(() => undefined);
    }
    const prefs = await storage.getPreferences();
    await storage.savePreferences({ recentProjects: [projectPath, ...prefs.recentProjects.filter((item) => item !== projectPath)].slice(0, 12) });
    return bundle;
  });
  handle('project:close', (_event,root:string)=>{invalidateProject(root,true);});
  handle('project:save', (_event, project: ProjectRecord) => storage.saveProject(project));
  handle('project:history-restore', (_event, projectPath: string, snapshot: ProjectHistorySnapshot) => storage.restoreProjectHistory(projectPath, snapshot));
  handle('project:context-get', (_event, projectPath: string) => storage.getProjectContext(projectPath));
  handle('project:context-save', (_event, projectPath: string, context: string) => storage.saveProjectContext(projectPath, context));
  handle('project:export-estimate', async (_event, projectPath: string, options: ProjectExportOptions) => estimateClaimspanExport(projectPath, options, app.getVersion(), (await storage.getPreferences()).taxonomy));
  handle('project:save-as', async (_event, projectPath: string) => {
    const project = await readJson<ProjectRecord | null>(path.join(projectPath, 'project.json'), null); if (!project) throw new Error('Project metadata is missing.');
    const result = await dialog.showSaveDialog(ownerWindow(_event), { title: 'Save claimspan Project As', defaultPath: `${project.name.replace(/[\\/:*?"<>|]+/g, '-')}.claimspan`, filters: [{ name: 'claimspan Project', extensions: ['claimspan'] }] });
    if (result.canceled || !result.filePath) return null;
    const exported = await exportClaimspanProject(projectPath, result.filePath, { exportType: 'research', includeClips: false, includeAttachedSources: true }, app.getVersion(), windowEvents(stateForEvent(_event)), (await storage.getPreferences()).taxonomy);
    return stateForEvent(_event).authority.grantFile(exported);
  });
  handle('project:export-archive', async (_event, projectPath: string, options: ProjectExportOptions) => {
    const project = await readJson<ProjectRecord | null>(path.join(projectPath, 'project.json'), null); if (!project) throw new Error('Project metadata is missing.');
    const result = await e2eSaveDialog(ownerWindow(_event), { title: 'Export claimspan Project', defaultPath: `${project.name.replace(/[\\/:*?"<>|]+/g, '-')}.claimspan`, filters: [{ name: 'claimspan Project', extensions: ['claimspan'] }] });
    if (result.canceled || !result.filePath) return null;
    const exported=await exportClaimspanProject(projectPath, result.filePath, options, app.getVersion(), windowEvents(stateForEvent(_event)), (await storage.getPreferences()).taxonomy);
    return stateForEvent(_event).authority.grantFile(exported);
  });
  handle('project:import-choose', async (_event, workspacePath: string) => {
    const result = await e2eOpenDialog(ownerWindow(_event), { title: 'Open or Import claimspan Project', properties: ['openFile'], filters: [{ name: 'claimspan Project', extensions: ['claimspan'] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const state = stateForEvent(_event);
    const archive = await state.authority.grantFile(result.filePaths[0]);
    return previewApprovedProjectArchive(state, archive, workspacePath);
  });
  handle('project:import-preview', (_event, archivePath: string, workspacePath: string) => previewApprovedProjectArchive(stateForEvent(_event), archivePath, workspacePath));
  handle('project:import-archive', async (_event, archivePath: string, workspacePath: string, mode: 'normal' | 'copy') => {
    const result = await importClaimspanProject(archivePath, workspacePath, mode, windowEvents(stateForEvent(_event)), { limits: largeArchives.has(archivePath) ? LARGE_ARCHIVE_LIMITS : undefined });
    await stateForEvent(_event).authority.grantProject(result.projectPath);
    const imported = await readJson<ProjectRecord | null>(path.join(result.projectPath, 'project.json'), null);
    if (imported?.taxonomy) {
      const preferences = await storage.getPreferences();
      const saved = await storage.savePreferences({ taxonomy: mergeProjectTaxonomies(preferences.taxonomy, imported.taxonomy) });
      broadcastPreferences(saved);
    }
    return result;
  });
  handle('archive:cancel', (_event, jobId: string) => cancelClaimspanExport(jobId));

  const mediaFilters = [{ name: 'Media Files', extensions: ['mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'wmv', 'flv', 'mpeg', 'mpg', 'mxf', 'mts', 'm2ts', 'ts', '3gp', 'ogv', 'mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'wma', 'aiff', 'aif', 'alac', 'ac3'] }, { name: 'All Files', extensions: ['*'] }];
  const pickMedia = async (_event: IpcMainInvokeEvent) => { const result = await e2eOpenDialog(ownerWindow(_event), { title: 'Add Source Media', properties: ['openFile'], filters: mediaFilters }); return result.canceled || !result.filePaths[0] ? null : stateForEvent(_event).authority.grantFile(result.filePaths[0]); };
  const importMedia = async (_event: IpcMainInvokeEvent, projectPath: string, filePath: string, kind: 'reference' | 'copy') => { const source = await inspectMedia(filePath, kind, projectPath); void generateWaveform(projectPath, source, windowEvents(stateForEvent(_event))).catch(() => undefined); if (shouldUseProxy(source)) void buildProxy(projectPath, source, windowEvents(stateForEvent(_event))).catch(() => undefined); return source; };
  handle('media:pick', pickMedia); handle('video:pick', pickMedia);
  handle('media:import', (_event, projectPath: string, filePath: string, kind: 'reference' | 'copy') => importMedia(_event, projectPath, filePath, kind)); handle('video:import', (_event, projectPath: string, filePath: string, kind: 'reference' | 'copy') => importMedia(_event, projectPath, filePath, kind));
  const locateMedia = async (_event: IpcMainInvokeEvent, projectPath: string) => {
    const result = await dialog.showOpenDialog(ownerWindow(_event), { title: 'Locate Source Media', properties: ['openFile'], filters: mediaFilters }); if (result.canceled || !result.filePaths[0]) return null;
    const selected = result.filePaths[0]; const current = await readJson<SourceRecord | null>(path.join(projectPath, 'media', 'source.json'), null); if (!current) throw new Error('No source metadata exists.');
    const identity = await fingerprintMedia(selected); const differs = Boolean(current.fingerprint && current.fingerprint !== identity.fingerprint) || Boolean(current.sizeBytes && current.sizeBytes !== identity.sizeBytes);
    if (differs) { const answer = await dialog.showMessageBox(ownerWindow(_event), { type: 'warning', buttons: ['Cancel', 'Use Different Media'], defaultId: 0, cancelId: 0, title: 'Source Media does not match', message: 'This file does not match the stored Source Media fingerprint.', detail: 'Timeline timestamps and transcript anchors may refer to different content. Continue only if this replacement is intentional.' }); if (answer.response === 0) return null; }
    await clearCache(projectPath); const updated = await inspectMedia(selected, 'reference', projectPath); const configured = await setPlaybackMode(projectPath, current.playbackMode ?? 'auto'); void generateWaveform(projectPath, configured, windowEvents(stateForEvent(_event))).catch(() => undefined); if (shouldUseProxy(updated)) void buildProxy(projectPath, configured, windowEvents(stateForEvent(_event))).catch(() => undefined); return configured;
  };
  handle('media:locate', (_event, projectPath: string) => locateMedia(_event, projectPath)); handle('video:locate', (_event, projectPath: string) => locateMedia(_event, projectPath));
  handle('media:playback-failed',(_event,root:string)=>reportPlaybackFailure(root));
  handle('media:playback-mode', (_event, projectPath: string, mode: PlaybackMode) => setPlaybackMode(projectPath, mode));
  handle('media:thumbnails', async (_event, projectPath: string, start: number, end: number) => { const source = await readJson<SourceRecord | null>(path.join(projectPath, 'media', 'source.json'), null); if (!source) throw new Error('Source Media is not configured.'); return generateThumbnails(projectPath, source, windowEvents(stateForEvent(_event)), { start, end }); });
  handle('media:proxy-rebuild', async (_event, projectPath: string) => { const source = await readJson<SourceRecord | null>(path.join(projectPath, 'media', 'source.json'), null); if (!source) throw new Error('Source Media is not configured.'); void buildProxy(projectPath, source, windowEvents(stateForEvent(_event))).catch(() => undefined); return true; });
  handle('cache:report', (_event, projectPath: string) => cacheReport(projectPath));
  handle('cache:clear', (_event, projectPath: string) => clearCache(projectPath));
  handle('cache:open', (_event, projectPath: string) => shell.openPath(path.join(projectPath, 'cache')));
  handle('cache:rebuild', async (_event, projectPath: string) => { await clearCache(projectPath); const source = await readJson<SourceRecord | null>(path.join(projectPath, 'media', 'source.json'), null); if (!source) return false; void generateWaveform(projectPath, source, windowEvents(stateForEvent(_event))).catch(() => undefined); if (shouldUseProxy(source) || source.playbackMode === 'proxy') void buildProxy(projectPath, source, windowEvents(stateForEvent(_event))).catch(() => undefined); return true; });

  handle('transcript:pick-import', async (_event, projectPath: string) => { const result = await e2eOpenDialog(ownerWindow(_event), { title: 'Import transcript', properties: ['openFile'], filters: [{ name: 'Subtitles', extensions: ['srt', 'vtt'] }] }); if (result.canceled || !result.filePaths[0]) return null; return importSubtitle(projectPath, result.filePaths[0]); });
  handle('transcript:import-embedded', (_event, projectPath: string, mediaPath: string, index: number) => importEmbeddedSubtitle(projectPath, mediaPath, index));
  handle('transcript:save', (_event, projectPath: string, transcript: Transcript) => storage.saveTranscript(projectPath, transcript));
  handle('transcript:delete', async (_event, projectPath: string) => { cancelTranscription(projectPath); return storage.deleteTranscript(projectPath); });
  handle('transcription:ready', async (_event, workspacePath: string) => transcriptionRuntimeReady(workspacePath));
  handle('transcription:setup', async (_event, workspacePath: string) => { await setupRuntime(workspacePath, windowEvents(stateForEvent(_event))); return true; });
  handle('transcription:setup-cuda', async (_event, workspacePath: string) => { await setupCudaRuntime(workspacePath, windowEvents(stateForEvent(_event))); return true; });
  handle('transcription:start', async (_event, input: { workspacePath: string; projectPath: string; mediaPath: string; model: string; device: 'auto' | 'cuda' | 'cpu'; duration: number }) => { if (!(await transcriptionRuntimeReady(input.workspacePath))) throw new Error('Local transcription needs managed runtime setup or repair. Choose Transcribe again to install it.'); void transcribe(input, windowEvents(stateForEvent(_event))).catch(() => undefined); return true; });
  handle('transcription:cancel', (_event,projectPath:string,segmentId?:string) => cancelTranscription(projectPath,segmentId));
  handle('dictation:transcribe', (_event, input: { workspacePath: string; projectPath: string; segmentId: string; audio: Uint8Array; extension: string; model: string; device: 'auto' | 'cuda' | 'cpu'; retain: boolean }) => transcribeVoiceNote(input, windowEvents(stateForEvent(_event))));

  handle('segment:save', (_event, projectPath: string, segment: Segment, notes?: string) => storage.saveSegment(projectPath, segment, notes));
  handle('segment:notes', (_event, projectPath: string, segmentId: string, notes: string) => storage.saveNotes(projectPath, segmentId, notes));
  handle('segment:delete', (_event, projectPath: string, segmentId: string) => storage.trashSegment(projectPath, segmentId));
  handle('links:save', (_event, projectPath: string, links: SegmentLink[]) => storage.saveLinks(projectPath, links));
  handle('research:save', (_event, projectPath: string, research: ResearchWorkspace) => storage.saveResearchWorkspace(projectPath, research));
  handle('matrix:list', (_event, workspacePath: string) => storage.listEvidenceMatrices(workspacePath));
  handle('matrix:create', (_event, workspacePath: string, name: string, description: string) => storage.createEvidenceMatrix(workspacePath, name, description));
  handle('matrix:load', (_event, workspacePath: string, matrixId: string) => storage.loadEvidenceMatrix(workspacePath, matrixId));
  handle('matrix:save', (_event, workspacePath: string, matrix: EvidenceMatrix) => storage.saveEvidenceMatrix(workspacePath, matrix));
  handle('matrix:delete', (_event, workspacePath: string, matrixId: string) => storage.deleteEvidenceMatrix(workspacePath, matrixId));
  handle('matrix:export-estimate', (_event, workspacePath: string, matrixId: string, mode: MatrixExportMode) => estimateMatrixExport(storage, workspacePath, matrixId, mode, app.getVersion()));
  handle('matrix:export', async (_event, workspacePath: string, matrixId: string, options: MatrixExportOptions) => {
    const matrix = await storage.loadEvidenceMatrix(workspacePath, matrixId);
    const name = matrix.matrix.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'evidence-matrix';
    const result = await e2eSaveDialog(ownerWindow(_event), { title: 'Export Evidence Matrix bundle', defaultPath: path.join(workspacePath, `${name}.claimspan-matrix`), filters: [{ name: 'claimspan Evidence Matrix', extensions: ['claimspan-matrix'] }] });
    if (result.canceled || !result.filePath) return null;
    const exported = await exportMatrixBundle(storage, workspacePath, matrixId, result.filePath, options, app.getVersion(), windowEvents(stateForEvent(_event)));
    return stateForEvent(_event).authority.grantFile(exported);
  });
  handle('matrix:canvas-export', async (_event, workspacePath: string, matrixId: string, format: 'svg' | 'png', payload: string | Uint8Array) => {
    const bundle = await storage.loadEvidenceMatrix(workspacePath, matrixId);
    const name = bundle.matrix.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'evidence-matrix';
    const result = await e2eSaveDialog(ownerWindow(_event), {
      title: 'Export complete Evidence Matrix Canvas',
      defaultPath: path.join(workspacePath, `${name}-canvas.${format}`),
      filters: [{ name: format === 'svg' ? 'Scalable vector image' : 'PNG image', extensions: [format] }]
    });
    if (result.canceled || !result.filePath) return null;
    const target = result.filePath.toLocaleLowerCase().endsWith(`.${format}`) ? result.filePath : `${result.filePath}.${format}`;
    if (format === 'svg' && typeof payload !== 'string') throw new Error('Invalid vector Canvas export.');
    if (format === 'png' && !(payload instanceof Uint8Array)) throw new Error('Invalid PNG Canvas export.');
    await fs.writeFile(target, payload);
    return stateForEvent(_event).authority.grantFile(target);
  });
  handle('matrix:import', async (_event, workspacePath: string, mode: 'reuse' | 'copy') => {
    const result = await e2eOpenDialog(ownerWindow(_event), { title: 'Import Evidence Matrix bundle', properties: ['openFile'], filters: [{ name: 'claimspan Evidence Matrix', extensions: ['claimspan-matrix'] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const source = await stateForEvent(_event).authority.grantFile(result.filePaths[0]);
    return importMatrixBundle(storage, workspacePath, source, mode, windowEvents(stateForEvent(_event)));
  });
  handle('matrix:attachment-pick', async (_event, _workspacePath: string) => {
    const result = await e2eOpenDialog(ownerWindow(_event), {
      title: 'Add files to Evidence Matrix', properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Evidence and research files', extensions: ['txt','md','markdown','csv','tsv','xlsx','xls','ods','json','jsonl','log','yaml','yml','xml','html','htm','svg','srt','vtt','ini','toml','doc','docx','ppt','pptx','png','jpg','jpeg','webp','gif','bmp','pdf','mp4','m4v','mov','webm','mkv','avi','ogv','mp3','wav','m4a','aac','flac','ogg','opus','zip','7z','rar'] },
        { name: 'All files', extensions: ['*'] }
      ]
    });
    if (result.canceled) return [];
    return Promise.all(result.filePaths.map((file) => stateForEvent(_event).authority.grantFile(file)));
  });
  handle('matrix:attachment-pick-folder', async (_event, _workspacePath: string) => {
    const result = await e2eOpenDialog(ownerWindow(_event), { title: 'Add a folder to Evidence Matrix', properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return [];
    const files = await collectRegularFiles([result.filePaths[0]]);
    return Promise.all(files.map((file) => stateForEvent(_event).authority.grantFile(file)));
  });
  handle('matrix:attachment-register-drop', async (_event, _workspacePath: string, filePaths: string[]) => {
    if (!filePaths.length) return [];
    const detail = filePaths.length === 1 ? filePaths[0] : `${filePaths.length} files\n${filePaths.slice(0, 8).map((file) => path.basename(file)).join('\n')}${filePaths.length > 8 ? '\n…' : ''}`;
    const answer = await dialog.showMessageBox(ownerWindow(_event), { type: 'question', buttons: ['Cancel', 'Add files'], defaultId: 1, cancelId: 0, message: 'Allow claimspan to read these dropped files?', detail });
    if (answer.response !== 1) return [];
    const files = await collectRegularFiles(filePaths);
    return Promise.all(files.map((file) => stateForEvent(_event).authority.grantFile(file)));
  });
  handle('matrix:attachment-add', (_event, workspacePath: string, matrixId: string, entries: MatrixAttachmentImportEntry[], storageMode: MatrixAttachmentStorage) => storage.addMatrixAttachments(workspacePath, matrixId, entries, storageMode));
  handle('matrix:attachment-preview', (_event, workspacePath: string, matrixId: string, attachmentId: string) => storage.previewMatrixAttachment(workspacePath, matrixId, attachmentId));
  handle('matrix:attachment-open', async (_event, workspacePath: string, matrixId: string, attachmentId: string) => { const file = await storage.getMatrixAttachmentPath(workspacePath, matrixId, attachmentId); const error = await shell.openPath(file); if (error) throw new Error(error); return file; });
  handle('matrix:attachment-reveal', async (_event, workspacePath: string, matrixId: string, attachmentId: string) => { shell.showItemInFolder(await storage.getMatrixAttachmentPath(workspacePath, matrixId, attachmentId)); });
  handle('matrix:attachment-relocate', async (_event, workspacePath: string, matrixId: string, attachmentId: string) => {
    const result = await e2eOpenDialog(ownerWindow(_event), { title: 'Locate Matrix attachment', properties: ['openFile'] });
    if (result.canceled || !result.filePaths[0]) return null;
    const selected = await stateForEvent(_event).authority.grantFile(result.filePaths[0]); return storage.relocateMatrixAttachment(workspacePath, matrixId, attachmentId, selected);
  });
  handle('matrix:attachment-remove', async (_event, workspacePath: string, matrixId: string, attachmentId: string) => {
    const answer = await dialog.showMessageBox(ownerWindow(_event), { type: 'warning', buttons: ['Cancel', 'Remove attachment'], defaultId: 0, cancelId: 0, message: 'Remove this attachment and all of its evidence nodes?', detail: 'Managed copies are deleted from Matrix storage. Original external files are never modified.' });
    if (answer.response !== 1) return storage.loadEvidenceMatrix(workspacePath, matrixId);
    return storage.removeMatrixAttachment(workspacePath, matrixId, attachmentId);
  });
  handle('report:export-pdf', async (_event, projectPath: string, reportId: string) => {
    const bundle = await storage.loadProject(projectPath);
    const report = bundle.research.reports.find((item) => item.id === reportId);
    if (!report) throw new Error('Evidence Report was not found.');
    const result = await e2eSaveDialog(ownerWindow(_event), { title: 'Export Evidence Report as PDF', defaultPath: path.join(projectPath, 'exports', `${bundle.project.slug}-${report.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'evidence-report'}.pdf`), filters: [{ name: 'PDF document', extensions: ['pdf'] }] });
    if (result.canceled || !result.filePath) return null;
    const exported = await exportEvidenceReportPdf(result.filePath.toLowerCase().endsWith('.pdf') ? result.filePath : result.filePath + '.pdf', report, bundle.research, bundle.segments);
    return stateForEvent(_event).authority.grantFile(exported);
  });
  handle('source:attach', async (_event, projectPath: string, segmentId: string, copy: boolean) => { const result = await dialog.showOpenDialog(ownerWindow(_event), { title: 'Attach source', properties: ['openFile'] }); if (result.canceled || !result.filePaths[0]) return null; return storage.attachSource(projectPath, segmentId, await stateForEvent(_event).authority.grantFile(result.filePaths[0]), copy); });
  handle('source:attach-files', async (_event, projectPath: string, segmentId: string) => {
    const result = await dialog.showOpenDialog(ownerWindow(_event), { title: 'Copy files into this segment', properties: ['openFile', 'multiSelections'], filters: [{ name: 'All files', extensions: ['*'] }] });
    if (result.canceled) return [];
    const values: Array<{ value: string; label: string }> = [];
    try {
      for (const selected of result.filePaths) values.push(await storage.attachSource(projectPath, segmentId, await stateForEvent(_event).authority.grantFile(selected), true));
      return values;
    } catch (error) {
      await Promise.all(values.map((item) => fs.rm(item.value, { force: true }).catch(() => undefined)));
      throw error;
    }
  });
  handle('source:preview', (_event, projectPath: string, segmentId: string, sourceId: string) => storage.previewSegmentAttachment(projectPath, segmentId, sourceId));

  handle('clip:export', async (_event, input: { projectPath: string; sourcePath?: string; start: number; end: number; filename: string; quality: 'high' | 'balanced' | 'compact'; segmentId?: string }) => exportClip(input, windowEvents(stateForEvent(_event))));
  handle('clip:delete', (_event, projectPath: string, clipPath: string) => deleteClip(projectPath, clipPath));
  handle('job:cancel', (_event, id: string) => cancelJob(id));

  handle('credentials:status', async () => { const status = credentials.storageStatus(); const keyProviders = new Set<ConfigurableAIProviderId>(['openai-api', 'anthropic-api', 'gemini-api', 'openai-compatible']); const providers: ConfigurableAIProviderId[] = ['local-ai', 'codex-cli', 'claude-code-cli', 'openai-api', 'anthropic-api', 'gemini-api', 'openai-compatible']; return { available: status.secure, backend: status.backend, reason: !status.available ? 'Operating-system encryption is unavailable.' : !status.secure ? 'The Linux keyring is unavailable; plaintext fallback is refused.' : undefined, configured: Object.fromEntries(await Promise.all(providers.map(async (provider) => [provider, keyProviders.has(provider) ? await credentials.has(provider) : false]))) }; });
  handle('credentials:set', async (_event, provider: ConfigurableAIProviderId, value: string) => credentials.set(provider, value, providerEndpoint(provider, (await storage.getPreferences()).aiProviders[provider] ?? {})));
  handle('credentials:delete', (_event, provider: ConfigurableAIProviderId) => credentials.delete(provider));
  handle('ai:detect', async () => ai.detectAll(await storage.getPreferences()));
  handle('ai:test', (_event, provider: ConfigurableAIProviderId, config: ProviderSafeConfig, apiKey?: string) => ai.test(provider, config, apiKey));
  handle('ai:models', (_event, provider: ConfigurableAIProviderId, config: ProviderSafeConfig, apiKey?: string) => ai.models(provider, config, apiKey));
  handle('local-ai:status', () => localAI.status());
  handle('local-ai:runtime-page', async (_event) => {
    const answer = await dialog.showMessageBox(ownerWindow(_event), { type: 'info', buttons: ['Cancel', 'Open official download'], defaultId: 1, cancelId: 0, message: 'Install the Ollama local runtime?', detail: 'claimspan will open the official Ollama download page. Complete the signed installer there, then return to claimspan and press Refresh. claimspan never runs a remote installation script.' });
    if (answer.response !== 1) return false;
    await shell.openExternal('https://ollama.com/download'); return true;
  });
  handle('local-ai:runtime-start', () => localAI.startRuntime());
  handle('local-ai:model-install', async (_event, modelId: string) => {
    const model = await localAI.model(modelId);
    if (model.installed) throw new Error('This local model is already installed.');
    if (model.compatibility === 'insufficient-disk') throw new Error(model.compatibilityReason);
    const gb = (value: number) => `${(value / 1024 ** 3).toFixed(1)} GB`;
    const answer = await e2eMessageBox(ownerWindow(_event), {
      type: model.compatibility === 'limited' ? 'warning' : 'question', buttons: ['Cancel', 'Download model'], defaultId: 0, cancelId: 0,
      message: `Download ${model.displayName ?? model.id}?`,
      detail: `Estimated download: ${gb(model.estimatedDownloadBytes)}\nRecommended memory: ${gb(model.recommendedMemoryBytes)}\nAssessment: ${model.compatibilityReason}\nLicense: ${model.licenseLabel}\nSource: ${model.sourceUrl}\n\nThe model is stored and executed by Ollama on this computer.`
    });
    return answer.response === 1 ? localAI.startInstall(modelId) : null;
  });
  handle('local-ai:model-cancel', (_event, jobId: string) => localAI.cancel(jobId));
  handle('local-ai:model-delete', async (_event, modelId: string) => {
    const model = await localAI.model(modelId);
    if (!model.installed) return localAI.status();
    const answer = await e2eMessageBox(ownerWindow(_event), { type: 'warning', buttons: ['Cancel', 'Delete local model'], defaultId: 0, cancelId: 0, message: `Delete ${model.displayName ?? model.id}?`, detail: 'This removes the Ollama model files from this computer. Project research and chat history are not deleted.' });
    return answer.response === 1 ? localAI.deleteModel(modelId) : localAI.status();
  });
  handle('chat:history', (_event, projectPath: string, segmentId: string) => ai.history(projectPath, segmentId));
  handle('chat:set-provider', (_event, projectPath: string, segmentId: string, provider: ResearchChatSendInput['provider'], model?: string) => ai.setProvider(projectPath, segmentId, provider, model));
  handle('chat:send', (_event, input: ResearchChatSendInput) => ai.send(input));
  handle('chat:cancel', (_event, projectPath: string, segmentId: string) => ai.cancel(projectPath, segmentId));
  handle('case-chat:send', (_event, input: CaseChatSendInput) => ai.sendCase(input));
  handle('case-chat:cancel', (_event, projectPath: string, caseId: string) => ai.cancelCase(projectPath, caseId));
  handle('project:context-open', async (_event, projectPath: string) => shell.openPath(await safePath(projectPath, path.join(projectPath, 'RESEARCH_CONTEXT.md'))));
  handle('segment:open-folder', async (_event, projectPath: string, segmentId: string) => shell.openPath(await safePath(projectPath, path.join(projectPath, 'segments', segmentId))));

  handle('codex:history', (_event, projectPath: string, segmentId: string) => readCodexConversation(projectPath, segmentId));
  handle('clipboard:write', (_event, value: string) => clipboard.writeText(value));
  handle('shell:open', async (_event, target: string) => {
    const remote = /^https?:\/\//.test(target);
    if (remote) webUrl(target);
    else if (!path.isAbsolute(target) || /\.(exe|com|cmd|bat|ps1|sh|desktop|lnk|app|jar|msi|scr)$/i.test(target)) throw new Error('Executable targets cannot be opened from research content.');
    const answer = await dialog.showMessageBox(ownerWindow(_event), { type: 'question', buttons: ['Cancel','Open'], defaultId: 0, cancelId: 0, message: 'Open this external resource?', detail: target });
    if (answer.response !== 1) return;
    if (remote) return shell.openExternal(target);
    return shell.openPath(await fs.realpath(target));
  });
  handle('shell:reveal', async (_event, target: string) => {
    const authority = stateForEvent(_event).authority;
    if(authority.knowsFile(target)){shell.showItemInFolder(target);return;}
    if (!authority.workspace || !inside(authority.workspace, target)) throw new Error('Only workspace or user-approved files can be revealed.');
    shell.showItemInFolder(await safePath(authority.workspace, target));
  });

  handle('project:export-summary', async (_event, projectPath: string) => {
    const bundle = await storage.loadProject(projectPath);
    const taxonomy = (await storage.getPreferences()).taxonomy;
    const target = path.join(projectPath, 'exports', `${bundle.project.slug}-research-summary.md`);
    const linkMap = new Map(bundle.links.flatMap((link) => [[link.from, link], [link.to, link]]));
    const segmentsById = new Map(bundle.segments.map((segment) => [segment.id, segment]));
    const lines = [`# ${bundle.project.name}`, '', bundle.project.description, '', `Source Media: ${bundle.source?.path ?? 'Not added'}`, '', '## Research segments', ''];
    for (const segment of [...bundle.segments].sort((a, b) => a.start - b.start)) {
      const status = statusDefinition(segment.status, taxonomy);
      const chat = await readResearchChat(projectPath, segment, segment.aiProvider ?? bundle.project.ai?.provider ?? 'none');
      lines.push(
        `### ${segmentDisplayLabel(segment)}${segment.label?.trim() ? ` (${segment.id})` : ''} — ${segment.title}`, '',
        `- Time: ${formatTime(segment.start)}–${formatTime(segment.end)}`,
        `- Status: ${status.emoji} ${status.label}`,
        `- Tags: ${segment.tags.join(', ') || 'None'}`,
        `- Research Chat: ${chat.conversation.provider}; ${chat.messages.length} message${chat.messages.length === 1 ? '' : 's'}`, '',
        `> ${segment.transcriptSnapshot}`, '', bundle.notes[segment.id] || '_No notes._', '',
        ...(segment.sources.length ? ['Sources:', ...segment.sources.map((source) => `- ${source.label}: ${source.value}`), ''] : []),
        ...(segment.clips.length ? ['Exported clips:', ...segment.clips.map((clip) => `- [${clip.filename}](${path.relative(path.dirname(target), clip.path).split(path.sep).map(encodeURIComponent).join('/')})`), ''] : []),
        ...(linkMap.has(segment.id) ? [`Connections: ${bundle.links.filter((link) => link.from === segment.id || link.to === segment.id).map((link) => { const otherId = link.from === segment.id ? link.to : link.from; const other = segmentsById.get(otherId); return `${relationDefinition(link.type, taxonomy).label} ${other ? segmentDisplayLabel(other) : otherId}`; }).join('; ')}`, ''] : [])
      );
    }
    await atomicWrite(await safePath(projectPath, target), `${lines.join('\n')}\n`);
    return target;
  });

  handle('diagnostics:get', async (_event, workspacePath: string | null, codexExecutable: string): Promise<Diagnostics> => {
    const version = async (command: string | null, args: string[]) => { if (!command) return { ok: false as const }; try { const result = await run(command, args); return { ok: true as const, version: `${result.stdout}${result.stderr}`.trim().split('\n')[0], path: command }; } catch { return { ok: false as const, path: command }; } };
    const preferences = await storage.getPreferences();
    const [ffmpeg, ffprobe, codex, claude, cuda, providers] = await Promise.all([
      version(ffmpegPath(), ['-version']),
      version(ffprobePath(), ['-version']),
      version(preferences.codexPath || 'codex', ['--version']),
      version(preferences.claudePath || 'claude', ['--version']),
      version('nvidia-smi', ['--query-gpu=name,driver_version', '--format=csv,noheader']),
      ai.detectAll(preferences)
    ]);
    let workspace: Diagnostics['workspace'] = { ok: false, path: workspacePath ?? undefined, error: 'No workspace selected' }; if (workspacePath) { try { await storage.initializeWorkspace(workspacePath); workspace = { ok: true, path: workspacePath }; } catch (error) { workspace = { ok: false, path: workspacePath, error: error instanceof Error ? error.message : String(error) }; } }
    const runtime = workspace.ok && workspacePath ? await transcriptionRuntime.health(workspacePath) : null;
    const python = runtime?.ready
      ? await version(runtime.paths.python, ['--version'])
      : { ok: false as const, path: runtime?.paths.python, version: runtime?.diagnostic };
    const qualifiedCuda = runtime?.cuda
        ? {ok:true as const,version:'CUDA 12 / cuDNN 9 — real inference qualified'}
        : {ok:false as const,version:cuda.ok?'NVIDIA detected; optional acceleration is not inference-qualified. CPU fallback is active.':'Unavailable — CPU fallback will be used'};
    return { ffmpeg, ffprobe, python: { ...python, runtimeReady: runtime?.ready ?? false }, codex, claude, providers, cuda:qualifiedCuda, workspace };
  });
}

function formatTime(seconds: number): string { const h = Math.floor(seconds / 3600); const m = Math.floor((seconds % 3600) / 60); const s = (seconds % 60).toFixed(3).padStart(6, '0'); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s}`; }

app.whenReady().then(async () => {
  if (!ownsInstance) return;
  await migrateLegacyUserData();
  const userDataPath = app.getPath('userData');
  storage = new StorageService(userDataPath);
  credentials = new CredentialStore(userDataPath, {
    available: () => safeStorage.isEncryptionAvailable(),
    backend: () => process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : process.platform === 'win32' ? 'dpapi' : 'os-keychain',
    encrypt: (value) => safeStorage.encryptString(value),
    decrypt: (value) => safeStorage.decryptString(value)
  });
  ai = new AIService(storage, credentials, sendProjectEvent);
  localAI = new LocalAIService(sendGlobalEvent);
  const preferences = await storage.getPreferences();
  if (preferences.workspacePath) { try { await fs.realpath(preferences.workspacePath); } catch { await storage.savePreferences({ workspacePath: null }); } }
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) => isManagedContents(contents) && (origin === 'file://' || origin === 'http://127.0.0.1:5173') && permission === 'media' && details.mediaType === 'audio');
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined;
    const allowed=isManagedContents(contents) && details.isMainFrame && permission === 'media' && Boolean(mediaTypes?.length) && mediaTypes!.every((type) => type === 'audio');
    if(!allowed){callback(false);return;}
    callback(true);
  });
  registerIpc();
  installApplicationMenu();
  await openLaunchRequest({ commandLine: process.argv, workingDirectory: process.cwd() }, true);
  while (pendingLaunchRequests.length) await openLaunchRequest(pendingLaunchRequests.shift()!, true);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) void createWindow(); });
});
app.on('before-quit', event => {
  if (!ownsInstance || !storage || quitApproved) return;
  event.preventDefault();
  if (quitPending) return;
  quitPending = true;
  const states = [...windows.values()];
  void Promise.allSettled(states.map(flushWindow)).then(async results => {
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    await Promise.all(states.map(prepareWindowClose));
    await shutdownProcesses();
    await drainWrites();
    quitApproved = true;
    app.quit();
  }).catch(error => {
    resumeProcesses();
    states.forEach(resumeWindow);
    const browser = states.find(state => !state.browser.isDestroyed())?.browser;
    if (browser) void e2eMessageBox(browser, { type: 'error', title: 'claimspan could not quit', message: 'claimspan could not quit', detail: String(error) });
    else dialog.showErrorBox('claimspan could not quit', String(error));
  }).finally(() => { quitPending = false; });
});
app.on('window-all-closed', () => app.quit());
