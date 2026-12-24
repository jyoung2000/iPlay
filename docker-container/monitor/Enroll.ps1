# SPDX-License-Identifier: MIT
# Enroll on the client PC. Only the SHA-256 verifier goes to the server.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][uri]$Server)
$ErrorActionPreference='Stop'
if ($Server.Scheme -ne 'https' -or $Server.UserInfo -or $Server.AbsolutePath -ne '/' -or $Server.Query -or $Server.Fragment) {
    throw 'Provide the HTTPS origin of your jPlay server'
}
$dir=Join-Path $env:LOCALAPPDATA 'jPlay\Diagnostics'
$endpoint=([uri]::new($Server,'/mcp/diagnostics')).AbsoluteUri
New-Item -Path $dir -ItemType Directory -Force | Out-Null
$credential=Join-Path $dir 'credential.dpapi'
$site=Join-Path $dir 'endpoint.txt'
if (Test-Path -LiteralPath $credential) {
    if ((Get-Content -LiteralPath $site -Raw) -cne $endpoint) { throw 'Existing monitor is registered to a different server' }
    $token=[Net.NetworkCredential]::new('',(ConvertTo-SecureString (Get-Content -LiteralPath $credential -Raw))).Password
} else {
    $bytes=New-Object byte[] 32
    $rand=[Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rand.GetBytes($bytes) } finally { $rand.Dispose() }
    $token=[Convert]::ToBase64String($bytes).TrimEnd('=').Replace('/','_').Replace('+','-')
    $protected=ConvertFrom-SecureString (ConvertTo-SecureString -String $token -AsPlainText -Force)
    [IO.File]::WriteAllText($site,$endpoint)
    [IO.File]::WriteAllText($credential,$protected)
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'jplay-monitor.cjs') -Destination $dir
$sha=[Security.Cryptography.SHA256]::Create()
try { [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($token))).Replace('-','').ToLowerInvariant() }
finally { $sha.Dispose(); $token=$null }
