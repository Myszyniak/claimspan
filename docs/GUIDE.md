# claimspan user and developer guide

If you haven't installed claimspan yet, see the [README](../README.md) for downloads, installation instructions and supported platforms.

## Linux installation

Run the command for your package from the download directory.

```bash
# Ubuntu, Debian, Linux Mint
sudo apt install ./claimspan-0.6.31-1-amd64.deb

# Fedora
sudo dnf install ./claimspan-0.6.31-1.x86_64.rpm

# openSUSE
sudo zypper install ./claimspan-0.6.31-1.x86_64.rpm

# Arch Linux, CachyOS
sudo pacman -U ./claimspan-0.6.31-1-x86_64.pkg.tar.zst
```

Compare the local RPM with the published SHA-256 before accepting Zypper's unsigned package prompt. Open claimspan from the application menu after installation.

For portable use, extract `claimspan-0.6.31-linux-x64-portable.tar.gz` and double-click **claimspan** inside the extracted folder. Keep the launcher and the `app` folder together when moving them.

## Research workflow

Start by choosing a workspace and creating a project. Import a video or an audio recording, generate a transcript locally or import subtitles if you already have them.

From there, you can select parts of the recording, create segments, take notes, add sources and connect your findings. If you have a lot of material, you can organise it into Research Cases or bring several projects together in an Evidence Matrix.

When you want to share your findings, you can export a PDF report, a summary, clips from the original recording or an entire project as a `.claimspan` file. If your research spans several projects, you can also export the Matrix and its dependencies as a `.claimspan-matrix` file.

You don't need AI to do any of this. It is an optional tool, not a requirement. New projects use **None** as their default AI provider.

### Working with recordings and transcripts

- `Ctrl+F` searches the active Transcript or Project Browser. Transcript search covers all words, highlights Unicode matches and marks their positions on the right. Use the next/previous controls to move between results and jump to a match without starting playback. In the Project Browser, you can also find collapsed or off-screen segments, cases, tags, statuses, sources, evidence, reports and events.
- Drag across words, the ruler, waveform or a timeline track to select a range, even if it is shorter than a second. Press `Enter` to turn it into a segment.
- `Space` or `K` plays and pauses. `J` and `L` move five seconds backwards and forwards. The arrow keys move one second, or 0.1 second with `Alt` held down.
- Scroll over the timeline to move through the recording in steps of 0.25 seconds. Use the toolbar to zoom.
- Press `F`, double-click the video or use the player button for full screen. Full-screen playback has its own seek bar and supports speeds up to 3×.
- Start/End follows your current selection, the selected segment or the entire video.
- Deleting a segment moves its folder to the project's trash. Its automatically created lane is also removed if it is no longer needed.
- Use **Project context** to edit `RESEARCH_CONTEXT.md`. I added this so you can keep general research instructions and background information in one place. The file is also included in AI provider requests if you use Research Chat.

### Workspace layout

You can arrange the workspace however you prefer. Drag a panel by its header to move it to the left, right, above or below another panel, or put them together as tabs. The layout adjusts as you drag, so you can see where the panel will end up. Release it to accept the layout or press `Esc` to cancel.

Panels can float inside claimspan, fill the application window or open in a separate native window on another monitor. Media Player and Transcript are separate panels, but they stay in sync. Drag the dividers to resize panels and use the bar at the bottom to restore minimised ones.

Use **Layout** to save an arrangement or return to the default. claimspan also remembers individual project and Matrix layouts.

The interface is designed to work on smaller laptop windows as well as 21:9, 32:9, portrait and high-resolution displays. Panels have minimum usable sizes and tabs scroll when there isn't enough room. Detached windows use Electron's display-independent coordinates to handle mixed DPI and monitors with negative coordinates. If a monitor is disconnected, claimspan brings its windows back onto an available display. Text follows Chromium CSS pixels and the operating system's 100–200% scaling without an extra application-wide scaling layer.

### Research tools

**Research Cases** are useful when several segments or pieces of evidence belong to the same part of your investigation. Each case can have its own notes, tags, status, colour, sources and chat history. Large AI contexts are processed in batches without dropping the full context. Intermediate AI ledgers are there to help you navigate the material, not to serve as original evidence.

**Project evidence relationships** let you connect segments, cases, sources, documents and calendar events within a project. You can define your own relationship types, including their colour, line style, direction and description.

