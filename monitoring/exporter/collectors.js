const { createRequire } = require('node:module');
const dbRequire = createRequire(require('node:path').resolve(__dirname, '../../backend/package.json'));
const mysql = dbRequire('mysql2/promise');
const { Client } = dbRequire('pg');
const { MongoClient } = dbRequire('mongodb');

const mysqlStatus = new Map(Object.entries({
    Threads_connected: ['connections', 'gauge'], Threads_running: ['running_threads', 'gauge'],
    Queries: ['queries_total', 'counter'], Slow_queries: ['slow_queries_total', 'counter'],
    Com_commit: ['commits_total', 'counter'], Com_rollback: ['rollbacks_total', 'counter'],
    Innodb_rows_inserted: ['rows_inserted_total', 'counter'], Innodb_row_lock_waits: ['row_lock_waits_total', 'counter'],
    Aborted_connects: ['aborted_connects_total', 'counter'], Bytes_received: ['received_bytes_total', 'counter'],
    Bytes_sent: ['sent_bytes_total', 'counter'], Connection_errors_max_connections: ['connection_limit_errors_total', 'counter']
}).map(([key, metric]) => [key.toLowerCase(), metric]));

async function optional(emit, area, job) {
    try {
        await job();
        emit('ventas_exporter_feature_up', 1, { area });
    } catch {
        emit('ventas_exporter_feature_up', 0, { area });
    }
}

async function mysqlCollect(target, emit, ready) {
    const client = await mysql.createConnection({
        ...target.connection, connectTimeout: 2000, multipleStatements: false, enableKeepAlive: false
    });
    const query = async sql => (await client.query({ sql, timeout: 2000 }))[0];
    try {
        if (target.engine === 'proxysql') {
            const rows = await query('SELECT hostgroup, status, ConnUsed AS used, ConnFree AS free, ConnERR AS errors FROM stats_mysql_connection_pool');
            ready();
            const groups = new Map();
            for (const row of rows) {
                const hostgroup = String(row.hostgroup);
                if (!groups.has(hostgroup)) groups.set(hostgroup, { online: 0, used: 0, free: 0, errors: 0 });
                const group = groups.get(hostgroup);
                group.online += Number(row.status === 'ONLINE');
                group.used += Number(row.used);
                group.free += Number(row.free);
                group.errors += Number(row.errors);
            }
            for (const [hostgroup, group] of groups) {
                emit('ventas_proxysql_backends_online', group.online, { hostgroup });
                emit('ventas_proxysql_connections_used', group.used, { hostgroup });
                emit('ventas_proxysql_connections_free', group.free, { hostgroup });
                emit('ventas_proxysql_connection_errors_total', group.errors, { hostgroup }, 'counter');
            }
            return;
        }
        const [server] = await query('SELECT @@global.read_only AS ro, @@global.super_read_only AS sro, @@server_uuid AS uuid, @@global.max_connections AS max_conn');
        ready();
        emit('ventas_mysql_read_only', server.ro);
        emit('ventas_mysql_super_read_only', server.sro);
        emit('ventas_mysql_max_connections', server.max_conn);
        await optional(emit, 'status', async () => {
            const rows = await query('SELECT VARIABLE_NAME, VARIABLE_VALUE FROM performance_schema.global_status');
            for (const row of rows) {
                const metric = mysqlStatus.get(String(row.VARIABLE_NAME).toLowerCase());
                if (metric) emit('ventas_mysql_' + metric[0], row.VARIABLE_VALUE, {}, metric[1]);
            }
        });
        if (!target.group) return;
        await optional(emit, 'group_replication', async () => {
            const members = await query('SELECT MEMBER_ID, MEMBER_STATE, MEMBER_ROLE FROM performance_schema.replication_group_members');
            const own = members.find(member => member.MEMBER_ID === server.uuid);
            emit('ventas_mysql_group_online', members.filter(m => m.MEMBER_STATE === 'ONLINE').length);
            emit('ventas_mysql_member_online', Number(own?.MEMBER_STATE === 'ONLINE'));
            emit('ventas_mysql_primary', Number(own?.MEMBER_ROLE === 'PRIMARY' && own.MEMBER_STATE === 'ONLINE'));
            emit('ventas_mysql_secondary', Number(own?.MEMBER_ROLE === 'SECONDARY' && own.MEMBER_STATE === 'ONLINE'));
        });
        await optional(emit, 'group_queue', async () => {
            const stats = await query('SELECT MEMBER_ID, COUNT_TRANSACTIONS_IN_QUEUE AS certifier, COUNT_TRANSACTIONS_REMOTE_IN_APPLIER_QUEUE AS applier FROM performance_schema.replication_group_member_stats');
            const own = stats.find(m => m.MEMBER_ID === server.uuid);
            if (!own) throw new Error('No queue available');
            emit('ventas_mysql_group_queue', own.certifier, { stage: 'certifier' });
            emit('ventas_mysql_group_queue', own.applier, { stage: 'applier' });
        });
    } finally {
        client.destroy();
    }
}

