# Test infrastructure only. Stream shared-drive bytes into a fresh native file;
# Windows CopyFile/Get-FileHash over VirtioFS may fail with inpage operations.
function Copy-VerifiedNativeFile {
  param([string]$SourceFile,[string]$DestinationFile,[string]$ExpectedSha256,[long]$ExpectedBytes=-1,[System.Collections.Generic.List[object]]$Events)
  if($ExpectedSha256 -notmatch '^[a-fA-F0-9]{64}$'){throw 'Expected exact host SHA-256 for native copy'}
  New-Item -ItemType Directory -Path (Split-Path -Parent $DestinationFile) -Force | Out-Null
  for($attempt=1;$attempt -le 3;$attempt++){
    try {
      $inputStream=$null;$outputStream=$null
      try {
        $inputStream=[IO.FileStream]::new($SourceFile,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read,1048576,[IO.FileOptions]::SequentialScan)
        $outputStream=[IO.FileStream]::new($DestinationFile,[IO.FileMode]::Create,[IO.FileAccess]::Write,[IO.FileShare]::None,1048576,[IO.FileOptions]::SequentialScan)
        $inputStream.CopyTo($outputStream,1048576)
      } finally {
        if($outputStream){$outputStream.Dispose()}
        if($inputStream){$inputStream.Dispose()}
      }
      $bytes=(Get-Item -LiteralPath $DestinationFile).Length
      $hash=(Get-FileHash -LiteralPath $DestinationFile -Algorithm SHA256).Hash.ToLowerInvariant()
      if($hash -ne $ExpectedSha256.ToLowerInvariant() -or ($ExpectedBytes -ge 0 -and $bytes -ne $ExpectedBytes)){throw 'Native copy SHA-256 or size mismatch'}
      [void]$Events.Add(@{source=$SourceFile;native=$DestinationFile;attempt=$attempt;status='PASS';sha256=$hash;bytes=$bytes;method='sequential-stream'})
      return
    } catch {
      [void]$Events.Add(@{source=$SourceFile;native=$DestinationFile;attempt=$attempt;status='FAIL';error=$_.Exception.Message;method='sequential-stream'})
      if($attempt -eq 3){throw}
      Start-Sleep -Milliseconds 200
    }
  }
}
