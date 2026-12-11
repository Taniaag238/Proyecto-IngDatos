[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Config','Validate','Start','Stop','Inventory','Watch')][string]$Action,
    [string]$Project='ventas-monitoring',
    [string]$EnvFile,
    [switch]$Agent,
    [ValidateRange(1,3)][int]$PC
)
$ErrorActionPreference='Stop'
if($Project -notmatch '^ventas-monitor[a-z0-9-]*$'){throw 'Expected a dedicated monitoring project'}
$dc=@('compose','-p',$Project,'-f',(Join-Path $PSScriptRoot 'compose.yml'))
if($EnvFile){$dc+=@('--env-file',(Resolve-Path -LiteralPath $EnvFile).Path)}
if($PC){
    if(!$EnvFile -or $Project -ne "ventas-monitor-dist-pc$PC"){throw 'Set the dedicated distributed project and private env file.'}
    if(!$Agent -and $PC -ne 1){throw 'The central services run only on PC1.'}
    if($Action -eq 'Start' -and !(Get-NetIPAddress -AddressFamily IPv4 -IPAddress "192.168.3.10$PC" -ErrorAction SilentlyContinue)){
        throw "Use the physical PC$PC to start this service."
    }
    $dc+=@('-f',(Join-Path $PSScriptRoot 'compose.distributed.yml'))
    if($PC -eq 1){$dc+=@('-f',(Join-Path $PSScriptRoot 'compose.distributed.pc1.yml'))}
}
if($Agent){$dc+=@('--profile','agent')}
function Compose {
    & docker @dc @args
    if($LASTEXITCODE){throw "Compose failed: $($args[0])"}
}
function Memory {
    if($env:OS -ne 'Windows_NT'){return}
    $hostMemory=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
    [pscustomobject]@{ AvailableMiB=$hostMemory.AvailableMBytes
        CommittedBytes=$hostMemory.CommittedBytes; CommitLimit=$hostMemory.CommitLimit }
}
function IsLow($m, [int]$Floor = 1024){
    return $m -and ($m.AvailableMiB -lt $Floor -or $m.CommittedBytes -ge 0.9*$m.CommitLimit)
}
function Inventory {
    $m=Memory
    if($m){$m | Format-List}
    $ids=@(Compose ps -aq)
    if(!$ids.Count){return}
    $running=@(Compose ps -q)
    if($running.Count){docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' @running}
    $states=@(docker inspect --format '{{.Name}} {{.State.Status}} oom={{.State.OOMKilled}} exit={{.State.ExitCode}}' @ids)
    if($LASTEXITCODE){throw 'Cannot inspect laboratory'}
    $states
}
if($PC -and $Action -in 'Config','Start'){
    $config = Compose config --format json | Out-String | ConvertFrom-Json
    if($Agent){
        $port = $config.services.exporter.ports[0]
        if($port.host_ip -ne "192.168.3.10$PC" -or $port.published -ne '9469'){
            throw "The agent must listen on the LAN address of PC$PC at port 9469."
        }
    } else {
        foreach($name in 'prometheus','grafana'){
            if($config.services.$name.ports[0].host_ip -ne '127.0.0.1'){
                throw "Bind $name to the loopback of PC1."
            }
        }
        $directory = ($config.services.prometheus.volumes | Where-Object target -eq '/etc/prometheus/targets').source
        if((Split-Path -Leaf $directory) -ne 'distributed'){
            throw 'Select the distributed Prometheus discovery directory.'
        }
    }
}
switch($Action){
    Config { Compose config --quiet }
    Validate { Compose config --quiet; Compose run --rm --no-deps --entrypoint /bin/promtool prometheus check config /etc/prometheus/prometheus.yml }
    Start {
        try {
            $services=if($Agent){@('exporter')}else{@('prometheus','grafana')}
            $limits=@{prometheus=256;grafana=384;exporter=128}
            foreach($service in $services){
                $m=Memory
                if(IsLow $m (1088 + $limits[$service])){throw "Insufficient Windows memory before starting $service"}
                if($PC){Compose up -d --no-build --pull never $service}
                else{Compose up -d $service}
                Inventory
                $m=Memory
                if(IsLow $m){throw 'Insufficient Windows memory after startup'}
            }
        } catch {
            Compose stop -t 45 @services
            throw
        }
    }
    Stop { Compose stop -t 45 }
    Inventory { Inventory }
    Watch {
        $bad=0
        while(@(Compose ps -q).Count){
            $m=Memory
            if($m){$m | Format-List}
            if(IsLow $m){$bad++}else{$bad=0}
            $ids=@(Compose ps -aq)
            $oom=@(docker inspect --format '{{.State.OOMKilled}}' @ids)
            if($LASTEXITCODE){throw 'Cannot inspect laboratory'}
            if($bad -ge 3 -or $oom -contains 'true'){
                Compose stop -t 45
                throw 'Stopped monitoring laboratory due to sustained memory pressure or OOM'
            }
            Start-Sleep 5
        }
    }
}
