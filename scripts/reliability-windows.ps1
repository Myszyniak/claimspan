param([string]$Source='Z:\claimspan', [string]$Output, [string]$NativeRuntime='C:\claimspan-build\current', [ValidateSet('ui','unit','pdf','local-ai','matrix','full','faults','soak','chat','exports','ollama-live','package','stateful','codecs','installer','large-canvas','transcription-cpu','media-live')][string]$Suite='ui')
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
if (-not $Output) { throw 'Provide a new, dedicated output directory' }
. (Join-Path $Source 'scripts\reliability-windows-copy.ps1')
if($Suite -eq 'package') {
  & (Join-Path $Source 'scripts\reliability-windows-package.ps1') -Source $Source -Output $Output
  exit 0
}
if($Suite -eq 'installer') {
  & (Join-Path $Source 'scripts\reliability-windows-installer.ps1') -Source $Source -Output $Output
  exit 0
}
$testRoot=Join-Path $env:TEMP ('claimspan-remediation-'+[guid]::NewGuid().ToString('N'))
$appRoot=Join-Path $testRoot 'app'
New-Item -ItemType Directory -Path $appRoot,$Output -Force | Out-Null
$appManifest=Get-Content -LiteralPath (Join-Path $Output 'app-checksums.json') -Raw | ConvertFrom-Json
$appCopyEvents=[System.Collections.Generic.List[object]]::new()
try {
  foreach($file in $appManifest.files){
    if([IO.Path]::IsPathRooted($file.path) -or $file.path -match '(^|[\\/])\.\.([\\/]|$)' -or $file.path.Contains(':')){throw 'Unsafe native application manifest path'}
    $relative=$file.path.Replace('/','\')
    Copy-VerifiedNativeFile -SourceFile (Join-Path $Source $relative) -DestinationFile (Join-Path $appRoot $relative) -ExpectedSha256 $file.sha256 -ExpectedBytes $file.bytes -Events $appCopyEvents
  }
} finally {
  @($appCopyEvents.ToArray()) | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Output 'app-copy-attempts.json') -Encoding UTF8
}
$ffmpegCopyEvents=[System.Collections.Generic.List[object]]::new()
try {
  $ffmpegManifest=Get-Content -LiteralPath (Join-Path $Output 'ffmpeg-checksums.json') -Raw | ConvertFrom-Json
  foreach($file in $ffmpegManifest.files){
    if($file.path -notmatch '^third_party/ffmpeg/win32-x64/' -or $file.path -match '(^|/)\.\.(/|$)'){throw 'Unsafe FFmpeg manifest path'}
    $relative=$file.path.Replace('/','\')
    Copy-VerifiedNativeFile -SourceFile (Join-Path $Source $relative) -DestinationFile (Join-Path $appRoot $relative) -ExpectedSha256 $file.sha256 -ExpectedBytes $file.bytes -Events $ffmpegCopyEvents
  }
} finally {
  @($ffmpegCopyEvents.ToArray()) | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Output 'ffmpeg-native-verification.json') -Encoding UTF8
}
& node.exe (Join-Path $Source 'scripts\reliability-runtime.mjs') $appRoot $NativeRuntime
if($LASTEXITCODE -ne 0){throw 'Runtime dependency copy failed'}
$verified=@()
foreach($file in $appManifest.files) {
  $relative=$file.path.Replace('/','\')
  $copiedHash=(Get-FileHash -LiteralPath (Join-Path $appRoot $relative) -Algorithm SHA256).Hash.ToLowerInvariant()
  if($file.sha256 -ne $copiedHash -or (Get-Item -LiteralPath (Join-Path $appRoot $relative)).Length -ne $file.bytes){throw "Source mismatch: $relative"}
  $verified+=@{path=$relative;sha256=$copiedHash;bytes=$file.bytes}
}
if($Suite -eq 'pdf'){
  $pdfRunner=Join-Path $appRoot 'scripts\pdf-report.integration.mjs'
  $pdfOutput=Join-Path $testRoot 'pdf'
  New-Item -ItemType Directory -Path (Split-Path -Parent $pdfRunner) -Force | Out-Null
  $pdfSource=Join-Path $Source 'scripts\pdf-report.integration.mjs'
  Copy-Item -LiteralPath $pdfSource -Destination $pdfRunner
  $pdfSourceHash=(Get-FileHash -LiteralPath $pdfSource -Algorithm SHA256).Hash
  $pdfCopiedHash=(Get-FileHash -LiteralPath $pdfRunner -Algorithm SHA256).Hash
  if($pdfSourceHash -ne $pdfCopiedHash){throw 'Native PDF runner copy mismatch'}
  $verified+=@{path='scripts\pdf-report.integration.mjs';sha256=$pdfCopiedHash}
}
@{appRoot=$appRoot;runtime=$NativeRuntime;files=$verified;time=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Output 'build-verification.json') -Encoding UTF8
$env:CLAIMSPAN_TEST_APP_ROOT=$appRoot
$env:CLAIMSPAN_ELECTRON_PATH=Join-Path $NativeRuntime 'node_modules\electron\dist\electron.exe'
$env:CLAIMSPAN_TEST_OUTPUT=Join-Path $testRoot 'ui'
$mediaSeedFiles=@()
$mediaNativeVerification=$null
if($Suite -eq 'media-live'){
  $inputs=Get-Content -LiteralPath (Join-Path $Output 'media-inputs.json') -Raw | ConvertFrom-Json
  if($inputs.version -ne 1){throw 'Unsupported media input manifest'}
  foreach($native in @($inputs.nativePython,$inputs.nativeTinyEnModel)){
    if($native -notmatch '^C:\\' -or $native -match '(^|[\\/])\.\.([\\/]|$)'){throw 'Media runtime and tiny.en model must use explicit native C: paths'}
    if(-not(Test-Path -LiteralPath $native)){throw "Missing qualified native media seed: $native"}
  }
  $mediaInputRoot=Join-Path $testRoot 'media-inputs'
  $mediaVerified=@()
  foreach($file in $inputs.files){
    foreach($relative in @($file.source,$file.target)){
      if([IO.Path]::IsPathRooted($relative) -or $relative -match '(^|[\\/])\.\.([\\/]|$)' -or $relative.Contains(':')){throw 'Unsafe relative media input path'}
    }
    $target=Join-Path $mediaInputRoot $file.target
    New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
    $mediaCopyEvents=[System.Collections.Generic.List[object]]::new()
    try {
      Copy-VerifiedNativeFile -SourceFile (Join-Path $Source $file.source) -DestinationFile $target -ExpectedSha256 $file.sha256 -ExpectedBytes $file.bytes -Events $mediaCopyEvents
    } finally {
      foreach($attempt in $mediaCopyEvents){$attempt | ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $Output 'media-copy-attempts.jsonl') -Encoding UTF8}
    }
    # Source SHA was computed on Linux: avoid VirtioFS large-file Get-FileHash.
    $nativeHash=(Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
    if($nativeHash -ne $file.sha256 -or (Get-Item -LiteralPath $target).Length -ne $file.bytes){throw "Native media copy mismatch: $($file.source)"}
    $mediaVerified+=@{source=$file.source;native=$target;sha256=$nativeHash;bytes=$file.bytes}
  }
  $env:CLAIMSPAN_MEDIA_LIVE_FIXTURES=Join-Path $mediaInputRoot 'fixtures'
  $env:CLAIMSPAN_MEDIA_PYTHON=$inputs.nativePython
  $env:CLAIMSPAN_MEDIA_TINY_EN_MODEL=$inputs.nativeTinyEnModel
  $env:CLAIMSPAN_MEDIA_TINY_MODEL=Join-Path $mediaInputRoot 'model-tiny'
  $env:CLAIMSPAN_REQUIRE_LIVE_TRANSCRIPTION='1'
  $env:PYTHONDONTWRITEBYTECODE='1'
  $mediaRunner=Join-Path $mediaInputRoot 'runner\reliability-media-live.mjs'
  foreach($file in @($inputs.nativePython,(Join-Path $inputs.nativeTinyEnModel 'config.json'),(Join-Path $inputs.nativeTinyEnModel 'model.bin'),(Join-Path $inputs.nativeTinyEnModel 'tokenizer.json'),(Join-Path $inputs.nativeTinyEnModel 'vocabulary.txt'))){
    $mediaSeedFiles+=@{path=$file;sha256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
  }
  $mediaNativeVerification=@{fixtureRoot=$testRoot;runtimeReused=$true;freshSetup=$false;copied=$mediaVerified;nativeSeedsBefore=$mediaSeedFiles}
  $mediaNativeVerification | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $Output 'media-native-verification.json') -Encoding UTF8
}
if($Suite -eq 'transcription-cpu'){
  foreach($directory in @('runtime','transcription')){Copy-Item -LiteralPath (Join-Path $Source ('third_party\'+$directory)) -Destination (Join-Path $appRoot 'third_party') -Recurse}
  $env:CLAIMSPAN_SPEECH_FIXTURE=Join-Path $testRoot 'known-speech.wav'
  Copy-Item -LiteralPath (Join-Path $Source 'artifacts\e2e\final-targeted-remediation-fresh-20261130-1425\fixtures\known-speech.wav') -Destination $env:CLAIMSPAN_SPEECH_FIXTURE
}
if($Suite -eq 'codecs'){
  $env:CLAIMSPAN_CODEC_FIXTURES=Join-Path $testRoot 'codecs'
  Copy-Item -LiteralPath (Join-Path $Source 'artifacts\remediation\2026-11-30-stabilization\codec-fixtures-02') -Destination $env:CLAIMSPAN_CODEC_FIXTURES -Recurse
}
if($Suite -eq 'ollama-live') {
  $archive=Join-Path $Source 'artifacts\remediation\2026-11-30-stabilization\runtime-downloads\ollama-windows-amd64-v0.40.19.zip'
  $expected='0114b9f103d783b96f14390cf7f11d0fa360040b3ee9941f370fdee503cca308'
  if((Get-PSDrive C).Free -lt 12GB){throw 'Need 12 GB free for isolated portable runtime and model'}
  # VirtioFS large-file memory mapping can fail with inpage errors. Verify the
  # exact native copy against the pinned published hash before extracting it.
  $nativeArchive=Join-Path $testRoot 'ollama-windows-amd64.zip'
  Copy-Item -LiteralPath $archive -Destination $nativeArchive
  $archive=$nativeArchive
  if((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected){throw 'Portable Ollama archive hash mismatch'}
  $env:CLAIMSPAN_OLLAMA_RUNTIME=Join-Path $testRoot 'ollama'
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip=[IO.Compression.ZipFile]::OpenRead($archive)
  try { foreach($entry in $zip.Entries){if($entry.FullName -match '(^[/\\]|^[A-Za-z]:|(^|[/\\])\.\.([/\\]|$))'){throw 'Unsafe portable archive entry'}} } finally {$zip.Dispose()}
  [IO.Compression.ZipFile]::ExtractToDirectory($archive,$env:CLAIMSPAN_OLLAMA_RUNTIME)
  @{archive=$archive;sha256=$expected;runtime=$env:CLAIMSPAN_OLLAMA_RUNTIME} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Output 'ollama-runtime.json') -Encoding UTF8
}
try {
  if($Suite -eq 'unit') {
    $env:NODE_PATH=Join-Path $NativeRuntime 'node_modules'
    $tests=@('research-chat','theme','evidence-matrix','ux-stability','scenario-matrix','workspace-layout','local-ai','reliability-storage','reliability-media','reliability-report','reliability-waveform','reliability-matrix','reliability-process','e2e-platform') | ForEach-Object { Join-Path $appRoot ('scripts\'+$_+'.test.mjs') }
    Push-Location $appRoot
    try { & node.exe --test --test-reporter=tap @tests 2>&1 | Tee-Object -FilePath (Join-Path $Output 'run.log') } finally { Pop-Location }
  } elseif($Suite -eq 'transcription-cpu') {
    & node.exe (Join-Path $Source 'scripts\reliability-transcription-cpu.e2e.mjs') 2>&1 | Tee-Object -FilePath (Join-Path $Output 'run.log')
  } elseif($Suite -eq 'media-live') {
    & node.exe $mediaRunner 2>&1 | Tee-Object -FilePath (Join-Path $Output 'run.log')
  } elseif($Suite -eq 'stateful') {
    & node.exe (Join-Path $Source 'scripts\reliability-stateful.mjs') 2>&1 | Tee-Object -FilePath (Join-Path $Output 'run.log')
  } elseif($Suite -eq 'codecs') {
    & node.exe (Join-Path $Source 'scripts\reliability-codecs.e2e.mjs') 2>&1 | Tee-Object -FilePath (Join-Path $Output 'run.log')
  } elseif($Suite -eq 'large-canvas') {
    & node.exe (Join-Path $Source 'scripts\reliability-large-canvas.e2e.mjs') 2>&1 | Tee-Object -FilePath (Join-Path $Output 'run.log')
  } elseif($Suite -eq 'pdf') {
    & $env:CLAIMSPAN_ELECTRON_PATH $pdfRunner $pdfOutput 2>&1 | Tee-Object -FilePath (Join-Path $Output 'run.log')
  } elseif($Suite -in @('full','faults','soak')) {
    & node.exe (Join-Path $Source 'scripts\live-electron.e2e.mjs') $Suite 2>&1 | Tee-Object -FilePath (Join-Path $Output 'run.log')
  } else {
    $script=if($Suite -eq 'local-ai'){'scripts\reliability-local-ai.e2e.mjs'}elseif($Suite -eq 'exports'){'scripts\reliability-export.e2e.mjs'}elseif($Suite -eq 'chat'){'scripts\reliability-chat.e2e.mjs'}elseif($Suite -eq 'ollama-live'){'scripts\reliability-ollama-live.e2e.mjs'}elseif($Suite -eq 'matrix'){'scripts\reliability-matrix.e2e.mjs'}else{'scripts\reliability-ui.e2e.mjs'}
    & node.exe (Join-Path $Source $script) 2>&1 | Tee-Object -FilePath (Join-Path $Output 'run.log')
  }
  $testExit=$LASTEXITCODE
} finally {
  # Keep the complete disposable fixture in the guest. Chromium cache filenames can
  # exceed legacy PowerShell MAX_PATH when copied under the host evidence directory.
  $evidence=Join-Path $Output 'ui'
  New-Item -ItemType Directory -Path $evidence -Force | Out-Null
  foreach($entry in @('artifacts','state.json')) {
    $item=Join-Path $env:CLAIMSPAN_TEST_OUTPUT $entry
    if(Test-Path -LiteralPath $item){Copy-Item -LiteralPath $item -Destination $evidence -Recurse}
  }
  if($Suite -eq 'pdf'){
    $pdfEvidence=Join-Path $Output 'pdf'
    New-Item -ItemType Directory -Path $pdfEvidence -Force | Out-Null
    # Copy only report evidence, not Chromium's deeply nested profile/cache.
    foreach($entry in @('report-first.pdf','report-second.pdf','pdf-expectations.json','html-geometry.json')){
      $item=Join-Path $pdfOutput $entry
      if(Test-Path -LiteralPath $item){Copy-Item -LiteralPath $item -Destination $pdfEvidence}
    }
  }
  if($Suite -eq 'media-live'){
    foreach($entry in @('results.json','long-media-events.json','actual-transcription-helper.py','one-hour-marker-source.mkv','unicode-hour.vtt','en-transcript.json','es-transcript.json','de-transcript.json','en-stdout.jsonl','es-stdout.jsonl','de-stdout.jsonl','en-stderr.txt','es-stderr.txt','de-stderr.txt')){
      $item=Join-Path $env:CLAIMSPAN_TEST_OUTPUT $entry
      if(Test-Path -LiteralPath $item){Copy-Item -LiteralPath $item -Destination $evidence}
    }
    $after=@();$changed=@()
    foreach($file in $mediaSeedFiles){
      $current=(Get-FileHash -LiteralPath $file.path -Algorithm SHA256).Hash.ToLowerInvariant()
      $after+=@{path=$file.path;sha256=$current}
      if($current -ne $file.sha256){$changed+=$file.path}
    }
    $mediaNativeVerification.nativeSeedsAfter=$after
    $mediaNativeVerification.seedFilesUnchanged=($changed.Count -eq 0)
    $mediaNativeVerification | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $Output 'media-native-verification.json') -Encoding UTF8
    if($changed.Count -gt 0){throw ('Media test modified reused runtime/model seed files: '+($changed -join ', '))}
  }
}
if($testExit -ne 0){throw "Native Windows reliability test exited $testExit; fixture retained at $testRoot"}
