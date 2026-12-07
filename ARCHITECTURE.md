# claimspan architecture

## Security and process boundary

The React renderer has no Node integration. A sandboxed, context-isolated preload exposes a narrow typed API. Electron main owns dialogs, filesystem access, OS keyring encryption, media/Python/CLI subprocesses, network provider adapters, and archive operations. Long work reports typed job events; known jobs can be cancelled.

## Core versus optional AI

The core model is project → time-anchored segments → transcript, notes, sources, links, clips. It has no dependency on an AI provider. `project.ai.provider` and `segment.aiProvider` are optional safe preferences; `none` is valid and is the new-project default.

Research Chat has three layers:

1. `conversation.ts` owns portable canonical messages and native-session metadata.
2. `AIService` builds structured context, enforces one request per segment, persists the user's message before calling a provider, preserves data on failure, and dispatches through `AIProvider`.
3. Adapters translate the neutral request to Codex CLI, Claude Code CLI, OpenAI, Anthropic, Gemini, or OpenAI-compatible protocols.

The rest of the application sees provider IDs and neutral result types, never provider SDK objects. Adding a provider means implementing `AIProvider` and registering it; project/chat schemas do not change.

## Conversation ownership and recovery

`conversation/messages.jsonl` is authoritative. `conversation.json` records active provider/model and timestamps. `provider.json` contains safe secondary metadata, including native session IDs. `conversation.md` is a readable projection.

On provider switch or unavailable native session, claimspan reconstructs a prompt from project instructions, segment identity/time/transcript/status, current notes, sources, connected segments, and chronological neutral chat history. Old provider messages retain their original provider/model attribution. Provider failure cannot delete or roll back research; the already-persisted user question remains visible.

Legacy Codex files are read once when no neutral conversation exists. Messages are de-duplicated across the structured/audit logs, the thread ID becomes a `codex-cli` native session, and originals remain untouched.

## Credentials

`CredentialStore` lives under Electron user data, outside every workspace. Values are encrypted/decrypted with `safeStorage`. Saving is refused when encryption is unavailable or Linux reports `basic_text`. Renderer APIs expose only configured/not-configured state. Keys are supplied in memory to an adapter and are never included in a project, log, summary, or export plan.

## Working persistence

Projects remain normal directories. Project/lane/UI state lives in `project.json`; segment folders own metadata, notes, transcript excerpt, sources, clips, relationship snapshot, and conversation. Top-level `links.json` is authoritative. `atomicWrite` uses a same-directory UUID temp file, fsync, and rename.

Media positions are floating-point seconds. Pixel coordinates are derived from time and zoom; scroll never changes source time. Source identity is a cheap sampled SHA-256 over size + first/last MiB. Large media is not re-hashed on project open.

## Search, layout, and display scaling

Transcript find uses a normalized immutable-word index cached by word-array identity. Unicode normalization, case folding, and whitespace normalization happen once per transcript revision; each match retains canonical word indices and start/end timestamps. The virtualized Transcript renders only visible blocks, while a canvas marker track represents every match without adding one DOM element per result. Marker geometry is recalculated for panel size and device pixel ratio, and navigation never changes transcript text or segment boundaries.

Project Browser find is built from registered search providers. Providers return neutral entries with a section, searchable text, and a typed navigation destination, so collapsed and non-rendered objects remain discoverable and future sections can join without changing the search component. Project-window shortcut routing sends one custom find event to the focused or hovered search scope and leaves ordinary input editing shortcuts untouched.

Panel constraints are normalized in CSS pixels. At reduced widths Project Browser uses a docked overlay; standard and ultrawide layouts retain independent Timeline, Browser, Inspector, and Research Chat bounds. Long-form transcript and event copy has a readable maximum line width without centering the entire workspace. Typography uses shared relative tokens and Chromium's operating-system scaling. Device pixel ratio is used only for sharp canvas drawing; the application does not apply a global transform or a second Electron zoom factor.

Light and dark theme surfaces consume the centralized semantic token system. Detached panels clone the trusted local style sheets and follow theme attribute changes from their owning project or Matrix window without loading remote content.

## Dockable multi-window workspace

`DockableWorkspace` owns a validated version-1 layout tree made from nested splits, tab groups, floating bounds, detached bounds, and minimized panel identities. Project layouts are stored separately by stable project ID; Evidence Matrix layouts are stored by Matrix ID; reusable presets are scoped by workspace kind. Invalid versions, duplicates, unknown panel IDs, bad split ratios, and missing panels normalize against a known-safe default without touching canonical project or Matrix documents.

Panel dragging uses a pointer-driven live-reflow session instead of native HTML drag targets. The committed layout remains immutable during movement; at most once per animation frame, the pointer is resolved against a workspace leaf, edge hysteresis stabilizes boundary changes, and a transient layout tree is derived from the original committed tree. Split ratios follow the pointer while clamping against the dragged panel and target subtree minimum sizes. The rendered placeholder is the proposed layout itself, so neighboring panels surrender only local space before release; the application toolbar and all chrome outside the workspace surface are never candidates. Releasing commits and persists the already-visible tree, while Escape or an invalid drop discards it without a storage write. Central leaf and tab-strip positions create or reorder tab groups without a full-panel target overlay.

