# Installs the released 0.13.0, runs the new setup the way a user does, answers
# "Yes" to its update question and checks that AudioLink was updated and opened.
$ErrorActionPreference = 'Stop'

$new = Get-ChildItem dist/AudioLink*Setup*.exe | Select-Object -First 1
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$old = Join-Path $env:RUNNER_TEMP 'AudioLink-Setup-0.13.0.exe'
Invoke-WebRequest 'https://github.com/NelushaUdaraka/audiolink/releases/download/v0.13.0/AudioLink-Setup-0.13.0.exe' -OutFile $old
# Compare with the published checksum, so a broken download is not mistaken for a broken setup.
$published = (Invoke-RestMethod 'https://api.github.com/repos/NelushaUdaraka/audiolink/releases/tags/v0.13.0').assets |
  Where-Object { $_.name -eq 'AudioLink-Setup-0.13.0.exe' }
$hash = 'sha256:' + (Get-FileHash $old -Algorithm SHA256).Hash.ToLower()
"Downloaded 0.13.0: $((Get-Item $old).Length) of $($published.size) bytes, $hash"
if ($published.digest -and $published.digest -ne $hash) { throw "The download is broken, expected $($published.digest)" }
$first = Start-Process $old -ArgumentList '/S', '/currentuser' -Wait -PassThru
"Setup of 0.13.0 ended with code $($first.ExitCode)"
# The published 0.13.0 setup now and then crashes here with an access violation.
# It only prepares this test, so it gets one more try. The new setup never does.
if ($first.ExitCode -eq -1073741819) {
  $first = Start-Process $old -ArgumentList '/S', '/currentuser' -Wait -PassThru
  "It crashed. The second try ended with code $($first.ExitCode)"
}

function Get-Installed {
  Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like 'AudioLink*' }
}
"Installed first: $((Get-Installed).DisplayVersion)"
if ((Get-Installed).DisplayVersion -ne '0.13.0') { throw 'The old version was not installed' }

$setup = Start-Process $new.FullName -PassThru
$shell = New-Object -ComObject WScript.Shell
$answered = $false
foreach ($i in 1..60) {
  Start-Sleep -Seconds 1
  $setup.Refresh()
  if (-not $answered -and $setup.MainWindowHandle -ne 0) {
    "Question window: $($setup.MainWindowTitle)"
    [void]$shell.AppActivate($setup.Id)
    Start-Sleep -Milliseconds 500
    $shell.SendKeys('{ENTER}') # "Yes" is the default button
    $answered = $true
  }
  if ($setup.HasExited) { break }
}
if (-not $answered) { throw 'Setup did not ask to update' }
if (-not $setup.HasExited) { throw 'Setup did not finish' }

$installed = Get-Installed
"Installed now: $($installed.DisplayVersion)"
if ($installed.DisplayVersion -ne $version) { throw "Expected $version" }
Start-Sleep -Seconds 5
$app = Get-Process AudioLink -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $app) { throw 'AudioLink did not open after the update' }
"AudioLink opened from $($app.Path)"
$helper = Join-Path (Split-Path $app.Path) 'resources/capture-helper/capture-helper.exe'
if (-not (Test-Path $helper)) { throw 'The capture helper is missing from the installed app' }
& $helper list
Get-Process AudioLink | Stop-Process -Force
