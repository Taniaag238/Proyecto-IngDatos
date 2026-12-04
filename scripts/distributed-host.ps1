[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][ValidateRange(1,3)][int]$PC,
    [Parameter(Mandatory)][ValidateSet('Check','Pressure','Firewall','Prepare')][string]$Action
)
$ErrorActionPreference = 'Stop'
$ip = "192.168.3.10$PC"
$peerIPs = @('192.168.3.101','192.168.3.102','192.168.3.103')
$ports = [ordered]@{
    'MySQL' = @{ Ports = @(3307,33061); Sources = $peerIPs }
    'MongoMembers' = @{ Ports = @(27019,27118,27218); Sources = $peerIPs }
    'Monitoring' = @{ Ports = @(9469,9182); Sources = @('192.168.3.101') }
}
if ($PC -eq 1) {
    $ports.MongoRouter = @{ Ports = @(27431); Sources = @('192.168.3.101') }
    $ports.BackendMetrics = @{ Ports = @(3000); Sources = @('192.168.3.101') }
} else {
    $ports.PostgreSQL = @{ Ports = @(5433); Sources = @('192.168.3.101', "192.168.3.10$(5-$PC)", $ip) }
    if ($PC -eq 2) { $ports.MongoRouter = @{ Ports = @(27432); Sources = @('192.168.3.101','192.168.3.102') } }
}

function Invoke-Docker {
    & docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($args[0])." }
}
function New-PrivateTemplate([string]$Template, [string]$Destination, [hashtable]$Values) {
    $source = Join-Path $repo $Template
    $target = Join-Path $repo $Destination
    if (Test-Path -LiteralPath $target) {
        Write-Host "Existing private file preserved: $Destination"
        return
    }
    if (!$PSCmdlet.ShouldProcess($Destination, 'Create private template')) { return }
    $content = foreach ($line in Get-Content -LiteralPath $source -Encoding UTF8) {
        if ($line -match '^([A-Z_][A-Z0-9_]*)=' -and $Values.ContainsKey($Matches[1])) {
            "$($Matches[1])=$($Values[$Matches[1]])"
        } else { $line }
    }
    $file = [IO.File]::Open($target,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(($content -join [char]10) + [char]10)
        $file.Write($bytes,0,$bytes.Length)
    } finally { $file.Dispose() }
    Write-Host "Complete private values in $Destination."
}

function Show-Pressure {
    $memory = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
    $commit = [math]::Round(100 * $memory.CommittedBytes / $memory.CommitLimit, 1)
    [pscustomobject]@{ AvailableWindowsMiB=$memory.AvailableMBytes; CommitPercent=$commit } | Format-List
    if ($memory.AvailableMBytes -lt 1024 -or $commit -ge 90) { Write-Warning 'Windows memory pressure. Pause workload and inspect Docker usage.' }
    Invoke-Docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}'
    Invoke-Docker ps -a --format 'table {{.Names}}\t{{.Status}}'
    $ids = @(Invoke-Docker ps -aq --filter 'name=ventas-')
    if ($ids.Count) { Invoke-Docker inspect --format '{{.Name}} OOM={{.State.OOMKilled}} Exit={{.State.ExitCode}}' @ids }
}

switch ($Action) {
    'Prepare' {
        $repo = Split-Path -Parent $PSScriptRoot
        New-PrivateTemplate 'docker/mysql-distributed/.env.example' 'docker/mysql-distributed/.env' @{ NODE_ID=$PC; NODE_IP=$ip }
        New-PrivateTemplate 'docker/postgresql-distributed/.env.example' 'docker/postgresql-distributed/.env' @{
            NODE_IP=$ip; PG_NODE=@('','','pg1','pg2')[$PC]
        }
        New-PrivateTemplate 'docker/mongodb-cluster/distributed.env.example' 'docker/mongodb-cluster/.env.distributed' @{
            MONGO_LAN_BIND=$ip; MONGO_NETWORK_SUBNET="172.31.$(70+$PC).0/24"
        }
        New-PrivateTemplate 'monitoring/.env.distributed.example' 'monitoring/.env.distributed' @{ MONITOR_AGENT_BIND=$ip }
        New-PrivateTemplate "monitoring/targets/distributed/pc$PC.agent.example.json" 'monitoring/.env.agent.json' @{}
        if ($PC -eq 1) { New-PrivateTemplate 'backend/.env.distributed.example' 'backend/.env.distributed' @{} }
    }
    'Firewall' {
        foreach ($key in $ports.Keys) {
            $name = "Ventas-Dist-PC$PC-$key"
            if (!$PSCmdlet.ShouldProcess("$ip / $($ports[$key].Ports -join ',')", "Set inbound rule $name")) { continue }
            if (!(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $ip -ErrorAction SilentlyContinue)) { throw "This PC must have $ip." }
            $filter = @{ Profile='Private'; Direction='Inbound'; Action='Allow'; Enabled='True'
                Protocol='TCP'; LocalAddress=$ip; LocalPort=$ports[$key].Ports; RemoteAddress=$ports[$key].Sources }
            if (Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue) {
                Set-NetFirewallRule -Name $name @filter
            } else {
                New-NetFirewallRule -Name $name -DisplayName $name @filter | Out-Null
            }
        }
    }
    'Check' {
        if (!(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $ip -ErrorAction SilentlyContinue)) { throw "This PC must have $ip." }
        Invoke-Docker compose version
        Invoke-Docker info --format 'Docker CPUs={{.NCPU}} RAM(bytes)={{.MemTotal}}'
        Get-Volume | Where-Object DriveLetter | Select-Object DriveLetter,SizeRemaining,Size
        $images = @('mysql:8.4','mongo:8.0','ventas-monitor-agent:local')
        $listenPorts = @($ports.Values | ForEach-Object Ports)
        if ($PC -eq 1) {
            $images += 'proxysql/proxysql:3.0.2','ventas-postgresql-proxy-distributed-haproxy:latest','prom/prometheus:v3.13.5','grafana/grafana:12.4.14'
            $listenPorts += 6032,6033,9404,15433,9090,3001
        } else { $images += 'postgres:17' }
        foreach ($item in $images) {
            & docker image inspect $item --format '{{index .RepoTags 0}} {{.Id}}'
            if ($LASTEXITCODE -ne 0) { Write-Warning "Missing image: $item" }
        }
        Get-NetTCPConnection -State Listen | Where-Object LocalPort -in $listenPorts |
            Select-Object LocalAddress,LocalPort,OwningProcess
        Get-Service windows_exporter -ErrorAction SilentlyContinue
        Show-Pressure
    }
    'Pressure' { Show-Pressure }
}
