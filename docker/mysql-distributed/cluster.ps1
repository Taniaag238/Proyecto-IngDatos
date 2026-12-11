#CONFIGURACION DEL GRUPO, INCORPORACION DE NODOS, RECUPERACION Y VERIFICACION

[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('Config','Start','Prepare','Bootstrap','Join','Preflight','Verify','Catalog','Proxy','Seed','Integrity','Snapshot','Recover','Leave','Stop')]
    [string]$Action,
    [string]$EnvFile = (Join-Path $PSScriptRoot '.env'),
    [Alias('RecoverySnapshots')][string[]]$Snapshots
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$EnvFile = (Resolve-Path -LiteralPath $EnvFile).Path
$settings = @{}
foreach ($line in Get-Content -LiteralPath $EnvFile) {
    if ($line -match '^([A-Z0-9_]+)=(.*)$') {
        $settings[$Matches[1]] = $Matches[2].Trim()
    }
}
$id = $settings.NODE_ID
if ($id -notin '1','2','3' -or $settings.NODE_IP -ne "192.168.3.10$id") {
    throw 'Set NODE_ID and NODE_IP for the assigned PC.'
}
foreach ($peer in 1..3) {
    if ($settings["PC$($peer)_IP"] -ne "192.168.3.10$peer") { throw "Invalid address for PC$peer." }
}
if ($settings.MYSQL_GROUP_UUID -notmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$') {
    throw 'Set the existing shared MYSQL_GROUP_UUID.'
}
foreach ($name in 'MYSQL_ROOT_PASSWORD','MYSQL_REPL_PASSWORD','MYSQL_PASSWORD','MYSQL_MONITOR_PASSWORD','PROXYSQL_ADMIN_PASSWORD') {
    if ($settings[$name] -cnotmatch '^[A-Za-z0-9_!@%+=.,-]{12,128}$') {
        throw "Check $name in the private env file."
    }
}
if ($Action -ne 'Config' -and !(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $settings.NODE_IP -ErrorAction SilentlyContinue)) {
    throw "This command belongs on PC$id ($($settings.NODE_IP))."
}
if ($Action -in 'Bootstrap','Proxy','Seed' -and $id -ne '1') { throw 'Run this action on PC1.' }

$base = @('compose','--env-file',$EnvFile,'-f',(Join-Path $PSScriptRoot 'compose.yml'))
$proxy = $base + @('-f',(Join-Path $PSScriptRoot 'compose.proxy.yml'))
$peers = @(1..3 | Where-Object { "$_" -ne $id })
$composeEnv = @{
    MYSQL_GR_PEER1_HOST="mysql-$($peers[0]).gr.test"
    MYSQL_GR_PEER1_IP=$settings["PC$($peers[0])_IP"]
    MYSQL_GR_PEER2_HOST="mysql-$($peers[1]).gr.test"
    MYSQL_GR_PEER2_IP=$settings["PC$($peers[1])_IP"]
    MYSQL_GR_WEIGHT=@{'1'='80';'2'='60';'3'='50'}[$id]
    MYSQL_MEM_LIMIT=@{'1'='1024m';'2'='1024m';'3'='1280m'}[$id]
    MYSQL_MEMSWAP_LIMIT=@{'1'='1792m';'2'='1792m';'3'='2048m'}[$id]
}
foreach ($key in $settings.Keys) {
    if (!$composeEnv.ContainsKey($key)) { $composeEnv[$key] = $settings[$key] }
}
$savedEnv = @{}
$lock = [Threading.Mutex]::new($false,'Local\VentasMySqlDistributed')
$locked = $false

function Invoke-Docker([string[]]$Arguments) {
    & docker @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'Docker command failed. Check the service status and logs.' }
}

function Invoke-MySql([string]$Sql) {
    # Keep SQL and passwords out of command arguments and avoid echoing rejected statements.
    $result = $Sql | & docker @base exec -T mysql sh -c 'export MYSQL_PWD=$MYSQL_ROOT_PASSWORD; exec mysql --protocol=socket -uroot -NBr 2>/dev/null'
    if ($LASTEXITCODE -ne 0) { throw 'MySQL query failed. Check readiness, account and service logs.' }
    $result
}

