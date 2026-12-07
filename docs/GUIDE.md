# claimspan user and developer guide

See [the README](../README.md) for supported platforms and installation.

## Research workflow

Choose a workspace → create one or more projects → add source media → transcribe locally or import subtitles → select exact words/times → create segments → record notes and sources → connect evidence → optionally combine material in Research Cases and workspace Evidence Matrices → author an Evidence Report → export PDF, source-quality clips, a summary, a `.claimspan` project, or a dependency-aware `.claimspan-matrix` bundle.

No AI configuration is required. New projects default to provider **None**.

Useful controls:

- `Ctrl+F` searches the active Transcript or Project Browser. Transcript search covers the complete word index, highlights every Unicode match, shows next/previous controls and right-edge position markers, and can seek to the selected match without starting playback. Project Browser search covers collapsed and off-screen segments, cases, tags, statuses, sources, evidence, reports, and events.
- Drag words, the ruler, waveform, or a track to select a sub-second range; `Enter` creates a segment.
- `Space`/`K` toggles playback; `J`/`L` seek five seconds; arrows seek one second; Alt+Arrow seeks 0.1 second.
- With the pointer over the timeline, each wheel step seeks exactly 0.25 seconds. Zoom uses the toolbar.
- For video, `F`, double-click, or the player button opens full screen with a simple seek bar and speeds up to 3×.
- Drag any workspace panel header to dock it left, right, above, below, or as a tab. The workspace opens and resizes the proposed position live under the pointer; release accepts what is visible and Escape cancels without changing the saved layout. Panels can also float inside claimspan, fill the application viewport, or detach into a native window on another monitor.
- Media Player and Transcript are independent synchronized panels. Panel dividers resize nested splits. Restore minimized panels from the bar at the bottom of the workspace.
- **Layout** restores the default workspace and saves custom layouts. Per-project and per-Matrix arrangements are restored automatically.
- Start/End follows the manual selection, selected segment, or complete video.
- Deleting a segment moves its folder to project trash and removes its now-unused automatic lane.
- **Project context** edits `RESEARCH_CONTEXT.md`, which is included in provider requests but remains useful as ordinary project documentation without AI.

The workspace is responsive from reduced laptop windows through 21:9, 32:9, portrait, and high-resolution displays. Panels retain minimum usable sizes, tab groups scroll when necessary, and detached native windows use Electron display-independent coordinates so mixed DPI and negative monitor positions remain valid. If a saved display disappears, detached bounds are recovered onto an accessible display. Typography follows Chromium CSS pixels and the operating-system scale at 100–200% without an additional application-wide transform.

Project tools keep research alongside the source material.

- **Research Cases** combine any number of segments and project evidence while retaining independent notes, tags, status, color, sources, and provider-neutral chat history. Complete large contexts are processed in controlled batches; intermediate AI ledgers are marked as navigation aids, never original evidence.
- **Project evidence relationships** relate segments, cases, sources, documents, and calendar events inside one project. Custom definitions include color, line style, direction, and description.
- **Context Lens** optionally expands transcript context before and after an individual segment while preserving its original boundaries. Global defaults are disabled by default and configurable in Settings.
- **Evidence Reports** are available under **Generate report** in the project toolbar. They remain structured, editable project data and export to local PDF. Manual editing works without AI; optional AI arrangement accepts only validated stable references and never rewrites canonical evidence.

### Workspace Evidence Matrices

Evidence Matrices are saved as workspace documents. Create one from the home screen or from a project. A **Project-only Matrix** is visible inside its owner project. A **Cross-project Matrix** can include selected projects or all current and future projects. Open the same saved Matrix in its own window or inside a project. A Matrix can contain selected timeline ranges, whole segments, notes, source links, Research Chat answers, Research Cases, case-chat excerpts, evidence artifacts, and calendar events. When exactly one Matrix exists, **Add to Evidence Matrix** adds directly; otherwise claimspan asks which Matrix to use or creates one without leaving the project.

Each Matrix combines open or closed projects on a freeform Canvas with movable and resizable nodes, typed connections, visual regions, multiple independent historical timelines, undo/redo, zoom, pan, multi-selection, and saved viewport state. Selecting exact transcript text preserves the quotation verbatim and stores its word IDs and precise time range when those words can be matched. AI-generated excerpts are visibly marked as unverified. **Open in Source Project** opens the canonical project in its own window and navigates to the exact segment; editing or deleting a Matrix node never changes the source project.

