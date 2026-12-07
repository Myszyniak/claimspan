export type SegmentStatus = string;
export type RelationType = string;
export type CodexStatus = 'disabled' | 'creating' | 'ready' | 'failed';
export type AIProviderId = 'none' | 'local-ai' | 'codex-cli' | 'claude-code-cli' | 'openai-api' | 'anthropic-api' | 'gemini-api' | 'openai-compatible';
export type ConfigurableAIProviderId = Exclude<AIProviderId, 'none'>;
export type ResearchChatStatus = 'idle' | 'creating' | 'ready' | 'running' | 'failed';

export interface ProviderSafeConfig { model?: string; baseUrl?: string; executable?: string; preset?: 'ollama' | 'lm-studio' | 'custom' }
export type AIProviderPreferences = Partial<Record<ConfigurableAIProviderId, ProviderSafeConfig>>;
export interface ProjectAISettings { provider: AIProviderId; model?: string; baseUrl?: string }
export interface NativeProviderSession { provider: AIProviderId; nativeSessionId: string; createdAt: string; lastUsedAt: string; model?: string }
export interface ResearchConversation {
  version: 1;
  segmentId: string;
  provider: AIProviderId;
  model?: string;
  createdAt: string;
  updatedAt: string;
  nativeSessions: Partial<Record<AIProviderId, NativeProviderSession>>;
}
export interface ResearchChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  provider: AIProviderId;
  model?: string;
  providerMessageId?: string;
  status?: 'complete' | 'cancelled' | 'failed';
}
export interface ResearchChatBundle { conversation: ResearchConversation; messages: ResearchChatMessage[] }
export interface ProviderDetectionResult { id: AIProviderId; displayName: string; available: boolean; configured: boolean; version?: string; detail?: string }
export interface ConnectionResult { ok: boolean; message: string; models?: ModelInfo[] }
export interface ModelInfo { id: string; displayName?: string; description?: string; isDefault?: boolean }
export type LocalAIModelCompatibility = 'recommended' | 'supported' | 'limited' | 'insufficient-disk';
export interface LocalAIGpuInfo { vendor: 'nvidia' | 'amd' | 'intel' | 'other'; name: string; vramBytes?: number; driver?: string }
export interface LocalAIHardware {
  platform: 'linux' | 'win32'; arch: string; cpu: string; logicalCpuCount: number;
  totalMemoryBytes: number; freeMemoryBytes: number; freeDiskBytes?: number; gpus: LocalAIGpuInfo[]; gpu?: LocalAIGpuInfo; notices: string[];
}
export interface LocalAIModelInfo extends ModelInfo {
  estimatedDownloadBytes: number; minMemoryBytes: number; recommendedMemoryBytes: number; minVramBytes?: number;
  parameterSize?: string; quantization?: string; installed: boolean; installedSizeBytes?: number;
  compatibility: LocalAIModelCompatibility; compatibilityReason: string; sourceUrl: string; licenseLabel: string;
}
export interface LocalAIStatus {
  runtime: 'ollama'; endpoint: string; runtimeInstalled: boolean; runtimeRunning: boolean; runtimeVersion?: string;
  hardware: LocalAIHardware; models: LocalAIModelInfo[];
}

export interface StatusDefinition { id: string; label: string; emoji: string; color: string }
export interface RelationDefinition { id: string; label: string; color: string }
export interface ProjectTaxonomy {
  statuses: StatusDefinition[];
  relations: RelationDefinition[];
  /** Removed definitions retained only so existing research stays readable. */
  retiredStatuses?: StatusDefinition[];
  retiredRelations?: RelationDefinition[];
}

