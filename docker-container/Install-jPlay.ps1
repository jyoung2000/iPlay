# Run from Windows PowerShell. The adjacent image archive includes the models.
[CmdletBinding()]
param([switch]$CheckQueue)
$ErrorActionPreference = 'Stop'
$remote = 'root@192.168.8.119'
$imageName = 'jplay-0.20.132.tar'
$scriptName = 'install-jplay.sh'
$templateName = 'my-jPlay.xml'
$image = Join-Path $PSScriptRoot $imageName
$template = Join-Path $PSScriptRoot $templateName
$script = Join-Path $PSScriptRoot $scriptName
function Get-JPlayDigest([string]$Path) {
    $hash = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try { [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
    finally { $stream.Dispose(); $hash.Dispose() }
}
$digest = Get-JPlayDigest $image
$scriptHash = Get-JPlayDigest $script
$templateHash = Get-JPlayDigest $template
foreach ($item in @($image, $script, $template)) {
    $file = Split-Path $item -Leaf
    $expected = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'sha256.txt') |
        Where-Object { $_.EndsWith('  ' + $file) }
    $actual = if ($item -eq $image) { $digest } elseif ($item -eq $template) { $templateHash } else { $scriptHash }
    if (-not $expected -or $actual -ne $expected.Split(' ')[0]) {
        throw "Checksum mismatch for $file"
    }
}
$dir = '/mnt/user/appdata/jplay-install-132'
& ssh.exe $remote "set -eu; test -d /mnt/user/appdata; docker info >/dev/null; mkdir -p $dir; chmod 700 $dir"
if ($LASTEXITCODE) { throw 'Could not prepare the Unraid host. Check SSH access and Docker.' }
# Windows OpenSSH scp treats C:\... arguments as remote names, so send bare file names from the package folder.
Push-Location $PSScriptRoot
try { & scp.exe -O $imageName $scriptName $templateName "${remote}:$dir/" } finally { Pop-Location }
if ($LASTEXITCODE) { throw 'File transfer failed.' }
Write-Host 'Existing administrator settings are preserved. First-time setup prompts for a separate jPlay password with input hidden.'
$install = "cd $dir && echo '$scriptHash  install-jplay.sh' | sha256sum -c - && echo '$templateHash  my-jPlay.xml' | sha256sum -c - && sh install-jplay.sh $digest"
if ($CheckQueue) {
    # Use the existing authenticated connection. Save only anonymized report lines.
    $install += ' && (for n in 1 2 3; do if [ "$n" != 1 ]; then sleep 45; fi; docker exec jplay node --no-warnings queue-report.cjs || echo "Queue check unavailable"; done)'
    Write-Host 'After installation, leave this window open for 90 seconds for queue checks.'
    & ssh.exe -tt $remote $install | ForEach-Object {
        if ($_ -match '^JPLAY_READINESS (\{.+\})$') {
            $Matches[1] | Add-Content -LiteralPath (Join-Path $PSScriptRoot 'queue-live.jsonl') -Encoding ascii
        }
        Write-Host $_
    }
} else {
    & ssh.exe -tt $remote $install
}
if ($LASTEXITCODE) { throw 'jPlay installation failed. See the server output above.' }
function Test-JPlayHealth($Health) {
    return ($Health.app -ceq 'jPlay' -and $Health.version -ceq '0.20.132' -and
        $Health.ready -is [bool] -and $Health.ready -and
        $Health.monitor -is [bool] -and $Health.monitor)
}
$ready = Invoke-RestMethod -Uri 'http://192.168.8.119:4546/healthz' -TimeoutSec 10
if (-not (Test-JPlayHealth $ready)) { throw 'The LAN health check failed.' }
Write-Host "jPlay $($ready.version) is ready at http://192.168.8.119:4546"
try {
    $tunnel = Invoke-RestMethod -Uri 'https://jplay.jymedia.cc/healthz' -TimeoutSec 12
    if (Test-JPlayHealth $tunnel) { Write-Host 'The tunnel is answering at https://jplay.jymedia.cc' }
    else { Write-Warning 'Check the tunnel origin and cache settings.' }
} catch { Write-Warning 'Point the tunnel to http://192.168.8.119:4546 and retry the public health check.' }
Write-Host 'Existing links are preserved. Use Settings to link a new device.'
