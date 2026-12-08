const raw = (names, filter = '') => `{__name__=~"${names.join('|')}"${filter}}[4m]`;
const backend = '{job="backend"}';

function derivados(items) {
    const etiquetar = (exp, name) => `label_replace((${exp}),"indicador","${name}","instance",".*")`;
    return items.flatMap(([key, expr, source, dimensions]) => [
        etiquetar(expr, key),
        etiquetar(`min by (${dimensions}) (timestamp(${source}))`, key + '_fecha')
    ]).join(' or ');
}

const cpu = 'windows_cpu_time_seconds_total{job="windows",mode="idle",core!="_Total"}';
const requests = 'ventas_http_requests_total' + backend;
const errors = 'ventas_http_requests_total{job="backend",status=~"5.."}';
const buckets = 'ventas_http_duration_seconds_bucket' + backend;
const simCounter = result => `ventas_simulation_requests_total{job="backend",result="${result}"}`;

const consultas = {
    objetivos: raw(['up', 'ventas_exporter_target_up', 'ventas_exporter_feature_up']),
    windows: raw([
        'windows_memory_available_bytes', 'windows_memory_committed_bytes', 'windows_memory_commit_limit_bytes',
        'windows_logical_disk_free_bytes', 'windows_logical_disk_size_bytes'
    ], ',job="windows"'),
    cpu: derivados([['cpu', `100 * (1 - avg by (instance,site) (rate(${cpu}[5m])))`, cpu, 'instance,site']]),
    mysql: raw(['ventas_mysql_group_online', 'ventas_mysql_member_online', 'ventas_mysql_primary', 'ventas_mysql_secondary',
        'ventas_mysql_group_queue']),
    postgres: raw(['ventas_postgres_primary', 'ventas_postgres_standby', 'ventas_postgres_receiver_streaming',
        'ventas_postgres_streaming_replicas', 'ventas_postgres_wal_lag_bytes', 'ventas_postgres_replay_lag_seconds']),
    mongo: raw(['ventas_mongo_primary', 'ventas_mongo_secondary', 'ventas_mongo_members_healthy',
        'ventas_mongo_replication_lag_seconds', 'ventas_mongo_shards_registered']),
    proxies: raw(['ventas_proxysql_backends_online', 'haproxy_server_status']),
    backend: derivados([
        ['solicitudes', `sum by (instance,site) (${requests})`, requests, 'instance,site'],
        ['solicitudes_s', `sum by (instance,site) (rate(${requests}[5m]))`, requests, 'instance,site'],
        ['errores_5xx_s', `sum by (instance,site) (rate(${errors}[5m]))`, errors, 'instance,site'],
        ['p95_ms', `1000 * histogram_quantile(0.95, sum by (instance,site,le) (rate(${buckets}[5m])))`, buckets, 'instance,site']
    ]),
    outbox: raw(['ventas_database_up', 'ventas_outbox_snapshot_up', 'ventas_outbox_rows',
        'ventas_outbox_oldest_pending_seconds', 'ventas_outbox_retries_total'], ',job="backend"'),
    simulador: raw(['ventas_simulation_runs_total', 'ventas_simulation_requests_total', 'ventas_simulation_last_requests',
        'ventas_simulation_last_duration_seconds', 'ventas_simulation_last_latency_seconds',
        'ventas_simulation_last_requests_per_second', 'ventas_simulation_last_timestamp_seconds'], ',job="backend"'),
    simulador_tasas: derivados([['exitosas_s_5m','success'], ['fallidas_s_5m','failure']].map(([key, result]) => [
        key, `sum by (instance,site) (rate(${simCounter(result)}[5m]))`, simCounter(result), 'instance,site'
    ]))
};

const alertas = new Set([
    'ServicioNoDisponible', 'MotorNoDisponible', 'ColectorIncompleto', 'MySQLReplicacionDegradada', 'MySQLSinPrimario',
    'ProxySQLSinEscritor', 'MySQLColaReplicacion', 'PostgresStreamingDegradado', 'PostgresSinPrimario', 'PostgresWALRetrasado',
    'HAProxySinEscritor', 'MongoReplicaSetDegradado', 'MongoSinPrimario', 'MongoReplicacionRetrasada', 'MongoShardsFaltantes',
    'MongoHuerfanos', 'BackendMotorNoDisponible', 'BackendErroresElevados', 'BackendLatenciaElevada',
    'OutboxSnapshotNoDisponible', 'OutboxAcumulado', 'OutboxConflictos', 'WindowsMemoriaBaja', 'WindowsCPUElevada',
    'WindowsMemoriaConfirmadaAlta', 'WindowsDiscoBajo'
]);

module.exports = { consultas, alertas };
