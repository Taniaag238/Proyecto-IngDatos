param(
    [Parameter(Mandatory)]
    [ValidateSet('Prepare', 'Bootstrap', 'Join', 'Verify')]
    [string]$Action
)

$ErrorActionPreference = 'Stop'

$envFile = Join-Path $PSScriptRoot '.env'
$composeFile = Join-Path $PSScriptRoot 'compose.yml'

$settings = @{}

foreach ($line in Get-Content $envFile) {
    if ($line -match '^([A-Z0-9_]+)=(.*)$') {
        $settings[$Matches[1]] = $Matches[2].Trim()
    }
}

$composeArgs = @(
    'compose',
    '--env-file', $envFile,
    '-f', $composeFile
)

function Invoke-MySql($Sql) {
    $Sql | & docker @composeArgs exec -T mysql sh -c 'export MYSQL_PWD=$MYSQL_ROOT_PASSWORD; exec mysql --protocol=tcp --host=localhost -uroot'

    if ($LASTEXITCODE -ne 0) {
        throw 'Error al ejecutar la consulta MySQL.'
    }
}

switch ($Action) {

    'Prepare' {
        $password = $settings.MYSQL_REPL_PASSWORD

        if ($password -cnotmatch '^[A-Za-z0-9]{16,128}$') {
            throw 'Contrasena de replicacion invalida.'
        }

        Invoke-MySql @"
SET SESSION sql_log_bin=0;

CREATE USER IF NOT EXISTS 'replicador'@'%'
IDENTIFIED BY '$password';

ALTER USER 'replicador'@'%'
IDENTIFIED BY '$password';

GRANT REPLICATION SLAVE,
CONNECTION_ADMIN,
BACKUP_ADMIN,
GROUP_REPLICATION_STREAM
ON *.* TO 'replicador'@'%';

SET GLOBAL group_replication_recovery_get_public_key=ON;

CHANGE REPLICATION SOURCE TO
SOURCE_USER='replicador',
SOURCE_PASSWORD='$password'
FOR CHANNEL 'group_replication_recovery';

SET SESSION sql_log_bin=1;
"@

        Write-Host 'Usuario de replicacion preparado.'
    }

    'Bootstrap' {
        if ($settings.NODE_ID -ne '1') {
            throw 'La inicializacion solo se permite en PC1.'
        }

        Write-Host 'Usar exclusivamente en un grupo nuevo.'
        Write-Host 'Los tres nodos deben estar vacios y OFFLINE.'

        $confirm = Read-Host 'Escribe INICIALIZAR para continuar'

        if ($confirm -ne 'INICIALIZAR') {
            throw 'Operacion cancelada.'
        }

        try {
            Invoke-MySql @"
SET GLOBAL group_replication_bootstrap_group=ON;
START GROUP_REPLICATION;
"@
        }
        finally {
            Invoke-MySql @"
SET GLOBAL group_replication_bootstrap_group=OFF;
"@
        }
    }

    'Join' {
        Invoke-MySql 'START GROUP_REPLICATION;'
    }

    'Verify' {
        Invoke-MySql @"
SELECT
    MEMBER_ID,
    MEMBER_HOST,
    MEMBER_PORT,
    MEMBER_STATE,
    MEMBER_ROLE
FROM performance_schema.replication_group_members;

SELECT
    @@server_id,
    @@hostname,
    @@global.read_only,
    @@global.super_read_only;

SELECT @@GLOBAL.gtid_executed;
"@
    }
}