# Run on a fresh Windows runner. The updater deliberately installs and
# relaunches twice, with a path containing spaces on the second run.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Wait-TheOnlySSHWindow([string]$Directory) {
    $binary = Join-Path $Directory 'the-only-ssh.exe'
    $deadline = (Get-Date).AddSeconds(60)
    do {
        $app = Get-Process -Name the-only-ssh -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -eq $binary -and $_.MainWindowHandle -ne 0 } |
            Select-Object -First 1
        if ($app) {
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
            $condition = [System.Windows.Automation.PropertyCondition]::new(
                [System.Windows.Automation.AutomationElement]::NameProperty, 'New Connection')
            if ($window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
                return $app
            }
        }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    throw "No rendered WebView2 welcome screen at $binary"
}

$setup = (Get-Item 'src-tauri/target/release/bundle/nsis/*-setup.exe').FullName
$first = Join-Path $env:RUNNER_TEMP 'The Only SSH'
$second = Join-Path $env:RUNNER_TEMP 'Updated The Only SSH'
$installer = Start-Process -FilePath $setup -ArgumentList "/S /D=$first" -PassThru
if (-not $installer.WaitForExit(90000) -or $installer.ExitCode -ne 0) {
    throw 'Initial NSIS installation failed'
}
$initial = Wait-TheOnlySSHWindow $first
$initial.CloseMainWindow() | Out-Null
if (-not $initial.WaitForExit(15000)) { throw 'Initial app did not close' }

$data = Join-Path $env:APPDATA 'The Only SSH'
New-Item -ItemType Directory -Force -Path $data | Out-Null
$hostsFile = Join-Path $data 'hosts.json'
Set-Content -Path $hostsFile -Value '[]' -Encoding utf8NoBOM
$before = (Get-FileHash $hostsFile).Hash
node tests/native-update.mjs $setup $second
if ($LASTEXITCODE -ne 0) { throw 'Signed update failed' }
$updated = Wait-TheOnlySSHWindow $second
if (Test-Path (Join-Path $first 'the-only-ssh.exe')) { throw 'Old installation still present' }
if ((Get-FileHash $hostsFile).Hash -ne $before) { throw 'Host data changed during update' }
$updated.CloseMainWindow() | Out-Null
if (-not $updated.WaitForExit(15000)) { throw 'Updated app did not close' }
