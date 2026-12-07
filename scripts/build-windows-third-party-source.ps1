[CmdletBinding()]
param(
  [string]$DownloadRoot = $(if ($env:CLAIMSPAN_FFMPEG_DOWNLOAD_ROOT) { $env:CLAIMSPAN_FFMPEG_DOWNLOAD_ROOT } else { Join-Path $env:TEMP 'claimspan-third-party' })
)

$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$target = Get-Content -LiteralPath (Join-Path $repoRoot 'src\shared\windowsTargets.json') -Raw | ConvertFrom-Json
$version = $target.applicationVersion
$releaseRoot = Join-Path $repoRoot "release\windows\$version"
$bundleName = "claimspan-windows-$version-third-party-source"
$output = Join-Path $releaseRoot "$bundleName.zip"
$sourceInfoPath = Join-Path $repoRoot 'third_party\ffmpeg\WINDOWS_SOURCE_INFO.json'
$sourceInfo = Get-Content -LiteralPath $sourceInfoPath -Raw | ConvertFrom-Json

New-Item -ItemType Directory -Path $DownloadRoot,$releaseRoot -Force | Out-Null
foreach ($component in $sourceInfo.components) {
  $archive = Join-Path $DownloadRoot $component.archive
  if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
    $partial = "$archive.partial"
    Invoke-WebRequest -Uri $component.url -OutFile $partial -UseBasicParsing
    Move-Item -LiteralPath $partial -Destination $archive
  }
  $actual = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $component.sha256) {
    throw "Source archive checksum mismatch for $($component.archive): $actual"
  }
}

$temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$stage = [IO.Path]::GetFullPath((Join-Path $temporaryRoot ("claimspan-windows-source-" + [guid]::NewGuid().ToString('N'))))
if (-not $stage.StartsWith($temporaryRoot, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Refusing to stage outside the temporary directory.'
}

try {
  $bundle = Join-Path $stage $bundleName
  $sources = Join-Path $bundle 'sources'
  $provenance = Join-Path $bundle 'binary-provenance\win32-x64'
  New-Item -ItemType Directory -Path $sources,$provenance -Force | Out-Null
  foreach ($component in $sourceInfo.components) {
    Copy-Item -LiteralPath (Join-Path $DownloadRoot $component.archive) -Destination $sources
  }
  Copy-Item -LiteralPath $sourceInfoPath -Destination $bundle
  Copy-Item -LiteralPath (Join-Path $repoRoot 'third_party\ffmpeg\README.md') -Destination $bundle
  Copy-Item -LiteralPath (Join-Path $repoRoot 'third_party\ffmpeg\VERSION') -Destination $bundle
  Copy-Item -LiteralPath (Join-Path $repoRoot 'third_party\ffmpeg\build-windows-x64.sh') -Destination $bundle
  Copy-Item -LiteralPath (Join-Path $repoRoot 'third_party\ffmpeg\checksums') -Destination $bundle -Recurse
  Copy-Item -LiteralPath (Join-Path $repoRoot 'third_party\ffmpeg\patches') -Destination $bundle -Recurse
  Copy-Item -LiteralPath (Join-Path $repoRoot 'third_party\ffmpeg\win32-x64\BUILD_INFO.txt') -Destination $provenance
  Copy-Item -LiteralPath (Join-Path $repoRoot 'third_party\ffmpeg\win32-x64\SHA256SUMS') -Destination $provenance
  if (Test-Path -LiteralPath $output) { Remove-Item -LiteralPath $output -Force }
  Compress-Archive -LiteralPath $bundle -DestinationPath $output -CompressionLevel Optimal
  $hash = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Output "$hash  $([IO.Path]::GetFileName($output))"
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
