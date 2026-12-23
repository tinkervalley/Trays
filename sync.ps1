param([ValidateSet('Computer','User')][string]$Scope)
$ErrorActionPreference = 'Stop'
$machine = $Scope -eq 'Computer'
# Existing startup GPOs register the original PowerShell action on every boot.
# Reconcile only our user action before the printer sync timer can return early.
function Update-TraysUserTask {
    $root = Join-Path $env:ProgramFiles 'Trays'
    $file = Join-Path $root 'Sync.ps1'
    if (!$PSCommandPath -or (Get-Item -LiteralPath $PSCommandPath).FullName -ne (Get-Item -LiteralPath $file).FullName) { return }
    $task = Get-ScheduledTask -TaskName 'Trays - User' -TaskPath '\' -ErrorAction Stop
    $launcher = Join-Path $root 'TraysUser-v1.exe'
    $old = $task.Actions[0]
    $ps = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $expected = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "{0}" -Scope User' -f $file
    if ($task.Actions.Count -ne 1 -or !$task.Principal.GroupId -or [string]$task.Principal.RunLevel -notin @('Limited','0')) { return }
    $managed = $old.Execute -eq $launcher -and !$old.Arguments
    if (!$managed -and !($old.Execute -eq $ps -and $old.Arguments -eq $expected)) { return }

    # Windows PowerShell 5.1 compiles this fixed GUI entry point once in Program Files.
    # It takes no command line input and only runs the adjacent user agent.
    if (![IO.File]::Exists($launcher)) {
        $source = @'
using System;
using System.Diagnostics;
using System.IO;

public static class TraysUser {
    public static int Main() {
        try {
            string file = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Sync.ps1");
            var start = new ProcessStartInfo {
                FileName = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"),
                Arguments = "-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File \"" + file + "\" -Scope User",
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using (var child = Process.Start(start)) {
                child.WaitForExit();
                return child.ExitCode;
            }
        } catch (Exception) { return 1; }
    }
}
'@
        $tmp = Join-Path $root ("TraysUser-" + [guid]::NewGuid().ToString('N') + ".exe")
        try {
            Add-Type -TypeDefinition $source -Language CSharp -OutputType WindowsApplication -OutputAssembly $tmp -ErrorAction Stop
            [IO.File]::Move($tmp,$launcher)
        } finally {
            if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
        }
    }
    if (!$managed) {
        $action = New-ScheduledTaskAction -Execute $launcher
        Set-ScheduledTask -TaskName 'Trays - User' -TaskPath '\' -Action $action -ErrorAction Stop | Out-Null
    }
}
if ($machine) {
    try { Update-TraysUserTask }
    catch { $taskWarning = "Could not update Trays - User launcher: $($_.Exception.Message)"; Write-Warning $taskWarning }
}

# A console-free parent must also start native tools without creating consoles.
function Read-TraysTool($name,$arguments) {
    $process = New-Object System.Diagnostics.Process
    try {
        $process.StartInfo.FileName = Join-Path ([Environment]::SystemDirectory) $name
        $process.StartInfo.Arguments = $arguments
        $process.StartInfo.UseShellExecute = $false
        $process.StartInfo.CreateNoWindow = $true
        $process.StartInfo.RedirectStandardOutput = $true
        [void]$process.Start()
        $output = $process.StandardOutput.ReadToEnd()
        $process.WaitForExit()
        if ($process.ExitCode -eq 0) { $output -split '\r?\n' | Where-Object { $_ } }
    } finally { $process.Dispose() }
}
$registry = if ($machine) { 'HKLM:\SOFTWARE\Trays' } else { 'HKCU:\SOFTWARE\Trays' }
if (!(Test-Path $registry)) { New-Item -Path $registry | Out-Null }
$last = Get-ItemProperty -Path $registry
# TRAYS_UPDATE_FUNCTIONS
# The computer and user tasks share this file. Only the computer task updates it.
# Check before the printer interval gate, even if the printer policy syncs daily.
if ($machine -and $PSCommandPath) {
    $root = Join-Path $env:ProgramFiles 'Trays'
    $file = Join-Path $root 'Sync.ps1'
    $now = [datetime]::UtcNow
    $elapsed = $now.Ticks - [long]$last.AgentChecked
    $updated = $false
    # Allow one minute of scheduling jitter so the sixth five-minute wake qualifies.
    if (($elapsed -lt 0 -or $elapsed -ge [timespan]::FromMinutes(29).Ticks) -and
        [IO.File]::Exists($file) -and
        (Get-Item -LiteralPath $PSCommandPath).FullName -eq (Get-Item -LiteralPath $file).FullName) {
        try {
            $server = 'TRAYS_ORIGIN'
            $headers = @{ Authorization = 'Bearer TRAYS_TOKEN' }
            $changed = Update-TraysAgent
            # Record only successful checks. A failed download retries at the next wake.
            Set-ItemProperty -Path $registry -Name AgentChecked -Value ($now.Ticks.ToString())
            $updated = $changed
        } catch {
            $updateWarning = "Agent update deferred: $($_.Exception.Message)"
            Write-Warning $updateWarning
        }
    }
    if ($updated) {
        # Continue this run with the newly verified copy and the same printer schedule.
        & $file -Scope Computer
        return
    }
}
$boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks
$session = if ($machine) { "$boot" } else { "$boot-$(Read-TraysTool 'whoami.exe' '/logonid' | Select-Object -Last 1)" }
if ($last.Session -eq $session -and [datetime]::UtcNow.Ticks -lt [long]$last.NextRun) { return }
$device = (Read-TraysTool 'dsregcmd.exe' '/status' | Select-String '^\s*DeviceId\s*:\s*([a-fA-F0-9-]+)' | Select-Object -First 1)
$id = if ($device) { $device.Matches[0].Groups[1].Value } else { '' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$report = @{
    agentVersion='TRAYS_AGENT_VERSION'
    host=$env:COMPUTERNAME; device=$id; user=$identity.Name
    scope=$(if ($machine) {'Computer'} else {$identity.User.Value})
    errors=@(); actions=@(); verified=@()
}
if ($updateWarning) { $report.actions += $updateWarning }
if ($taskWarning) { $report.actions += $taskWarning }
# Managed is optional until the first successful installation. Read the key
# as a whole because Get-ItemPropertyValue can throw for a missing value.
$store = 'HKLM:\SOFTWARE\Trays'
$records = @()
if (Test-Path -LiteralPath $store) {
    $raw = (Get-ItemProperty -LiteralPath $store).Managed
    if ($raw) { $records = @($raw | ConvertFrom-Json | ForEach-Object { $_ }) }
}
$observed = @{}
function Get-IppAddress($printer) {
    if ($printer.DriverName -ne 'Microsoft IPP Class Driver') { return }
    $port = [string]$printer.PortName
    if ($observed.ContainsKey($port)) { return $observed[$port] }
    $values = @($port, $printer.IppURL)
    if ($port -notmatch '^ipps?://') {
        try {
            $info = Get-PrinterPort -Name ([WildcardPattern]::Escape($port)) -ErrorAction Stop | Where-Object { $_.Name -eq $port }
            $values += @($info.IppURL, $info.DeviceURI, $info.PrinterHostAddress)
        } catch { } # Optional port metadata varies across Windows builds.
        try {
            $values += @(Get-PrinterProperty -PrinterName $printer.Name -ErrorAction Stop | Where-Object {
                $_.PropertyName -match '(^|[.:])((Ipp|Device|Printer)(Url|Uri)|printer-uri-supported)$'
            } | ForEach-Object { $_.Value })
        } catch { }
    }
    foreach ($value in $values) {
        if ($value -is [string] -and $value -match '^ipps?://[^/@?#\s]+/[^?#\s]*$') {
            $observed[$port] = $value
            return $value
        }
    }
    $observed[$port] = $null
}
function Get-Receipt($printer) {
    if ($printer.DriverName -ne 'Microsoft IPP Class Driver' -or !$printer.PortName) { return }
    $match = @($records | Where-Object { $_.name -eq $printer.Name -and $_.port -eq $printer.PortName })
    if ($match.Count -eq 1) { return $match[0].url }
}
function Test-Queue($printer,$q) {
    if (!$printer -or $printer.DriverName -ne 'Microsoft IPP Class Driver') { return $false }
    $url = Get-IppAddress $printer
    if (!$url) { $url = Get-Receipt $printer }
    if (!$url) { return $false }
    return (($url -creplace '^(ipps?://[^/]+):631/', '$1/') -ceq ($q.url -creplace '^(ipps?://[^/]+):631/', '$1/'))
}
function Read-Inventory {
    Get-Printer | Where-Object {
        ($machine -and $_.Type -eq 'Local') -or (!$machine -and $_.Type -eq 'Connection')
    } | ForEach-Object {
        @{name=[string]$_.Name; port=[string]$_.PortName; driver=[string]$_.DriverName
          observedUrl=(Get-IppAddress $_); installedUrl=(Get-Receipt $_)}
    }
}
function Send-Inventory($phase) {
    $report.phase = $phase
    try { $report.printers = @(Read-Inventory) }
    catch {
        if (!$machine) { throw }
        $report.inventoryFailed = $true
        $report.printers = @()
        if ($phase -eq 'before') { $report.errors += "Cannot read printer inventory: $($_.Exception.Message)" }
        else { $report.errors += "Cannot refresh printer inventory: $($_.Exception.Message)" }
    }
    $json = $report | ConvertTo-Json -Depth 6 -Compress
    if ($phase -eq 'before') { $script:requestBytes = [Text.Encoding]::UTF8.GetBytes($json) }
    Invoke-RestMethod -Method Post -Uri 'TRAYS_ORIGIN/agent' -MaximumRedirection 0 -Headers @{Authorization='Bearer TRAYS_TOKEN'} -Body ([Text.Encoding]::UTF8.GetBytes($json)) -ContentType 'application/json' -TimeoutSec 45
}
function Test-IppDriver {
    $report.spooler = [string](Get-Service -Name Spooler -ErrorAction Stop).Status
    if ($report.spooler -ne 'Running') { throw "Print Spooler is $($report.spooler)." }
    # Enumerate so an access or spooler failure is never mistaken for a missing driver.
    $found = @(Get-PrinterDriver -ErrorAction Stop | Where-Object { $_.Name -eq 'Microsoft IPP Class Driver' })
    if ($found.Count) { $report.ippDriver = 'Registered'; return $true }
    $report.ippDriver = 'Missing'
    return $false
}
if ($machine) {
    $report.repairNonce = [guid]::NewGuid().ToString('N')
    $report.driverCheck = 1
}
$plan = Send-Inventory 'before'
$repairs = @()
if ($machine -and $plan.repair) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $rsa = [Security.Cryptography.RSA]::Create()
    try {
        $digest = [Convert]::ToBase64String($sha.ComputeHash($script:requestBytes))
        $payload = [string]$plan.repair.payload
        $data = [Text.Encoding]::ASCII.GetBytes("Trays-Repair-v1:${digest}:$payload")
        $rsa.FromXmlString('TRAYS_PUBLIC_KEY')
        if (!$rsa.VerifyData($data, [Convert]::FromBase64String($plan.repair.signature), [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)) {
            throw 'Invalid reinstall authorization. Refresh the computer agent.'
        }
        $repairs = @([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json | ForEach-Object { $_ })
    } catch { $report.errors += $_.Exception.Message }
    finally { $sha.Dispose(); $rsa.Dispose() }
}
$report.revision = $plan.revision
if ($machine) {
    $manual = @($repairs | Where-Object { $_.driverOnly -eq $true }).Count -gt 0
    $report.ippDriver = 'Unknown'
    $report.spooler = 'Unknown'
    try {
        if ($manual) { $report.driverResult = 'Failed' }
        if (Test-IppDriver) {
            if ($manual) {
                $report.driverResult = 'Already registered'
                $report.actions += 'Microsoft IPP Class Driver already registered.'
            }
        } elseif ($manual -or ($plan.desired.Count -and !$report.inventoryFailed)) {
            $report.driverResult = 'Failed'
            Add-PrinterDriver -Name 'Microsoft IPP Class Driver' -ErrorAction Stop
            if (!(Test-IppDriver)) { throw 'Windows did not register the driver.' }
            $report.driverResult = 'Registered'
            $report.actions += 'Registered Microsoft IPP Class Driver.'
        }
    } catch {
        $report.errors += "Microsoft IPP Class Driver check or repair failed. Printer changes paused. $($_.Exception.Message)"
    }
    if ($report.inventoryFailed -or $report.ippDriver -ne 'Registered' -or $report.errors.Count) {
        $plan.desired = @()
        $plan.remove = @()
    }
}
function Find-Queue($name) {
    Get-Printer | Where-Object { $_.Name -eq $name -and $_.Type -eq 'Local' } | Select-Object -First 1
}
foreach ($q in $plan.desired) {
    try {
        $p = Find-Queue $q.name
        $repair = @($repairs | Where-Object { $_.name -eq $q.name -and $_.url -ceq $q.url })
        if ($machine -and $p -and $repair.Count -eq 1 -and !(Test-Queue $p $q)) {
            $target = $repair[0]
            if ($p.DriverName -ne 'Microsoft IPP Class Driver' -or $p.DriverName -ne $target.driver -or !$p.PortName -or $p.PortName -ne $target.port) {
                throw 'Reinstall skipped because the queue changed.'
            }
            if ($p.Shared) { throw 'Reinstall skipped because this printer is shared.' }
            if (@(Get-PrintJob -PrinterName ([WildcardPattern]::Escape($p.Name)) -ErrorAction Stop).Count) {
                throw 'Reinstall skipped because jobs are pending. Queue another repair after printing finishes.'
            }
            Remove-Printer -InputObject $p -Confirm:$false -ErrorAction Stop
            $observed.Remove([string]$p.PortName)
            $p = Find-Queue $q.name
            if ($p) { throw 'Reinstall stopped because the old queue is still present.' }
            $report.actions += "Removed $($q.name) for reinstall"
        }
        if (!$p) {
            Add-Printer -Name $q.name -IppURL $q.url
            $p = Find-Queue $q.name
            if (!$p -or $p.DriverName -ne 'Microsoft IPP Class Driver') { throw 'Windows did not confirm the requested IPP queue.' }
            if (!$p.PortName) { throw 'Waiting for Windows to assign a port.' }
            $entries = @($records | Where-Object { $_.name -ne $q.name })
            $entries += @{name=$q.name; url=$q.url; port=[string]$p.PortName}
            Set-ItemProperty -Path $registry -Name Managed -Value (ConvertTo-Json -InputObject $entries -Compress)
            $records = $entries
            $report.actions += "Installed $($q.name)"
        }
        if (!(Test-Queue $p $q)) {
            if ($p.DriverName -ne 'Microsoft IPP Class Driver') { throw "Different driver on port '$($p.PortName)'. Queue preserved." }
            if (Get-IppAddress $p) { throw 'Windows reports a different IPP address. Queue preserved.' }
            if (Get-Receipt $p) { throw 'The saved installation address differs from the assignment. Queue preserved.' }
            throw "Queue preserved. Windows returned port '$($p.PortName)' without an IPP address and Trays has no installation record. Cleanup paused."
        }
        $report.verified += $q.url
    } catch { $report.errors += "$($q.name) - $($_.Exception.Message)" }
}
# A report from the server alone never authorizes removing user connections.
if (!$machine -and $plan.remove.Count) {
    try {
        if (!(Test-IppDriver)) { throw 'Microsoft IPP Class Driver missing.' }
    } catch { $report.errors += "User cleanup paused. $($_.Exception.Message)" }
    if (!$plan.assigned.Count) { $report.errors += 'No replacement assigned.' }
    foreach ($q in $plan.assigned) {
        if (!(Test-Queue (Find-Queue $q.name) $q)) {
            $report.errors += "Cleanup paused. Verify $($q.name) on this computer first."
        }
    }
}
if (!$plan.repair -and !$report.errors.Count -and (!$machine -or $report.verified.Count -gt 0)) {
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
