import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get, postSimulation, requestUrl } from '../src/services/http.js';
import { cents, date, money, nextUtcDay, saleKey } from '../src/services/format.js';

test('codifica filtros y conserva cursores opacos sin duplicar /api', () => {
    const cursor = 'abc._-';
    assert.equal(requestUrl('/api/clientes', { q: 'Ana & José', cursor, limite: 8, vacant: '' }, '/api/'),
        '/api/clientes?q=Ana+%26+Jos%C3%A9&cursor=abc._-&limite=8');
});

test('acepta listados válidos y rechaza JSON con contrato incorrecto', async t => {
    const empty = { ok: true, items: [], paginacion: { limite: 8, total: 0, siguienteCursor: null } };
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(empty));
    assert.deepEqual(await get('/clientes', { kind: 'list' }), empty);
    fetch.mock.mockImplementation(async () => Response.json({ ok: true, data: {} }));
    await assert.rejects(get('/resumen'), { code: 'CONTRATO' });
    await assert.rejects(get('/clientes', { kind: 'list' }), { code: 'CONTRATO' });
});

test('distingue 400, 404, 500, 503 y errores no JSON', async t => {
    const fetch = t.mock.method(globalThis, 'fetch');
    for (const [status, code] of [[400,'PARAMETROS_INVALIDOS'],[404,'VENTA_NO_EXISTE'],
        [500,'ERROR_INTERNO'],[503,'MYSQL_NO_DISPONIBLE']]) {
        fetch.mock.mockImplementation(async () => Response.json({ ok: false, codigo: code, mensaje: 'Prueba' }, { status }));
        await assert.rejects(get('/clientes'), { status, code, message: 'Prueba' });
    }
    fetch.mock.mockImplementation(async () => new Response('<h1>Error</h1>', { status: 502 }));
    await assert.rejects(get('/clientes'), { status: 502, code: 'HTTP_502' });
    fetch.mock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    await assert.rejects(get('/clientes'), { status: 0, code: 'RED' });
});

test('cancela la descarga obsoleta, distingue timeout y permite un nuevo intento', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const controller = new AbortController();
    const pending = get('/clientes', { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await assert.rejects(get('/clientes', { timeout: 10 }), { code: 'TIMEOUT' });
    fetch.mock.mockImplementation(async () => Response.json({ ok: true, data: { sucursales: [] } }));
    assert.deepEqual(await get('/sucursales'), { sucursales: [] });
});

test('calcula centavos exactos y usa UTC, incluso al cruzar mes y año', () => {
    assert.equal(cents('0.10') * 3n + cents('0.20'), 50n);
    assert.equal(money(cents('9007199254740993.09')), '$9,007,199,254,740,993.09');
    assert.equal(money(null), '—');
    assert.equal(nextUtcDay('2026-12-31'), '2027-01-01');
    assert.equal(nextUtcDay('2028-02-29'), '2028-03-01');
    assert.equal(date('2026-12-01T02:30:00.123456Z'), date('2026-12-01T02:30:00.123Z'));
    assert.notEqual(saleKey({ id_venta: 7, id_sucursal: 1 }), saleKey({ id_venta: 7, id_sucursal: 2 }));
});

test('inicia simulaciones solo con parámetros e intención y recupera el ID de un conflicto', async t => {
    const id = crypto.randomUUID();
    const active = crypto.randomUUID();
    const config = { total: 10, concurrencia: 5 };
    const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, '/api/simulaciones/ejecuciones');
        assert.equal(options.method, 'POST');
        assert.equal(options.headers['Idempotency-Key'], id);
        assert.equal(options.headers['x-api-key'], undefined);
        assert.deepEqual(JSON.parse(options.body), config);
        return Response.json({ ok: true, data: { id, estado: 'pendiente' } }, { status: 202 });
    });
    assert.equal((await postSimulation(id, config)).id, id);
    fetch.mock.mockImplementation(async () => Response.json({
        ok: false, codigo: 'EJECUCION_ACTIVA', id: active
    }, { status: 409 }));
    await assert.rejects(postSimulation(id, config), { status: 409, executionId: active });
});
