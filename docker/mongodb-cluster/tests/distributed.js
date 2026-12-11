const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { MongoClient, ObjectId } = require('../../../backend/node_modules/mongodb');
const { Client } = require('../../../backend/node_modules/pg');
const { diferenciasEvento } = require('../../../backend/src/services/contenidoEvento');

const database = 'ventas_eventos';
const options = { serverSelectionTimeoutMS: 2500, connectTimeoutMS: 1500, socketTimeoutMS: 5000 };
const connectionErrors = new Set(['MongoServerSelectionError', 'MongoNetworkError', 'MongoNetworkTimeoutError']);
const read = { readConcern: { level: 'majority' }, readPreference: 'primary' };
const collections = ['eventos_ventas', 'auditoria', 'cambios_inventario'];
const safeError = error => ({
    name: error.name, code: error.code, codeName: error.codeName,
    ...(error.name === 'AssertionError' && { message: error.message })
});

function required(key) {
    const value = process.env[key];
    assert(value, `Configure ${key}`);
    return value;
}

async function poll(check) {
    const start = performance.now();
    let last;
    while (performance.now() - start < 120000) {
        try {
            const result = await check();
            if (result) {
                console.log(JSON.stringify({ timestamp: new Date(), observedMs: Math.round(performance.now() - start), result }));
                return;
            }
        } catch (error) {
            if (error.name === 'AssertionError') throw error;
            const detail = JSON.stringify(safeError(error));
            if (detail !== last) {
                console.log(JSON.stringify({ timestamp: new Date(), retry: JSON.parse(detail) }));
                last = detail;
            }
        }
        await delay(1000);
    }
    assert.fail('Expected state not observed within 120 seconds');
}

function routerClients() {
    const clients = ['DIST_APP_URI_1', 'DIST_APP_URI_2', 'DIST_APP_URI']
        .map(key => new MongoClient(required(key), options));
    const [first, second, combined] = clients.map(client => client.options.hosts.map(host => host.toString()));
    assert(first.length === 1 && second.length === 1 && first[0] !== second[0] && combined.length === 2 &&
        combined.includes(first[0]) && combined.includes(second[0]), 'Combined URI must contain the two distinct routers');
    assert(clients.every(({ options: opts }) => !opts.replicaSet && !opts.directConnection && !opts.loadBalanced &&
        opts.credentials?.username === 'ventasApp' && opts.credentials.source === 'admin' &&
        opts.writeConcern?.w === 'majority'), 'Application URI must use ventasApp in admin and w=majority');
    return clients;
}

async function routers(unavailable) {
    assert(['none', '1', '2'].includes(unavailable), 'Use routers none|1|2');
    const clients = routerClients();
    try {
        await poll(async () => {
            const observations = await Promise.all(clients.map(async (client, i) => {
                const endpoint = i === 2 ? 'combined' : String(i + 1);
                try {
                    const hello = await client.db('admin').command({ hello: 1 });
                    assert.equal(hello.msg, 'isdbgrid', 'Expected Mongos');
                    return { endpoint, available: true };
                } catch (error) {
                    if (!connectionErrors.has(error.name)) {
                        throw error;
                    }
                    return { endpoint, available: false, error: safeError(error) };
                }
            }));
            return observations.every(item => item.available === (item.endpoint !== unavailable)) ? observations : null;
        });
    } finally {
        await Promise.all(clients.map(client => client.close()));
    }
}

