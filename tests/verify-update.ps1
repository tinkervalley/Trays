param([string]$Installer)
$ErrorActionPreference='Stop'
if (!$env:RUNNER_TEMP) { throw 'Run in CI only' }
$env:ProgramFiles = (Get-Item -LiteralPath (Split-Path $Installer)).FullName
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
if ($original -notmatch "agentVersion='[0-9a-f]{10}'") { throw 'Agent build version missing' }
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

# Exercise the signed agent's migration before the early interval return.
# The scheduler is mocked, but task definitions, compiler and launched process are real.
$global:traysUserTask = [pscustomobject]@{
    Principal = New-ScheduledTaskPrincipal -GroupId 'S-1-5-32-545' -RunLevel Limited
    Actions = @(New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "{0}" -Scope User' -f $target))
}
$originalAction = $global:traysUserTask.Actions
$global:traysUpdates = 0
function global:Get-ScheduledTask { param($TaskName,$TaskPath) if ($TaskName -ne 'Trays - User' -or $TaskPath -ne '\') { throw 'Unexpected task' }; $global:traysUserTask }
function global:Set-ScheduledTask { param($TaskName,$TaskPath,$Action) if ($TaskName -ne 'Trays - User' -or $TaskPath -ne '\') { throw 'Unexpected task' }; $global:traysUserTask.Actions=@($Action); $global:traysUpdates++ }
$bootTime = [datetime]::UtcNow
function Get-CimInstance { @{LastBootUpTime=$bootTime} }
$global:agentChecked = 0
function Get-ItemProperty { @{Session="$($bootTime.Ticks)";NextRun=[datetime]::MaxValue.Ticks;AgentChecked=$global:agentChecked} }
function Set-ItemProperty {
    param($Path,$Name,$Value)
    if ($Name -ne 'AgentChecked' -or $Path -ne 'HKLM:\SOFTWARE\Trays') { throw 'Unexpected registry write' }
    $global:agentChecked = [long]$Value
}
function Test-Path { $true }
& $target -Scope Computer
$launcher = Join-Path $env:ProgramFiles 'Trays\TraysUser-v1.exe'
if ($global:traysUpdates -ne 1 -or $global:traysUserTask.Actions[0].Execute -ne $launcher) { throw "User action was not migrated: changes=$global:traysUpdates, principal=$($global:traysUserTask.Principal | Out-String), action=$($global:traysUserTask.Actions | Out-String)" }
& $target -Scope Computer
if ($global:traysUpdates -ne 1) { throw 'Rewrote migrated action' }
$global:traysUserTask.Actions=$originalAction
& $target -Scope Computer
if ($global:traysUpdates -ne 2) { throw 'Failed to migrate again after startup GPO' }
# The printer sync is still gated. The independent SYSTEM timer must update anyway.
if (!$global:agentChecked -or $global:trayslast.script) { throw 'First scheduled check failed' }
$stale = $original + "`r`n# Older build"
[IO.File]::WriteAllText($target,$stale)
$global:agentChecked = [datetime]::UtcNow.AddMinutes(-25).Ticks
& $target -Scope Computer
if ([IO.File]::ReadAllText($target) -ne $stale) { throw 'Updated before due' }
$global:agentChecked = [datetime]::UtcNow.AddMinutes(-30).Ticks
$prior = $global:agentChecked
foreach ($modeName in 'tamper','offline','replay') {
    $global:traysmode=$modeName
    & $target -Scope Computer
    if ([IO.File]::ReadAllText($target) -ne $stale -or $global:agentChecked -ne $prior) { throw "Failed scheduled update handling: $modeName" }
}
$global:traysmode='online'
& $target -Scope Computer
if ([IO.File]::ReadAllText($target) -ne $original -or [IO.File]::ReadAllText("$target.previous") -ne $stale -or $global:agentChecked -le $prior) { throw 'Scheduled agent update failed' }
Write-Host 'Independent scheduled update and retry passed'
$agentBytes = [IO.File]::ReadAllBytes($launcher)
$pe = [BitConverter]::ToInt32($agentBytes,60)
if ([BitConverter]::ToUInt16($agentBytes,$pe+92) -ne 2) { throw 'Expected Windows GUI subsystem' }
[IO.File]::WriteAllText($target,@'
param($Scope)
if ($Scope -ne 'User') { exit 4 }
Add-Type -Namespace TraysTest -Name Console -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow();'
if ([TraysTest.Console]::GetConsoleWindow() -ne [IntPtr]::Zero) { exit 5 }
exit 37
'@)
$process=[Diagnostics.Process]::Start($launcher)
if (!$process.WaitForExit(30000) -or $process.ExitCode -ne 37) { throw "Windowless user sync test failed: $($process.ExitCode)" }
Write-Host 'User task migration and console-free PowerShell passed'