function Invoke-Proxy([string]$Sql, [string]$Password = $settings.PROXYSQL_ADMIN_PASSWORD, [switch]$Application) {
    $port = 6032
    $user = 'admin'
    if ($Application) { $port = 6033; $user = 'ventas_app' }
    $result = @($Password,$Sql) | & docker @proxy exec -T proxysql bash -c 'IFS= read -r MYSQL_PWD; MYSQL_PWD=${MYSQL_PWD%$''\r''}; export MYSQL_PWD; exec mysql --protocol=tcp -h127.0.0.1 -P $1 -u $2 -NB 2>/dev/null' bash $port $user
    if ($LASTEXITCODE -ne 0) { throw 'ProxySQL query failed.' }
    $result
}

function Get-HealthyWriter {
    $view = Invoke-MySql "SELECT CONCAT(COUNT(*),':',SUM(MEMBER_ROLE='PRIMARY'),':',MAX(IF(MEMBER_ROLE='PRIMARY',MEMBER_HOST,NULL)),':',SUM(MEMBER_PORT=3307),':',GROUP_CONCAT(MEMBER_HOST ORDER BY MEMBER_HOST)) FROM performance_schema.replication_group_members WHERE MEMBER_STATE='ONLINE';"
    if ($view -notmatch '^3:1:(192\.168\.3\.10[123]):3:192\.168\.3\.101,192\.168\.3\.102,192\.168\.3\.103$') {
        throw 'Expected three ONLINE members, one primary and recovery endpoints at port 3307.'
    }
    $Matches[1]
}

function Assert-Fresh {
    if ((Invoke-MySql "SELECT @@GLOBAL.gtid_executed = '' AND NOT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name NOT IN ('mysql','information_schema','performance_schema','sys')) AND NOT EXISTS (SELECT 1 FROM performance_schema.replication_group_members WHERE MEMBER_STATE <> 'OFFLINE');") -ne '1') {
        throw 'Existing GTIDs, user schemas or a running group detected. Initial bootstrap is unsafe.'
    }
    if ((Invoke-MySql 'SELECT @@server_id;') -ne $id) { throw 'Wrong local server_id.' }
}

function Get-RecoverySnapshot {
    $data = Invoke-MySql @"
SELECT JSON_OBJECT('serverId',@@server_id,'uuid',@@server_uuid,'group',@@group_replication_group_name,
    'executed',@@GLOBAL.gtid_executed,
    'received',COALESCE((SELECT RECEIVED_TRANSACTION_SET FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='group_replication_applier'),''),
    'active',(SELECT COUNT(*) FROM performance_schema.replication_group_members WHERE MEMBER_STATE <> 'OFFLINE'),
    'catalogs',(SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name NOT IN ('mysql','information_schema','performance_schema','sys')),
    'recoveryAccount',(SELECT COUNT(*) FROM mysql.user WHERE User='replicador' AND Host='%'));
"@
    $snapshot = $data | ConvertFrom-Json
    $snapshot | Add-Member -NotePropertyName capturedUtc -NotePropertyValue ([DateTimeOffset]::UtcNow.ToString('o'))
    $snapshot
}

function Read-OfflineEvidence {
    if (@($Snapshots).Count -ne 3) { throw 'Provide one current Snapshot JSON file from each physical member.' }
    $local = Get-RecoverySnapshot
    $records = @($Snapshots | ForEach-Object { Get-Content -LiteralPath $_ -Raw | ConvertFrom-Json })
    if (($records.serverId | Sort-Object) -join ',' -ne '1,2,3' -or
        @($records.uuid | Sort-Object -Unique).Count -ne 3) {
        throw 'Expected three different server IDs and UUIDs.'
    }
    $own = $records | Where-Object uuid -eq $local.uuid
    if (!$own -or $local.active -ne 0 -or $own.executed -ne $local.executed -or $own.received -ne $local.received) {
        throw 'The local node is running in a group or its offline snapshot no longer matches.'
    }
    foreach ($record in $records) {
        $stamp = [DateTimeOffset]::MinValue
        if (![DateTimeOffset]::TryParse($record.capturedUtc,[ref]$stamp) -or
            [Math]::Abs(([DateTimeOffset]::UtcNow - $stamp).TotalMinutes) -gt 15) {
            throw 'Collect fresh snapshots from the three hosts (within 15 minutes).'
        }
        if ($record.group -ne $settings.MYSQL_GROUP_UUID -or $record.active -ne 0 -or $record.recoveryAccount -ne 1) {
            throw 'Expected all three prepared members of this group to be OFFLINE.'
        }
    }
    $records
}

