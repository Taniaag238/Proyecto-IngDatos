const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

if (process.env.OUTBOX_TEST_ID) {
    const path = require.resolve('../../../backend/node_modules/mongodb');
    const driver = require(path);
    // The driver takes its monitoring setting when it opens a connection.
    require.cache[path].exports = {
        ...driver,
        MongoClient: class extends driver.MongoClient {
            constructor(uri, options) { super(uri, { ...options, monitorCommands: true }); }
        }
    };
}

const pool = require('../../../backend/src/database/postgresql');
const mongo = require('../../../backend/src/database/mongodb');
const { publicarEvento } = require('../../../backend/src/services/eventosService');
const { procesarEventos } = require('../../../backend/src/workers/outboxWorker');

const collection = 'eventos_ventas';

function assertLaboratory() {
    const uri = new URL(process.env.MONGO_URI);
    assert.equal(uri.hostname, '127.0.0.1');
    assert.match(uri.port, /^2741[123]$/);
    assert.equal(uri.username, 'ventasApp');
    assert.equal(uri.searchParams.get('w'), 'majority');
    assert.equal(process.env.POSTGRES_HOST, '127.0.0.1');
    assert.equal(process.env.POSTGRES_PORT, '27450');
    assert.equal(process.env.MONGO_DATABASE, 'ventas_eventos');
}

async function reachBoundary() {
    const id = process.env.OUTBOX_TEST_ID;
    const { client } = await mongo.connectMongoDB();
    let request;
    let majorityAcknowledged = false;
    client.on('commandStarted', ({ commandName, command, requestId }) => {
        if (commandName === 'update' && command.update === collection &&
            command.updates.some(update => update.q.id_evento === id)) {
            assert.equal(command.writeConcern.w, 'majority');
            request = requestId;
        }
    });
    client.on('commandSucceeded', ({ requestId, reply }) => {
        if (requestId === request && reply.ok && !reply.writeConcernError && !reply.writeErrors?.length) {
            majorityAcknowledged = true;
        }
    });

    const connect = pool.connect.bind(pool);
    pool.connect = async () => {
        const client = await connect();
        const query = client.query.bind(client);
        client.query = (sql, params) => {
            if (typeof sql === 'string' && sql.includes("SET estado = 'procesado'") && params?.[0] === id) {
                process.send({ majorityAcknowledged });
                return new Promise(() => {});
            }
            return query(sql, params);
        };
        return client;
    };
    await procesarEventos();
}

async function exerciseBoundary() {
    const id = `laboratorio-outbox:${randomUUID()}`;
    const payload = { id_evento: id, tipo: 'VENTA_CREADA', id_venta: -1, id_sucursal: 1, detalle: { revision: 1 } };
    const db = await mongo.connectMongoDB();
    const status = async () => (await pool.query(
        'SELECT estado FROM eventos_pendientes WHERE id_evento=$1', [id]
    )).rows[0].estado;

    await pool.query(
        'INSERT INTO eventos_pendientes(id_evento,id_venta,id_sucursal,coleccion,payload) VALUES($1,-1,1,$2,$3)',
        [id, collection, payload]
    );
    const child = fork(__filename, { env: { ...process.env, OUTBOX_TEST_ID: id } });
    const exited = once(child, 'exit');
    const timeout = new AbortController();
    try {
        const [marker] = await Promise.race([
            once(child, 'message'),
            exited.then(() => { throw new Error('Worker exited before the confirmation boundary'); }),
            delay(90000, null, { signal: timeout.signal }).then(() => { throw new Error('Boundary timeout'); })
        ]);
        assert.equal(marker.majorityAcknowledged, true);
        assert.equal(await status(), 'pendiente');
        assert.equal(await db.collection(collection).countDocuments({ id_evento: id }), 1);
    } finally {
        timeout.abort();
        child.kill();
        await exited;
    }

    for (let attempt = 0; attempt < 15 && await status() === 'pendiente'; attempt += 1) {
        await procesarEventos();
        if (await status() === 'pendiente') await delay(300);
    }
    assert.equal(await status(), 'procesado');
    assert.equal(await db.collection(collection).countDocuments({ id_evento: id }), 1);
    console.log('Majority confirmed; interrupted worker left a pending event; real retry processed exactly one document.');

    const distinto = { ...payload, detalle: { revision: 2 } };
    await assert.rejects(publicarEvento(collection, distinto), { code: 'OUTBOX_CONFLICTO' });
    assert.equal((await db.collection(collection).findOne({ id_evento: id })).detalle.revision, 1);

    const concurrente = { ...payload, id_evento: `laboratorio-outbox:${randomUUID()}` };
    const resultados = await Promise.all(
        Array.from({ length: 6 }, () => publicarEvento(collection, concurrente))
    );
    assert.equal(resultados.filter(resultado => resultado.insertado).length, 1);
    assert.equal(await db.collection(collection).countDocuments({ id_evento: concurrente.id_evento }), 1);

    const nuevo = { ...payload, id_evento: `laboratorio-outbox:${randomUUID()}` };
    await pool.query("UPDATE eventos_pendientes SET estado='pendiente', procesado_en=NULL, payload=$2 WHERE id_evento=$1",
        [id, distinto]);
    await pool.query(
        'INSERT INTO eventos_pendientes(id_evento,id_venta,id_sucursal,coleccion,payload) VALUES($1,-1,1,$2,$3)',
        [nuevo.id_evento, collection, nuevo]
    );
    await procesarEventos();
    await procesarEventos();
    const conflicto = (await pool.query(
        'SELECT estado, intentos, procesado_en FROM eventos_pendientes WHERE id_evento=$1', [id]
    )).rows[0];
    assert.deepEqual(conflicto, { estado: 'conflicto', intentos: 1, procesado_en: null });
    assert.equal((await pool.query(
        'SELECT estado FROM eventos_pendientes WHERE id_evento=$1', [nuevo.id_evento]
    )).rows[0].estado, 'procesado');
    assert.equal(await db.collection(collection).countDocuments({ id_evento: nuevo.id_evento }), 1);
    console.log('Concurrent retries kept one document; collision was recorded once and the next event was processed.');

    const conFecha = {
        ...payload,
        id_evento: `laboratorio-outbox:${randomUUID()}`,
        fecha: new Date('2026-01-01T00:00:00Z'),
        detalle: { revision: 1, activo: true }
    };
    await publicarEvento(collection, conFecha);
    const equivalente = {
        ...conFecha, fecha: '2025-12-31T19:00:00-05:00', detalle: { activo: true, revision: 1 }
    };
    assert.equal((await publicarEvento(collection, equivalente)).insertado, false);
    await assert.rejects(publicarEvento(collection, { ...equivalente, fecha: '2026-01-02T00:00:00Z' }),
        { code: 'OUTBOX_CONFLICTO' });
    console.log('Equivalent date representations and reordered fields matched; a different instant was rejected.');
}

