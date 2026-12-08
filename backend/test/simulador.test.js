const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { ObjectId } = require('mongodb');
const express = require('express');
const { crearEjecuciones, ejecuciones } = require('../src/services/ejecucionesSimulador');
const { accesoNavegador } = require('../src/middlewares/accesoNavegador');

const origin = 'http://127.0.0.1:5173';
const resumen = { total: 10, solicitadas: 10, exitosas: 8, fallidas: 2, concurrencia: 5,
    duracion_ms: 200, p50_ms: 10, p95_ms: 20, ventas_por_segundo: 40, operaciones_por_segundo: 50 };
const guardados = new Map();
let mongoError, ejecutar, publicar, disponible = true, server, base, servicio;
const intentosLocales = [];
const collections = () => ({
    collection(nombre) {
        assert.equal(nombre, 'simulaciones');
        return {
            async insertOne(doc) {
                const id = new ObjectId();
                guardados.set(id.toHexString(), { ...doc, _id: id });
                return { insertedId: id };
            },
            async updateOne(filtro, cambios, opciones) {
                assert.equal(opciones.upsert, true);
                assert.equal(opciones.writeConcern.w, 'majority');
                const index = filtro._id.toHexString();
                if (guardados.has(index)) return { upsertedCount: 0 };
                guardados.set(index, { ...cambios.$setOnInsert, _id: filtro._id });
                return { upsertedCount: 1 };
            },
            countDocuments: async () => guardados.size,
            find(filtro) {
                const rows = [...guardados.values()].filter(d => !filtro.$or || filtro.$or.some(op => {
                    if (op._id) return +op.fecha === +d.fecha && d._id.toHexString() < op._id.$lt.toHexString();
                    return d.fecha < op.fecha.$lt;
                }));
                return { sort(orden) {
                    assert.deepEqual(orden, { fecha: -1, _id: -1 });
                    rows.sort((a, b) => b.fecha - a.fecha || b._id.toHexString().localeCompare(a._id.toHexString()));
                    return { limit: n => ({ toArray: async () => rows.slice(0, n) }) };
                } };
            }
        };
    }
});

before(async () => {
    const connectMongoDB = async () => {
        if (mongoError) throw Object.assign(Error('detalle interno'), { name: 'MongoServerSelectionError' });
        return collections();
    };
    const moduleId = require.resolve('../src/database/mongodb');
    require.cache[moduleId] = { id: moduleId, exports: { connectMongoDB }, loaded: true };
    const { crearRutasSimulaciones } = require('../src/routes/simulacionesRoutes');
    servicio = crearEjecuciones({
        ejecutar: (...args) => ejecutar(...args), publicar: (...args) => publicar(...args), disponible: () => disponible
    });
    const app = express();
    app.use(accesoNavegador);
    app.use(express.json());
    app.post('/api/ventas', (req, res) => {
        intentosLocales.push({ clave: req.get('Idempotency-Key'), tieneClavePrivada: Boolean(req.get('x-api-key')) });
        res.status(201).json({ ok: true, venta: { id_venta: intentosLocales.length } });
    });
    app.use('/api/simulaciones', crearRutasSimulaciones({ ejecuciones: servicio, connectMongoDB }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port + '/api/simulaciones';
});

after(async () => {
    servicio?.detener();
    ejecuciones.detener();
    if (server) await new Promise(resolve => server.close(resolve));
});

async function req(path, opts) {
    const r = await fetch(base + path, opts);
    return { status: r.status, body: await r.json() };
}
const post = (path, data, headers) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data)
});
const config = { total: 10, concurrencia: 5 };
const start = (id, data = config, from = origin) => post('/ejecuciones', data, { Origin: from, 'Idempotency-Key': id });

async function esperarEstado(id, estado) {
    for (let i = 0; i < 100; i++) {
        const { body } = await req('/ejecuciones/' + id);
        if (body.data?.estado === estado) return body.data;
        await new Promise(r => setTimeout(r, 10));
    }
    assert.fail('No alcanzó el estado ' + estado);
}

