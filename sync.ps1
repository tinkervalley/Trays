param([ValidateSet('Computer','User')][string]$Scope)
$ErrorActionPreference = 'Stop'
$machine = $Scope -eq 'Computer'
$registry = if ($machine) { 'HKLM:\SOFTWARE\Trays' } else { 'HKCU:\SOFTWARE\Trays' }
if (!(Test-Path $registry)) { New-Item -Path $registry | Out-Null }
$last = Get-ItemProperty -Path $registry
$boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks
$session = if ($machine) { "$boot" } else { "$boot-$(whoami /logonid | Select-Object -Last 1)" }
if ($last.Session -eq $session -and [datetime]::UtcNow.Ticks -lt [long]$last.NextRun) { return }
$device = (dsregcmd /status | Select-String '^\s*DeviceId\s*:\s*([a-fA-F0-9-]+)' | Select-Object -First 1)
$id = if ($device) { $device.Matches[0].Groups[1].Value } else { '' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$report = @{
    host=$env:COMPUTERNAME; device=$id; user=$identity.Name
    scope=$(if ($machine) {'Computer'} else {$identity.User.Value})
    errors=@(); actions=@(); verified=@()
}
function Read-Inventory {
    Get-Printer | Where-Object {
        ($machine -and $_.Type -eq 'Local') -or (!$machine -and $_.Type -eq 'Connection')
    } | ForEach-Object {
        @{name=[string]$_.Name; port=[string]$_.PortName; driver=[string]$_.DriverName}
    }
}
function Send-Inventory($phase) {
    $report.phase = $phase
    $report.printers = @(Read-Inventory)
    $json = $report | ConvertTo-Json -Depth 6 -Compress
    Invoke-RestMethod -Method Post -Uri 'TRAYS_ORIGIN/agent' -MaximumRedirection 0 -Headers @{Authorization='Bearer TRAYS_TOKEN'} -Body ([Text.Encoding]::UTF8.GetBytes($json)) -ContentType 'application/json' -TimeoutSec 45
}
$plan = Send-Inventory 'before'
$report.revision = $plan.revision
function Find-Queue($name) {
    Get-Printer | Where-Object { $_.Name -eq $name -and $_.Type -eq 'Local' } | Select-Object -First 1
}
function Test-Queue($printer,$q) {
    $store = 'HKLM:\SOFTWARE\Trays'
    if (!$printer -or $printer.DriverName -ne 'Microsoft IPP Class Driver') { return $false }
    if ($printer.PortName -eq $q.url) { return $true }
    $record = Get-ItemPropertyValue -Path $store -Name Managed -ErrorAction SilentlyContinue
    if (!$record) { return $false }
    $match = @($record | ConvertFrom-Json | ForEach-Object { $_ } | Where-Object {
        $_.name -eq $q.name -and $_.url -ceq $q.url -and $_.port -eq $printer.PortName
    })
    return ($match.Count -eq 1)
}
foreach ($q in $plan.desired) {
    try {
        $p = Find-Queue $q.name
        if (!$p) {
            Add-Printer -Name $q.name -IppURL $q.url
            $p = Find-Queue $q.name
            if (!$p -or $p.DriverName -ne 'Microsoft IPP Class Driver') { throw 'Windows did not confirm the requested IPP queue.' }
            $record = Get-ItemPropertyValue -Path $registry -Name Managed -ErrorAction SilentlyContinue
            $entries = @($record | Where-Object { $_ } | ConvertFrom-Json | ForEach-Object { $_ } | Where-Object { $_.name -ne $q.name })
            $entries += @{name=$q.name; url=$q.url; port=$p.PortName}
            Set-ItemProperty -Path $registry -Name Managed -Value (ConvertTo-Json -InputObject $entries -Compress)
            $report.actions += "Installed $($q.name)"
        }
        if (!(Test-Queue $p $q)) { throw 'Name in use. Check the existing IPP port and driver. Queue preserved.' }
        $report.verified += $q.url
    } catch { $report.errors += "$($q.name) - $($_.Exception.Message)" }
}
# A report from the server alone never authorizes removing user connections.
if (!$machine -and $plan.remove.Count) {
    if (!$plan.assigned.Count) { $report.errors += 'No replacement assigned.' }
    foreach ($q in $plan.assigned) {
        if (!(Test-Queue (Find-Queue $q.name) $q)) {
            $report.errors += "Cleanup paused. Verify $($q.name) on this computer first."
        }
    }
}
if (!$report.errors.Count -and (!$machine -or $report.verified.Count -gt 0)) {
    foreach ($p in $plan.remove) {
        try {
            $current = @(Get-Printer | Where-Object {
                $_.Name -eq $p.name -and $_.DriverName -eq $p.driver -and $_.PortName -eq $p.port -and
                (($_.Type -eq 'Local' -and $machine) -or ($_.Type -eq 'Connection' -and !$machine))
            })
            if ($current.Count -ne 1) { throw 'Inventory changed. Removal deferred.' }
            Remove-Printer -InputObject $current[0] -Confirm:$false
            if (@(Read-Inventory | Where-Object { $_.name -eq $p.name }).Count) { throw 'Queue still present after removal.' }
            $report.actions += "Removed $($p.name)"
        } catch { $report.errors += "$($p.name) - $($_.Exception.Message)" }
    }
}
Send-Inventory 'after' | Out-Null
Set-ItemProperty -Path $registry -Name Session -Value $session
Set-ItemProperty -Path $registry -Name NextRun -Value ([datetime]::UtcNow.AddMinutes([int]$plan.interval - 1).Ticks.ToString())
