const { consultas } = require('../../src/services/monitoreo/consultas');

function muestraMonitoreo(now, { writer = 1 } = {}) {
    const grupos = Object.fromEntries(Object.keys(consultas).map(k => [k, []]));
    const push = (group, name, labels, value, time = now - 5) => grupos[group].push({
        labels: { ...(name && { __name__: name }), ...labels }, value, time
    });
    const backend = { job: 'backend', site: 'pc1', instance: '192.168.3.101:3000' };
    const windows = { job: 'windows', site: 'pc1', instance: '192.168.3.101:9182' };
    const windowsDown = { job: 'windows', site: 'pc2', instance: '192.168.3.102:9182' };
    push('objetivos','up', windows, 1);
    push('objetivos','up', windowsDown, 0);
    push('objetivos','up', { ...windows, site: 'pc3', instance: '192.168.3.103:9182' }, 1, now - 100);
    push('objetivos','up', backend, 1);
    push('objetivos','up', { job: 'grafana', instance: 'grafana:3000' }, 1);
    push('objetivos','up', { job: 'haproxy', site: 'pc1', instance: 'haproxy:9404' }, 1);
    for (let i = 1; i <= 3; i++) {
        const site = 'pc' + i;
        push('objetivos','up', { job: 'db-agent', site }, 1);
        const target = (engine, name) => {
            const labels = { site, engine, target: name };
            push('objetivos','ventas_exporter_target_up', labels, 1);
            return labels;
        };
        const mysql = target('mysql', 'mysql' + i);
        push('mysql','ventas_mysql_primary', mysql, Number(i === writer));
        push('mysql','ventas_mysql_secondary', mysql, Number(i !== writer));
        push('mysql','ventas_mysql_group_online', mysql, 3);
        push('mysql','ventas_mysql_member_online', mysql, 1);
        push('mysql','ventas_mysql_group_queue', { ...mysql, stage: 'certifier' }, i - 1);
        if (i > 1) {
            const idx = i - 1;
            const pg = target('postgresql', 'pg' + idx);
            push('postgres','ventas_postgres_primary', pg, Number(idx === writer));
            push('postgres','ventas_postgres_standby', pg, Number(idx !== writer));
            if (idx === writer) {
                push('postgres','ventas_postgres_streaming_replicas', pg, 1);
                push('postgres','ventas_postgres_replay_lag_seconds', pg, 2);
                push('postgres','ventas_postgres_wal_lag_bytes', { ...pg, perspective: 'primary_replay' }, 512);
            } else {
                push('postgres','ventas_postgres_receiver_streaming', pg, 1);
                push('postgres','ventas_postgres_wal_lag_bytes', { ...pg, perspective: 'receive_replay' }, 256);
            }
            push('proxies','haproxy_server_status', { job:'haproxy', site:'pc1', proxy:'postgres_writer', state:'UP', server: 'pg' + idx },
                Number(idx === writer));
        }
        for (const [cluster, prefijo] of [['configLab','cfg'],['shardA','a'],['shardB','b']]) {
            const mongo = { ...target('mongodb', prefijo + i), cluster };
            push('mongo','ventas_mongo_primary', mongo, Number(i === 1));
            push('mongo','ventas_mongo_secondary', mongo, Number(i !== 1));
            push('mongo','ventas_mongo_members_healthy', mongo, cluster === 'shardB' ? 2 : 3);
            if (i !== 1) push('mongo','ventas_mongo_replication_lag_seconds', mongo, 9);
        }
        if (i < 3) push('mongo','ventas_mongo_shards_registered', target('mongodb', 'router' + i), 2);
        if (i === 1) push('proxies','ventas_proxysql_backends_online', { ...target('proxysql','proxysql'), hostgroup: '10' }, 1);
    }
    push('cpu',null,{ ...windows, indicador:'cpu' }, 31.25, now);
    push('cpu',null,{ ...windows, indicador:'cpu_fecha' }, now - 12, now);
    push('windows','windows_memory_available_bytes', windows, 2 * 1073741824);
    push('windows','windows_memory_committed_bytes', windows, 3);
    push('windows','windows_memory_commit_limit_bytes', windows, 4);
    push('windows','windows_logical_disk_free_bytes', { ...windows, volume:'C:' }, 60, now - 10);
    push('windows','windows_logical_disk_size_bytes', { ...windows, volume:'C:' }, 80);
    push('windows','windows_logical_disk_free_bytes', { ...windows, volume:'D:' }, 0);
    push('windows','windows_logical_disk_size_bytes', { ...windows, volume:'D:' }, 20);
    for (const [indicador, value] of [['solicitudes', 123], ['solicitudes_s', 2.5], ['errores_5xx_s', 0], ['p95_ms', 180]]) {
        push('backend',null,{ ...backend, indicador }, value, now);
        push('backend',null,{ ...backend, indicador: indicador + '_fecha' }, now - 9, now);
    }
    push('outbox','ventas_database_up',{ ...backend, engine:'mysql' },1);
    push('outbox','ventas_database_up',{ ...backend, engine:'postgresql' },1);
    push('outbox','ventas_outbox_snapshot_up',backend,1);
    for (const [state, value] of [['pendiente',5],['procesado',100],['conflicto',0]]) {
        push('outbox','ventas_outbox_rows',{ ...backend, state },value);
    }
    push('outbox','ventas_outbox_retries_total',backend,3);
    push('outbox','ventas_outbox_oldest_pending_seconds',backend,8);
    for (const [metric, value, labels] of [
        ['runs_total',2], ['requests_total',16,{result:'success'}], ['requests_total',4,{result:'failure'}],
        ['last_requests',8,{result:'success'}], ['last_requests',2,{result:'failure'}],
        ['last_latency_seconds',0.125,{statistic:'p50'}], ['last_latency_seconds',0.5,{statistic:'p95'}],
        ['last_duration_seconds',1.5], ['last_requests_per_second',5], ['last_timestamp_seconds',now - 7200]
    ]) push('simulador','ventas_simulation_' + metric,{ ...backend, ...labels },value);

    push('simulador_tasas',null,{ ...backend, indicador: 'exitosas_s_5m' }, 0.2, now);
    push('simulador_tasas',null,{ ...backend, indicador: 'exitosas_s_5m_fecha' }, now - 5, now);
    const alerts = [
        { labels: { alertname: 'ServicioNoDisponible', severity: 'critical', site: 'pc2', secret: 'fixture-privado' },
            state: 'firing', activeAt: new Date((now - 30) * 1000).toISOString(), annotations: { summary: 'fixture-privado' } },
        { labels: { alertname: 'ReglaExterna' }, state: 'firing' }
    ];
    return { grupos, alerts };
}

function respuestaPrometheus(group, rows) {
    const vector = ['cpu','backend','simulador_tasas'].includes(group);
    return { status: 'success', data: { resultType: vector ? 'vector' : 'matrix', result: rows.map(r => {
        const value = [r.time, r.value === null ? 'NaN' : String(r.value)];
        return { metric: r.labels, ...(vector ? { value } : { values: [value] }) };
    }) } };
}

module.exports = { muestraMonitoreo, respuestaPrometheus };