test('valida presets, semilla, UUID y origen antes de ejecutar', async () => {
    ejecutar = () => assert.fail('Se inició una carga no autorizada');
    for (const data of [{ total: 12, concurrencia: 5 }, { ...config, concurrencia: 100 },
        { ...config, comando: 'fixture' }, { ...config, url: 'https://example.invalid' }, { ...config, seed: -1 },
        { ...config, seed: 4294967296 }, { ...config, seed: null }, { ...config, seed: '0' }]) {
        assert.equal((await start(randomUUID(), data)).body.codigo, 'CONFIGURACION_INVALIDA');
    }
    assert.equal((await start('no-es-uuid')).body.codigo, 'IDENTIFICADOR_INVALIDO');
    assert.equal((await start(randomUUID(), config, 'https://externo.example')).status, 403);
    assert.equal((await req('/ejecuciones/' + randomUUID())).status, 404);
    disponible = false;
    assert.equal((await start(randomUUID())).status, 503);
    disponible = true;
});

test('reserva única, progreso, repetición de la intención y finalización con rechazos', async () => {
    let go, runs = 0, publications = 0;
    ejecutar = async (params, { progreso }) => {
        runs++;
        assert.deepEqual(params, { ...config, seed: 2026 });
        progreso({ completadas: 3, exitosas: 2, fallidas: 1 });
        await new Promise(resolve => { go = resolve; });
        return { ...resumen, fallos_operativos: 0 };
    };
    const id = randomUUID();
    publicar = async data => {
        publications++;
        assert.equal(data.id_ejecucion, id);
        return 'fixture-resumen';
    };
    const [a, b] = await Promise.all([start(id), start(id)]);
    assert.equal(a.status, 202);
    assert.equal(b.status, 202);
    assert(a.body.data.estado === 'pendiente' || b.body.data.estado === 'pendiente');
    assert.equal(b.body.data.id, id);
    const running = await esperarEstado(id, 'ejecutando');
    assert.deepEqual([running.completadas, running.exitosas, running.fallidas], [3, 2, 1]);
    const conflict = await start(randomUUID());
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.id, id);
    assert.equal((await start(id, { ...config, seed: 0 })).body.codigo, 'INTENCION_REUTILIZADA');
    go();
    const done = await esperarEstado(id, 'finalizada');
    assert.equal(done.resultado.fallidas, 2);
    assert.equal(done.persistencia.estado, 'almacenado');
    assert.equal((await start(id)).body.data.estado, 'finalizada');
    assert.deepEqual([runs, publications], [1, 1]);
});

test('distingue el fallo del ejecutor y la pérdida de confirmación del resumen', async () => {
    publicar = async () => { throw Error('información privada'); };
    ejecutar = async () => ({ ...resumen, fallos_operativos: 0 });
    let id = randomUUID();
    assert.equal((await start(id)).status, 202);
    const done = await esperarEstado(id, 'finalizada');
    assert.equal(done.resultado.total, 10);
    assert.equal(done.persistencia.estado, 'sin_confirmar');

    ejecutar = async () => ({ ...resumen, fallos_operativos: 2 });
    id = randomUUID();
    await start(id);
    assert.equal((await esperarEstado(id, 'fallida')).error.codigo, 'FALLOS_OPERATIVOS');
    ejecutar = async () => { throw Error('información privada'); };
    id = randomUUID();
    await start(id);
    const failed = await esperarEstado(id, 'fallida');
    assert.equal(failed.error.codigo, 'EJECUCION_FALLIDA');
    assert.equal(failed.resultado, null);
    assert(!JSON.stringify(failed).includes('privada'));
});