export interface TranscriptWord { id: string; text: string; start: number; end: number; confidence?: number; correctedText?: string }
export interface TranscriptChunk { id: string; text: string; start: number; end: number; wordIds: string[] }
export interface Transcript { version: 1; language: string; source: 'whisper' | 'srt' | 'vtt' | 'embedded'; complete: boolean; words: TranscriptWord[]; chunks: TranscriptChunk[] }
export interface Lane { id: string; name: string; order: number; collapsed: boolean; emoji?: string; color?: string }
export interface ClipRecord { id: string; path: string; filename: string; createdAt: string; start: number; end: number }
export type MediaType = 'video' | 'audio';
export type PlaybackMode = 'auto' | 'original' | 'proxy';
export type ActivePlaybackSource = 'original' | 'proxy';
export interface MediaVideoStream { index: number; codec: string; width: number; height: number; frameRate: number; bitRate?: number; duration?: number; timeBase?: string; rotation?: number; language?: string; title?: string; isDefault: boolean }
export interface MediaAudioStream { index: number; codec: string; channels: number; sampleRate: number; bitRate?: number; duration?: number; language?: string; title?: string; isDefault: boolean }
export interface MediaProxyRecord { path: string; url: string; status: 'missing' | 'building' | 'ready' | 'failed' | 'stale'; createdAt?: string; sourceFingerprint?: string; sizeBytes?: number; error?: string; profileVersion?: number; videoCodec?: 'h264'; audioCodec?: 'aac'; maxHeight?: number }
export interface ThumbnailFrame { time: number; url: string }
export interface SourceRecord {
  kind: 'reference' | 'copy'; originalPath: string; originalFilename?: string;
  /** Immutable master used for timestamps, transcription and export. */
  path: string; url: string; exists: boolean; duration: number; sizeBytes?: number;
  mediaType?: MediaType; container?: string; startTime?: number; timeBase?: string; bitRate?: number;
  width: number; height: number; frameRate: number; videoCodec: string; audioCodec: string; format: string;
  videoStreams?: MediaVideoStream[]; audioStreams?: MediaAudioStream[]; primaryVideoStreamIndex?: number; primaryAudioStreamIndex?: number;
  fingerprint?: string; fingerprintStrategy?: 'sampled-sha256-v1'; waveformReady: boolean; thumbnails: string[]; thumbnailFrames?: ThumbnailFrame[];
  subtitleStreams: Array<{ index: number; language?: string; title?: string; codec: string }>;
  playbackMode?: PlaybackMode; playbackActive?: ActivePlaybackSource; playbackUrl?: string; proxy?: MediaProxyRecord; language?: string;
}
export interface WaveformLevels { overview: number[]; medium: number[]; detail: number[] }
export interface CacheReport { totalBytes: number; proxyBytes: number; waveformBytes: number; thumbnailBytes: number; transcriptionBytes: number; mediaIndexBytes: number; tempBytes: number; proxyStatus: MediaProxyRecord['status']; cachePath: string }
export type VoiceRecordingRetention = 'never' | 'ask' | 'always';
export interface VoiceDictationResult { text: string; language: string; retainedPath?: string }
export interface CodexRecord { threadId?: string; createdAt?: string; cwd: string; status: CodexStatus; error?: string }
export interface CodexChatMessage { role: 'user' | 'assistant'; text: string; at: string }
export interface ContextLens { enabled: boolean; beforeSeconds: number; afterSeconds: number; includeLinkedSegments: boolean; includeSources: boolean }
export interface Segment { id: string; label?: string; title: string; start: number; end: number; transcriptSnapshot: string; laneId: string; createdAt: string; updatedAt: string; status: SegmentStatus; color?: string; tags: string[]; sources: Array<{ id: string; label: string; kind: 'url' | 'file'; value: string; linked?: boolean }>; clips: ClipRecord[]; contextLens?: ContextLens; aiProvider?: AIProviderId; codex: CodexRecord }
export interface SegmentLink { id: string; from: string; to: string; type: RelationType; color?: string; customColor?: boolean; createdAt: string }
export type ResearchEntityKind = 'segment' | 'case' | 'source' | 'document' | 'event';
export interface ResearchEntityRef { kind: ResearchEntityKind; id: string }
export interface EvidenceArtifact { id: string; kind: 'source' | 'document'; label: string; value: string; description: string; createdAt: string; updatedAt: string }
export interface EvidenceRelationDefinition { id: string; label: string; color: string; lineStyle: 'solid' | 'dashed' | 'dotted'; directed: boolean; description: string }
export interface EvidenceRelationship { id: string; from: ResearchEntityRef; to: ResearchEntityRef; type: string; notes: string; createdAt: string; updatedAt: string }
export interface ResearchCase {
  id: string; title: string; description: string; notes: string; color: string; status: string; tags: string[]; segmentIds: string[]; evidenceIds: string[]; relationshipIds: string[];
  provider: AIProviderId; model?: string; messages: ResearchChatMessage[]; createdAt: string; updatedAt: string;
}
export type ReportBlockType = 'heading' | 'paragraph' | 'list' | 'quotation' | 'link' | 'evidence' | 'table';
export interface ReportBlock { id: string; type: ReportBlockType; text: string; level?: 1 | 2 | 3; evidenceRef?: ResearchEntityRef; rows?: string[][]; url?: string }
export interface EvidenceReport { id: string; title: string; subtitle: string; caseId?: string; blocks: ReportBlock[]; createdAt: string; updatedAt: string }
export type EventDatePrecision = 'year' | 'month' | 'day' | 'time' | 'approximate' | 'uncertain';
export interface EventTimelineEntry {
  id: string; title: string; description: string; notes?: string; date: string; endDate?: string; precision: EventDatePrecision; category: string;
  confidence: 'low' | 'medium' | 'high'; sourceRefs: ResearchEntityRef[]; segmentIds: string[]; caseIds: string[];
  suggestion?: { provider: AIProviderId; rationale: string; confirmed: boolean }; createdAt: string; updatedAt: string;
}
export interface ResearchWorkspace {
  version: 1; cases: ResearchCase[]; artifacts: EvidenceArtifact[]; relationships: EvidenceRelationship[];
  relationDefinitions: EvidenceRelationDefinition[]; reports: EvidenceReport[]; events: EventTimelineEntry[];
  /** Server-derived tombstones; historical refs remain intact and resolve again after Undo. */
  missingSegmentIds?: string[];
}
export type MatrixNodeKind = 'segment' | 'quotation' | 'source' | 'case' | 'note' | 'chat-excerpt' | 'event' | 'attachment' | 'junction';
export type MatrixPortSide = 'top' | 'right' | 'bottom' | 'left';
export type MatrixAttachmentKind = 'text' | 'image' | 'pdf' | 'video' | 'audio' | 'spreadsheet' | 'binary';
export type MatrixAttachmentStorage = 'external' | 'managed';
export interface MatrixAttachment {
  id: string; kind: MatrixAttachmentKind; storage: MatrixAttachmentStorage; originalName: string; mimeType: string;
  sizeBytes: number; modifiedAt: string; fingerprint: string; externalPath?: string; managedPath?: string; missing: boolean;
  createdAt: string; updatedAt: string;
}
export interface MatrixAttachmentPreview {
  attachment: MatrixAttachment; url?: string; text?: string; truncated?: boolean; pdfPageCount?: number; error?: string;
  table?: string[][]; sheetName?: string; warning?: string; hexPreview?: string;
}
export interface MatrixAttachmentImportEntry { path: string; x: number; y: number }
export interface MatrixProjectReference {
  projectId: string; projectPath: string; name: string; addedAt: string; snapshotUpdatedAt?: string;
}
export type EvidenceMatrixScope =
  | { kind: 'project'; projectId: string }
  | { kind: 'workspace'; projectIds: string[]; includeFutureProjects: boolean };
