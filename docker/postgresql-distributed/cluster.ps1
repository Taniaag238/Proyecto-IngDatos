[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateRange(1,3)][int]$PC,
    [Parameter(Mandatory)]
    [ValidateSet('Config','AuthorizeInitial','Start','Verify','Integrity','Monitor','BaseBackup','Fence','Promote','SwitchProxy','Follow','Rewind','Stop')]
    [string]$Action,
    [ValidateSet('pg1','pg2')][string]$Writer,
    [string]$EnvFile = (Join-Path $PSScriptRoot '.env')
)
$ErrorActionPreference = 'Stop'
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$EnvFile = (Resolve-Path -LiteralPath $EnvFile).Path
$node = @('','', 'pg1','pg2')[$PC]
$ip = "192.168.3.10$PC"
if ($Action -ne 'Config' -and !(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $ip -ErrorAction SilentlyContinue)) {
    throw "Run this action on PC$PC ($ip)."
}
$roleFile = if ($PC -eq 1) { 'compose.proxy.yml' } else { 'compose.yml' }
$dc = @('compose','--env-file',$EnvFile,'-f',(Join-Path $PSScriptRoot $roleFile))
$service = if ($PC -eq 1) { 'haproxy' } else { 'postgres' }

function Invoke-Compose {
    & docker @dc @args
    if ($LASTEXITCODE -ne 0) { throw "Compose operation failed: $($args[0])." }
}
function Invoke-Psql([string]$SQL) {
    $result = $SQL | & docker @dc exec -T --user postgres postgres sh -c 'exec psql -XAtw -v ON_ERROR_STOP=1 -U pgadmin -d ventas_operaciones 2>/dev/null'
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL query failed. Check status and service logs.' }
    $result
}
function Require-Stopped {
    if (@(Invoke-Compose ps --status running --services | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }).Count -gt 0) { throw "Stop $service first." }
}
function Confirm-LanWriter([string]$Target) {
    if (!$Target) { throw 'Specify -Writer with the authorized PostgreSQL node.' }
    if ((Read-Host "Confirm all other writers are fenced and the operator authorizes $Target. Type AUTORIZAR") -cne 'AUTORIZAR') {
        throw 'Authority update cancelled.'
    }
}
function Set-Authority([string]$Value) {
    [IO.Directory]::CreateDirectory($stateDir) | Out-Null
    $temp = Join-Path $stateDir ([IO.Path]::GetRandomFileName())
    [IO.File]::WriteAllText($temp, "$Value" + [char]10, [Text.Encoding]::ASCII)
    if (Test-Path -LiteralPath $authority) { Move-Item -LiteralPath $temp -Destination $authority -Force }
    else { [IO.File]::Move($temp,$authority) }
}
$lock = [Threading.Mutex]::new($false,'Local\VentasPostgresDistributed')
$locked = $false
try {
    try { $locked = $lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'Another PostgreSQL administration command is running.' }
    $json = Invoke-Compose config --format json | Out-String | ConvertFrom-Json
    $config = $json.services.$service
    if ($config.environment.PG_NODE1_HOST -ne '192.168.3.102' -or $config.environment.PG_NODE2_HOST -ne '192.168.3.103') {
        throw 'Use the assigned PostgreSQL LAN addresses.'
    }
    if ($PC -ne 1 -and ($config.environment.PG_NODE -ne $node -or $config.ports[0].host_ip -ne $ip)) {
        throw "Set PG_NODE=$node and NODE_IP=$ip."
    }
    $stateDir = ($config.volumes | Where-Object target -eq '/authority').source
    if ((Split-Path -Leaf $stateDir) -notlike '.env.*') { throw 'Use a private .env.* directory for authority.' }
    $authority = Join-Path $stateDir 'writer'
    $current = if (Test-Path -LiteralPath $authority) { (Get-Content -LiteralPath $authority -Raw).Trim() }

    if ($PC -eq 1 -and $Action -notin 'Config','AuthorizeInitial','Start','Verify','SwitchProxy','Stop') { throw 'Action requires PC2 or PC3.' }
    switch ($Action) {
        'Config' {
            foreach ($mount in $config.volumes | Where-Object { $_.type -eq 'bind' -and $_.target -ne '/authority' }) {
                if (!(Test-Path -LiteralPath $mount.source)) { throw "Missing bind mount: $($mount.source)" }
            }
            Write-Host "PC$PC PostgreSQL Compose validated."
        }
        'AuthorizeInitial' {
            Require-Stopped
            if ($current -and $current -ne 'pg1') { throw 'Existing authority cannot be reset here.' }
            if ($PC -ne 1 -and (Invoke-Compose run --rm --no-deps --pull never postgres inspect) -ne 'empty') {
                throw 'Initial authority is only for a new deployment.'
            }
            Set-Authority 'pg1'
        }
        'Start' {
            if ($current -notin 'pg1','pg2') { throw 'Set the authorized writer first.' }
            Invoke-Compose up -d --no-deps --no-build --pull never $service
        }
        'Verify' {
            Write-Host "Local authority: $current"
            Invoke-Compose ps
            if ($PC -eq 1) {
                Invoke-RestMethod -Uri 'http://127.0.0.1:9404/metrics' | Select-String 'haproxy_server_status'
            } else {
                Invoke-Psql 'SELECT pg_is_in_recovery(), current_setting(''transaction_read_only''); SELECT application_name,state,sync_state,sent_lsn,replay_lsn FROM pg_stat_replication; SELECT status,sender_host,sender_port,latest_end_lsn FROM pg_stat_wal_receiver;'
            }
        }
        'Integrity' {
            $sql = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../postgresql-cluster/config/verify.sql') -Raw
            Invoke-Psql $sql
        }
        'Monitor' {
            if ($current -ne $node -or (Invoke-Psql 'SELECT NOT pg_is_in_recovery();') -ne 't') { throw 'Run on the authorized primary.' }
            $envLines = Get-Content -LiteralPath $EnvFile
            $entry = @($envLines | Where-Object { $_ -match '^PG_MONITOR_PASSWORD=' })
            $password = if ($entry.Count -eq 1) { $entry[0].Substring('PG_MONITOR_PASSWORD='.Length).Trim() }
            if ($password -cnotmatch '^[A-Za-z0-9_!@%+=.,-]{16,128}$') { throw 'Set PG_MONITOR_PASSWORD in the private env.' }
            Invoke-Psql @"
SELECT format('CREATE ROLE ventas_monitor LOGIN PASSWORD %L', '$password') WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ventas_monitor') \gexec
GRANT CONNECT ON DATABASE ventas_operaciones TO ventas_monitor;
GRANT pg_monitor TO ventas_monitor;
"@
        }
        'BaseBackup' {
            Require-Stopped
            if ($current -notin 'pg1','pg2' -or $current -eq $node) { throw 'Set the other node as the local authority first.' }
            Invoke-Compose run --rm --no-deps --pull never postgres basebackup
        }
        'Fence' {
            if ($current -ne $node) { throw 'Fence the locally authorized writer.' }
            Invoke-Compose stop postgres
            Require-Stopped
            Set-Authority 'fenced'
            Write-Host 'Keep this host fenced. Report the stopped container and authority back to the operator.'
        }
        'Promote' {
            if ($current -notin 'pg1','pg2' -or $current -eq $node) { throw 'Expected the former writer in local authority.' }
            if ((Invoke-Psql 'SELECT pg_is_in_recovery();') -ne 't') { throw 'Candidate must be a running standby.' }
            Confirm-LanWriter $node
            try {
                Set-Authority $node
                Invoke-Compose exec -T --user postgres postgres pg_ctl promote -w
                if ((Invoke-Psql "SELECT NOT pg_is_in_recovery() AND NOT current_setting('transaction_read_only')::boolean;") -ne 't') { throw 'Promotion was not confirmed.' }
            } catch {
                Set-Authority 'fenced'
                Invoke-Compose stop postgres
                throw
            }
        }
        'SwitchProxy' {
            if ($PC -ne 1) { throw 'Run SwitchProxy on PC1.' }
            Require-Stopped
            Confirm-LanWriter $Writer
            Set-Authority $Writer
            Invoke-Compose up -d --no-deps --no-build --pull never haproxy
        }
        'Follow' {
            Require-Stopped
            if ($Writer -eq $node -or $current -eq $node) { throw 'Fence the former writer before changing its authority.' }
            Confirm-LanWriter $Writer
            Set-Authority $Writer
        }
        'Rewind' {
            Require-Stopped
            if ($current -notin 'pg1','pg2' -or $current -eq $node) { throw 'Set the other node as the local authority first.' }
            if ((Read-Host 'Confirm a verified backup of the stopped data directory. Type REWIND') -cne 'REWIND') { throw 'Rewind cancelled.' }
            Invoke-Compose run --rm --no-deps --pull never postgres rewind
        }
        'Stop' { Invoke-Compose stop $service }
    }
} finally {
    if ($locked) { $lock.ReleaseMutex() }
    $lock.Dispose()
}