**Context Lens** lets you read more of the transcript before or after a segment without changing the segment itself. Global defaults are off initially and can be configured in Settings.

**Evidence Reports** are available under **Generate report** in the project toolbar. You can write and edit a report yourself and export it to PDF. Reports remain editable project data. AI can optionally help arrange the material using validated, stable evidence references, but it does not rewrite the original evidence.

### Workspace Evidence Matrices

I wanted a way to work with evidence from different recordings and projects without having to keep switching between them. That is what the Evidence Matrix is for.

You can create a Matrix from the home screen or from inside a project. Matrices are saved as workspace documents. There are two types:

- **Project-only Matrix** — visible inside the project it belongs to.
- **Cross-project Matrix** — can work with selected projects or with all current and future projects in the workspace.

You can open the same Matrix in its own window or inside a project. Add timeline selections, entire segments, notes, source links, Research Chat answers, Research Cases, excerpts from case chats, evidence artifacts or calendar events. If there is only one Matrix, **Add to Evidence Matrix** adds the material directly. Otherwise, claimspan lets you choose a Matrix or create one without leaving the project.

The Canvas gives you a place to arrange and resize evidence nodes, connect them using different relationship types, create visual regions and work with several independent historical timelines. You can select multiple items, zoom, pan, undo and redo. The Canvas also remembers your viewport.

If you select text from a transcript, claimspan keeps the exact quotation and stores its word IDs and precise time range whenever the words can be matched. AI-generated excerpts are marked as unverified. Use **Open in Source Project** to open the original project in its own window and jump to the relevant segment. Editing or deleting a Matrix node does not change the source project.

You don't need to keep all your projects open to work with them in a Matrix. Projects are referenced by stable IDs, and claimspan reads only lightweight metadata from closed projects. It does not open their media, initialise transcription, generate proxies or start AI providers. If a project is missing, you can still read the saved evidence snapshots. claimspan will tell you which dependency is missing.

#### Adding files to a Matrix

You can also use a Matrix to organise files that aren't part of a recording or project. Use **Files** or drag a text file, image, PDF, video or audio file onto the Canvas.

Choose whether to keep a reference to the original file or let claimspan manage a separate copy. I recommend references for large recordings if you don't need an extra copy. File nodes work like other evidence nodes: you can add labels, colours, tags and notes, resize them and connect them to other evidence.

You can preview images, select text, navigate PDF pages and play video or audio. Excerpts retain the attachment ID and the original text offsets or PDF page information. Adding a recording to a Matrix does not import it as project source media or start transcription.

If you move an externally referenced file, its node stays visible and you can locate the file again. claimspan never modifies the original. Managed copies are stored in `<workspace>/.claimspan/matrix-attachments/`, outside the disposable cache. Removing a managed copy requires confirmation and leaves the original alone.

The current Canvas draft is saved before adding, relocating or removing an attachment, so a file operation cannot overwrite unsaved nodes, connections, regions or timelines with an older revision.

## Research Chat and providers

Research Chat is optional. You can work without a provider, use AI locally or connect to a service you already use.

Currently supported:

- None
- Local AI (Ollama)
- Codex CLI
- Claude Code CLI
- OpenAI API
- Anthropic API
- Gemini API
- OpenAI-compatible API (Ollama, LM Studio, llama.cpp server, vLLM, LocalAI and other compatible endpoints)

Open **Settings → Research Chat providers** to configure providers, detect installed CLIs, set base URLs and models, load models where supported and test connections. If Ollama is installed, claimspan can download a local model for you. The Ollama and LM Studio presets also fill in the base URL for the generic OpenAI-compatible provider.

Each project uses one provider for all its segment chats. You can change it from any Research Chat panel without losing your conversations. The new provider receives the segment context, notes, sources, connected segments, project instructions and saved conversation history in chronological order.

### CLI versus direct API

- **Codex CLI** uses your installed `codex` command and existing CLI authentication. This is separate from OpenAI API authentication and billing.
- **Claude Code CLI** works with your installed `claude` command and its existing authentication, independently of Anthropic API credentials.
- **OpenAI, Anthropic and Gemini APIs** require your own API account and may incur charges.
- **OpenAI-compatible API** lets you specify the endpoint, model and an optional API key. You can use it with a local server without cloud access.

If you want to use an external provider, you will need your own account or API credentials, depending on how you connect. Keep in mind that a ChatGPT or Claude subscription does not automatically include API access.

I don't provide API keys with claimspan, and the application does not log you into provider accounts.