Each panel definition references the existing functional React component. Timeline, Media Player, and Transcript are separate visual panels but retain the project window's canonical playback time, selection, media element, transcript, jobs, and research bundle. Moving a panel changes only its layout placement. Inactive tab contents remain mounted, and Research, Event Timeline, and Research Chat navigation activates the existing panel instead of opening a parallel research tree.

Every functional panel is rendered once into a stable portal host. During live reflow, the host is parked off-screen without being unmounted while a lightweight placeholder occupies the transient tree; after commit or cancellation the same DOM and React instance is reattached. This keeps media playback, scroll positions, editor drafts, Canvas state, chat requests, and component-local state independent from layout previews.

Internal floating panels use the same component instance and support constrained movement, resizing, maximize, minimize, and redocking. Native detachment creates a narrowly authorized same-origin `about:blank` Electron `BrowserWindow`; React portals the existing panel surface into that document while the owning workspace remains the authoritative state owner. Closing the native window redocks the panel, native minimization maps to the in-app minimized bar, and closing the owner releases its child windows. Non-editing keyboard events are forwarded to the owner so established project shortcuts keep their canonical routing, while inputs, text areas, selects, and contenteditable surfaces retain local editing behavior.

Electron validates requested detached-window bounds in display-independent pixels against `screen.getAllDisplays()`. Negative coordinates and mixed display orientations are accepted when they intersect a current work area; disconnected or irrecoverably off-screen displays fall back to the primary work area with a visible minimum size. Child windows keep context isolation, sandboxing, navigation denial, webview denial, and the existing restricted preload boundary.

## Source Media and derived cache

`media/source.json` describes the immutable original and selected primary streams. FFprobe inspects content rather than trusting the extension and records media type, container, duration, start time, bitrate, stream codecs, dimensions, frame rates, channels, sample rates, language, rotation, and the source fingerprint. Existing video projects are normalized into this schema on load.

The original path is authoritative for transcription, source time, segment boundaries, and clip export. Playback is a separate concern: Auto chooses the original for straightforward media and may create a rebuildable profile-v2 MP4 proxy with H.264 video capped at 480p and AAC audio. Explicit Original and Proxy modes are available. Failed, missing, or stale proxies fall back to the original for playback; clip export never silently uses a proxy.

Derived state lives under `cache/{proxy,waveform,thumbnails,transcription,media-index,temp}`. Playback cache profile v2 is an H.264/AAC MP4 capped at 480p; it is never used as the timestamp, transcription, or export master. Profile and source-fingerprint mismatches invalidate older proxies and trigger a safe rebuild. FFmpeg jobs write unique `.partial` outputs and publish a new cache object only on success; a valid previous proxy remains usable until replacement is committed. Waveform construction streams decoded samples into multiple resolution buckets instead of holding a full source in RAM. A source fingerprint change invalidates derivatives. Cache clearing cannot reach the original, transcripts, segments, notes, links, structured research, chat history, retained voice notes, or exported clips.

## Structured research workspace

`research.json` is a separately validated, atomically written project document. It owns Research Cases, evidence artifacts and typed relationships, editable Evidence Reports, and project calendar events. Segment Context Lens settings remain with the segment because their lifecycle and transcript anchors belong to that segment. Missing `research.json` in an older project normalizes to an empty version-1 workspace without rewriting unrelated files.

Research Cases reference stable segment and artifact IDs; they never duplicate or own the referenced objects. Case chat histories are provider-neutral and remain separate from segment conversations. Context assembly includes original segment ranges, clearly labelled extended Context Lens ranges, notes, tags, sources, and selected evidence relationships. Oversized context is processed in complete bounded batches, and intermediate AI ledgers are explicitly labelled non-evidence.

Evidence Report blocks store editable structure rather than an exported document. A sandboxed hidden Electron renderer resolves stable references against canonical project data and prints A4 PDF locally. The export is written to a unique partial file and renamed only after a valid PDF buffer is produced. No HTML, Markdown, or word-processing export is exposed.

Audio-only sources use the same source-time model and media element API as video, but render a native audio player and waveform instead of fabricating video. The transcription runtime is shared by timeline transcription and segment-note dictation. Dictation records to cache first, inserts local faster-whisper output at the saved Notes selection, and optionally retains audio under the owning segment according to the Never/Ask/Always preference.

## Workspace Evidence Matrices

Evidence Matrices are independent workspace documents stored under `<workspace>/.claimspan/matrices/<matrix-id>.json`. They are not nested inside a project. Each Matrix contains stable project references, independent attachment records, snapshot-backed Canvas nodes, typed edges, visual regions, multiple historical timelines, and persistent Canvas/timeline viewport state. Deleting or editing a project-derived Matrix object never mutates its source project.

