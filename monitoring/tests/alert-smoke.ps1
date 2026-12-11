[CmdletBinding()]
param(
    [string]$PrometheusUrl='http://127.0.0.1:9090',
    [string]$Instance='host.docker.internal:3099',
    [string]$HttpBind='127.0.0.1',
    [int]$HttpPort=3099
)
$ErrorActionPreference='Stop'
function ResourceCheck {
    if($env:OS -ne 'Windows_NT'){return}
    $mem=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
    if($mem.AvailableMBytes -lt 1024 -or $mem.CommittedBytes -ge 0.9*$mem.CommitLimit){
        throw 'Windows memory guard reached. Stop the monitoring project if sustained.'
    }
}
function Until($label,$condition,[int]$seconds=100) {
    $deadline=(Get-Date).AddSeconds($seconds)
    do {
        ResourceCheck
        if(& $condition){"$([DateTime]::UtcNow.ToString('o')) $label";return}
        Start-Sleep 4
    } while((Get-Date) -lt $deadline)
    throw "Not observed: $label"
}
function Query([string]$query) {
    $data=Invoke-RestMethod ($PrometheusUrl+'/api/v1/query?query='+[uri]::EscapeDataString($query)) -TimeoutSec 4
    return $data.data.result
}
function TargetUp {
    $series=@(Query ('up{job="backend",instance="'+$Instance+'"}'))
    return ($series.Count -eq 1 -and $series[0].value[1] -eq '1')
}
function Firing {
    $data=Invoke-RestMethod ($PrometheusUrl+'/api/v1/alerts') -TimeoutSec 4
    return @($data.data.alerts | Where-Object {
        $_.state -eq 'firing' -and $_.labels.alertname -eq 'ServicioNoDisponible' -and $_.labels.instance -eq $Instance
    }).Count -gt 0
}
function StartFixture {
    $env:MONITOR_TEST_HTTP_PORT=[string]$HttpPort
    $env:MONITOR_TEST_HTTP_BIND=$HttpBind
    $file=Join-Path $PSScriptRoot 'smoke.js'
    Start-Process node -ArgumentList ('"{0}" --serve' -f $file) -PassThru -WindowStyle Hidden
}
$proc=$null
try {
    ResourceCheck
    if(Get-NetTCPConnection -LocalPort $HttpPort -State Listen -ErrorAction SilentlyContinue){throw 'Fixture port already in use'}
    $proc=StartFixture
    Until 'Backend target UP' {TargetUp}
    $local=Invoke-WebRequest "http://127.0.0.1:$HttpPort/api/health" -UseBasicParsing -TimeoutSec 4
    if($local.StatusCode -ne 200){throw 'Fixture health failed'}
    Until 'Actual HTTP counter collected' {
        @(Query ('ventas_http_requests_total{job="backend",instance="'+$Instance+'",route="/api/health",status="200"}')).Count -gt 0
    }
    Stop-Process -Id $proc.Id
    $proc.WaitForExit()
    $proc=$null
    Until 'ServicioNoDisponible firing' {Firing}
    $proc=StartFixture
    Until 'Target UP and alert resolved' {(TargetUp) -and !(Firing)}
} finally {
    if($proc -and !$proc.HasExited){Stop-Process -Id $proc.Id}
}