Matrix project references use stable project IDs. Closed projects are indexed by lightweight metadata only; source media, transcription, proxies, and AI providers are not initialized. If a project is missing, saved node snapshots remain readable and the dependency is reported explicitly.

A Matrix can also hold evidence files independently of project source media. Use **Files** or drag files from the operating system onto the Canvas to add text, images, PDFs, video, or audio. Each file can remain an external reference (recommended for large recordings) or become an explicit managed copy under workspace Matrix storage. File nodes use the same labels, colors, tags, notes, resizing, and connection system as project-derived evidence. Preview supports selectable text, image viewing, PDF page navigation, and native video/audio controls; creating an excerpt preserves its attachment ID plus text offsets or PDF page provenance. Adding video or audio here never imports it as project source media and never starts transcription.

Missing external files remain visible and can be located again. Originals are never modified. Managed copies live outside disposable caches under `<workspace>/.claimspan/matrix-attachments/`; removing one requires confirmation and does not touch its original source file. Before an attachment is added, relocated, or removed, the current Canvas draft is persisted so the main-process file operation cannot replace unsaved nodes, links, regions, or timelines with an older revision.

## Research Chat and providers

Supported modes:

- None
- Local AI (Ollama)
- Codex CLI
- Claude Code CLI
- OpenAI API
- Anthropic API
- Gemini API
- OpenAI-compatible API (Ollama, LM Studio, llama.cpp server, vLLM, LocalAI, and compatible endpoints)

Global **Settings → Research Chat providers** detects local CLIs, configures safe base URLs/models, loads models where supported, and tests connections. Local AI can download a model once Ollama is installed. The Ollama and LM Studio connection presets also prefill the generic OpenAI-compatible base URL.

The project chooses one provider for all of its segment chats. It can be changed from any Research Chat panel, and the change applies throughout that project. Changing provider preserves every segment's canonical history. A new provider receives structured segment context, notes, sources, connected segments, project instructions, and chronological saved chat history.

### CLI versus direct API

- **Codex CLI** uses the locally installed `codex` command and the user's existing CLI authentication. It is separate from OpenAI API billing/authentication.
- **Claude Code CLI** uses the locally installed `claude` command and its existing authentication. It is separate from Anthropic API credentials.
- **OpenAI, Anthropic, and Gemini APIs** use the user's own API account and may incur provider charges.
- **OpenAI-compatible** accepts an editable endpoint, optional key, and model, so a local server can run without cloud access.

claimspan never logs a user into a provider, never embeds developer credentials, and never assumes a ChatGPT or Claude subscription grants API access.

## Credentials

API keys are stored outside workspaces in Electron application data as values encrypted by Electron `safeStorage`, which delegates to the OS keyring. On Linux, claimspan refuses Electron's insecure `basic_text` fallback. If GNOME Keyring/KWallet is unavailable, saving a key fails explicitly; the key is not written as plaintext.

Secrets never enter `project.json`, segment files, chat files, summaries, logs, or `.claimspan` archives. Projects contain only safe values such as provider ID, base URL, and model.

## Canonical chat history and native sessions

Each segment stores provider-neutral history:

```text
segments/SEG-0001/conversation/
├── conversation.json
├── messages.jsonl
├── provider.json
└── conversation.md
```

Every message records role, content, timestamp, provider, optional model, and optional provider message ID. `provider.json` may keep a native Codex or Claude session ID as secondary metadata. When resumable, the adapter resumes it; otherwise it creates a new native session from claimspan's saved context/history. A project never depends on `~/.codex`, Claude state, or any provider database remaining available.

Older `codex.json`, `codex-conversation.jsonl`, and `codex-log.jsonl` data is migrated non-destructively on open. The original files remain, native thread IDs are retained, and new provider-neutral files become authoritative.

## Working project format

An active project remains a readable directory, not a monolithic archive:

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

Research-state writes use collision-free temporary files, fsync, and atomic rename. Source media may be referenced or copied. `source.json` stores media type, container, stream metadata, duration, size, playback state, and a sampled SHA-256 fingerprint (first/last MiB plus file size), avoiding a full multi-gigabyte hash on every open. Locate Source Media compares identity and warns before accepting a clear mismatch.