## Credentials

API keys are kept outside the workspace in Electron's application data. They are encrypted using Electron's `safeStorage`, which relies on the operating system's keyring.

On Linux, claimspan does not allow Electron's insecure `basic_text` fallback. If GNOME Keyring or KWallet is unavailable, you will get an error when saving a key rather than having it stored as plain text.

Keys and other stored credentials are not included in `project.json`, segment files, chats, summaries, logs or `.claimspan` archives. Projects keep non-secret provider settings such as the provider ID, base URL and model.

## Canonical chat history and native sessions

I didn't want your research to depend on a particular AI provider or its local session files. claimspan therefore keeps its own provider-independent conversation history for each segment:

```text
segments/SEG-0001/conversation/
├── conversation.json
├── messages.jsonl
├── provider.json
└── conversation.md
```

Each message stores its role, content, timestamp and provider, along with the model and provider message ID if available. `provider.json` can also keep a native Codex or Claude session ID.

claimspan resumes that session when possible. If it cannot, it creates a new native session using the saved context and conversation history. Your project doesn't depend on `~/.codex`, Claude's local state or a provider database being available.

When you open an older project, data from `codex.json`, `codex-conversation.jsonl` and `codex-log.jsonl` is migrated into the new format. The original files and native thread IDs are retained, but claimspan uses the new provider-independent files as its main history.

## Working project format

An active project is a directory of readable files rather than one large archive. You can see how the research is organised on disk:

```text
project-slug/
├── project.json
├── RESEARCH_CONTEXT.md
├── research.json           # cases, evidence matrix, reports, and events
├── media/source.json
├── transcript/{transcript.json,transcript.srt}
├── segments/SEG-0001/
│   ├── segment.json
│   ├── transcript.md
│   ├── notes.md
│   ├── notes/audio/          # retained voice-note recordings
│   ├── sources.json
│   ├── clips.json
│   ├── links.json
│   └── conversation/
├── links.json
├── clips/
├── cache/
│   ├── proxy/
│   ├── waveform/
│   ├── thumbnails/
│   ├── transcription/
│   ├── media-index/
│   └── temp/
├── exports/
└── .trash/
```

Research data is saved using uniquely named temporary files, `fsync` and atomic renaming. You can reference a source recording or copy it into the project. `source.json` stores its media type, container, stream metadata, duration, size, playback state and a sampled SHA-256 fingerprint.

The fingerprint uses the first and last MiB of the recording and its file size, so claimspan doesn't have to hash a multi-gigabyte file every time you open a project. If you move a recording, **Locate source file** compares its identity and warns you before accepting a clear mismatch.

### Original media, proxies and cache

The original recording is never modified. It is the reference for timestamps, transcription, segments and exported clips.

Playback defaults to **Auto**. claimspan plays the original when suitable and can generate a smaller MP4 proxy when needed. The current proxy profile (v2) uses H.264 video up to 854×480 without upscaling and AAC stereo audio at 96 kb/s. Audio-only proxies use AAC in an MP4 container. You can also choose **Original** or **Proxy** yourself.

The point of a proxy is to make working with recordings easier without wasting storage on another high-resolution copy. When you export a clip, claimspan still uses the original recording. Older profile-v1 WebM proxies are detected and regenerated when needed. If a rebuild fails, an existing valid proxy and the original file are kept.

Proxies, waveforms, thumbnails, media indexes and temporary files are rebuildable cache. Clearing them does not remove original media or research data. If a source fingerprint changes, claimspan invalidates its old derived files rather than continuing to use them.

Waveforms are generated in streaming overview, medium and detail levels rather than decoding the entire recording into RAM. The timeline draws only the visible area at the resolution needed for the current zoom. Video thumbnails are generated for the visible range as needed and reused from cache. Audio-only projects use an audio player and waveform without generating a fake video stream.

## `.claimspan` transfer archives

A `.claimspan` file is how you transfer a project, not how you work on it. It is a ZIP-compatible archive with a versioned `manifest.json` (`format: claimspan`, `formatVersion: 1`) and a `project/` directory. Machine-specific paths are rewritten during export.

There are two export options:

- **Research Project** — the smaller, default option. It includes metadata, timeline and interface state, taxonomy, transcript and word timestamps, segments, notes, retained voice recordings, links, non-secret provider settings, full Research Chat history and selected attached sources and clips. It does not include the original recording. After importing it, use **Locate source file** to reconnect the media.
- **Portable Project** — includes the research data and the original recording, so you can open it on another computer without having to find the source file separately. It can take up several gigabytes, which is why the export dialog estimates the size first.

