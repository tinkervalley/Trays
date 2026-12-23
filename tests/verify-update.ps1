param([string]$Installer)
$ErrorActionPreference='Stop'
if (!$env:RUNNER_TEMP) { throw 'Run in CI only' }
$env:ProgramFiles = Split-Path $Installer
# Validate the installer against the actual scheduler parameter sets without registering tasks.
function Register-ScheduledTask {
    param($TaskName,$Principal,$Action,$Trigger,$Settings,[switch]$Force)
    if ($Trigger.Count -ne 2 -or !$Principal -or !$Action -or !$Settings) { throw 'Invalid task' }
    $script:count++
}
function Start-ScheduledTask {}
$script:count=0

$target=Join-Path $env:ProgramFiles 'Trays\Sync.ps1'
function Invoke-RestMethod {
    param($Uri,$Headers,$Method,$Body,$ContentType,$TimeoutSec,$MaximumRedirection)
    if ($script:mode -eq 'offline') { throw 'Offline' }
    if ($script:mode -eq 'replay') { return $script:first }
    $reply=Microsoft.PowerShell.Utility\Invoke-RestMethod @PSBoundParameters
    if ($script:mode -eq 'tamper') { $reply.script='YWJj' }
    $script:last=$reply
    return $reply
}
$script:mode='offline'
$failed=$false
try { & $Installer } catch { $failed=$true }
if (!$failed -or $script:count -or (Test-Path $target)) { throw 'Offline first install must fail closed' }
$script:mode='online'
& $Installer
$script:first=$script:last
if ($script:count -ne 2 -or !(Test-Path $target)) { throw 'Expected agent and both tasks' }
$original=Get-Content $target -Raw
if (!$original.Contains('http://127.0.0.1:18765/agent')) { throw 'Agent URL missing' }
& $Installer
if ($script:last.script -or (Test-Path "$target.previous")) { throw 'Unchanged agent downloaded again' }
$old='# Earlier version'
[IO.File]::WriteAllText($target,$old)
foreach ($modeName in 'tamper','offline','replay') {
    $script:mode=$modeName
    & $Installer
    if ((Get-Content $target -Raw) -ne $old) { throw "Existing agent replaced during $modeName" }
}
$script:mode='online'
& $Installer
if ((Get-Content $target -Raw) -ne $original -or (Get-Content "$target.previous" -Raw) -ne $old) { throw 'Upgrade failed' }
Write-Host 'Windows bootstrap integration passed'
