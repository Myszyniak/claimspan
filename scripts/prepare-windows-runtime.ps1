$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -LiteralPath (Join-Path $root 'src\shared\windowsTargets.json') -Raw | ConvertFrom-Json
$target = $manifest.targets.'win32-x64'
$output = Join-Path $root $target.runtimeDirectory
$downloads = Join-Path $env:TEMP 'claimspan-windows-downloads'
$archive = Join-Path $downloads $target.uvArchive
$uri = "https://github.com/astral-sh/uv/releases/download/$($manifest.python.managerVersion)/$($target.uvArchive)"
function Get-Sha256([string] $path) {
  $algorithm = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($path)
  try { return ([System.BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}

New-Item -ItemType Directory -Force -Path $downloads, $output | Out-Null
if (-not (Test-Path -LiteralPath $archive)) {
  Invoke-WebRequest -UseBasicParsing -Uri $uri -OutFile $archive
}
$actual = Get-Sha256 $archive
if ($actual -ne $target.uvSha256) { throw "uv archive checksum mismatch: $actual" }

$extract = Join-Path $env:TEMP "claimspan-uv-$([guid]::NewGuid())"
try {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($archive, $extract)
  Copy-Item -LiteralPath (Join-Path $extract 'uv.exe'), (Join-Path $extract 'uvx.exe') -Destination $output -Force
  $uvHash = Get-Sha256 (Join-Path $output 'uv.exe')
  $uvxHash = Get-Sha256 (Join-Path $output 'uvx.exe')
  @(
    "$uvHash  uv.exe"
    "$uvxHash  uvx.exe"
  ) | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS') -Encoding ascii
  @(
    'claimspan managed runtime bootstrap'
    'Target: Windows x86-64'
    "uv: $($manifest.python.managerVersion)"
    "Source: $uri"
    "Source archive SHA-256: $actual"
    'The managed Python environment, wheels, models and caches are downloaded only after explicit user setup.'
  ) | Set-Content -LiteralPath (Join-Path $output 'BUILD_INFO.txt') -Encoding utf8
} finally {
  if (Test-Path -LiteralPath $extract) { Remove-Item -LiteralPath $extract -Recurse -Force }
}
& (Join-Path $output 'uv.exe') --version
