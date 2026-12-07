import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (...parts) => readFileSync(path.join(root, ...parts), 'utf8');
const theme = read('src', 'theme.css');
const darkTheme = theme.match(/:root,\s*:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
const lightTheme = theme.match(/:root\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

function token(block, name) {
  const value = block.match(new RegExp(`--cs-${name}:\\s*(#[0-9a-f]{6})`, 'i'))?.[1];
  assert.ok(value, `missing color token --cs-${name}`);
  return value;
}

function luminance(value) {
  const channels = value.slice(1).match(/../g).map((part) => Number.parseInt(part, 16) / 255)
    .map((channel) => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2];
}

function contrast(foreground, background) {
  const values = [luminance(foreground), luminance(background)].sort((left, right) => right - left);
  return (values[0] + .05) / (values[1] + .05);
}

test('both supported themes expose the approved core palettes through semantic tokens', () => {
  for (const color of ['#20232a', '#30353e', '#363d4a', '#3e3e3e', '#323232']) {
    assert.match(theme, new RegExp(`--cs-[\\w-]+:\\s*${color}`, 'i'), `missing dark palette token ${color}`);
  }
  for (const color of ['#fcfbf8', '#f7f6f3', '#f2f0eb', '#e8e5de', '#e3e0d9']) {
    assert.match(theme, new RegExp(`--cs-[\\w-]+:\\s*${color}`, 'i'), `missing light palette token ${color}`);
  }
  for (const [token, color] of Object.entries({
    canvas: '#fcfbf8',
    'surface-1': '#f7f6f3',
    'surface-2': '#f2f0eb',
    'surface-3': '#e8e5de',
    control: '#e3e0d9',
    border: '#d6d2ca',
    'border-strong': '#77716a',
  })) {
    assert.match(theme, new RegExp(`--cs-${token}:\\s*${color}`, 'i'), `wrong light palette role for ${token}`);
  }
  for (const token of ['canvas', 'surface-1', 'surface-2', 'surface-3', 'control', 'field', 'border', 'control-border', 'text', 'text-secondary', 'text-muted', 'accent', 'accent-text', 'accent-highlight', 'selected', 'focus', 'danger', 'danger-text', 'warning', 'success', 'waveform', 'playhead']) {
    assert.match(theme, new RegExp(`--cs-${token}:`), `missing semantic token ${token}`);
  }
});

test('supporting colors match the approved claimspan palettes', () => {
  for (const [name, value] of Object.entries({ text: '#302d29', 'text-secondary': '#5f5a54', accent: '#94602f', 'accent-highlight': '#d6a062', danger: '#7b4938', 'accent-ink': '#ffffff' })) {
    assert.equal(token(lightTheme, name), value, `wrong light ${name}`);
  }
  for (const [name, value] of Object.entries({ text: '#f0ede7', 'text-secondary': '#b8beca', accent: '#d7a66a', selected: '#76553b', danger: '#d87969', 'accent-ink': '#20232a' })) {
    assert.equal(token(darkTheme, name), value, `wrong dark ${name}`);
  }
});

test('theme text, action, semantic, and control pairs meet WCAG contrast targets', () => {
  for (const [label, block] of [['dark', darkTheme], ['light', lightTheme]]) {
    for (const surface of ['canvas', 'surface-1', 'surface-2']) {
      assert.ok(contrast(token(block, 'text'), token(block, surface)) >= 4.5, `${label} primary text fails on ${surface}`);
      assert.ok(contrast(token(block, 'text-secondary'), token(block, surface)) >= 4.5, `${label} secondary text fails on ${surface}`);
    }
    assert.ok(contrast(token(block, 'accent-ink'), token(block, 'accent')) >= 4.5, `${label} primary action fails`);
    assert.ok(contrast(token(block, 'text'), token(block, 'selected')) >= 4.5, `${label} selected surface fails`);
    assert.ok(contrast(token(block, 'danger-text'), token(block, 'danger-surface')) >= 4.5, `${label} danger feedback fails`);
    assert.ok(contrast(token(block, 'control-border'), token(block, 'field')) >= 3, `${label} interactive boundary fails`);
  }
});

test('light-only surface roles distinguish the canvas, workspace, and panels', () => {
  assert.match(theme, /:root\[data-theme="light"\]\s+:is\(\.project-shell,[\s\S]*?\.timeline-content\)\s*\{\s*background:\s*var\(--cs-surface-1\)/);
  assert.match(theme, /:root\[data-theme="light"\]\s+:is\([\s\S]*?\.project-card,[\s\S]*?\.project-browser-panel,[\s\S]*?\.expanded-text[\s\S]*?background:\s*var\(--cs-surface-2\)/);
});

test('the authoritative theme layer avoids decorative gradients and remote fonts', () => {
  const declarations = theme.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(declarations, /(?:linear|radial)-gradient\s*\(/i);
  assert.doesNotMatch(declarations, /@import\s+url|https?:\/\//i);
  const entry = read('src', 'main.tsx');
  assert.match(entry, /@fontsource-variable\/jetbrains-mono/);
  assert.doesNotMatch(entry, /@fontsource-variable\/inter|@fontsource\/ibm-plex-mono/);
  assert.match(theme, /@font-face[\s\S]*?font-family:\s*"D-DIN"[\s\S]*?D-DIN\.woff2/);
  assert.doesNotMatch(entry, /montserrat/i);
});

test('theme startup is supplied by the trusted preload without changing the authorized renderer URL', () => {
  const main = read('electron', 'main.ts');
  const preload = read('electron', 'preload.ts');
  const renderer = read('src', 'main.tsx');
  assert.match(main, /additionalArguments:\s*\[`--claimspan-theme=\$\{windowPreferences\.theme\}`\]/);
  assert.match(main, /backgroundColor:\s*windowPreferences\.theme === 'light' \? '#fcfbf8' : '#20232a'/);
  assert.match(main, /await browser\.loadURL\(rendererUrl\)/);
  assert.match(preload, /initialTheme:\s*process\.argv\.includes\('--claimspan-theme=light'\) \? 'light' : 'dark'/);
  assert.match(renderer, /document\.documentElement\.dataset\.theme = window\.claimspanApi\.initialTheme/);
});

test('compact application chrome uses D-DIN controls and preserves native commands', () => {
  const main = read('electron', 'main.ts');
  const preload = read('electron', 'preload.ts');
  const app = read('src', 'App.tsx');
  const styles = read('src', 'theme.css');
  const layout = read('src', 'lib', 'layout.ts');
  assert.match(main, /autoHideMenuBar:\s*true/);
  assert.match(main, /browser\.setMenuBarVisibility\(false\)/);
  assert.match(main, /item\.submenu\.popup\(\{ window: browser \}\)/);
  assert.match(preload, /popupApplicationMenu:\s*\(section: ApplicationMenuSection\) => ipcRenderer\.invoke\('menu:popup', section\)/);
  assert.match(app, /<ApplicationMenuBar\/>/);
  assert.match(styles, /\.application-frame[\s\S]*?grid-template-rows:\s*27px minmax\(0, 1fr\)/);
  assert.match(styles, /\.application-menu-bar[\s\S]*?font-family:\s*var\(--cs-ui\)/);
  assert.match(styles, /\.project-header\s*\{[^}]*font-family:\s*var\(--cs-mono\)/);
  assert.match(layout, /PROJECT_FIXED_ROWS_HEIGHT = 27/);
});

test('full segment name editor uses the same compact text scale as research notes', () => {
  const styles = read('src', 'theme.css');
  assert.match(styles, /\.title-input\s*\{[^}]*font-size:\s*11px\s*!important;[^}]*font-weight:\s*400/);
});

test('theme selection is applied immediately and persisted through preferences', () => {
  const settings = read('src', 'components', 'SettingsPanel.tsx');
  assert.match(settings, /async function changeTheme\(theme: Preferences\['theme'\]\)/);
  assert.match(settings, /document\.documentElement\.dataset\.theme = theme/);
  assert.match(settings, /savePreferences\(\{ theme \}\)/);
  assert.match(settings, /Applied and saved immediately across every open window/);
});

test('timeline waveform and playhead inherit semantic theme colors', () => {
  const timeline = read('src', 'components', 'Timeline.tsx');
  const styles = read('src', 'theme.css');
  assert.match(timeline, /getPropertyValue\('--cs-waveform'\)/);
  assert.match(timeline, /globalAlpha = \.68 \+ peak \* \.32/);
  assert.match(styles, /\.playhead\s*\{[^}]*background:\s*var\(--cs-playhead\)/);
  assert.doesNotMatch(timeline, /#43a7a3/i);
});

test('media player, transcript, and research tools are independent dockable panels', () => {
  const projectView = read('src', 'components', 'ProjectView.tsx');
  const timeline = read('src', 'components', 'Timeline.tsx');
  const dockable = read('src', 'components', 'DockableWorkspace.tsx');
  const workspaceLayout = read('src', 'lib', 'workspaceLayout.ts');
  const workspaceStyles = read('src', 'workspace.css');
  for (const id of ['timeline', 'media-player', 'transcript', 'project-browser', 'inspector', 'research-chat', 'evidence-matrix']) assert.match(projectView, new RegExp(`id: '${id}'`));
  assert.doesNotMatch(projectView, /id: 'research-workspace'/);
  assert.doesNotMatch(projectView, /id: 'event-timeline'/);
  assert.match(projectView, /<DockableWorkspace workspaceId=\{`project:\$\{bundle\.project\.id\}`\}/);
  assert.match(projectView, /showLowerDock=\{false\}/);
  assert.match(projectView, /id: 'media-player'[\s\S]*content: <MediaPlayer/);
  const mediaPlayer = read('src', 'components', 'MediaPlayer.tsx');
  assert.doesNotMatch(mediaPlayer, /playback-source-mode|source-name|Build proxy/);
  assert.match(projectView, /project-proxy-button/);
  assert.match(projectView, /Build proxy/);
  assert.match(projectView, /id: 'transcript'[\s\S]*content: bundle\.transcript \? <ExpandedTranscript/);
  assert.match(timeline, /const showLowerDock = props\.showLowerDock !== false/);
  assert.match(dockable, /createPortal/);
  assert.match(dockable, /window\.open\('about:blank'/);
  assert.match(workspaceLayout, /dockWorkspacePanel/);
  assert.match(workspaceLayout, /normaliseWorkspaceLayout/);
  assert.match(workspaceStyles, /\.dock-minimized-bar/);
  assert.match(workspaceStyles, /\.dock-preview-slot\.tab/);
  assert.match(dockable, /previewWorkspaceDock/);
  assert.doesNotMatch(workspaceStyles, /\.dock-drop-zone/);
  assert.doesNotMatch(dockable, /DropOverlay/);
});

test('project layout control lives in the compact header and only exposes the default built-in', () => {
  const projectView = read('src', 'components', 'ProjectView.tsx');
  const workspace = read('src', 'components', 'DockableWorkspace.tsx');
  const workspaceStyles = read('src', 'workspace.css');
  assert.match(projectView, /className="project-layout-host"/);
  assert.match(projectView, /layoutControlHost=\{layoutControlHost\}/);
  assert.match(workspace, /aria-label="Workspace layouts"/);
  assert.match(workspace, /return \[make\(`\$\{kind\}-default`, 'Default'/);
  for (const removed of ['Transcription', 'Investigation', 'Dual-monitor']) assert.doesNotMatch(workspace, new RegExp(`'${removed}'`));
  assert.match(workspaceStyles, /\.dock-workspace\.external-layout-control \{ grid-template-rows: minmax\(0, 1fr\) auto; \}/);
});

test('transcript wheel scrolling is active and suspends playback auto-follow', () => {
  const transcript = read('src', 'components', 'ExpandedTranscript.tsx');
  const workspaceStyles = read('src', 'workspace.css');
  assert.match(transcript, /host\.addEventListener\('wheel', scrollWithWheel, \{ passive: false, capture: true \}\)/);
  assert.match(transcript, /event\.composedPath\(\)\.includes\(element\)/);
  assert.match(workspaceStyles, /\.dock-panel-body:has\(> \.expanded-transcript-shell\) \{ overflow: hidden; \}/);
  assert.match(workspaceStyles, /\.expanded-transcript-shell/);
  assert.match(transcript, /manualScroll\.current = true/);
  assert.match(transcript, /!currentWord \|\| manualScroll\.current/);
});

test('Context Lens time fields share aligned label and input rows', () => {
  const inspector = read('src', 'components', 'Inspector.tsx');
  const styles = read('src', 'styles.css');
  assert.match(inspector, /<span>Before \(seconds\)<\/span><input type="number"/);
  assert.match(inspector, /<span>After \(seconds\)<\/span><input type="number"/);
  assert.match(styles, /\.context-lens-grid>label\{display:grid;grid-template-rows:24px 34px/);
});

test('timeline lanes use the compact half-height layout', () => {
  const timeline = read('src', 'components', 'Timeline.tsx');
  const styles = read('src', 'styles.css');
  assert.match(timeline, /TIMELINE_ROW_HEIGHT = 28/);
  assert.match(timeline, /COLLAPSED_TIMELINE_ROW_HEIGHT = 22/);
  assert.match(timeline, /SOURCE_TIMELINE_HEIGHT = 30/);
  assert.match(timeline, /TRANSCRIPT_TIMELINE_HEIGHT = 32/);
  assert.match(styles, /\.segment\{[^}]*top:4px;[^}]*height:20px/);
  assert.match(styles, /\.source-row\{height:var\(--source-timeline-height,30px\)/);
  assert.match(styles, /\.transcript-row\{height:var\(--transcript-timeline-height,32px\)/);
  assert.match(styles, /\.transcript-unit\{[^}]*top:4px;[^}]*height:24px/);
  assert.match(timeline, /className="lane-name-input"/);
  assert.match(timeline, /editableLaneName\(lane\)/);
  assert.match(styles, /\.lane-name-input\{[^}]*font-size:9px/);
  assert.match(timeline, /<EmojiPicker compact/);
  assert.match(timeline, /className="lane-color-input" type="color"/);
  assert.match(timeline, /'--lane-color': lane\.color \?\? DEFAULT_LANE_COLOR/);
  assert.match(styles, /\.research-row::before\{[^}]*background:var\(--lane-color,transparent\);opacity:\.14/);
  assert.match(timeline, /ref=\{laneLabelsRef\} className="lane-labels"/);
  assert.match(timeline, /labels\.addEventListener\('wheel', handleWheel, \{ passive: false \}\)/);
  assert.doesNotMatch(timeline, /onWheel=\{scrollLaneLabels\}/);
  assert.match(timeline, /scroller\.scrollTop \+= event\.deltaY \* unit/);
});

test('Project Browser exposes normalized expandable tag groups', () => {
  const browser = read('src', 'components', 'ProjectBrowser.tsx');
  const index = read('src', 'lib', 'projectBrowser.ts');
  const inspector = read('src', 'components', 'Inspector.tsx');
  assert.match(browser, /type SectionId = 'segments' \| 'tags' \| 'relationships' \| 'evidence'/);
  assert.doesNotMatch(browser, /<Section id="cases"/);
  assert.match(browser, /<Section id="tags"/);
  assert.match(browser, /className="project-browser-tag-heading" aria-expanded=\{open\}/);
  assert.match(browser, /item\.segments\.map\(segmentItem\)/);
  assert.match(index, /normaliseTagKey\(rawTag\)/);
  assert.match(index, /segmentTags\.has\(key\)/);
  assert.match(inspector, /uniqueTags\(\[\.\.\.draft\.tags, tag\]\)/);
});

test('timeline corner controls and contextual creation preserve pointer-centred wheel zoom', () => {
  const projectView = read('src', 'components', 'ProjectView.tsx');
  const timeline = read('src', 'components', 'Timeline.tsx');
  const time = read('src', 'lib', 'time.ts');
  const styles = read('src', 'styles.css');
  assert.match(projectView, /aria-label="Add lane" title="Add lane"/);
  assert.match(projectView, /aria-label="Fit timeline" title="Fit timeline"/);
  assert.match(projectView, /cornerPanel=\{timelineCornerPanel\}/);
  assert.doesNotMatch(projectView, /<section className="canvas-toolbar">/);
  assert.doesNotMatch(projectView, /aria-label="Create segment"/);
  assert.doesNotMatch(projectView, /Selection start|Selection end|timeline-corner-readout|timeline-corner-duration/);
  assert.doesNotMatch(projectView, /Collapse text|Expand text|Zoom timeline out|Zoom timeline in|className="zoom-value"/);
  assert.match(projectView, /showLowerDock=\{false\}/);
  assert.match(projectView, /expanded=\{false\}/);
  assert.match(time, /export function timelineWheelZoom/);
  assert.match(timeline, /anchorTime \* nextZoom - pointerX/);
  assert.match(timeline, /pendingWheelScroll/);
  assert.match(timeline, /<div className="timeline-corner-panel">\{props\.cornerPanel\}<\/div>/);
  assert.match(timeline, /className="timeline-selection-action"/);
  assert.match(timeline, /event\.clientX \+ 10/);
  assert.match(timeline, /props\.onCreateSegment\(\)/);
  assert.match(timeline, /const height = SOURCE_TIMELINE_HEIGHT/);
  assert.match(styles, /\.timeline-corner-panel\{position:absolute;[^}]*height:30px/);
  assert.match(styles, /\.timeline-selection-action\{position:fixed/);
});

test('transcript lane exposes bare add and safe delete controls', () => {
  const projectView = read('src', 'components', 'ProjectView.tsx');
  const timeline = read('src', 'components', 'Timeline.tsx');
  const styles = read('src', 'styles.css');
  assert.match(projectView, /onStartTranscription=\{\(\) => void startTranscription\(\)\}/);
  assert.match(projectView, /onDeleteTranscript=\{\(\) => void deleteTranscript\(\)\}/);
  assert.match(timeline, /aria-label="Start local transcription"/);
  assert.match(timeline, /aria-label="Delete transcript"/);
  assert.match(timeline, /transcript-glyph add/);
  assert.match(timeline, /transcript-glyph remove/);
  assert.ok(timeline.indexOf('transcript-glyph add') < timeline.indexOf('transcript-glyph remove'), 'add control must precede delete control');
  assert.match(timeline, /\{props\.transcript && <small>/, 'the empty word-count placeholder must not look like a leading minus button');
  assert.match(styles, /\.transcript-actions\{[^}]*flex:0 0 56px[^}]*\}/, 'larger controls must keep a fixed inline footprint');
  assert.match(styles, /\.transcript-glyph\{[^}]*width:28px[^}]*height:30px[^}]*font-size:0/, 'bold drawn glyphs must fit inside the unchanged transcript row');
  assert.match(styles, /\.transcript-glyph::before\{width:17px;height:3px\}/);
  assert.match(styles, /\.transcript-glyph\.add::after\{width:3px;height:17px\}/);
  assert.match(styles, /\.transcript-glyph\.add\{color:var\(--cs-success\)\}/);
  assert.match(styles, /\.transcript-glyph\.remove\{color:var\(--cs-danger-text\)\}/);
});
