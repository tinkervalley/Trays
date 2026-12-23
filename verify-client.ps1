$ErrorActionPreference = 'Stop'
# Exercise the generated client against an in-memory printer inventory.
function Get-CimInstance { @{LastBootUpTime=(Get-Date)} }

function Get-ItemProperty { $script:reg }
function Get-ItemPropertyValue { throw 'Property Managed does not exist' }
function Get-Service { @{Status=$script:serviceStatus} }
$script:serviceStatus='Running'
function Get-PrinterDriver { if (!$script:missing) { @{Name='Microsoft IPP Class Driver'} } }
function Add-PrinterDriver {
    param($Name)
    if ($Name -ne 'Microsoft IPP Class Driver') { throw 'Unexpected driver' }
    $script:attempts++
    if (!$script:failRegistration) { $script:missing=$false }
}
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
        $response = @{desired=@(@{name='Office';url='ipp://trays:631/printers/demo'});revision=1;interval=30;remove=@(@{name='Old';driver='Legacy';port='USB'})}
        if ($script:issue) {
            $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('[{"name":"Office","url":"ipp://trays:631/printers/demo","port":"IPP-opaque","driver":"Microsoft IPP Class Driver"}]'))
            if ($script:issue -eq 'driver') {
                $response.desired=@()
                $encoded=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('[{"driverOnly":true}]'))
            }
            $digest = [Convert]::ToBase64String([Security.Cryptography.SHA256]::Create().ComputeHash($Body))
            $bytes = [Text.Encoding]::ASCII.GetBytes("Trays-Repair-v1:${digest}:$encoded")
            $sig = $script:signer.SignData($bytes,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
            if ($script:issue -eq 'invalid') { $sig[0] = $sig[0] -bxor 1 }
            $response.repair = @{payload=$encoded;signature=[Convert]::ToBase64String($sig)}
        }
        return $response
    }
    $script:result=$data
}
$script:inventory=@([pscustomobject]@{Name='Office';Type='Local';DriverName='Microsoft IPP Class Driver';PortName='ipp://trays:631/printers/demo'},
    [pscustomobject]@{Name='Old';Type='Local';DriverName='Legacy';PortName='USB'})
$client = (Get-Content sync.ps1 -Raw).Replace("Read-TraysTool 'dsregcmd.exe' '/status'", "' DeviceId : abc'")
$run=[scriptblock]::Create($client)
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
$script:signer = [Security.Cryptography.RSA]::Create()
$run = [scriptblock]::Create($client.Replace('TRAYS_PUBLIC_KEY',$script:signer.ToXmlString($false)))
$script:issue='valid'
$script:removed=$null
function Get-PrintJob { if ($script:busy) { 'Job' } }
& $run -Scope Computer
if ($script:removed) { throw 'Already verified printer removed' }
function Get-PrinterPort {}
$script:busy=$true
& $run -Scope Computer
if ($script:removed -or !$script:result.errors.Count) { throw 'Busy queue not protected' }
$script:busy=$false
$script:issue='invalid'
& $run -Scope Computer
if ($script:removed -or !$script:result.errors.Count) { throw 'Invalid repair authorization accepted' }
$script:issue='valid'
$script:inventory[0].PortName='changed'
& $run -Scope Computer
if ($script:removed) { throw 'Changed port removed' }
$script:inventory[0].PortName='IPP-opaque'
& $run -Scope Computer
if ($script:removed -ne 'Office' -or !$script:reg.Managed -or $script:result.errors.Count -or $script:result.verified.Count -ne 1) { throw "Repair failed: $($script:result.errors)" }
$script:reg=@{}
$script:removed=$null
$script:missing=$true
$script:failRegistration=$true
$script:attempts=0
& $run -Scope Computer
if ($script:removed -or $script:result.driverResult -ne 'Failed' -or !$script:result.errors.Count -or $script:attempts -ne 1) { throw 'Failed registration did not protect the queue' }
$script:failRegistration=$false
& $run -Scope Computer
if ($script:result.driverResult -ne 'Registered' -or !$script:result.verified.Count -or $script:attempts -ne 2) { throw 'Automatic repair failed' }
$script:issue='driver'
$script:missing=$true
& $run -Scope Computer
if ($script:result.driverResult -ne 'Registered' -or $script:attempts -ne 3) { throw 'Manual repair failed' }
& $run -Scope Computer
if ($script:result.driverResult -ne 'Already registered' -or $script:attempts -ne 3) { throw 'Healthy driver modified' }
$script:serviceStatus='Stopped'
& $run -Scope Computer
if (!$script:result.errors.Count -or $script:result.spooler -ne 'Stopped' -or $script:attempts -ne 3) { throw 'Stopped spooler not protected' }
$script:signer.Dispose()
