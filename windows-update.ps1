function Get-TraysDigest([byte[]]$bytes) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [Convert]::ToBase64String($sha.ComputeHash($bytes)) }
    finally { $sha.Dispose() }
}

function Update-TraysAgent {
    $current = ''
    if ([IO.File]::Exists($file)) {
        $current = Get-TraysDigest ([IO.File]::ReadAllBytes($file))
    }
    $nonce = [guid]::NewGuid().ToString('N')
    $body = @{ nonce = $nonce; current = $current } | ConvertTo-Json -Compress
    $reply = Invoke-RestMethod -Uri "$server/windows/agent" -Headers $headers -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 15 -MaximumRedirection 0
    $digest = [string]$reply.digest
    $signed = [Text.Encoding]::ASCII.GetBytes("Trays-Windows-v1:${nonce}:$digest")
    $rsa = [Security.Cryptography.RSA]::Create()
    try {
        $rsa.FromXmlString('TRAYS_PUBLIC_KEY')
        if (!$rsa.VerifyData($signed, [Convert]::FromBase64String($reply.signature), [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)) {
            throw 'Trays update signature rejected.'
        }
    } finally { $rsa.Dispose() }
    if ($current -and $digest -ceq $current) { return }
    $bytes = [Convert]::FromBase64String($reply.script)
    if (!$bytes.Length -or (Get-TraysDigest $bytes) -cne $digest) { throw 'Trays download did not match its signed digest.' }
    $tmp = Join-Path $root ("Sync-$nonce.ps1")
    try {
        [IO.File]::WriteAllBytes($tmp, $bytes)
        $tokens = $null
        $errors = $null
        [void][Management.Automation.Language.Parser]::ParseFile($tmp, [ref]$tokens, [ref]$errors)
        if ($errors.Count) { throw 'Trays downloaded an invalid PowerShell file.' }
        if ([IO.File]::Exists($file)) {
            [IO.File]::Replace($tmp, $file, "$file.previous")
        } else {
            [IO.File]::Move($tmp, $file)
        }
        return $true
    } finally {
        if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    }
}