Neither option includes credentials, authentication state, logs, runtime environments, Whisper models, node modules, proxies, thumbnails, waveforms, temporary files or other rebuildable caches.

While exporting, claimspan writes to `<name>.claimspan.partial`, shows progress and allows cancellation. It validates the completed archive before atomically renaming it to the final filename.

When you import a project, claimspan validates its manifest and paths, shows a preview and extracts it into your current workspace as a normal directory. You never work directly inside the archive. If a project with the same stable ID exists, choose **Open existing** or **Import as copy**. A copy receives a new UUID. If the archive uses a newer unsupported `formatVersion`, claimspan asks you to update instead of attempting an unsafe migration.

### `.claimspan-matrix` bundles

If your research spans several projects, export the Evidence Matrix rather than moving each project separately. A `.claimspan-matrix` file is a versioned ZIP bundle containing `manifest.json`, cleaned `matrix.json` metadata, managed attachments and validated nested `.claimspan` projects.

Research-only export includes managed Matrix files and project research data. External file references and unavailable dependencies are recorded without pretending the missing files are included.

Portable export includes the original media and clips from every referenced project. External Matrix attachments are copied only after you confirm their size. If a required project or attachment is missing, claimspan blocks portable export. You can see estimates and missing dependencies before starting.

On import, claimspan checks allowed entries, sizes, attachments, nested archives and SHA-256 checksums before writing workspace data. You can reconnect matching projects using their stable IDs or import independent copies. In copy mode, the Matrix references are updated to the new project IDs. Bundled attachments are restored as managed copies; deliberately omitted external references are still marked as missing dependencies.

Exported Matrix metadata excludes workspace paths, secret-like fields and absolute local source paths. If you export an individual `.claimspan` project that is used in workspace Matrices, claimspan warns you that only a `.claimspan-matrix` bundle preserves the whole dependency graph.

## Local transcription

Open Settings and select **Setup / update local transcription**. claimspan creates a faster-whisper environment under `<workspace>/.claimspan/runtime/transcription/`.

For the system Python path on Ubuntu, install `python3-venv` if APT omitted the recommended package.

```bash
sudo apt install python3-venv
```

On Windows, claimspan installs a managed Python runtime using the included bootstrap tool. Models download on first use. If you request NVIDIA acceleration, CUDA 12 cuBLAS and cuDNN libraries are installed inside the isolated environment. **Auto** falls back to CPU with int8 when needed.

On Linux, claimspan prefers an isolated venv with system Python 3.10 through 3.14. APT recommends `python3-venv`. Fedora with system Python 3.15 uses the distro's RPM-managed ONNX Runtime. When a compatible venv is unavailable, claimspan downloads pinned CPython 3.12.15 through the bundled uv bootstrap. The separate Linux NVIDIA setup installs cuBLAS, cuDNN and NVRTC in the workspace runtime.

You can transcribe both video and audio. If you already have SRT or VTT subtitles, or the recording contains embedded subtitles, import them under **Advanced**. You don't need Python for that.

### Voice notes

Use the microphone beside a segment's Notes to dictate instead of typing. Stop the recording to send it through the same local faster-whisper runtime using a low-latency dictation profile. The resulting text is inserted at your cursor or replaces the selection. Cancel discards the recording.

In Settings, choose whether to retain recordings: **Never**, **Ask** or **Always**. Retained voice notes are saved under `segments/<id>/notes/audio/` and included in `.claimspan` transfers. Temporary recordings stay in cache and are removed after transcription or cancellation.

## Diagnostics and common issues

Settings shows the status of bundled FFmpeg and ffprobe, the Python runtime, CUDA, the workspace, Codex CLI, Claude Code CLI and non-secret provider configuration. Connection and model checks do not display API keys.

- **CLI not found:** set the path to its executable. You can still use all non-AI research tools.
- **API key won't save:** check that your Linux keyring is configured and unlocked. claimspan will not save the key as plain text.
- **Local OpenAI-compatible server won't connect:** make sure it is running, check its base URL and select **Test connection**.
- **Moved a source recording:** use **Locate source file**. Your timestamps and research are retained.
- **Playback is slow:** try **Auto** or **Proxy** and rebuild the proxy if needed. Exported clips still use the original.
- **Cache takes up too much space:** go to **Settings → Source Media** to inspect, clear or rebuild the cache, or open its directory. Clearing it does not delete your research or original recordings.
- **CUDA unavailable:** use Auto or CPU transcription. It may be slower, but it works without a supported GPU.
- **Portable launcher reports a sandbox or loader error.** Use the distro's native package and check the log path shown in the dialog.

