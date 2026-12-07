param([string]$Source,[string]$Output)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
. (Join-Path $Source 'scripts\reliability-windows-copy.ps1')
$buildRoot=Join-Path $env:TEMP ('claimspan-package-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $buildRoot,$Output -Force | Out-Null
Start-Transcript -Path (Join-Path $Output 'package.log') | Out-Null
function Native([string]$file,[string[]]$arguments) {
  $saved=$ErrorActionPreference
  try {$ErrorActionPreference='Continue'; & $file @arguments 2>&1 | ForEach-Object {Write-Host ([string]$_)}; $code=$LASTEXITCODE}
  finally {$ErrorActionPreference=$saved}
  if($code -ne 0){throw "$file failed: $code"}
}
try {
  $manifest=Get-Content -LiteralPath (Join-Path $Output 'source-checksums.json') -Raw | ConvertFrom-Json
  $copyEvents=[System.Collections.Generic.List[object]]::new()
  try {
    foreach($file in $manifest.files){
      if([IO.Path]::IsPathRooted($file.path) -or $file.path -match '(^|[\\/])\.\.([\\/]|$)' -or $file.path.Contains(':')){throw 'Unsafe package manifest path'}
      $relative=$file.path.Replace('/','\')
      Copy-VerifiedNativeFile -SourceFile (Join-Path $Source $relative) -DestinationFile (Join-Path $buildRoot $relative) -ExpectedSha256 $file.sha256 -Events $copyEvents
    }
  } finally {
    @($copyEvents.ToArray()) | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Output 'source-copy-attempts.json') -Encoding UTF8
  }
  $verified=@()
  foreach($file in $manifest.files){
    $relative=$file.path.Replace('/','\')
    $sha=(Get-FileHash -LiteralPath (Join-Path $buildRoot $relative) -Algorithm SHA256).Hash
    if($sha.ToLowerInvariant() -ne $file.sha256){throw "Source mismatch $relative"}
    $verified+=@{path=$relative;sha256=$sha}
  }
  @{buildRoot=$buildRoot;source=$Source;files=$verified;time=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Output 'source-verification.json') -Encoding UTF8
  Push-Location $buildRoot
  try {
    $env:CI='1'
    $env:CLAIMSPAN_BUILD_TARGET='win32-x64'
    $env:ELECTRON_CACHE='C:\claimspan-vm-cache\electron'
    $env:ELECTRON_BUILDER_CACHE='C:\claimspan-vm-cache\electron-builder'
    Native 'npm.cmd' @('ci','--prefer-offline','--no-audit','--no-fund')
    Native 'npm.cmd' @('audit','--audit-level=moderate')
    Native 'npm.cmd' @('run','typecheck')
    Native 'npm.cmd' @('test')
    Native 'npm.cmd' @('run','build')
    Native 'node.exe' @('node_modules\electron-builder\cli.js','--config','build/electron-builder.cjs','--config.directories.output=package-output','--win','--publish','never')
    $artifacts=Get-ChildItem -LiteralPath (Join-Path $buildRoot 'package-output') -File
    if(-not ($artifacts | Where-Object {$_.Name -like '*setup.exe'})){throw 'Installer not produced'}
    foreach($artifact in $artifacts){Copy-Item -LiteralPath $artifact.FullName -Destination $Output}
    $hashes=@($artifacts | ForEach-Object {@{name=$_.Name;bytes=$_.Length;sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}})
    @{status='PASS';buildRoot=$buildRoot;artifacts=$hashes} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Output 'result.json') -Encoding UTF8
  } finally {Pop-Location}
} finally {Stop-Transcript | Out-Null}
