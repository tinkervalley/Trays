#Requires -RunAsAdministrator
# Trays computer startup script. The pinned public key authenticates updates.
$ErrorActionPreference = 'Stop'
$server = 'TRAYS_ORIGIN'
$headers = @{ Authorization = 'Bearer TRAYS_TOKEN' }
$root = Join-Path $env:ProgramFiles 'Trays'
New-Item -ItemType Directory -Path $root -Force | Out-Null
$file = Join-Path $root 'Sync.ps1'

# TRAYS_UPDATE_FUNCTIONS
try { if (Update-TraysAgent) { Write-Output 'Trays agent installed or updated.' } } catch {
    if (![IO.File]::Exists($file)) { throw }
    Write-Warning "Trays update skipped. Keeping the existing agent. $($_.Exception.Message)"
}
$exe = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
foreach ($scope in 'Computer','User') {
    $action = New-ScheduledTaskAction -Execute $exe -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "{0}" -Scope {1}' -f $file,$scope)
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -MultipleInstances IgnoreNew
    if ($scope -eq 'Computer') {
        $account = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
        $trigger = New-ScheduledTaskTrigger -AtStartup
    } else {
        $account = New-ScheduledTaskPrincipal -GroupId 'S-1-5-32-545' -RunLevel Limited
        $trigger = New-ScheduledTaskTrigger -AtLogOn
    }
    $timer = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 5)
    Register-ScheduledTask -TaskName "Trays - $scope" -Principal $account -Action $action -Trigger @($trigger,$timer) -Settings $settings -Force | Out-Null
}
Start-ScheduledTask -TaskName 'Trays - Computer'
