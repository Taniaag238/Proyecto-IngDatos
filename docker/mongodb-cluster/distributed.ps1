#ARRANQUE VERIFICACION Y ADMINISTRACION DE CLUSTER

[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Config','Inventory','StartMembers','StartRouter','Preflight','InitSets','InitRouter','Health','Distribute','Verify','Snapshot','Primary','StartNode','StopNode','StopRouter','StopMembers','InspectPublisherRole','UpdatePublisherRole','VerifyPublisherRole')][string]$Action,
    [Parameter(Mandatory)][ValidateRange(1,3)][int]$PC,
    [Parameter(Mandatory)][ValidatePattern('^ventas-mongo-dist-[a-z0-9-]+$')][string]$Project,
    [Parameter(Mandatory)][string]$EnvFile,
    [string]$Context='desktop-linux',
    [switch]$StaticPeers,
    [string]$Node,
    [ValidatePattern('^[0-9a-fA-F]{24}$')][string]$SummaryId,
    [ValidateSet('configLab','shardA','shardB')][string]$Set='shardA'
)
$ErrorActionPreference='Stop'
$members=@("cfg$PC","a$PC","b$PC")
$router="router$PC"
$localNodes=@($members)
if($PC -ne 3){$localNodes+=$router}
$dc=@('--context',$Context,'compose','-p',$Project,'--env-file',(Resolve-Path -LiteralPath $EnvFile).Path,
    '-f',(Join-Path $PSScriptRoot 'docker-compose.yml'),'-f',(Join-Path $PSScriptRoot 'compose.distributed.yml'))
if($StaticPeers){$dc+=@('-f',(Join-Path $PSScriptRoot 'compose.lan-hosts.yml'))}
$dc+=@('--profile','sharded')
function Invoke-Compose {
    & docker @dc @args
    if($LASTEXITCODE -ne 0){throw "Compose failed: $($args[0])"}
}
function Invoke-Mongo($Service,$Command,$ReplicaSet='router') {
    $port=$compose.services.$Service.command[1]
    $options=@('exec','-T','-e','LAB_CREATE_MONITOR=1','-e',"LAB_ACTION=$Command",'-e',"LAB_SET=$ReplicaSet",'-e',"LAB_PORT=$port")
    if($Command -eq 'publisher-verify' -and $SummaryId){$options+=@('-e',"LAB_SUMMARY_ID=$SummaryId")}
    Invoke-Compose @options $Service mongosh --nodb --quiet --file /lab/cluster.js
}
function Test-LanAddress([string]$Value) {
    $ip=$null
    return [Net.IPAddress]::TryParse($Value,[ref]$ip) -and
        $ip.AddressFamily -eq [Net.Sockets.AddressFamily]::InterNetwork -and
        ![Net.IPAddress]::IsLoopback($ip) -and !$ip.Equals([Net.IPAddress]::Any)
}
$compose=(Invoke-Compose config --format json | Out-String) | ConvertFrom-Json
$settings=$compose.services.("cfg$PC").environment
$layout=[ordered]@{cfg='MONGO_CONFIG_HOSTS';a='MONGO_SHARD_A_HOSTS';b='MONGO_SHARD_B_HOSTS'}
$endpoints=@()
$lan=$null
foreach($prefix in $layout.Keys){
    $hosts=$settings.($layout[$prefix]) -split ','
    if($hosts.Count -ne 3){throw "Expected three addresses for $prefix"}
    for($i=1;$i -le 3;$i++){
        $service=$compose.services.("$prefix$i")
        $publish=@($service.ports)[0]
        $port=$service.command[1]
        $dns=@($service.networks.lab.aliases)[0]
        if($dns -notmatch '^[a-z0-9-]+(\.[a-z0-9-]+)+$' -or $hosts[$i-1] -cne "${dns}:${port}" -or
            [string]$publish.target -ne [string]$port -or [string]$publish.published -ne [string]$port){
            throw "DNS, replica set address and ports differ for $prefix$i"
        }
        if(!(Test-LanAddress $publish.host_ip)){
            throw 'Use the specific LAN IPv4 address as MONGO_LAN_BIND'
        }
        $lan=$publish.host_ip
        $endpoints+=$hosts[$i-1]
    }
}
foreach($i in 1,2){
    $service=$compose.services.("router$i")
    $published=@($service.ports)
    if($published.Count -ne 1 -or $published[0].host_ip -ne $lan -or
        [string]$published[0].published -ne [string]$service.command[1]){
        throw "Unexpected published endpoint for router$i"
    }
}
if(@($endpoints | Sort-Object -Unique).Count -ne 9){throw 'Each member must have a distinct advertised endpoint'}
if($StaticPeers){
    $peerAddresses=@{}
    foreach($i in 1,2,3){
        $peers=$compose.services.("cfg$i").extra_hosts
        if($peers -is [pscustomobject]){
            $peers=@($peers.PSObject.Properties | ForEach-Object {"$($_.Name)=$($_.Value)"})
        }
        foreach($peer in $peers){
            $dns,$ip=$peer -split '=',2
            if(!(Test-LanAddress $ip) -or ($peerAddresses.ContainsKey($dns) -and $peerAddresses[$dns] -ne $ip)){
                throw 'Invalid or conflicting static peer address'
            }
            $peerAddresses[$dns]=$ip
        }
    }
    $cfgDns=1..3 | ForEach-Object { @($compose.services.("cfg$_").networks.lab.aliases)[0] }
    if($peerAddresses.Count -ne 9 -or @($cfgDns | ForEach-Object {$peerAddresses[$_]} | Sort-Object -Unique).Count -ne 3 -or
        $peerAddresses[$cfgDns[$PC-1]] -ne $lan){throw 'Set three distinct peer IPs and bind to the IP of this PC'}
}
$passwords=@('ADMIN','APP','LOADER','DIAG','MONITOR' | ForEach-Object { [string]$settings.("MONGO_${_}_PASSWORD") })
if(@($passwords | Where-Object Length -lt 16).Count -or @($passwords | Sort-Object -Unique).Count -ne 5){
    throw 'Configure five distinct private passwords of at least 16 characters'
}
$budget=($localNodes | ForEach-Object {[long]$compose.services.$_.mem_limit} | Measure-Object -Sum).Sum
$key=@($compose.services.("cfg$PC").volumes | Where-Object target -eq '/secrets/key')[0].source
if($Action -eq 'Config'){
    [pscustomobject]@{ PC=$PC; Nodes=$localNodes; Advertised=$endpoints; Bind=$lan; CapMiB=$budget/1MB; DockerFloorMiB=($budget+768MB)/1MB }
    return
}
if ($StaticPeers -and $env:OS -eq 'Windows_NT' -and
    !(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $lan -ErrorAction SilentlyContinue)) {
    throw "The configured LAN address $lan is not assigned to this PC."
}
$existing=@(Invoke-Compose ps -a --format '{{.Service}}')
if(@($existing | Where-Object {$_ -and $_ -notin $localNodes}).Count){throw 'Use a separate Compose project per host'}
foreach($service in $members){
    foreach($mount in @($compose.services.$service.volumes | Where-Object type -eq 'volume')){
        if($compose.volumes.($mount.source).name -ne "${Project}_$($mount.source)"){throw "Unexpected volume for $service"}
    }
}
if($Action -in 'StartMembers','StartRouter','StartNode'){
    if(!(Test-Path -LiteralPath $key -PathType Leaf)){throw 'Missing private keyFile'}
    $capacity=[long](& docker --context $Context info --format '{{.MemTotal}}')
    if($LASTEXITCODE -ne 0 -or $capacity -lt $budget+768MB){throw 'Insufficient Docker capacity for this host'}
    if($env:OS -eq 'Windows_NT'){
        $memory=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
        if($memory.AvailableMBytes -lt 1024 -or $memory.CommittedBytes -ge 0.9*$memory.CommitLimit){
            throw 'Insufficient Windows memory headroom'
        }
    }
}
if($Action -in 'InitSets','InitRouter','Distribute' -and $PC -ne 1){throw 'Run this action on PC1'}
if($Action -in 'StartRouter','Verify','Snapshot','InspectPublisherRole','UpdatePublisherRole','VerifyPublisherRole' -and $PC -eq 3){throw 'This action requires a local Mongos'}
if($Action -in 'StartNode','StopNode' -and $Node -notin $localNodes){throw 'Specify a node assigned to this PC'}