async function postgresCollect(target, emit, ready) {
    const client = new Client({ ...target.connection, application_name: 'ventas-exporter',
        connectionTimeoutMillis: 2000, statement_timeout: 2000, query_timeout: 3000 });
    try {
        await client.connect();
        const [self] = (await client.query("SELECT pg_is_in_recovery() AS standby, current_database() AS db")).rows;
        ready();
        emit('ventas_postgres_standby', Number(self.standby));
        emit('ventas_postgres_primary', Number(!self.standby));
        await optional(emit, 'database', async () => {
            const [row] = (await client.query("SELECT numbackends, xact_commit, xact_rollback, deadlocks, blks_read, blks_hit, pg_database_size(current_database()) AS bytes FROM pg_stat_database WHERE datname=current_database()")).rows;
            emit('ventas_postgres_connections', row.numbackends);
            emit('ventas_postgres_database_bytes', row.bytes);
            for (const field of ['xact_commit', 'xact_rollback', 'deadlocks', 'blks_read', 'blks_hit']) {
                emit('ventas_postgres_' + field + '_total', row[field], {}, 'counter');
            }
            const [activity] = (await client.query("SELECT count(*) FILTER (WHERE state='active' AND pid<>pg_backend_pid()) AS active, count(*) FILTER (WHERE wait_event_type='Lock') AS locked FROM pg_stat_activity WHERE datname=current_database()")).rows;
            emit('ventas_postgres_active_queries', activity.active);
            emit('ventas_postgres_locked_sessions', activity.locked);
        });
        await optional(emit, 'streaming', async () => {
            if (self.standby) {
                const [row] = (await client.query("SELECT EXISTS(SELECT FROM pg_stat_wal_receiver WHERE status='streaming') AS streaming, pg_wal_lsn_diff(pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn()) AS bytes")).rows;
                emit('ventas_postgres_receiver_streaming', Number(row.streaming));
                if (row.bytes !== null) emit('ventas_postgres_wal_lag_bytes', Math.max(0, Number(row.bytes)), { perspective: 'receive_replay' });
            } else {
                const [row] = (await client.query("SELECT count(*) FILTER (WHERE state='streaming') AS streaming, MAX(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)) AS bytes, MAX(EXTRACT(EPOCH FROM replay_lag)) AS lag_seconds FROM pg_stat_replication")).rows;
                emit('ventas_postgres_streaming_replicas', row.streaming);
                if (row.bytes !== null) emit('ventas_postgres_wal_lag_bytes', Math.max(0, Number(row.bytes)), { perspective: 'primary_replay' });
                if (row.lag_seconds !== null) emit('ventas_postgres_replay_lag_seconds', row.lag_seconds);
            }
        });
    } finally {
        await client.end();
    }
}

async function mongoCollect(target, emit, ready) {
    const client = new MongoClient(target.uri, { directConnection: true, serverSelectionTimeoutMS: 2000,
        connectTimeoutMS: 1500, socketTimeoutMS: 2500, maxPoolSize: 1 });
    const admin = client.db('admin');
    try {
        const hello = await admin.command({ hello: 1 });
        if (target.mode === 'mongos' ? hello.msg !== 'isdbgrid' :
            target.mode === 'replica' && hello.setName !== target.set) throw new Error('Target mismatch');
        ready();
        if (target.mode === 'replica') {
            emit('ventas_mongo_primary', Number(hello.isWritablePrimary));
            emit('ventas_mongo_secondary', Number(hello.secondary));
        }
        await optional(emit, 'server_status', async () => {
            const status = await admin.command({ serverStatus: 1 });
            emit('ventas_mongo_connections', status.connections?.current);
            emit('ventas_mongo_resident_bytes', status.mem?.resident === undefined ? undefined : status.mem.resident * 1048576);
            for (const operation of ['insert', 'query', 'update', 'delete', 'getmore', 'command']) {
                emit('ventas_mongo_operations_total', status.opcounters?.[operation], { operation }, 'counter');
            }
        });
        if (target.mode === 'replica') await optional(emit, 'replica_status', async () => {
            const status = await admin.command({ replSetGetStatus: 1 });
            emit('ventas_mongo_members_healthy', status.members.filter(m => m.health === 1 && [1, 2].includes(m.state)).length);
            const primary = status.members.find(m => m.health === 1 && m.state === 1);
            const self = status.members.find(m => m.self);
            if (primary?.optimeDate instanceof Date && self?.state === 2 && self.optimeDate instanceof Date) {
                emit('ventas_mongo_replication_lag_seconds', Math.max(0, (primary.optimeDate - self.optimeDate) / 1000));
            }
        });
        if (target.mode === 'mongos') {
            await optional(emit, 'list_shards', async () => {
                const { shards } = await admin.command({ listShards: 1 });
                emit('ventas_mongo_shards_registered', shards.length);
            });
            if (target.distribution) await optional(emit, 'shard_distribution', async () => {
                const collections = ['eventos_ventas', 'auditoria', 'cambios_inventario'];
                const rows = await admin.aggregate([{ $shardedDataDistribution: {} }, {
                    $match: { ns: { $in: collections.map(c => 'ventas_eventos.' + c) } }
                }], { maxTimeMS: 2000 }).toArray();
                for (const row of rows) {
                    for (const shard of row.shards) {
                        const labels = { collection: row.ns.split('.')[1], shard: shard.shardName };
                        emit('ventas_mongo_shard_documents', shard.numOwnedDocuments, labels);
                        emit('ventas_mongo_orphan_documents', shard.numOrphanedDocs, labels);
                    }
                }
            });
        }
    } finally {
        await client.close();
    }
}

module.exports = { mysql: mysqlCollect, proxysql: mysqlCollect, postgresql: postgresCollect, mongodb: mongoCollect };

