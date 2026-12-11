[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Initialize','Start','Stop','Verify','Status','Distribute','Snapshot')][string]$Action,
    [Parameter(Mandatory)][ValidateSet('replica','sharded')][string]$Mode,
    [Parameter(Mandatory)][ValidatePattern('^ventas-mongo-[a-z0-9-]+$')][string]$Project,
    [Parameter(Mandatory)][string]$EnvFile,
    [string]$Context='desktop-linux'
)
$ErrorActionPreference='Stop'
$dc=@('--context',$Context,'compose','-p',$Project,'--env-file',
    (Resolve-Path -LiteralPath $EnvFile).Path,'-f',(Join-Path $PSScriptRoot 'docker-compose.yml'),'--profile',$Mode)
$replica=@('rs1','rs2','rs3')
$config=@('cfg1','cfg2','cfg3')
$shards=@('a1','a2','a3','b1','b2','b3')
$routers=@('router1','router2')
$nodes=if($Mode -eq 'replica'){$replica}else{$config+$shards+$routers}

function Invoke-Compose([string[]]$Arguments) {
    & docker @dc @Arguments
    if($LASTEXITCODE -ne 0){throw "Compose failed: $($Arguments[0])."}
}

function Invoke-Mongo($Service,$Command,$Set='replicaLab') {
    $port=[string]$compose.services.$Service.command[1]
    Invoke-Compose @('exec','-T','-e',"LAB_ACTION=$Command",'-e',"LAB_SET=$Set",'-e',"LAB_PORT=$port",
        $Service,'mongosh','--nodb','--quiet','--file','/lab/cluster.js')
}

function Assert-ShardedCapacity {
    $budget=[long]0
    foreach($service in $nodes){$budget += [long]$compose.services.$service.mem_limit}
    $capacity=[long](& docker --context $Context info --format '{{.MemTotal}}')
    if($LASTEXITCODE -ne 0){throw 'Could not read Docker memory.'}
    $running=@(& docker --context $Context ps --format '{{json .}}')
    if($LASTEXITCODE -ne 0){throw 'Could not inventory running containers.'}
    $outside=@($running | ForEach-Object {$_ | ConvertFrom-Json} | Where-Object {
        ($_.Labels -split ',') -notcontains "com.docker.compose.project=$Project"
    } | ForEach-Object ID)
    $other=[double]0
    if($outside.Count){
        foreach($line in (& docker --context $Context stats --no-stream --format '{{.MemUsage}}' $outside)){
            if($line -notmatch '^([\d.]+)(B|KiB|MiB|GiB)\s*/'){throw 'Could not parse container memory.'}
            $units=@{B=1;KiB=1KB;MiB=1MB;GiB=1GB}
            $other += [double]::Parse($Matches[1],[Globalization.CultureInfo]::InvariantCulture) * $units[$Matches[2]]
        }
        if($LASTEXITCODE -ne 0){throw 'Could not sample container memory.'}
    }
    $required=$budget+$other+768MB
    "Docker memory MiB: available=$([math]::Round($capacity/1MB)); laboratory caps=$([math]::Round($budget/1MB)); other containers=$([math]::Round($other/1MB)); reserve=768; required=$([math]::Ceiling($required/1MB))"
    if($capacity -lt $required){throw 'Insufficient memory for the full topology. No MongoDB services were started.'}
}

$compose=(Invoke-Compose @('config','--format','json') | Out-String) | ConvertFrom-Json
$first=$nodes[0]
$servicesInProject=@(Invoke-Compose @('ps','-a','--format','{{.Service}}'))
if(@($servicesInProject | Where-Object {$_ -and $_ -notin $nodes}).Count){throw 'Use a separate project for each topology.'}
foreach($service in $nodes){
    foreach($mount in @($compose.services.$service.volumes | Where-Object type -eq 'volume')){
        if($compose.volumes.($mount.source).name -ne "${Project}_$($mount.source)"){
            throw "Unexpected volume assigned to $service."
        }
    }
}
foreach($name in @('MONGO_ADMIN_PASSWORD','MONGO_APP_PASSWORD','MONGO_LOADER_PASSWORD','MONGO_DIAG_PASSWORD')){
    if($compose.services.$first.environment.$name.Length -lt 16){throw "Set a private password of at least 16 characters in $name."}
}
$key=@($compose.services.$first.volumes | Where-Object target -eq '/secrets/key')[0].source
if($Action -in @('Initialize','Start') -and -not (Test-Path -LiteralPath $key -PathType Leaf)){throw 'The private keyFile is required.'}
if($Mode -eq 'sharded' -and $Action -in @('Initialize','Start')){Assert-ShardedCapacity}

switch($Action){
    Initialize {
        if($Mode -eq 'replica'){
            Invoke-Compose (@('up','-d')+$replica)
            Invoke-Mongo rs1 init-set
            Invoke-Mongo rs1 prepare
        } else {
            Invoke-Compose (@('up','-d')+$config+$shards)
            Invoke-Mongo cfg1 init-set configLab
            Invoke-Mongo a1 init-set shardA
            Invoke-Mongo b1 init-set shardB
            Invoke-Compose (@('up','-d')+$routers)
            Invoke-Mongo router1 init-router router
            Invoke-Mongo router2 verify router
        }
    }
    Start {
        Invoke-Compose (@('start')+$nodes)
    }
    Stop {
        if($Mode -eq 'sharded'){Invoke-Compose (@('stop','--timeout','120')+$routers)}
        Invoke-Compose (@('stop','--timeout','120')+@($nodes | Where-Object {$_ -notin $routers}))
    }
    Verify {
        if($Mode -eq 'replica'){Invoke-Mongo rs1 verify}
        else {
            Invoke-Mongo router1 audit router
            Invoke-Mongo router2 audit router
            $firstView=@(Invoke-Mongo router1 snapshot router)
            $secondView=@(Invoke-Mongo router2 snapshot router)
            if(Compare-Object $firstView $secondView -SyncWindow 0){throw 'Router views differ.'}
        }
    }
    Snapshot {
        if($Mode -eq 'replica'){Invoke-Mongo rs1 snapshot}
        else{Invoke-Mongo router1 snapshot router}
    }
    Status {
        if($Mode -eq 'replica'){Invoke-Mongo rs1 status}
        else {
            Invoke-Mongo cfg1 status configLab
            Invoke-Mongo a1 status shardA
            Invoke-Mongo b1 status shardB
        }
    }
    Distribute {
        if($Mode -ne 'sharded'){throw 'Distribution requires both shards.'}
        Invoke-Mongo router1 distribute router
        Invoke-Mongo router2 distribution router
    }
}
