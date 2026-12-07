[CmdletBinding()]
param(
  [string]$Source = 'Z:\claimspan',
  [string]$BuildRoot = 'C:\claimspan-build\current',
  [string]$LogPath = 'Z:\claimspan\release\windows\vm-build.log'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Invoke-Native {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)][string]$File,
    [string[]]$Arguments = @()
  )
  Write-Host "`n=== $Label ==="
  $previousErrorActionPreference = $ErrorActionPreference
  $exitCode = 1
  try {
    # Windows PowerShell 5.1 wraps native stderr as ErrorRecord objects. Keep
    # warnings in the transcript, but use the process exit code as the result.
    $ErrorActionPreference = 'Continue'
    & $File @Arguments 2>&1 | ForEach-Object { Write-Host ([string]$_) }
    $exitCode = $LASTEXITCODE
  }
  finally {
    $ErrorActionPreference = $previousErrorActionPreference
  }
  if ($exitCode -ne 0) {
    throw "$Label failed with exit code $exitCode."
  }
}

$logDirectory = Split-Path -Parent $LogPath
New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
Start-Transcript -Path $LogPath -Force | Out-Null

try {
  Write-Host "claimspan native Windows VM build"
  Write-Host "Source: $Source"
  Write-Host "Build root: $BuildRoot"
  Write-Host "Windows: $([System.Environment]::OSVersion.VersionString)"
  Write-Host "Node: $(& node.exe --version)"
  Write-Host "npm: $(& npm.cmd --version)"

  $sourcePackagePath = Join-Path $Source 'package.json'
  $sourceManifestPath = Join-Path $Source 'src\shared\windowsTargets.json'
  if (-not (Test-Path -LiteralPath $sourcePackagePath)) { throw "Source package.json was not found at $sourcePackagePath." }
  if (-not (Test-Path -LiteralPath $sourceManifestPath)) { throw "Windows target manifest was not found at $sourceManifestPath." }

  $sourcePackage = Get-Content -LiteralPath $sourcePackagePath -Raw | ConvertFrom-Json
  $sourceManifest = Get-Content -LiteralPath $sourceManifestPath -Raw | ConvertFrom-Json
  $version = [string]$sourcePackage.version
  if ($version -ne [string]$sourceManifest.applicationVersion) {
    throw "Version mismatch: package.json=$version, windowsTargets.json=$($sourceManifest.applicationVersion)."
  }

  New-Item -ItemType Directory -Force -Path $BuildRoot | Out-Null
  $robocopyArguments = @(
    $Source,
    $BuildRoot,
    '/MIR',
    '/COPY:DAT',
    '/DCOPY:DAT',
    '/R:2',
    '/W:2',
    '/XJ',
    '/XD',
    '.git',
    'node_modules',
    'dist',
    'dist-electron',
    'release'
  )
  Write-Host "`n=== Synchronize the authoritative working tree ==="
  & robocopy.exe @robocopyArguments
  if ($LASTEXITCODE -gt 7) { throw "robocopy failed with exit code $LASTEXITCODE." }

  Set-Location -LiteralPath $BuildRoot
  $env:CI = '1'
  $env:CLAIMSPAN_BUILD_TARGET = 'win32-x64'
  $env:npm_config_cache = 'C:\claimspan-vm-cache\npm'
  $env:ELECTRON_CACHE = 'C:\claimspan-vm-cache\electron'
  $env:ELECTRON_BUILDER_CACHE = 'C:\claimspan-vm-cache\electron-builder'
  New-Item -ItemType Directory -Force -Path $env:npm_config_cache, $env:ELECTRON_CACHE, $env:ELECTRON_BUILDER_CACHE | Out-Null
  $buildOutput = Join-Path $BuildRoot "release\windows\$version"
  if (Test-Path -LiteralPath $buildOutput) {
    Remove-Item -LiteralPath $buildOutput -Recurse -Force
  }

  Invoke-Native -Label 'Install locked dependencies' -File 'npm.cmd' -Arguments @('ci', '--no-audit', '--no-fund')
  Invoke-Native -Label 'TypeScript verification' -File 'npm.cmd' -Arguments @('run', 'typecheck')
  Invoke-Native -Label 'Complete automated test suite' -File 'npm.cmd' -Arguments @('test')
  Invoke-Native -Label 'Native Windows packaging' -File 'npm.cmd' -Arguments @('run', 'dist:windows')

  $destination = Join-Path $Source "release\windows\$version"
  $setupName = "claimspan-windows-$version-x64-setup.exe"
  $portableName = "claimspan-windows-$version-x64-portable.exe"
  $setup = Join-Path $buildOutput $setupName
  $portable = Join-Path $buildOutput $portableName
  if (-not (Test-Path -LiteralPath $setup)) { throw "Windows installer was not produced: $setup" }
  if (-not (Test-Path -LiteralPath $portable)) { throw "Portable Windows executable was not produced: $portable" }

  New-Item -ItemType Directory -Force -Path $destination | Out-Null
  Copy-Item -LiteralPath $setup, $portable -Destination $destination -Force
  Get-ChildItem -LiteralPath $buildOutput -File | Where-Object { $_.Name -match '\.(blockmap|yml)$' } | Copy-Item -Destination $destination -Force

  $hashLines = foreach ($name in @($setupName, $portableName)) {
    $file = Join-Path $destination $name
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $name"
  }
  $hashPath = Join-Path $destination 'SHA256SUMS.windows'
  Set-Content -LiteralPath $hashPath -Value $hashLines -Encoding ascii

  $result = [ordered]@{
    status = 'PASS'
    version = $version
    builtAt = (Get-Date).ToUniversalTime().ToString('o')
    source = $Source
    buildRoot = $BuildRoot
    node = (& node.exe --version)
    npm = (& npm.cmd --version)
    artifacts = @(
      Get-Item -LiteralPath (Join-Path $destination $setupName), (Join-Path $destination $portableName) |
        ForEach-Object {
          [ordered]@{
            name = $_.Name
            sizeBytes = $_.Length
            sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
          }
        }
    )
  }
  $resultPath = Join-Path $destination 'vm-build-result.json'
  $result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $resultPath -Encoding utf8

  Write-Host "`n=== Windows artifacts ready ==="
  Get-Content -LiteralPath $hashPath
  Write-Host "Output: $destination"
}
finally {
  Stop-Transcript | Out-Null
}