async function memberState(expected, target) {
    assert(['changed', 'no-majority', 'healthy'].includes(expected), 'Invalid member expectation');
    const hosts = required('DIST_MEMBER_HOSTS').split(',');
    assert(hosts.length === 3 && new Set(hosts).size === 3 &&
        hosts.every(host => /^[a-z0-9-]+(?:\.[a-z0-9-]+)+:[0-9]+$/.test(host)), 'Expected three advertised DNS:port addresses');
    const set = required('DIST_MEMBER_SET');
    assert(['configLab', 'shardA', 'shardB'].includes(set), 'Invalid replica set');
    if (expected === 'changed') assert(hosts.includes(target), 'Supply the previous primary DNS:port');
    if (expected === 'no-majority') assert(hosts.includes(target), 'Supply the surviving member DNS:port');
    const addresses = process.env.DIST_MEMBER_CONNECT_HOSTS?.split(',') || hosts;
    assert(addresses.length === 3 && new Set(addresses).size === 3 && addresses.every((address, i) =>
        /^[a-z0-9.-]+:[0-9]+$/.test(address) && address.split(':')[1] === hosts[i].split(':')[1]),
        'Supply three connection addresses in advertised member order with matching ports');
    const clients = addresses.map(host => new MongoClient(`mongodb://${host}/?directConnection=true`, options));
    try {
        await poll(async () => {
            const observations = await Promise.all(clients.map(async (client, index) => {
                try {
                    const hello = await client.db('admin').command({ hello: 1 });
                    assert.equal(hello.me, hosts[index], 'Connected to the wrong replica set member');
                    return { host: hosts[index], set: hello.setName, primary: hello.primary,
                        writable: hello.isWritablePrimary, secondary: hello.secondary };
                } catch (error) {
                    if (!connectionErrors.has(error.name)) throw error;
                    return { host: hosts[index], unreachable: true, error: safeError(error) };
                }
            }));
            const reachable = observations.filter(item => !item.unreachable);
            assert(reachable.every(item => item.set === set), 'Unexpected reachable replica set');
            const primaries = reachable.filter(item => item.writable);
            if (expected === 'changed' && primaries.length === 1 && primaries[0].host !== target) return observations;
            if (expected === 'healthy' && primaries.length === 1 &&
                reachable.filter(item => item.secondary).length === 2) return observations;
            if (expected === 'no-majority' && reachable.length === 1 && reachable[0].host === target &&
                reachable[0].secondary && !reachable[0].primary && !primaries.length) return observations;
            return null;
        });
    } finally {
        await Promise.all(clients.map(client => client.close()));
    }
}

async function targetedProbe(expectation, id) {
    assert(['ok', 'unavailable'].includes(expectation) && id, 'Use probe ok|unavailable ID');
    const client = new MongoClient(required('DIST_APP_URI'), { ...options, monitorCommands: true, retryWrites: false });
    let sent = false;
    let confirmed = false;
    client.on('commandStarted', ({ commandName, command }) => {
        if (commandName === 'update') sent = command.writeConcern?.w === 'majority';
    });
    client.on('commandSucceeded', ({ commandName, reply }) => {
        if (commandName === 'update') confirmed = reply.ok === 1 && !reply.writeConcernError && !reply.writeErrors?.length;
    });
    try {
        const col = client.db(database).collection('eventos_ventas');
        const impossibleType = '__DISTRIBUTED_PROBE__';
        const start = performance.now();
        try {
            const result = await col.updateOne({ id_evento: id, tipo: impossibleType },
                { $set: { tipo: impossibleType } }, { writeConcern: { w: 'majority' } });
            assert.equal(expectation, 'ok', 'Probe succeeded during expected interruption');
            assert(sent && confirmed && result.acknowledged && result.matchedCount === 0, 'Probe assertion failed');
            console.log(JSON.stringify({ timestamp: new Date(), elapsedMs: Math.round(performance.now() - start), sent, confirmed }));
        } catch (error) {
            const unavailable = [6, 7, 64, 89, 91, 94, 133, 189, 262, 9001, 10107, 11600, 11602, 13435].includes(error.code) ||
                error.name === 'MongoNetworkTimeoutError';
            if (expectation !== 'unavailable' || !sent || !unavailable) throw error;
            console.log(JSON.stringify({ timestamp: new Date(), elapsedMs: Math.round(performance.now() - start),
                sent, confirmed: false, error: safeError(error) }));
        }
    } finally {
        await client.close();
    }
}

