$ErrorActionPreference = 'Stop'
# Exercise the generated client against an in-memory printer inventory.
function Get-CimInstance { @{LastBootUpTime=(Get-Date)} }
function dsregcmd { ' DeviceId : abc' }
function Get-ItemProperty { $script:reg }
function Get-ItemPropertyValue { throw 'Property Managed does not exist' }
function Get-PrinterProperty {}
function Get-PrinterPort {}
$script:reg=@{}
function Set-ItemProperty { param($Path,$Name,$Value) if ($Name -eq "Managed") { $script:reg.Managed=$Value } }
function Test-Path { $true }
function Get-Printer { $script:inventory }
function Remove-Printer { param($InputObject,[switch]$Confirm) $script:removed=$InputObject.Name; $script:inventory=@($script:inventory | Where-Object { $_.Name -ne $script:removed }) }
function Add-Printer { throw 'Duplicate add' }
function Invoke-RestMethod {
    param($Body)
    $data = [Text.Encoding]::UTF8.GetString($Body) | ConvertFrom-Json
    if ($data.phase -eq 'before') {
        return @{desired=@(@{name='Office';url='ipp://trays:631/printers/demo'});revision=1;interval=30;remove=@(@{name='Old';driver='Legacy';port='USB'})}
    }
    $script:result=$data
}
$script:inventory=@([pscustomobject]@{Name='Office';Type='Local';DriverName='Microsoft IPP Class Driver';PortName='ipp://trays:631/printers/demo'},
    [pscustomobject]@{Name='Old';Type='Local';DriverName='Legacy';PortName='USB'})
$run=[scriptblock]::Create((Get-Content sync.ps1 -Raw))
& $run -Scope Computer
if ($script:removed -ne 'Old' -or $script:result.verified.Count -ne 1 -or $script:result.errors.Count) { throw 'Verified deployment failed' }
$script:inventory += [pscustomobject]@{Name='Old';Type='Local';DriverName='Legacy';PortName='USB'}
$script:removed=$null
$script:inventory[0].DriverName='Other'
& $run -Scope Computer
if ($script:removed -or !$script:result.errors.Count) { throw 'Mismatch should preserve extras' }
# A missing Managed property must not break the first installation.
$script:inventory=@($script:inventory[1])
function Add-Printer {
    param($Name,$IppURL)
    $script:inventory += [pscustomobject]@{Name=$Name;Type='Local';DriverName='Microsoft IPP Class Driver';PortName='IPP-opaque'}
}
& $run -Scope Computer
if (!$script:reg.Managed -or $script:result.errors.Count -or $script:removed -ne 'Old' -or $script:result.printers[0].installedUrl -ne 'ipp://trays:631/printers/demo') { throw 'First install failed' }
& $run -Scope Computer
if ($script:result.verified.Count -ne 1) { throw 'Saved receipt not reused' }
$script:inventory[0] | Add-Member NoteProperty IppURL 'ipp://another/printers/demo'
& $run -Scope Computer
if ($script:result.verified.Count -or !$script:result.errors.Count) { throw 'Conflicting live URL was ignored' }
$script:reg=@{}
$script:inventory[0].IppURL=$null
& $run -Scope Computer
if (!$script:result.errors.Count -or $script:result.verified.Count) { throw 'Unidentified queue treated as a match' }
function Get-PrinterPort { [pscustomobject]@{ Name='IPP-opaque'; DeviceURI='ipp://trays/printers/demo' } }
& $run -Scope Computer
if ($script:result.verified.Count -ne 1 -or !$script:result.printers[0].observedUrl) { throw 'Live port verification failed' }
# Validate the installer against the actual scheduler parameter sets without registering tasks.
function Register-ScheduledTask {
    param($TaskName,$Principal,$Action,$Trigger,$Settings,[switch]$Force)
    if ($Trigger.Count -ne 2 -or !$Principal -or !$Action -or !$Settings) { throw 'Invalid task' }
    $script:count++
}
function Start-ScheduledTask {}
$script:count=0
$env:ProgramFiles = $env:RUNNER_TEMP
if (!$env:ProgramFiles) { throw 'Run installer smoke in CI only' }
$scriptText=(Get-Content bootstrap.ps1 -Raw).Replace('CLIENT_DATA',[Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path sync.ps1).Path)))
& ([scriptblock]::Create($scriptText))
if ($script:count -ne 2) { throw 'Expected both tasks' }