## Current limitations

- Cloud API adapters currently return the finished response rather than streaming it token by token. Codex CLI reports progress. All providers have a consistent running/cancel interface using `AbortController` or process termination.
- Resuming a native CLI session depends on the installed CLI version and its local state. Your saved claimspan conversation remains usable if session resume fails.
- Project archive format version 1 includes validation and path-safety checks, but does not yet have a per-file checksum index.

## Build from source (developers)

If you just want to use claimspan, download a ready-made package from Releases. The commands below are for development and building from source.

You will need Node.js 22.12 or newer, npm and the native build tools required by the bundled FFmpeg build recipe. Run the following from the root of your cloned repository:

```bash
npm ci
npm run build:third-party
npm run dev
```

To verify and build Linux release packages:

```bash
npm run typecheck
npm test
npm run dist
npm run third-party:source
```

`npm run dist` verifies the pinned media tools and uv bootstrap, builds the application and creates DEB, RPM, pacman and portable tar.gz files under `release/`. On a build machine with binutils, rpm2cpio, cpio and zstd, run `bash scripts/check-linux-artifacts.sh release` to verify the unpacked ELFs and checksums from each file. The pinned Ubuntu 22.04 recipe for rebuilding FFmpeg is `third_party/ffmpeg/build-linux-x64-container.sh`.

## Development layout

- `electron/ai.ts` — provider interfaces and adapters, context reconstruction, concurrency and cancellation.
- `electron/conversation.ts` — canonical chat storage and migration of older Codex histories.
- `electron/credentials.ts` — credential storage backed by the OS keyring.
- `electron/projectArchive.ts` — `.claimspan` planning, export, validation, preview and import.
- `electron/matrixArchive.ts` — `.claimspan-matrix` size estimation, export, validation, import and dependency handling.
- `electron/storage.ts` — working project model and atomic writes.
- `electron/media.ts` / `transcription.ts` — media inspection, original/proxy playback, cache, waveform, clips, subtitles, faster-whisper and voice dictation.
- `electron/main.ts` / `preload.ts` — secure Electron boundary and typed IPC.
- `src/components/` — timeline, Inspector, Research Chat, workspace Evidence Matrix, settings and import/export interface.

For more information about application boundaries, persistence, the media pipeline and archive formats, see [ARCHITECTURE.md](../ARCHITECTURE.md).

## Media tools and third-party notices

FFmpeg and ffprobe are bundled with claimspan. I use controlled builds from checksum-pinned official sources rather than depending on whichever version happens to be installed on a user's computer.

The build scripts are `third_party/ffmpeg/build-linux-x64.sh` and `third_party/ffmpeg/build-windows-x64.sh`. They use FFmpeg 9.0.2, x264, libvpx 1.17.0, libopus 1.6.1, zlib 1.3.2 and NASM 3.02 (build-time assembler only).

The native Linux and Windows x64 builds enable GPL for the libx264 H.264 encoder. Nonfree, version-3-only, x265 and libfdk-aac options are excluded. Each application package contains the media tools for its platform and the applicable GPL notices. The release source archives include the corresponding build inputs, recipes and checksums. H.264 may also be subject to patent rules in some jurisdictions; GPL source compliance does not establish patent clearance.

The current release uses the software libx264 encoder and does not require a GPU. NVENC, Quick Sync and VAAPI are not enabled until each can pass the native Linux and Windows timestamp, fallback and licensing checks.

Electron's Chromium `libffmpeg.so` is separate from these command-line tools. The Linux source bundle keeps the two builds separate and includes the exact Chromium FFmpeg fork, configuration and Electron build inputs for that library.

The Python transcription environment is created in the selected workspace when you request setup. It uses faster-whisper 1.2.1 and is not included in the desktop package. Models, CUDA wheels, provider CLIs, credentials, caches, projects and user media are not bundled either.

See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) for the corresponding third-party licenses and source information.

## Source verification

`npm run typecheck` checks the renderer and Electron processes. `npm run build` creates their production bundles. Platform installers are built using the corresponding `dist` script in `package.json`.