switch($Action){
    Inventory {
        $ids=@(Invoke-Compose ps -aq)
        if($ids.Count){
            & docker --context $Context inspect --format '{{.Name}} {{.State.Status}} oom={{.State.OOMKilled}} exit={{.State.ExitCode}} stopped={{.State.FinishedAt}}' @ids
            if($LASTEXITCODE -ne 0){throw 'Cannot inspect MongoDB containers'}
        }
        & docker --context $Context volume ls --filter "label=com.docker.compose.project=$Project"
        if($LASTEXITCODE -ne 0){throw 'Cannot list MongoDB volumes'}
    }
    StartMembers { Invoke-Compose up -d --no-recreate --no-deps --pull never @members }
    StartRouter { Invoke-Compose up -d --no-recreate --no-deps --pull never $router }
    Preflight {
        $running=@(Invoke-Compose ps --services --status running)
        if(@($members | Where-Object {$_ -notin $running}).Count){throw 'Start all local members before preflight'}
        foreach($service in ($localNodes | Where-Object {$_ -in $running})){
            foreach($endpoint in $endpoints){
                $hostName,$port=$endpoint -split ':'
                Invoke-Compose exec -T $service timeout 5 bash -c 'exec 3<>/dev/tcp/$0/$1' $hostName $port
            }
            "$service reached all nine member endpoints"
        }
    }
    InitSets {
        Invoke-Mongo cfg1 init-set configLab
        Invoke-Mongo a1 init-set shardA
        Invoke-Mongo b1 init-set shardB
    }
    InitRouter { Invoke-Mongo router1 init-router }
    Health {
        Invoke-Mongo "cfg$PC" health configLab
        Invoke-Mongo "a$PC" health shardA
        Invoke-Mongo "b$PC" health shardB
    }
    Primary {
        $service=switch($Set){configLab{"cfg$PC"} shardA{"a$PC"} shardB{"b$PC"}}
        Invoke-Mongo $service primary $Set
    }
    Distribute { Invoke-Mongo router1 distribute }
    Verify { Invoke-Mongo $router audit }
    InspectPublisherRole { Invoke-Mongo $router publisher-inspect }
    UpdatePublisherRole { Invoke-Mongo $router publisher-update }
    VerifyPublisherRole { Invoke-Mongo $router publisher-verify }
    Snapshot { Invoke-Mongo $router snapshot }
    StartNode { Invoke-Compose start $Node }
    StopNode { Invoke-Compose stop -t 120 $Node }
    StopRouter { if($PC -ne 3){Invoke-Compose stop -t 120 $router} }
    StopMembers { Invoke-Compose stop -t 120 @members }
}
