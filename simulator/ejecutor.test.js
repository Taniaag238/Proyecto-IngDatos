const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join } = require('node:path');
const { ejecutarCarga, validarConfiguracion } = require('./ejecutor');
const { configuracionCli } = require('./simulador');

test('la CLI mantiene defaults, posición de argumentos y límites previos', () => {
    assert.deepEqual(configuracionCli([]), { total: 10, concurrencia: 1, seed: 2026 });
    assert.deepEqual(configuracionCli(['5','3','0']), { total: 5, concurrencia: 3, seed: 0 });
    assert.doesNotThrow(() => validarConfiguracion(configuracionCli(['100000','100','4294967295'])));
    assert.throws(() => validarConfiguracion(configuracionCli(['100001'])));
    assert.throws(() => validarConfiguracion(configuracionCli(['10','101'])));
});

test('un rechazo después de un intento incierto conserva la incertidumbre de la operación', async () => {
    const attempts = [];
    const result = await ejecutarCarga({ total: 1, concurrencia: 1, seed: 0 }, {
        post: async (_path, venta, { headers }) => {
            attempts.push({ venta, clave: headers['Idempotency-Key'] });
            const [status, codigo] = attempts.length === 1 ? [503, 'ERROR_TEMPORAL'] : [409, 'STOCK_INSUFICIENTE'];
            throw Object.assign(Error('fixture'), { response: { status, data: { codigo } } });
        }
    });
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(result.fallidas, 1);
    assert.equal(result.fallos_operativos, 1);
});

test('los tres presets respetan el máximo de operaciones en vuelo y las claves únicas', async () => {
    for (const [total, concurrencia] of [[10,5],[100,10],[1000,20]]) {
        const claves = new Set();
        let pendientes = 0, max = 0;
        const resumen = await ejecutarCarga({ total, concurrencia, seed: 2026 }, {
            post: async (_path, _venta, { headers }) => {
                claves.add(headers['Idempotency-Key']);
                max = Math.max(max, ++pendientes);
                await Promise.resolve();
                pendientes--;
                return { status: 201, data: { ok: true, venta: { id_venta: claves.size } } };
            }
        });
        assert.equal(max, concurrencia);
        assert.equal(claves.size, total);
        assert.equal(resumen.exitosas, total);
    }
});

test('la CLI ejecuta el generador y publica vía HTTP en loopback sin repetir ventas', async t => {
    const venta = new Map();
    const resúmenes = [];
    let activos = 0;
    let concurrenciaMax = 0;
    const clave = 'solo-fixture';
    const server = createServer(async (req, res) => {
        let raw = '';
        for await (const bloque of req) raw += bloque.toString();
        const body = JSON.parse(raw);
        const send = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
        if (req.url === '/api/simulaciones/resumen') {
            assert.equal(req.headers['x-api-key'], clave);
            resúmenes.push(body);
            return send(201, { ok: true, id_simulacion: 'fixture' });
        }
        assert.equal(req.url, '/api/ventas');
        assert.equal(req.headers['x-api-key'], undefined);
        const id = req.headers['idempotency-key'];
        const previo = venta.get(id);
        const intento = (previo?.intento ?? 0) + 1;
        if (previo) assert.deepEqual(previo.body, body);
        venta.set(id, { intento, body });
        activos++;
        concurrenciaMax = Math.max(concurrenciaMax, activos);
        setTimeout(() => {
            activos--;
            if (id.endsWith('-1') && intento === 1) return send(503, { codigo: 'MOTOR_NO_DISPONIBLE' });
            if (id.endsWith('-2')) return send(409, { codigo: 'STOCK_INSUFICIENTE' });
            const repetida = id.endsWith('-1');
            return send(repetida ? 200 : 201, { ok: true, venta: { id_venta: 10 }, repetida });
        }, 15);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const { stdout } = await promisify(execFile)(process.execPath, [join(__dirname, 'simulador.js'), '5', '3', '0'], {
        timeout: 10000,
        env: { ...process.env, SIMULADOR_API_URL: 'http://127.0.0.1:' + server.address().port,
            SIMULADOR_API_KEY: clave, BACKEND_ENV_FILE: join(__dirname, 'test-env-ausente') }
    });
    assert.equal(venta.size, 5);
    assert.equal(concurrenciaMax, 3);
    assert.equal(resúmenes.length, 1);
    const r = resúmenes[0];
    assert.deepEqual([r.total, r.exitosas, r.fallidas, r.repetidas, r.fallos_operativos], [5, 4, 1, 1, 0]);
    assert(r.p95_ms >= r.p50_ms);
    assert(r.operaciones_por_segundo > r.ventas_por_segundo);
    assert([...venta.keys()].every(id => id.startsWith(r.id_ejecucion + '-')));
    assert(!stdout.includes(clave));
    const segundo = new Map();
    await ejecutarCarga({ total: 5, concurrencia: 3, seed: 0 }, {
        post: async (_, body, { headers }) => {
            segundo.set(headers['Idempotency-Key'], body);
            return { status: 201, data: { ok: true, venta: { id_venta: 1 } } };
        }
    });
    for (const [key, body] of segundo) {
        assert(!venta.has(key));
        assert.deepEqual([...venta.entries()].find(([k]) => k.split('-').at(-1) === key.split('-').at(-1))[1].body, body);
    }
});