The original source is immutable and authoritative for timestamps, transcription, segments, and clip export. Playback mode defaults to **Auto**: claimspan plays the original when it is suitable and may build a profile-v2 MP4 proxy using H.264 video capped at 854×480 without upscaling and AAC stereo audio at 96 kb/s. Audio-only inputs use AAC in MP4. **Original** and **Proxy** can be selected explicitly. Legacy profile-v1 WebM proxies are detected and safely regenerated. A failed rebuild retains an already valid proxy and always retains the original. Proxies, waveforms, thumbnails, media indexes, and temporary files are rebuildable cache; clearing them never removes the original media or research data. Fingerprint changes invalidate these derivatives rather than silently reusing stale files.

Waveforms are generated as streaming overview/medium/detail levels instead of decoding the entire source into RAM; the timeline draws only the visible viewport at the resolution appropriate to its zoom. Video thumbnails are requested lazily for the visible range and reused from cache. Audio-only projects use the audio player and waveform directly; claimspan does not generate a fake video stream.

## `.claimspan` transfer archives

A `.claimspan` file is a ZIP-compatible transfer package, never the live project. It contains versioned `manifest.json` (`format: claimspan`, `formatVersion: 1`) and a `project/` tree with machine-specific paths rewritten.

**Research Project** is the small default: metadata, timeline/UI state, taxonomy, transcript/word timestamps, segments, notes, retained voice recordings, links, safe provider metadata, complete Research Chat history, and selected attached sources/clips. It excludes the original source media; after import the project opens normally and offers **Locate source file**.

**Portable Project** includes all research data plus the original source media, making the import self-contained. It can be many gigabytes, so the dialog estimates its size first.

Both modes exclude credentials, authentication state, logs, runtime environments, Whisper models, node modules, proxies, thumbnails, waveforms, temporary files, and other rebuildable caches. Export writes `<name>.claimspan.partial`, streams progress, supports cancellation, validates the finished archive, and only then atomically renames it.

### `.claimspan-matrix` bundles

A workspace Matrix exports as a versioned `.claimspan-matrix` ZIP bundle containing `manifest.json`, scrubbed `matrix.json`, managed attachments, and validated nested `.claimspan` dependencies. Research-only mode includes managed Matrix files and project research data while declaring external file references and unavailable dependencies. Portable mode includes every referenced project's original media and clips; external Matrix files are copied only after explicit size-aware confirmation. Portable export is blocked while any required project or attachment is unavailable. Estimates and missing-dependency warnings appear before export.

Import verifies entry allowlists, sizes, attachments, nested archives, and SHA-256 checksums before writing workspace data. Matching stable project IDs can reconnect to existing projects, or every project can be imported as an independent copy; in copy mode all Matrix references are remapped to the new IDs. Bundled attachments are restored as managed copies; intentionally omitted external references remain explicit missing dependencies. Exported Matrix metadata omits workspace paths, secret-like fields, and absolute local source paths. Exporting an individual `.claimspan` project warns when it participates in workspace Matrices, because only `.claimspan-matrix` preserves that dependency graph.

Import validates the manifest and paths, shows a preview, extracts into the current workspace as a normal project directory, and never works directly inside the archive. Matching stable project IDs offer **Open existing** or **Import as copy**; a copy gets a new UUID. A newer unsupported `formatVersion` is rejected with an update message rather than guessed or destructively migrated.

## Local transcription

Use **Setup / update local transcription** in Settings to create an isolated faster-whisper runtime under `<workspace>/.claimspan/runtime/transcription/`. Ubuntu uses the system `python3-venv` package. Windows installs a managed Python runtime through the included bootstrap tool. CUDA 12 cuBLAS/cuDNN libraries are installed inside that environment when requested; Auto falls back to CPU/int8. Models download on first use. Timeline transcription works for video and audio. SRT/VTT and embedded-subtitle import live under **Advanced** and work without Python.

The microphone beside existing segment Notes records a local voice note. Stop sends it to the shared faster-whisper runtime using a low-latency dictation profile and inserts the transcript at the current caret or selection. Cancel discards it. Settings controls recording retention: **Never**, **Ask**, or **Always**. Retained recordings are stored under `segments/<id>/notes/audio/` and are included in `.claimspan` transfers; transient recordings remain in cache and are removed after transcription or cancellation.

## Diagnostics and common issues

Settings reports bundled FFmpeg/ffprobe, Python/runtime, CUDA, workspace, Codex CLI, Claude Code CLI, and safe provider configuration. Connection/model checks never display keys.

