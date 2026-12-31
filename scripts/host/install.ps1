param(
  [Parameter(Mandatory=$true)][ValidatePattern('^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$')][string]$Version,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$PackageSha256,
  [Parameter(Mandatory=$true)][string]$Config
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$arch = $env:PROCESSOR_ARCHITECTURE
if ($env:PROCESSOR_ARCHITEW6432) { $arch = $env:PROCESSOR_ARCHITEW6432 }
if ($arch -ne 'AMD64' -or [Environment]::OSVersion.Version.Build -lt 17763) {
  throw 'Work Host requires Windows 10 1809+ or Windows 11 x64.'
}
if (-not $env:LOCALAPPDATA -or -not $env:APPDATA) { throw 'User profile is unavailable.' }
$install = Join-Path $env:LOCALAPPDATA 'Programs\WorkHost'
$profileDir = Join-Path $env:APPDATA 'com.ttjl.work-host'
$temp = Join-Path ([IO.Path]::GetTempPath()) ('work-host-' + [guid]::NewGuid().ToString())
$backup = $install + '.backup-' + [guid]::NewGuid().ToString()
$oldMoved = $false
$newInstalled = $false
$filesCommitted = $false
New-Item -ItemType Directory -Path $temp | Out-Null
try {
  $archive = Join-Path $temp 'host.zip'
  $url = 'https://github.com/ttt-white/work/releases/download/v' + $Version + '/work-host-' + $Version + '-windows-amd64.zip'
  Write-Host ('Downloading Work Host ' + $Version + ' (Windows x64)...')
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $archive
  if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $PackageSha256) { throw 'Work Host package checksum mismatch.' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $allowed = @('work-host.exe', 'work.exe', 'Sqlitecore.dll', 'README.md', 'licenses/THIRD-PARTY.txt', 'licenses/orca.txt', 'licenses/esbuild.txt', 'licenses/rscode.txt', 'licenses/work.txt')
  $zip = [IO.Compression.ZipFile]::OpenRead($archive)
  try {
    $entries = @($zip.Entries | ForEach-Object { $_.FullName })
    if ($entries.Count -ne $allowed.Count -or @($entries | Select-Object -Unique).Count -ne $allowed.Count) { throw 'Unexpected host package entries.' }
    foreach ($entry in $zip.Entries) {
      if ($allowed -cnotcontains $entry.FullName -or $entry.Length -le 0 -or (($entry.ExternalAttributes -shr 16) -band 61440) -eq 40960) { throw 'Unexpected host package content.' }
    }
  } finally { $zip.Dispose() }
  $stage = Join-Path $temp 'stage'
  [IO.Compression.ZipFile]::ExtractToDirectory($archive, $stage)
  # Restrict the install and profile directories to this user. No elevation.
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  foreach ($dir in @($stage, $profileDir)) {
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    if ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Work Host directories must not be reparse points.' }
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $dir -AclObject $acl
  }
  $oldCLI = Join-Path $install 'work.exe'
  if (Test-Path -LiteralPath $install) {
    if ((Get-Item -LiteralPath $install).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Work Host install directory must not be a reparse point.' }
    if (-not (Test-Path -LiteralPath $oldCLI)) { throw 'Existing WorkHost directory has no management CLI; refusing to overwrite.' }
    & $oldCLI host stop
    if ($LASTEXITCODE -ne 0) { throw 'Could not stop existing Work Host. Close active tasks and retry.' }
    # The pipe closes during cleanup; wait for the executable lock to release.
    $released = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
      try { Move-Item -LiteralPath $install -Destination $backup; $released = $true; break } catch { Start-Sleep -Milliseconds 200 }
    }
    if (-not $released) { throw 'Work Host is still releasing files; retry shortly.' }
    $oldMoved = $true
  }
  New-Item -ItemType Directory -Path (Split-Path -Parent $install) -Force | Out-Null
  Move-Item -LiteralPath $stage -Destination $install
  $newInstalled = $true
  $cli = Join-Path $install 'work.exe'
  & $cli host start
  if ($LASTEXITCODE -ne 0) { throw 'Work Host failed to start; inspect work host logs.' }
  $filesCommitted = $true
  if ($oldMoved) { Remove-Item -LiteralPath $backup -Recurse -Force; $oldMoved = $false }
  Write-Host 'Host files installed. Git and AI CLIs use your existing Windows user installations.'
  Write-Host ('Management CLI: & "' + $cli + '" host status --json')
  & $cli host setup --config $Config
  if ($LASTEXITCODE -ne 0) { throw 'Setup is incomplete. Configuration was preserved; rerun this command or use work host configure / authorize / autostart enable.' }
} catch {
  if (-not $filesCommitted) {
    if ($newInstalled) {
      $newCLI = Join-Path $install 'work.exe'
      if (Test-Path -LiteralPath $newCLI) { & $newCLI host stop | Out-Null }
      Remove-Item -LiteralPath $install -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($oldMoved) { Move-Item -LiteralPath $backup -Destination $install; & (Join-Path $install 'work.exe') host start | Out-Null }
  }
  throw
} finally {
  Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
