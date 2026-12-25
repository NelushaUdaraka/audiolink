# Lets the installed AudioLink find a newer version on a local server, answers
# "Update now" and checks that it installs the update and opens again.
# Run it after test-installer-update.ps1, which leaves this version installed.
$ErrorActionPreference = 'Stop'

$next = '99.0.0'
$url = 'http://127.0.0.1:8099'
npx electron-builder build --win --publish never "-c.extraMetadata.version=$next" '-c.directories.output=dist-next'
if ($LASTEXITCODE -ne 0) { throw 'The newer version was not built' }
# The update file names the installer as GitHub does, with dashes for spaces.
Copy-Item "dist-next/AudioLink Setup $next.exe" "dist-next/AudioLink-Setup-$next.exe"
Get-Content dist-next/latest.yml

$dir = Join-Path $env:LOCALAPPDATA 'Programs/AudioLink'
Set-Content (Join-Path $dir 'resources/app-update.yml') "provider: generic`nurl: $url`nupdaterCacheDirName: audiolink-updater`n"

function Get-Version {
  (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' |
    Where-Object { $_.DisplayName -like 'AudioLink*' }).DisplayVersion
}
"Installed first: $(Get-Version)"

$server = Start-Process python -ArgumentList '-m', 'http.server', '8099', '--bind', '127.0.0.1', '--directory', 'dist-next' -PassThru
try {
  $first = Start-Process (Join-Path $dir 'AudioLink.exe') -PassThru
  $shell = New-Object -ComObject WScript.Shell
  $answered = $false
  $updated = $false
  foreach ($i in 1..90) {
    Start-Sleep -Seconds 1
    if (-not $answered -and $shell.AppActivate('AudioLink update')) {
      Start-Sleep -Milliseconds 500
      if ((Get-Version) -eq $next) { throw 'AudioLink updated without asking' }
      $shell.SendKeys('{ENTER}') # "Update now" is the default button
      'Answered the update question'
      $answered = $true
    }
    if ((Get-Version) -eq $next) { $updated = $true; break }
  }
  if (-not $answered) { throw 'AudioLink did not ask to update' }
  if (-not $updated) { throw 'The update was not installed' }
  "Installed now: $(Get-Version)"

  $app = $null
  foreach ($i in 1..30) {
    Start-Sleep -Seconds 1
    $app = Get-Process AudioLink -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $first.Id } | Select-Object -First 1
    if ($app -and $app.MainModule.FileVersionInfo.ProductVersion -like "$next*") { break }
    $app = $null
  }
  if (-not $app) { throw 'AudioLink did not open after the update' }
  'AudioLink opened again after the update'
} finally {
  Stop-Process -Id $server.Id -Force
  Get-Process AudioLink -ErrorAction SilentlyContinue | Stop-Process -Force
}