`StorageService.loadEvidenceMatrix` resolves project IDs against the current workspace and builds lightweight snapshots of project metadata, segments, notes, structured research, transcripts, and saved chat messages. It never initializes source media, proxy generation, transcription, provider clients, or AI sessions. Missing projects remain explicit unavailable dependencies; saved node content keeps the Matrix usable.

Renderer features use a narrow Matrix IPC surface for list/create/load/save/delete, attachment selection/import/preview/relocation, export estimates, export, and import. Matrix JSON is strictly validated before atomic persistence. Renderer saves cannot create or replace trusted attachment paths; only main-process native-picker or approved drop capabilities may do that. Before attachment add, relocation, or removal invokes a storage operation that reloads authoritative Matrix state, the renderer persists the current Canvas draft; this prevents file operations from discarding unsaved nodes, edges, regions, or timelines. Direct navigation sends a segment ID through the existing multi-window boundary: an already-open project window receives a navigation event, while a new window receives the same target in its bootstrap data.

Independent attachments support text, raster images, PDF, video, and audio. External references retain canonical local paths without copying; managed copies live under `<workspace>/.claimspan/matrix-attachments/<matrix-id>/<attachment-id>/`, separate from disposable caches. Managed imports use unique partial files and atomic rename, and a failed multi-file import removes only folders created by that operation. File identity records size plus the sampled SHA-256 strategy already used for large media. Loading refreshes missing state without modifying the original. Preview resolves paths from trusted stored metadata, reads text through a 4 MiB cap, and otherwise returns a local URL so Chromium decodes media lazily. HTML and SVG inputs are treated as plain text, not active documents; files are never executed, automatically transcribed, or routed into a project media pipeline.

Selected transcript quotations retain verbatim text. Word IDs and exact time bounds are attached only when the selected text can be matched against canonical transcript words. Chat-derived nodes carry visible `AI-generated` and `unverified` provenance instead of being treated as evidence automatically.

## Provider adapters

- Codex CLI: `codex --version`, `codex exec --json`, native `thread_id`, resume with fallback reconstruction.
- Claude Code CLI: `claude --version`, JSON print mode, optional native session resume with fallback reconstruction.
- OpenAI API / generic compatible: `/models` and `/chat/completions`.
- Anthropic API: `/models` and `/messages` with required headers.
- Gemini API: model listing and `generateContent`.

Requests use `AbortSignal`; CLI cancellation terminates the child process. The service disables accidental concurrent sends for one project/segment pair. API keys are not logged.

## `.claimspan` archives

The archive writer constructs an explicit allowlist plan instead of recursively copying a project. This excludes unknown credentials, runtimes, caches, logs, and temporary files by construction. Safe JSON is additionally scrubbed for secret-like keys.

```text
manifest.json
project/
  project.json
  RESEARCH_CONTEXT.md
  media/source.json
  transcript/...
  links.json
  research.json
  segments/SEG-.../...
  clips/...                 # optional
  media/<source media>      # Portable only
```

Export streams files directly into `<target>.partial`, reports bytes/entries, supports abort, validates the ZIP/manifest, then renames. Import validates format/version and every ZIP path before extraction, extracts into an OS temp directory, copies to a fresh workspace destination, rewrites relative paths, and removes partial destinations on error. Stable UUIDs detect duplicates; copy import regenerates only the project UUID.

Research mode stores source identity/hints but not the original media. Portable mode stores original source media relative to the project. Both modes include retained segment voice-note assets and exclude all rebuildable cache. Imported Research projects remain inspectable with missing-media state and can reconnect by fingerprint.

## `.claimspan-matrix` bundles

The Matrix bundle is a separate versioned ZIP format with an allowlisted `manifest.json`, scrubbed `matrix.json`, checksum-addressed independent attachments, and checksum-addressed nested `.claimspan` project archives. Research-only mode includes managed attachments and can preserve unavailable or intentionally external dependency declarations. Portable mode requires every referenced project and attachment, includes each project's original media and clips, and requires explicit confirmation before copying external attachment files. A preflight estimate reports dependency counts, attachment bytes, external bytes, and missing project/file IDs.

Validation limits metadata, individual files/nested archives, and total uncompressed size; rejects duplicate, absolute, traversal, and unexpected paths; verifies Matrix, attachment, and nested-project SHA-256 values; and reuses the `.claimspan` validator for every project dependency. Export clears workspace and attachment paths, strips secret-like fields, and reduces absolute local source links to basenames. Import can reuse stable project IDs or create independent project copies; copy import remaps every project reference before atomically saving a new Matrix identity. Included files always restore into managed Matrix storage, while omitted external references remain explicit missing dependencies.

## Format migration

Working projects migrate on load to project version 3, the universal Source Media schema, and neutral conversation files without deleting legacy content. Transfer archives use their own independent `manifest.formatVersion = 1` with backward-compatible legacy video fields. Import rejects unknown newer versions; future migrations should be added between validation and destination copy rather than tied to application version.