async function sale(product, branch, key) {
    const api = required('DIST_API_URL').replace(/\/$/, '');
    assert.equal(required('DIST_CONFIRM'), 'isolated-mongodb-lab');
    const pgDatabase = required('POSTGRES_DATABASE');
    const pg = new Client({
        host: required('POSTGRES_HOST'), port: Number(required('POSTGRES_PORT')), user: required('POSTGRES_USER'),
        password: required('POSTGRES_PASSWORD'), database: pgDatabase, connectionTimeoutMillis: 5000,
        options: '-c default_transaction_read_only=on'
    });
    const mongo = [1, 2].map(i => new MongoClient(required(`DIST_DIAG_URI_${i}`), options));
    try {
        assert(Number.isInteger(product) && product > 0 && product <= 8000 &&
            Number.isInteger(branch) && branch >= 1 && branch <= 5, 'Invalid product or branch');
        await pg.connect();
        for (const engine of ['mysql', 'postgresql', 'mongodb']) {
            const response = await fetch(`${api}/api/database/${engine}`, { signal: AbortSignal.timeout(10000) });
            assert(response.ok, `API connection failed: ${engine}`);
        }
        const request = () => fetch(`${api}/api/ventas`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
            body: JSON.stringify({ id_cliente: 1, id_sucursal: branch, productos: [{ id_producto: product, cantidad: 1 }] }),
            signal: AbortSignal.timeout(15000)
        });
        console.log(JSON.stringify({ saleKey: key }));
        const response = await request();
        assert([200, 201].includes(response.status), `Sale HTTP ${response.status}`);
        const record = await response.json();
        assert.equal(record.venta.id_sucursal, branch);
        const id = record.venta.id_venta;
        const replay = await request();
        assert.equal(replay.status, 200, 'Identical sale must be idempotent');
        assert.equal((await replay.json()).venta.id_venta, id);
        await poll(async () => {
            const { rows } = await pg.query(
                'SELECT id_evento, coleccion, payload, estado FROM eventos_pendientes WHERE id_venta=$1 AND id_sucursal=$2',
                [id, branch]
            );
            assert(!rows.some(row => row.estado === 'conflicto'), 'Outbox reported a content conflict');
            if (!rows.length || rows.some(row => row.estado === 'pendiente')) return null;
            assert(rows.length === 3 && rows.every(row => row.estado === 'procesado') &&
                collections.every(collection => rows.some(row => row.coleccion === collection)), 'Unexpected Outbox rows');
            for (const client of mongo) {
                for (const row of rows) {
                    const docs = await client.db(database).collection(row.coleccion).find({ id_evento: row.id_evento }, read).limit(2).toArray();
                    assert(docs.length === 1 && !diferenciasEvento(docs[0], row.payload).length, 'Outbox content differs');
                }
            }
            return { sale: id, branch, events: rows.map(row => row.id_evento) };
        });
    } finally {
        await Promise.allSettled([pg.end(), ...mongo.map(client => client.close())]);
    }
}

async function simulation(id) {
    assert(typeof id === 'string' && /^[0-9a-f]{24}$/i.test(id), 'Provide the ObjectId printed by the simulator');
    const clients = [1, 2].map(i => new MongoClient(required(`DIST_DIAG_URI_${i}`), options));
    try {
        await poll(async () => {
            const docs = await Promise.all(clients.map(client =>
                client.db(database).collection('simulaciones').findOne({ _id: new ObjectId(id) }, read)));
            if (docs.some(doc => !doc)) return null;
            assert.deepEqual(docs[0], docs[1]);
            assert(docs[0].total === 1 && docs[0].exitosas === 1 && docs[0].fallidas === 0,
                'Expected one successful sale from the simulator');
            return { simulacion: id, total: docs[0].total };
        });
    } finally {
        await Promise.all(clients.map(client => client.close()));
    }
}

async function main() {
    const [mode, first, second, third] = process.argv.slice(2);
    if (mode === 'members') await memberState(first, second);
    else if (mode === 'routers') await routers(first);
    else if (mode === 'uris') {
        const clients = routerClients();
        await Promise.all(clients.map(client => client.close()));
        console.log('Two distinct Mongos and application authentication options validated without network access');
    }
    else if (mode === 'probe') await targetedProbe(first, second);
    else if (mode === 'sale') await sale(Number(first), Number(second), third || `mongo-dist-${randomUUID()}`);
    else if (mode === 'simulation') await simulation(first);
    else assert.fail('Use uris, members changed|no-majority|healthy [DNS:port], routers none|1|2, probe ok|unavailable ID, sale PRODUCT BRANCH [KEY], or simulation OBJECT_ID');
}

main().catch(error => {
    console.error(JSON.stringify(safeError(error)));
    process.exitCode = 1;
});