async function exerciseSale() {
    const mysql = require('../../../backend/src/database/mysql');
    const { procesarVenta } = require('../../../backend/src/services/ventasService');
    try {
        const [[cliente]] = await mysql.query('SELECT id_cliente FROM clientes ORDER BY id_cliente LIMIT 1');
        const [[producto]] = await mysql.query('SELECT id_producto, precio FROM productos ORDER BY id_producto LIMIT 1');
        const id_sucursal = 5;
        const id_producto = producto.id_producto;
        await pool.query(
            "INSERT INTO sucursales(id_sucursal,nombre) VALUES($1,'Laboratorio') ON CONFLICT DO NOTHING",
            [id_sucursal]
        );
        await pool.query(`
            INSERT INTO inventario(id_sucursal,id_producto,existencia) VALUES($1,$2,10)
            ON CONFLICT (id_sucursal,id_producto) DO UPDATE SET existencia=inventario.existencia+10
        `, [id_sucursal, id_producto]);
        const stock = async () => (await pool.query(
            'SELECT existencia FROM inventario WHERE id_sucursal=$1 AND id_producto=$2', [id_sucursal, id_producto]
        )).rows[0].existencia;
        const inicial = await stock();
        const clave = randomUUID();
        const venta = { id_cliente: cliente.id_cliente, id_sucursal, productos: [{ id_producto, cantidad: 2 }] };
        // Reserva IDs exclusivamente en el PostgreSQL desechable para separar la venta del seed histórico.
        await pool.query("SELECT setval('ventas_id_venta_seq', GREATEST(last_value, 1000000000)) FROM ventas_id_venta_seq");
        const resultado = await procesarVenta(venta, clave);
        const repetida = await procesarVenta(venta, clave);
        assert.equal(repetida.repetida, true);
        assert.equal(repetida.venta.id_venta, resultado.venta.id_venta);
        assert.equal(resultado.venta.total, Number(producto.precio) * 2);
        assert.equal(await stock(), inicial - 2);
        const idVenta = `venta:${resultado.venta.id_venta}:${id_sucursal}:creada`;
        const { rows: [evento] } = await pool.query(
            'SELECT payload FROM eventos_pendientes WHERE id_evento=$1', [idVenta]
        );
        const distinto = { ...evento.payload, detalle: { ...evento.payload.detalle, total: -1 } };
        assert.equal((await publicarEvento(collection, distinto)).insertado, true);
        await procesarEventos();
        assert.equal(await stock(), inicial - 2);
        const { rows } = await pool.query(
            'SELECT estado FROM eventos_pendientes WHERE id_venta=$1 AND id_sucursal=$2',
            [resultado.venta.id_venta, id_sucursal]
        );
        assert.equal(rows.length, 3);
        assert.equal(rows.filter(row => row.estado === 'procesado').length, 2);
        assert.equal(rows.filter(row => row.estado === 'conflicto').length, 1);
        console.log('Sale retry and Outbox processing preserved the single two-unit stock deduction.');
    } finally {
        await mysql.end();
    }
}

(async () => {
    try {
        assertLaboratory();
        if (process.env.OUTBOX_TEST_ID) await reachBoundary();
        else {
            await exerciseBoundary();
            if (process.argv.includes('--venta')) await exerciseSale();
        }
    } finally {
        await Promise.allSettled([pool.end(), mongo.closeMongoDB()]);
    }
})().catch(error => {
    console.error(error.code || error.name, error.message);
    process.exitCode = 1;
});