- CLI missing: set its executable path; all non-AI research remains available.
- Key cannot be saved: unlock/configure the Linux keyring; claimspan refuses plaintext fallback.
- Local OpenAI-compatible server unavailable: start it, verify the base URL, and use **Test connection**.
- Referenced source media moved: use **Locate source file**; timestamps and research remain intact.
- Playback struggles but analysis is correct: choose **Auto** or **Proxy**, then rebuild the proxy. Export still reads the original.
- Cache uses too much space: use Settings → Source Media to inspect, clear, rebuild, or open the cache directory. Clearing cache is non-destructive.
- CUDA unavailable: choose Auto/CPU; CPU transcription is slower but supported.
- Package launch issue: prefer the `.deb`; the `.tar.gz` is the FUSE-free portable fallback.

## Current limitations

- Cloud adapters currently return a completed response rather than token-by-token streaming. Codex CLI emits progress messages; all providers support a normalized running/cancel UI through `AbortController`/process termination.
- Native session resume depends on the installed CLI version and local provider state. Canonical claimspan history remains usable when resume fails.
- Archive format version 1 has validation and path-safety checks but no per-file checksum index yet.

## Build from source (developers)

These commands are for development and release engineering, not for installing
the downloaded application. Run them from the root of a cloned claimspan
repository. Requirements: Node.js 22.12 or newer, npm, and the native build tools
needed by the controlled FFmpeg recipe.

```bash
npm ci
npm run build:third-party
npm run dev
```

Verification and Linux production packages:

```bash
npm run typecheck
npm run build
npm run dist
```

`npm run dist` creates Debian and FUSE-free `.tar.gz` Linux x64 artifacts under
`release/`. AppImage output is disabled until its provenance and notice workflow
is independently verified.

## Development layout

- `electron/ai.ts` — provider interface/adapters, context reconstruction, concurrency, cancellation.
- `electron/conversation.ts` — canonical chat storage and legacy Codex migration.
- `electron/credentials.ts` — OS-keyring-backed secret persistence.
- `electron/projectArchive.ts` — `.claimspan` plan, export, validation, preview, and import.
- `electron/matrixArchive.ts` — dependency-aware `.claimspan-matrix` estimation, export, validation, and import.
- `electron/storage.ts` — working project model and atomic writes.
- `electron/media.ts` / `transcription.ts` — stream inspection, original/proxy playback, cache, waveform, clips, subtitles, faster-whisper, and voice dictation.
- `electron/main.ts` / `preload.ts` — secure Electron boundary and typed IPC.
- `src/components/` — timeline, Inspector, provider-neutral Research Chat, workspace Evidence Matrix, settings, and import/export UI.

See [ARCHITECTURE.md](../ARCHITECTURE.md) for the application boundaries, persistence model, media pipeline, and archive format.

## Controlled media toolchain and notices

`third_party/ffmpeg/build-linux-x64.sh` and `build-windows-x64.sh` use
checksum-pinned official sources for FFmpeg 9.0.2, x264, libvpx 1.17.0, libopus
1.6.1, zlib 1.3.2, and the build-only NASM 3.02 assembler. They build native
Linux or Windows x64 `ffmpeg`/`ffprobe` with GPL enabled solely for the x264
H.264 encoder; nonfree, version-3-only, x265, and libfdk-aac options remain
forbidden. Every application package contains only the tools for its own
platform and the applicable GPL notices. Release source archives preserve the
corresponding controlled build inputs, recipes, and checksums. H.264 may also
be subject to patent rules in some jurisdictions; GPL source compliance is not
patent clearance. The controlled release builds currently use the predictable
software `libx264` path and require no GPU; NVENC, Quick Sync, and VAAPI are not
enabled until each path can pass native Linux and Windows timestamp, fallback,
and licensing checks. The Linux source bundle also keeps this build separate
from Electron's Chromium `libffmpeg.so` and contains the exact Chromium FFmpeg
fork, configuration, and Electron build inputs for that library.

claimspan creates the Python transcription environment in the selected workspace
when you request setup. It is pinned to faster-whisper 1.2.1 and is not part of
the desktop package. Models, CUDA wheels, provider CLIs, credentials, caches,
projects, and user media are likewise not bundled.

## Source verification

`npm run typecheck` checks both renderer and Electron processes. `npm run build` creates the production renderer and Electron bundles; platform installers use the corresponding `dist` script from `package.json`.
