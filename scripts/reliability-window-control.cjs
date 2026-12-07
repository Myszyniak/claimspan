// Test-only Electron bootstrap: native parent visibility without production IPC
// hooks or altered renderer security. The harness copies this to its own temp
// directory and supplies an ephemeral loopback port plus per-run capability.
const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const path = require('node:path');
const root = process.env.CLAIMSPAN_TEST_APP_ROOT;
const port = Number(process.env.CLAIMSPAN_TEST_WINDOW_CONTROL_PORT);
const token = process.env.CLAIMSPAN_TEST_WINDOW_CONTROL_TOKEN;
if (!root || !Number.isInteger(port) || port < 1 || !token) throw new Error('Native window test requires an explicit app root, port and token.');
const server = http.createServer((request, response) => {
  response.setHeader('Content-Type', 'application/json');
  if (request.headers.authorization !== `Bearer ${token}`) { response.writeHead(403); response.end('{}'); return; }
  const transcript = BrowserWindow.getAllWindows().find(window => window.getTitle().startsWith('Transcript'));
  const parent = transcript?.getParentWindow();
  if (request.method !== 'POST' || !transcript || !parent) { response.writeHead(400); response.end(JSON.stringify({ error: 'Detached Transcript and its parent are required.' })); return; }
  if (request.url === '/hide-transcript-parent') parent.hide();
  else if (request.url === '/show-transcript-parent') parent.show();
  else { response.writeHead(404); response.end('{}'); return; }
  transcript.show(); transcript.focus();
  response.end(JSON.stringify({ parent: { id: parent.id, visible: parent.isVisible() }, transcript: { id: transcript.id, visible: transcript.isVisible(), focused: transcript.isFocused() } }));
});
server.listen(port, '127.0.0.1');
app.once('will-quit', () => server.close());
require(path.join(root, 'dist-electron/electron/main.js'));