function Get-CatalogCounts {
    Invoke-MySql @"
SELECT CONCAT_WS(',',
(SELECT COUNT(*) FROM ventas_catalogo.categorias),
(SELECT COUNT(*) FROM ventas_catalogo.proveedores),
(SELECT COUNT(*) FROM ventas_catalogo.clientes),
(SELECT COUNT(*) FROM ventas_catalogo.clientes_contacto),
(SELECT COUNT(*) FROM ventas_catalogo.productos));
"@
}

try {
    try { $locked = $lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'Another MySQL administration command is running.' }
    foreach ($name in $composeEnv.Keys) {
        $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
        [Environment]::SetEnvironmentVariable($name,$composeEnv[$name],'Process')
    }
    switch ($Action) {
        'Config' {
            if ($id -eq '1') { Invoke-Docker ($proxy + @('config','--quiet')) }
            else { Invoke-Docker ($base + @('config','--quiet')) }
        }
        'Start' { Invoke-Docker ($base + @('up','-d','--no-deps','--pull','never','mysql')) }
        'Prepare' {
            Assert-Fresh
            Invoke-MySql @"
SET SESSION sql_log_bin=0;
CREATE USER IF NOT EXISTS 'replicador'@'%' IDENTIFIED BY '$($settings.MYSQL_REPL_PASSWORD)' REQUIRE SSL;
GRANT REPLICATION SLAVE, CONNECTION_ADMIN ON *.* TO 'replicador'@'%';
CHANGE REPLICATION SOURCE TO SOURCE_USER='replicador', SOURCE_PASSWORD='$($settings.MYSQL_REPL_PASSWORD)' FOR CHANNEL 'group_replication_recovery';
"@
            Invoke-MySql "SELECT @@server_uuid,@@group_replication_group_name,@@group_replication_local_address;"
        }
        'Bootstrap' {
            Assert-Fresh
            $records = @(Read-OfflineEvidence)
            if (@($records | Where-Object { $_.executed -or $_.received -or $_.catalogs -ne 0 }).Count) {
                throw 'At least one node has GTIDs or user schemas. Use the recovery procedure.'
            }
            if ((Read-Host 'Verify fresh Prepare output, matching group UUID and distinct server UUIDs on all three PCs. Type INICIALIZAR') -cne 'INICIALIZAR') {
                throw 'Bootstrap cancelled.'
            }
            # Persist the one-shot marker in the node volume, even across container recreation.
            Invoke-Docker ($base + @('exec','-T','mysql','sh','-ec','set -C; : > /var/lib/mysql/.distributed-bootstrap-attempted'))
            try { Invoke-MySql 'SET GLOBAL group_replication_bootstrap_group=ON; START GROUP_REPLICATION;' }
            finally { Invoke-MySql 'SET GLOBAL group_replication_bootstrap_group=OFF;' }
        }
        'Join' { Invoke-MySql 'START GROUP_REPLICATION;' }
        'Leave' { Invoke-MySql 'STOP GROUP_REPLICATION; SET GLOBAL super_read_only=ON;' }
        'Snapshot' { Get-RecoverySnapshot | ConvertTo-Json -Compress }
        'Recover' {
            $records = @(Read-OfflineEvidence)
            if ((Invoke-MySql "SELECT @@GLOBAL.gtid_executed <> '';") -ne '1') {
                throw 'The selected recovery candidate must have an existing GTID set.'
            }
            foreach ($snapshot in $records) {
                foreach ($gtid in @($snapshot.executed, $snapshot.received)) {
                    if ($gtid -notmatch '^[0-9A-Fa-f:,\r\n-]*$' -or
                        (Invoke-MySql "SELECT GTID_SUBSET('$gtid',@@GLOBAL.gtid_executed);") -ne '1') {
                        throw 'This candidate has not executed all known transactions. Keep the group offline.'
                    }
                }
            }
            if ((Read-Host 'Confirm all three nodes remain OFFLINE and no other operator is recovering. Type RECUPERAR') -cne 'RECUPERAR') {
                throw 'Recovery cancelled.'
            }
            try { Invoke-MySql 'SET GLOBAL group_replication_bootstrap_group=ON; START GROUP_REPLICATION;' }
            finally { Invoke-MySql 'SET GLOBAL group_replication_bootstrap_group=OFF;' }
        }
        'Preflight' {
            foreach ($number in 1..3) {
                $hostName = "mysql-$number.gr.test"
                $resolved = @(Invoke-Docker ($base + @('exec','-T','mysql','getent','ahostsv4',$hostName)))
                $expected = if ("$number" -eq $id) { '172.30.50.10' } else { $settings["PC$($number)_IP"] }
                if (($resolved[0] -split '\s+')[0] -ne $expected) { throw "$hostName must resolve to $expected." }
                $port = if ("$number" -eq $id) { '3306' } else { '3307' }
                Invoke-Docker ($base + @('exec','-T','mysql','timeout','5','bash','-c','exec 3<>/dev/tcp/$0/$1',$expected,$port))
            }
            Write-Host 'MySQL name resolution and SQL TCP paths are reachable from the container.'
        }
        'Verify' {
            Invoke-Docker ($base + @('exec','-T','mysql','getent','ahostsv4','mysql-1.gr.test','mysql-2.gr.test','mysql-3.gr.test'))
            Invoke-MySql 'SELECT @@server_id,@@server_uuid,@@group_replication_group_name,@@group_replication_local_address,@@global.gtid_executed; SELECT MEMBER_HOST,MEMBER_PORT,MEMBER_STATE,MEMBER_ROLE FROM performance_schema.replication_group_members ORDER BY MEMBER_HOST;'
        }
        'Catalog' {
            if ((Get-HealthyWriter) -ne $settings.NODE_IP) { throw 'Run Catalog on the current primary.' }
            Invoke-MySql (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../databases/mysql/schema.sql') -Raw -Encoding UTF8)
            Invoke-MySql @"
CREATE USER IF NOT EXISTS 'ventas_app'@'%' IDENTIFIED BY '$($settings.MYSQL_PASSWORD)' REQUIRE SSL;
GRANT SELECT, INSERT ON ventas_catalogo.* TO 'ventas_app'@'%';
CREATE USER IF NOT EXISTS 'proxysql_monitor'@'%' IDENTIFIED BY '$($settings.MYSQL_MONITOR_PASSWORD)' REQUIRE SSL;
GRANT REPLICATION CLIENT ON *.* TO 'proxysql_monitor'@'%';
GRANT SELECT ON performance_schema.* TO 'proxysql_monitor'@'%';
"@
        }
        'Proxy' {
            $writer = Get-HealthyWriter
            Invoke-Docker ($proxy + @('up','-d','--no-deps','--pull','never','proxysql'))
            $deadline = (Get-Date).AddSeconds(30)
            do {
                try { $null = Invoke-Proxy 'SELECT 1;'; break }
                catch {
                    $fallback = $false
                    try { $fallback = (Invoke-Proxy 'SELECT COUNT(*) FROM mysql_users;' 'admin') -eq '0' } catch {}
                    if ($fallback) {
                        Invoke-Proxy "UPDATE global_variables SET variable_value='admin:$($settings.PROXYSQL_ADMIN_PASSWORD)' WHERE variable_name='admin-admin_credentials'; LOAD ADMIN VARIABLES TO RUNTIME; SAVE ADMIN VARIABLES TO DISK;" 'admin'
                        break
                    }
                    if ((Get-Date) -gt $deadline) { throw 'ProxySQL did not accept the current admin password.' }
                    Start-Sleep -Seconds 2
                }
            } while ($true)
            Invoke-Proxy @"
UPDATE global_variables SET variable_value='ventas_monitor:$($settings.MYSQL_MONITOR_PASSWORD)' WHERE variable_name='admin-stats_credentials';
LOAD ADMIN VARIABLES TO RUNTIME;
SAVE ADMIN VARIABLES TO DISK;
UPDATE global_variables SET variable_value='proxysql_monitor' WHERE variable_name='mysql-monitor_username';
UPDATE global_variables SET variable_value='$($settings.MYSQL_MONITOR_PASSWORD)' WHERE variable_name='mysql-monitor_password';
LOAD MYSQL VARIABLES TO RUNTIME;
SAVE MYSQL VARIABLES TO DISK;
INSERT OR REPLACE INTO mysql_group_replication_hostgroups
(writer_hostgroup,backup_writer_hostgroup,reader_hostgroup,offline_hostgroup,active,max_writers,writer_is_also_reader,max_transactions_behind)
VALUES (10,20,30,40,1,1,0,100);
LOAD MYSQL SERVERS TO RUNTIME;
SAVE MYSQL SERVERS TO DISK;
INSERT OR REPLACE INTO mysql_users (username,password,active,default_hostgroup,default_schema,transaction_persistent)
VALUES ('ventas_app','$($settings.MYSQL_PASSWORD)',1,10,'ventas_catalogo',1);
LOAD MYSQL USERS TO RUNTIME;
SAVE MYSQL USERS TO DISK;
"@
            $deadline = (Get-Date).AddSeconds(60)
            do {
                try {
                    $route = Invoke-Proxy "SELECT CONCAT(@@report_host,':',@@global.read_only);" $settings.MYSQL_PASSWORD -Application
                    if ($route -eq "$($writer):0") { break }
                } catch {}
                if ((Get-Date) -gt $deadline) { throw 'ProxySQL did not route the application to the current primary.' }
                Start-Sleep -Seconds 2
            } while ($true)
        }
        'Seed' {
            $writer = Get-HealthyWriter
            $route = Invoke-Proxy 'SELECT CONCAT(@@report_host,'':'',@@global.read_only);' $settings.MYSQL_PASSWORD -Application
            if ($route -ne "$($writer):0") { throw 'ProxySQL is not routing to the confirmed primary.' }
            foreach ($name in 'MYSQL_HOST','MYSQL_PORT','MYSQL_USER','MYSQL_DATABASE') {
                $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
            }
            $env:MYSQL_HOST = '127.0.0.1'
            $env:MYSQL_PORT = '6033'
            $env:MYSQL_USER = 'ventas_app'
            $env:MYSQL_DATABASE = 'ventas_catalogo'
            & node (Join-Path $PSScriptRoot '../../backend/src/seeds/seedMysql.js')
            if ($LASTEXITCODE -ne 0) { throw 'Seed failed.' }
            $writerAfterSeed = Get-HealthyWriter
            if ($writerAfterSeed -ne $writer) { throw 'Primary changed during seed. Inspect counts before retrying.' }
            $counts = Invoke-Proxy 'SELECT CONCAT_WS('','',(SELECT COUNT(*) FROM ventas_catalogo.categorias),(SELECT COUNT(*) FROM ventas_catalogo.proveedores),(SELECT COUNT(*) FROM ventas_catalogo.clientes),(SELECT COUNT(*) FROM ventas_catalogo.clientes_contacto),(SELECT COUNT(*) FROM ventas_catalogo.productos));' $settings.MYSQL_PASSWORD -Application
            if ($counts -ne '1000,1000,22000,22000,8000') { throw 'Unexpected seed counts. Review data before retrying.' }
        }
        'Integrity' {
            Get-CatalogCounts
            Invoke-MySql 'CHECKSUM TABLE ventas_catalogo.categorias,ventas_catalogo.proveedores,ventas_catalogo.clientes,ventas_catalogo.clientes_contacto,ventas_catalogo.productos EXTENDED;'
        }
        'Stop' {
            if ($id -eq '1') { Invoke-Docker ($proxy + @('stop','proxysql')) }
            if ((Get-RecoverySnapshot).active -gt 0) { Invoke-MySql 'STOP GROUP_REPLICATION;' }
            Invoke-Docker ($base + @('stop','mysql'))
        }
    }
} finally {
    foreach ($name in $savedEnv.Keys) { [Environment]::SetEnvironmentVariable($name,$savedEnv[$name],'Process') }
    if ($locked) { $lock.ReleaseMutex() }
    $lock.Dispose()
}
