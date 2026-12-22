$ErrorActionPreference = 'Stop'
# Exercise the generated client against an in-memory printer inventory.
function Get-CimInstance { @{LastBootUpTime=(Get-Date)} }
function dsregcmd { ' DeviceId : abc' }
function Get-ItemProperty { @{} }
function Set-ItemProperty {}
function Test-Path { $true }
function Get-Printer { $script:inventory }
function Remove-Printer { param($InputObject,[switch]$Confirm) $script:removed=$InputObject.Name }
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
if ($script:removed -ne 'Old' -or $script:result.verified.Count -ne 1) { throw 'Verified deployment failed' }
$script:removed=$null
$script:inventory[0].DriverName='Other'
& $run -Scope Computer
if ($script:removed -or !$script:result.errors.Count) { throw 'Mismatch should preserve extras' }
