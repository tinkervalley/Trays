param([string]$Installer)
$ErrorActionPreference='Stop'
if (!$env:RUNNER_TEMP) { throw 'Run in CI only' }
$env:ProgramFiles = Split-Path $Installer
Import-Module ScheduledTasks
# Validate the installer against the actual scheduler parameter sets without registering tasks.
function global:Register-ScheduledTask {
    param($TaskName,$Principal,$Action,$Trigger,$Settings,[switch]$Force)
    if ($Trigger.Count -ne 2 -or !$Principal -or !$Action -or !$Settings) { throw 'Invalid task' }
    $global:trayscount++
}
function global:Start-ScheduledTask {}
$global:trayscount=0

$target=Join-Path $env:ProgramFiles 'Trays\Sync.ps1'
function global:Invoke-RestMethod {
    param($Uri,$Headers,$Method,$Body,$ContentType,$TimeoutSec,$MaximumRedirection)
    if ($global:traysmode -eq 'offline') { throw 'Offline' }
    if ($global:traysmode -eq 'replay') { return $global:traysfirst }
    $reply=Microsoft.PowerShell.Utility\Invoke-RestMethod @PSBoundParameters
    if ($global:traysmode -eq 'tamper') { $reply.script='YWJj' }
    $global:trayslast=$reply
    return $reply
}
$global:traysmode='offline'
$failed=$false
try { & $Installer } catch { $failed=$true }
Write-Host "Offline test failed=$failed tasks=$global:trayscount file=$(Test-Path $target)"
if (!$failed -or $global:trayscount -or (Test-Path $target)) { throw 'Offline first install must fail closed' }
$global:traysmode='online'
& $Installer
$global:traysfirst=$global:trayslast
if ($global:trayscount -ne 2 -or !(Test-Path $target)) { throw "Expected agent and both tasks, got $global:trayscount tasks, file=$(Test-Path $target)" }
$original=Get-Content $target -Raw
if (!$original.Contains('http://127.0.0.1:18765/agent')) { throw 'Agent URL missing' }
& $Installer
if ($global:trayslast.script -or (Test-Path "$target.previous")) { throw 'Unchanged agent downloaded again' }
$old='# Earlier version'
[IO.File]::WriteAllText($target,$old)
foreach ($modeName in 'tamper','offline','replay') {
    $global:traysmode=$modeName
    & $Installer
    if ((Get-Content $target -Raw) -ne $old) { throw "Existing agent replaced during $modeName" }
}
$global:traysmode='online'
& $Installer
if ((Get-Content $target -Raw) -ne $original -or (Get-Content "$target.previous" -Raw) -ne $old) { throw 'Upgrade failed' }
Write-Host 'Windows bootstrap integration passed'
