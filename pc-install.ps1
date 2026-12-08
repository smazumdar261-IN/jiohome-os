# Jio Home OS — Windows PowerShell PC Installer
# 1. Downloads Jio Home OS from GitHub over your PC's Wi-Fi internet.
# 2. Pauses Wi-Fi while pushing to OpenWrt over Ethernet SSH (if Admin),
#    or guides you cleanly if not elevated.
# 3. Always restores Wi-Fi and Ethernet in finally {}.

$ErrorActionPreference = 'Stop'

$RepoSlug = if ($env:JIOHOME_REPO) { $env:JIOHOME_REPO } else { 'smazumdar261-IN/jiohome-os' }
$RepoBranch = if ($env:JIOHOME_BRANCH) { $env:JIOHOME_BRANCH } else { 'main' }
$ArchiveUrl = "https://github.com/$RepoSlug/archive/refs/heads/$RepoBranch.tar.gz"

$TempDir = Join-Path $env:TEMP ("jiohome-pc-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null
$Tarball = Join-Path $TempDir 'jiohome.tar.gz'

$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$WifiAdapter = Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' -and ($_.Name -match 'Wi-?Fi|WLAN|Wireless' -or $_.InterfaceDescription -match 'Wi-?Fi|Wireless|802\.11') } | Select-Object -First 1
$EthAdapter  = Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' -and ($_.Name -match 'Ethernet' -or $_.InterfaceDescription -match 'Ethernet|Realtek|Intel|LAN') } | Select-Object -First 1

$PausedEth = $false
$PausedWifi = $false

function Get-Subnet3($Adapter) {
    if (-not $Adapter) { return $null }
    $ip = Get-NetIPAddress -InterfaceIndex $Adapter.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($ip -and $ip.IPAddress -match '^(\d+\.\d+\.\d+)\.\d+$') { return $Matches[1] }
    return $null
}

try {
    $wifiSub = Get-Subnet3 $WifiAdapter
    $ethSub  = Get-Subnet3 $EthAdapter

    if ($wifiSub -and $ethSub -and ($wifiSub -eq $ethSub)) {
        Write-Host "[JioHome PC] Same subnet ($wifiSub.x) detected on Wi-Fi and Ethernet." -ForegroundColor Yellow
        if ($IsAdmin) {
            Write-Host "[JioHome PC] Temporarily pausing Ethernet ($($EthAdapter.Name)) for clean Wi-Fi download..."
            Disable-NetAdapter -Name $EthAdapter.Name -Confirm:$false
            $PausedEth = $true
            Start-Sleep -Seconds 2
        } else {
            Write-Host "[JioHome PC] Tip: Run PowerShell as Administrator to auto-switch adapters, or unplug Ethernet until download finishes." -ForegroundColor Yellow
        }
    }

    Write-Host "[JioHome PC] Downloading Jio Home OS from GitHub ($RepoSlug)..."
    Invoke-WebRequest -Uri $ArchiveUrl -OutFile $Tarball -UseBasicParsing
    Write-Host "[JioHome PC] Download complete ($((Get-Item $Tarball).Length) bytes)."

    if ($PausedEth) {
        Write-Host "[JioHome PC] Re-enabling Ethernet ($($EthAdapter.Name))..."
        Enable-NetAdapter -Name $EthAdapter.Name -Confirm:$false
        $PausedEth = $false
        Start-Sleep -Seconds 4
    }

    if ($WifiAdapter -and $EthAdapter) {
        if ($IsAdmin) {
            Write-Host "[JioHome PC] Temporarily pausing Wi-Fi ($($WifiAdapter.Name)) so SSH connects strictly over Ethernet..."
            Disable-NetAdapter -Name $WifiAdapter.Name -Confirm:$false
            $PausedWifi = $true
            Start-Sleep -Seconds 2
        } elseif ($wifiSub -and $ethSub -and ($wifiSub -eq $ethSub)) {
            Read-Host "[JioHome PC] Both networks use $wifiSub.x. Please turn Wi-Fi OFF temporarily, then press Enter to continue"
        }
    }

    $DefaultIp = '192.168.1.1'
    if ($EthAdapter) {
        $gw = (Get-NetRoute -InterfaceIndex $EthAdapter.ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Select-Object -First 1).NextHop
        if ($gw) { $DefaultIp = $gw }
    }

    $RouterIp = Read-Host "OpenWrt Router IP [$DefaultIp] (press Enter for default)"
    if ([string]::IsNullOrWhiteSpace($RouterIp)) { $RouterIp = $DefaultIp }

    $SshUser = Read-Host "SSH Username [root] (press Enter for default)"
    if ([string]::IsNullOrWhiteSpace($SshUser)) { $SshUser = 'root' }

    $Target = "$SshUser@$RouterIp"
    $SshOpts = @('-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=NUL', '-o', 'ConnectTimeout=10')

    Write-Host "[JioHome PC] Uploading Jio Home OS bundle to $Target (press Enter if no password is set)..."
    & ssh.exe @SshOpts $Target "rm -rf /tmp/jiohome-pc && mkdir -p /tmp/jiohome-pc"
    if ($LASTEXITCODE -ne 0) { throw "SSH connection to $Target failed." }

    & scp.exe @SshOpts $Tarball "${Target}:/tmp/jiohome-pc/jiohome.tar.gz"
    if ($LASTEXITCODE -ne 0) { throw "SCP upload to $Target failed." }

    Write-Host "[JioHome PC] Installing Jio Home OS on router..."
    & ssh.exe @SshOpts -t $Target "tar -xzf /tmp/jiohome-pc/jiohome.tar.gz -C /tmp/jiohome-pc && INST=`$(find /tmp/jiohome-pc -maxdepth 2 -name install.sh | head -n 1) && sh `"`$INST`" && rm -rf /tmp/jiohome-pc"

    Write-Host "`n[JioHome PC] Done! Open http://$RouterIp/ in your browser (Safe Mode LuCI: http://$RouterIp/cgi-bin/luci/)." -ForegroundColor Green
}
finally {
    if ($PausedEth -and $EthAdapter) {
        Write-Host "[JioHome PC] Restoring Ethernet ($($EthAdapter.Name))..."
        Enable-NetAdapter -Name $EthAdapter.Name -Confirm:$false -ErrorAction SilentlyContinue
    }
    if ($PausedWifi -and $WifiAdapter) {
        Write-Host "[JioHome PC] Restoring Wi-Fi ($($WifiAdapter.Name))..."
        Enable-NetAdapter -Name $WifiAdapter.Name -Confirm:$false -ErrorAction SilentlyContinue
    }
    Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}