export interface MatrixSourceReference {
  projectId: string; kind: ResearchEntityKind | 'quotation' | 'note' | 'chat-message' | 'attachment'; entityId?: string; segmentId?: string;
  attachmentId?: string; start?: number; end?: number; wordIds?: string[]; sourceLabel?: string; aiGenerated?: boolean;
  pageNumber?: number; textStart?: number; textEnd?: number;
}
export interface MatrixNode {
  id: string; kind: MatrixNodeKind; title: string; text: string; x: number; y: number; width: number; height: number;
  color: string; collapsed: boolean; source?: MatrixSourceReference; attachmentId?: string; status?: string; tags: string[]; sourceLinks: string[];
  contextLens?: ContextLens;
  createdAt: string; updatedAt: string;
}
export interface MatrixEdge {
  id: string; fromNodeId: string; toNodeId: string; type: string; color?: string; lineStyle?: 'solid' | 'dashed' | 'dotted';
  fromSide?: MatrixPortSide; toSide?: MatrixPortSide; viaNodeIds?: string[];
  notes: string; canonicalRelationship?: { projectId: string; relationshipId: string }; createdAt: string; updatedAt: string;
}
export interface MatrixRegion {
  id: string; title: string; x: number; y: number; width: number; height: number; color: string; opacity: number; createdAt: string; updatedAt: string;
}
export interface MatrixTimelineEvent {
  id: string; title: string; description: string; date: string; endDate?: string; precision: EventDatePrecision;
  nodeIds: string[]; source?: MatrixSourceReference; createdAt: string; updatedAt: string;
}
export interface MatrixTimeline {
  id: string; title: string; description: string; startYear: number; endYear: number; events: MatrixTimelineEvent[];
  zoom: number; scrollLeft: number; createdAt: string; updatedAt: string;
}
export interface MatrixBrowserFolder {
  id: string; name: string; color: string; parentId?: string; createdAt: string; updatedAt: string;
}
export interface MatrixBrowserPlacement { itemKey: string; folderId: string }
export interface EvidenceMatrix {
  /** Optimistic storage revision; absent only in legacy documents (revision zero). */
  revision?: number;
  version: 1; id: string; name: string; description: string; scope: EvidenceMatrixScope; projects: MatrixProjectReference[]; attachments: MatrixAttachment[]; nodes: MatrixNode[]; edges: MatrixEdge[];
  regions: MatrixRegion[]; timelines: MatrixTimeline[]; activeTimelineId?: string; timelineVisible: boolean;
  viewport: { x: number; y: number; zoom: number }; relationDefinitions: EvidenceRelationDefinition[];
  browserFolders: MatrixBrowserFolder[]; browserPlacements: MatrixBrowserPlacement[]; createdAt: string; updatedAt: string;
}
export interface EvidenceMatrixSummary { id: string; name: string; description: string; scope: EvidenceMatrixScope; projectCount: number; attachmentCount: number; nodeCount: number; updatedAt: string }
export interface MatrixProjectSnapshot {
  project: Pick<ProjectRecord, 'id' | 'name' | 'description' | 'updatedAt' | 'path'>; available: boolean; missingReason?: string;
  segments: Segment[]; notes: Record<string, string>; chatMessages: Array<{ segmentId: string; message: ResearchChatMessage }>; transcript: Transcript | null; cases: ResearchCase[]; artifacts: EvidenceArtifact[]; events: EventTimelineEntry[];
}
export interface EvidenceMatrixBundle { matrix: EvidenceMatrix; projects: MatrixProjectSnapshot[] }
export type MatrixExportMode = 'research' | 'portable';
export interface MatrixExportOptions { mode: MatrixExportMode; includeExternalAttachments: boolean }
export interface MatrixExportPreview {
  matrixName: string; projectCount: number; nodeCount: number; attachmentCount: number; mode: MatrixExportMode; estimatedBytes: number;
  attachmentBytes: number; externalAttachmentCount: number; externalAttachmentBytes: number; missingProjectIds: string[]; missingAttachmentIds: string[];
}
export interface MatrixImportResult { matrixId: string; importedProjectIds: string[]; missingProjectIds: string[]; missingAttachmentIds: string[] }
export interface ProjectPanelSizes { playerHeight: number; laneLabelsWidth: number; inspectorWidth: number; codexWidth: number; transcriptHeight: number; projectBrowserWidth: number }
export interface ProjectUiState { zoom: number; scrollLeft: number; playhead: number; selectedSegmentId?: string; expandedTranscript: boolean; researchChatOpen?: boolean; panelSizes?: Partial<ProjectPanelSizes> }
export interface ProjectRecord { version: 1 | 2 | 3; id: string; name: string; slug: string; description: string; createdAt: string; updatedAt: string; path: string; lanes: Lane[]; taxonomy?: ProjectTaxonomy; ai?: ProjectAISettings; uiState: ProjectUiState }
export interface ProjectBundle { project: ProjectRecord; source: SourceRecord | null; transcript: Transcript | null; segments: Segment[]; notes: Record<string, string>; links: SegmentLink[]; research: ResearchWorkspace; waveform: number[]; waveformLevels?: WaveformLevels; warnings?: string[]; reservedSegmentIds?: string[] }
export interface ProjectHistorySnapshot { project: ProjectRecord; segments: Segment[]; notes: Record<string, string>; links: SegmentLink[] }
export interface Preferences { workspacePath: string | null; theme: 'dark' | 'light'; transcriptionModel: string; transcriptionDevice: 'auto' | 'cuda' | 'cpu'; voiceRecordingRetention: VoiceRecordingRetention; autoCreateCodex: boolean; autoCreateResearchChat: boolean; contextLensDefaultEnabled: boolean; contextLensDefaultBeforeSeconds: number; contextLensDefaultAfterSeconds: number; codexPath: string; claudePath: string; aiProviders: AIProviderPreferences; clipQuality: 'high' | 'balanced' | 'compact'; recentProjects: string[]; taxonomy: ProjectTaxonomy; taxonomyMigrationVersion?: 1 }
export interface Diagnostics { ffmpeg: { ok: boolean; version?: string; path?: string }; ffprobe: { ok: boolean; version?: string; path?: string }; python: { ok: boolean; version?: string; runtimeReady: boolean }; cuda: { ok: boolean; version?: string }; codex: { ok: boolean; version?: string; path?: string }; claude?: { ok: boolean; version?: string; path?: string }; providers?: ProviderDetectionResult[]; workspace: { ok: boolean; path?: string; error?: string } }
export interface JobEvent { id: string; projectPath?: string; generation?: number; type: 'waveform' | 'thumbnail' | 'proxy' | 'cache' | 'transcription' | 'dictation' | 'clip' | 'codex' | 'ai' | 'archive' | 'runtime'; status: 'started' | 'progress' | 'complete' | 'failed' | 'cancelled'; progress?: number; message?: string; segmentId?: string; data?: unknown }
export interface SearchResult { type: 'transcript' | 'segment' | 'notes'; id: string; time: number; label: string; context: string }

