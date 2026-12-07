$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $root.StartsWith('C:\', [System.StringComparison]::OrdinalIgnoreCase)) {
  throw 'Build controlled Windows FFmpeg from the disposable C: build tree, not the authoritative VirtioFS tree.'
}
$bash = 'C:\msys64\usr\bin\bash.exe'
if (-not (Test-Path -LiteralPath $bash)) { throw 'MSYS2 is required at C:\msys64.' }
$unixRoot = '/c/' + $root.Substring(3).Replace('\','/')
$env:MSYSTEM = 'UCRT64'
$env:CHERE_INVOKING = '1'
& $bash -lc "export PATH=/ucrt64/bin:/usr/bin; cd '$unixRoot'; bash third_party/ffmpeg/build-windows-x64.sh"
if ($LASTEXITCODE -ne 0) { throw "Controlled FFmpeg build failed with exit code $LASTEXITCODE." }
