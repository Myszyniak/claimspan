param([string]$Source,[string]$Output)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
. (Join-Path $Source 'scripts\reliability-windows-copy.ps1')
if([Security.Principal.WindowsIdentity]::GetCurrent().Name -ne 'NT AUTHORITY\SYSTEM'){throw 'This fixture is restricted to the isolated service account, not the real interactive user'}
$existing=@(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object {$_.DisplayName -match 'claimspan'})
if($existing.Count){throw 'Existing service-account installation detected; refusing to replace it'}
$testRoot=Join-Path $env:TEMP ('claimspan-installer-'+[guid]::NewGuid().ToString('N'))
$install=Join-Path $testRoot 'application'
$profile=Join-Path $testRoot 'test-profile'
New-Item -ItemType Directory -Path $testRoot,$Output -Force | Out-Null
$manifest=Get-Content -LiteralPath (Join-Path $Output 'installer-checksums.json') -Raw | ConvertFrom-Json
$copyEvents=[System.Collections.Generic.List[object]]::new()
try {
  foreach($entry in $manifest){
    if($entry.name -notin @('old-setup.exe','candidate-setup.exe')){throw 'Unexpected isolated installer name'}
    $target=Join-Path $testRoot $entry.name
    Copy-VerifiedNativeFile -SourceFile (Join-Path $Source $entry.path.Replace('/','\')) -DestinationFile $target -ExpectedSha256 $entry.sha256 -Events $copyEvents
    if((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256){throw "Installer copy mismatch $target"}
  }
} finally {
  @($copyEvents.ToArray()) | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Output 'installer-copy-attempts.json') -Encoding UTF8
}
Start-Transcript -Path (Join-Path $Output 'installer.log') | Out-Null
$steps=@()
function Install([string]$name,[string]$version){
  $p=Start-Process -FilePath (Join-Path $testRoot $name) -ArgumentList @('/S','/currentuser',"/D=$install") -PassThru -Wait
  if($p.ExitCode -ne 0){throw "Installer exit $($p.ExitCode)"}
  $binary=Join-Path $install 'claimspan.exe'
  if(-not (Test-Path -LiteralPath $binary)){throw 'Installed binary absent'}
  # Windows executable ProductVersion has the mandatory fourth numeric part;
  # the NSIS setup itself uses three-part ProductVersion. Check both exactly.
  $versionInfo=(Get-Item -LiteralPath $binary).VersionInfo
  if($versionInfo.FileVersion -ne $version -or $versionInfo.ProductVersion -ne "$version.0"){throw "Wrong installed version: file=$($versionInfo.FileVersion), product=$($versionInfo.ProductVersion), expected=$version / $version.0"}
  @{binary=$binary;expected=$version;fileVersion=$versionInfo.FileVersion;productVersion=$versionInfo.ProductVersion;sha256=(Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash} | ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $Output 'installed-versions.jsonl') -Encoding UTF8
  return $binary
}
function Launch([string]$binary,[string]$phase){
  $saved=$ErrorActionPreference
  try {$ErrorActionPreference='Continue'; & node.exe (Join-Path $Source 'scripts\reliability-packaged-smoke.mjs') $binary (Join-Path $Output $phase) $profile $phase 2>&1 | ForEach-Object {Write-Host ([string]$_)}; $code=$LASTEXITCODE}
  finally {$ErrorActionPreference=$saved}
  if($code -ne 0){throw "Installed application launch failed during $phase"}
}
function Uninstall {
  $uninstallers=@(Get-ChildItem -LiteralPath $install -Filter 'Uninstall*.exe' -File)
  if($uninstallers.Count -ne 1){throw 'Uninstaller identity is ambiguous'}
  $p=Start-Process -FilePath $uninstallers[0].FullName -ArgumentList '/S' -PassThru -Wait
  if($p.ExitCode -ne 0){throw "Uninstaller exit $($p.ExitCode)"}
  $deadline=[DateTime]::UtcNow.AddSeconds(30)
  while((Test-Path -LiteralPath (Join-Path $install 'claimspan.exe')) -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 200}
  if(Test-Path -LiteralPath (Join-Path $install 'claimspan.exe')){throw 'Uninstaller retained application binary'}
  $remaining=@(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object {$_.DisplayName -match 'claimspan'})
  if($remaining.Count){throw 'Uninstaller retained registration'}
}
try {
  $binary=Install 'old-setup.exe' '0.6.30'; Launch $binary 'fresh'; $steps+=@{step='install old and first launch';status='PASS'}
  $binary=Install 'candidate-setup.exe' '0.6.31'; Launch $binary 'upgrade'; $steps+=@{step='upgrade and preserve settings';status='PASS'}
  $candidate=$manifest | Where-Object {$_.name -eq 'candidate-setup.exe'}
  $build=Get-Content -LiteralPath (Join-Path $Source $candidate.buildResult.Replace('/','\')) -Raw | ConvertFrom-Json
  $expected=Join-Path $build.buildRoot 'package-output\win-unpacked\resources\app.asar'
  $actual=Join-Path $install 'resources\app.asar'
  if((Get-FileHash -LiteralPath $actual -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $expected -Algorithm SHA256).Hash){throw 'Installed asar differs from current native build'}
  Uninstall; $steps+=@{step='uninstall';status='PASS'}
  $binary=Install 'candidate-setup.exe' '0.6.31'; Launch $binary 'reinstall'; $steps+=@{step='reinstall and preserve settings';status='PASS'}
  Uninstall; $steps+=@{step='final uninstall';status='PASS'}
  @{status='PASS';account='SYSTEM (service profile only; ordinary-user elevation behavior not qualified)';testRoot=$testRoot;steps=$steps} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Output 'result.json') -Encoding UTF8
} catch {
  @{status='FAIL';testRoot=$testRoot;steps=$steps;error=[string]$_} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Output 'result.json') -Encoding UTF8
  throw
} finally {Stop-Transcript | Out-Null}