export interface ResearchContext {
  projectName: string;
  projectDescription: string;
  projectInstructions: string;
  segment: Segment;
  notes: string;
  connectedSegments: Array<{ id: string; label?: string; title: string; relation: string }>;
}
export interface ResearchChatSendInput { projectPath: string; segmentId: string; provider: AIProviderId; model?: string; message: string }
export interface CaseChatSendInput { projectPath: string; caseId: string; provider: AIProviderId; model?: string; message: string }
export interface ProviderTestInput { provider: ConfigurableAIProviderId; config: ProviderSafeConfig; apiKey?: string }
export interface ProviderModelsInput { provider: ConfigurableAIProviderId; config: ProviderSafeConfig; apiKey?: string }

export type ProjectExportType = 'research' | 'portable';
export interface ProjectExportOptions { exportType: ProjectExportType; includeClips: boolean; includeAttachedSources: boolean }
export interface ClaimspanManifest {
  format: 'claimspan';
  formatVersion: 1;
  projectId: string;
  projectName: string;
  createdAt: string;
  exportedAt: string;
  createdWith: { application: 'claimspan'; version: string };
  exportType: ProjectExportType;
  includes: { sourceVideo: boolean; sourceMedia?: boolean; clips: boolean; attachedSources: boolean; voiceNotes?: boolean };
  estimatedSize: number;
}
export interface ProjectExportEstimate { bytes: number; fileCount: number; sourceVideoBytes: number; sourceMediaBytes?: number }
export interface ProjectImportPreview { archivePath: string; manifest: ClaimspanManifest; sourceVideoIncluded: boolean; sourceMediaIncluded?: boolean; destinationPath: string; duplicateProjectPath?: string; inflatedBytes?: number }
export interface ProjectImportResult { projectPath: string; projectId: string; importedAsCopy: boolean }