test('resumen interno deduplicado, métricas una vez e historial por fecha e ID', async () => {
    const { register } = require('../src/metrics/metrics');
    const runs = () => register.getSingleMetric('ventas_simulation_runs_total').get().then(m => m.values[0].value);
    const inicial = await runs();
    const headers = { 'x-api-key': 'clave-de-prueba' };
    process.env.SIMULADOR_API_KEY = headers['x-api-key'];
    try {
        const id = randomUUID();
        const r = await post('/resumen', { ...resumen, id_ejecucion: id }, headers);
        assert.equal(r.status, 201);
        const dup = await post('/resumen', { ...resumen, id_ejecucion: id }, headers);
        assert.deepEqual(dup, r);
        assert.equal(guardados.size, 1);
        assert.equal(await runs(), inicial + 1);
        assert.equal((await post('/resumen', resumen, { ...headers, Origin: origin })).status, 403);
        assert.equal((await post('/resumen', resumen, {})).status, 401);
        assert.equal((await post('/resumen', resumen, headers)).status, 201);
    } finally {
        delete process.env.SIMULADOR_API_KEY;
    }
    for (const row of guardados.values()) row.fecha = new Date('2026-12-01T00:00:00Z');
    const primera = await req('?limite=1');
    assert.equal(primera.body.paginacion.total, 2);
    const cursor = primera.body.paginacion.siguienteCursor;
    const ultima = await req('?limite=1&cursor=' + cursor);
    assert.equal(ultima.body.paginacion.siguienteCursor, null);
    assert.notEqual(primera.body.items[0].id_simulacion, ultima.body.items[0].id_simulacion);
    assert.equal((await req('?cursor=inválido')).status, 400);
    mongoError = true;
    assert.equal((await req('')).body.codigo, 'MONGODB_NO_DISPONIBLE');
    mongoError = false;
});

test('el ejecutor del backend usa el puerto loopback y la ruta interna de resumen', async () => {
    const port = process.env.PORT;
    const key = process.env.SIMULADOR_API_KEY;
    process.env.PORT = String(server.address().port);
    process.env.SIMULADOR_API_KEY = 'solo-en-el-servidor';
    try {
        const id = randomUUID();
        const inicial = guardados.size;
        assert.equal(ejecuciones.iniciar(id, { ...config, seed: 0 }).estado, 'pendiente');
        for (let i = 0; i < 100 && !ejecuciones.buscar(id).finalizado; i++) {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        const job = ejecuciones.buscar(id);
        assert.equal(job.estado, 'finalizada');
        assert.equal(job.persistencia.estado, 'almacenado');
        assert.equal(guardados.size, inicial + 1);
        assert.equal(intentosLocales.length, 10);
        assert.equal(new Set(intentosLocales.map(i => i.clave)).size, 10);
        assert(intentosLocales.every(i => i.clave.startsWith(id + '-') && !i.tieneClavePrivada));
        assert(!JSON.stringify(job).includes(process.env.SIMULADOR_API_KEY));
    } finally {
        if (port === undefined) delete process.env.PORT;
        else process.env.PORT = port;
        if (key === undefined) delete process.env.SIMULADOR_API_KEY;
        else process.env.SIMULADOR_API_KEY = key;
    }
});

test('el cierre aborta una carga y la retención descarta trabajos antiguos', async () => {
    let now = Date.now();
    const svc = crearEjecuciones({
        ahora: () => now,
        ejecutar: async (_, { signal }) => {
            await once(signal, 'abort');
            signal.throwIfAborted();
        },
        publicar: () => assert.fail('No debe publicar una ejecución abortada')
    });
    const id = randomUUID();
    svc.iniciar(id, config);
    await new Promise(setImmediate);
    svc.detener();
    await new Promise(setImmediate);
    assert.equal(svc.buscar(id).estado, 'fallida');
    now += 24 * 60 * 60 * 1000;
    assert.throws(() => svc.buscar(id), { codigo: 'EJECUCION_NO_ENCONTRADA' });
});
