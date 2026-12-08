import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { ApiError, postSale } from '../src/services/http.js';
import { createCheckout, storageKey } from '../src/services/checkout.js';
import { fixture } from './fixture.js';

const payload = () => ({ id_cliente: 1, id_sucursal: 1, productos: [{ id_producto: 5, cantidad: 2 }] });
const memory = () => {
    const values = new Map();
    return {
        setItem: (k, v) => values.set(k, v), getItem: k => values.get(k) ?? null, removeItem: k => values.delete(k)
    };
};

test('congela el cuerpo, guarda lo mínimo antes del envío y bloquea un doble clic síncrono', async () => {
    const storage = memory();
    const sent = [];
    let resolve;
    const submit = intent => {
        sent.push(intent);
        assert.equal(JSON.parse(storage.getItem(storageKey)).key, intent.key);
        return new Promise(r => { resolve = r; });
    };
    const flow = createCheckout({ storage, submit });
    const sale = payload();
    sale.correo = 'ignorado';
    sale.productos[0].precio = 2;
    const processing = flow.send(sale);
    sale.productos[0].cantidad = 99;
    await flow.send(sale);
    assert.equal(sent.length, 1);
    assert(Object.isFrozen(sent[0]));
    assert.deepEqual(JSON.parse(sent[0].body), payload());
    assert.deepEqual(Object.keys(JSON.parse(storage.getItem(storageKey))), ['body', 'key']);
    resolve({ id_venta: 101, id_sucursal: 1, total: 0.7, eventos: 'pendientes' });
    await processing;
    assert.equal(flow.getSnapshot().phase, 'confirmed');
    assert.equal(storage.getItem(storageKey), null);
    const next = flow.send(payload());
    assert.notEqual(sent[0].key, sent[1].key);
    resolve({ id_venta: 102, id_sucursal: 1, total: 0.7, eventos: 'pendientes' });
    await next;
});

test('API simulada en loopback: timeout después de confirmar y mismo folio tras recuperar la sesión', async t => {
    const api = fixture();
    api.server.listen(0, '127.0.0.1');
    await once(api.server, 'listening');
    t.after(() => {
        api.server.closeAllConnections();
        return new Promise(resolve => api.server.close(resolve));
    });
    const nativeFetch = fetch;
    const origin = 'http://127.0.0.1:' + api.server.address().port;
    t.mock.method(globalThis, 'fetch', (url, options) => nativeFetch(origin + url, options));
    const storage = memory();
    const flow = createCheckout({ storage, submit: intent => postSale(intent, { timeout: 400 }) });
    api.outcomes.push('hold');
    await flow.send(payload());
    assert.equal(api.confirmed.size, 1);
    assert.equal(flow.getSnapshot().phase, 'uncertain');
    assert.equal(flow.getSnapshot().error.code, 'TIMEOUT');

    const reopened = createCheckout({ storage });
    assert.equal(reopened.getSnapshot().phase, 'uncertain');
    assert.equal(api.attempts.length, 1);
    await reopened.send();
    assert.deepEqual(api.attempts[0], api.attempts[1]);
    assert.equal(api.confirmed.size, 1);
    assert.deepEqual(reopened.getSnapshot().receipt, { id_venta: 101, id_sucursal: 1, total: 0.7, eventos: 'pendientes', repetida: true });
    assert.equal(storage.getItem(storageKey), null);

    const transient = createCheckout({ storage });
    api.outcomes.push('disconnect', 'html', [503, 'POSTGRESQL_NO_DISPONIBLE', 'Motor indisponible.']);
    for (const code of ['RED', 'HTTP_502', 'POSTGRESQL_NO_DISPONIBLE']) {
        await transient.send(payload());
        assert.equal(transient.getSnapshot().error.code, code);
        assert.equal(transient.getSnapshot().phase, 'uncertain');
    }
    await transient.send();
    assert.equal(transient.getSnapshot().receipt.id_venta, 102);
    assert.equal(transient.getSnapshot().receipt.repetida, false);
    assert.equal(api.confirmed.size, 2);
    for (const attempt of api.attempts.slice(2)) assert.deepEqual(attempt, api.attempts[2]);
});

test('distingue rechazo definitivo, resultado incierto y conflicto de clave', async () => {
    for (const [status, code] of [
        [400, 'SOLICITUD_INVALIDA'], [403, 'ORIGEN_NO_AUTORIZADO'], [404, 'CLIENTE_NO_EXISTE'],
        [404, 'PRODUCTO_NO_EXISTE'], [404, 'SUCURSAL_NO_EXISTE'], [409, 'STOCK_INSUFICIENTE']
    ]) {
        const storage = memory();
        const flow = createCheckout({ storage, submit: async () => { throw new ApiError(code, code, status); } });
        await flow.send(payload());
        assert.equal(flow.getSnapshot().phase, 'rejected');
        assert.equal(storage.getItem(storageKey), null);
    }

    const storage = memory();
    const responses = [[500, 'ERROR_INTERNO'], [403, 'ORIGEN_NO_AUTORIZADO'], [409, 'IDEMPOTENCY_KEY_REUTILIZADA']];
    const flow = createCheckout({ storage, submit: async () => {
        const [status, code] = responses.shift();
        throw new ApiError(code, code, status);
    } });
    await flow.send(payload());
    const original = storage.getItem(storageKey);
    assert.equal(flow.getSnapshot().phase, 'uncertain');
    await flow.send();
    assert.equal(flow.getSnapshot().phase, 'uncertain');
    await flow.send();
    assert.equal(flow.getSnapshot().phase, 'conflict');
    await flow.send(payload());
    assert.equal(storage.getItem(storageKey), original);
    flow.abandon();
    assert.equal(storage.getItem(storageKey), null);
});

test('respuestas 200/201 incompletas, sucursal incorrecta o total con tipo incorrecto son inciertas', async t => {
    const fetch = t.mock.method(globalThis, 'fetch');
    for (const [status, sale] of [
        [200, { id_venta: 1, id_sucursal: 1, total: 0.70 }],
        [201, { id_venta: 1, id_sucursal: 2, total: 0.70 }],
        [201, { id_venta: 1, id_sucursal: 1, total: '0.70' }]
    ]) {
        fetch.mock.mockImplementation(async () => Response.json({ ok: true, venta: sale, eventos: 'pendientes' }, { status }));
        const store = memory();
        const flow = createCheckout({ storage: store });
        await flow.send(payload());
        assert.equal(flow.getSnapshot().phase, 'uncertain');
        assert.equal(flow.getSnapshot().error.code, 'CONTRATO');
        assert(store.getItem(storageKey));
    }
});
