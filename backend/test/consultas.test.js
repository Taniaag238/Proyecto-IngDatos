const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');

let servidor;
let url;
let mysql, postgres, mongo, procesarVenta;
const fecha = '2026-12-01T12:00:00.123456Z';
const venta = { id_venta: 7, id_sucursal: 2, sucursal: 'Norte', id_cliente: 22, total: '9999999999.99', fecha };
const nombreCliente = { id_cliente: 22, nombre: 'Ana' };
const producto = { id_producto: 8, nombre: 'Cable', precio: '99999999.99' };

before(async () => {
    // Sustituir los adaptadores antes de cargar app, incluidas las rutas existentes.
    const doble = (ruta, exports) => {
        const id = require.resolve(ruta);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    const mysqlSimulado = async ({ sql }, valores) => [await mysql(sql, valores)];
    doble('../src/database/mysql', { query: mysqlSimulado, execute: mysqlSimulado });
    doble('../src/database/postgresql', { query: async ({ text, values }) => ({ rows: await postgres(text, values) }) });
    doble('../src/database/mongodb', { connectMongoDB: async () => mongo() });
    doble('../src/services/ventasService', { procesarVenta: (...args) => procesarVenta(...args) });
    process.env.API_LOCAL_ONLY = '1';
    const app = require('../src/app');
    servidor = await new Promise((resolve, reject) => {
        const http = app.listen(0, '127.0.0.1', () => resolve(http));
        http.on('error', reject);
    });
    url = 'http://127.0.0.1:' + servidor.address().port;
});
after(async () => {
    if (servidor) await new Promise(resolve => servidor.close(resolve));
});

async function pedir(ruta, status = 200, opciones) {
    const res = await fetch(url + ruta, opciones);
    const raw = await res.text();
    assert.equal(res.status, status, raw);
    return JSON.parse(raw);
}
const inesperada = sql => { throw Error('Consulta inesperada: ' + sql); };

test('bloquea Host de rebinding y devuelve errores JSON acotados', async () => {
    const blocked = await new Promise((resolve, reject) => {
        require('node:http').get(url + '/api/health', { headers: { Host: 'rebinding.example:3000' } }, res => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
        }).on('error', reject);
    });
    assert.equal(blocked, 403);
    const { accesoNavegador } = require('../src/middlewares/accesoNavegador');
    const ip = process.env.API_METRICS_ADDRESS || '192.168.3.101';
    const port = Number(process.env.PORT || 3000);
    for (const host of ['host.docker.internal:' + port, ip + ':' + port]) {
        let aceptado = false;
        const req = {
            method: 'GET', path: '/metrics',
            socket: { remoteAddress: '127.0.0.1', localAddress: ip },
            get: name => name === 'Host' ? host : undefined, headers: { host }
        };
        accesoNavegador(req, { status: () => assert.fail('Se bloqueó una sonda interna') }, () => { aceptado = true; });
        assert.equal(aceptado, true);
    }
    for (const [status, body, code] of [
        [400, '{"dato":"solo-fixture"', 'JSON_INVALIDO'],
        [413, JSON.stringify({ dato: 'x'.repeat(17000) }), 'SOLICITUD_DEMASIADO_GRANDE']
    ]) {
        const response = await pedir('/api/ventas', status, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body
        });
        assert.equal(response.codigo, code);
        assert(!JSON.stringify(response).includes('solo-fixture'));
    }
    assert.equal((await fetch(url + '/api/desconocida')).status, 404);
});

test('el montaje de producción responde de forma controlada cuando falta dist', async t => {
    const express = require('express');
    const { once } = require('node:events');
    const { tmpdir } = require('node:os');
    const { join } = require('node:path');
    const { randomUUID } = require('node:crypto');
    const { frontendRoutes } = require('../src/routes/frontendRoutes');
    const app = express();
    app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
    app.use('/nexo', frontendRoutes(join(tmpdir(), 'nexo-ausente-' + randomUUID())));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = 'http://127.0.0.1:' + server.address().port;
    const r = await fetch(base + '/nexo/');
    assert.equal(r.status, 503);
    assert.equal((await r.json()).codigo, 'FRONTEND_NO_COMPILADO');
    assert.equal((await fetch(base + '/api/health')).status, 200);
    assert.equal((await fetch(base + '/api/desconocida')).status, 404);
    assert.equal((await fetch(base + '/nexo/.env')).status, 404);
});

test('la política local bloquea escrituras antes del controlador y CORS solo permite orígenes exactos', async () => {
    let llamadas = 0;
    procesarVenta = async () => { llamadas++; };
    const body = JSON.stringify({ id_cliente: 1, id_sucursal: 1, productos: [{ id_producto: 5, cantidad: 2 }] });
    for (const headers of [
        { Origin: 'https://externo.example' },
        { Origin: 'http://127.0.0.1:9999' },
        { Origin: 'http://127.0.0.1:5173.externo.example' },
        { Origin: 'null' },
        { 'Sec-Fetch-Site': 'cross-site' }
    ]) {
        const response = await fetch(url + '/api/ventas', {
            method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers }
        });
        assert.equal(response.status, 403);
        assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
        assert.equal((await response.json()).codigo, 'ORIGEN_NO_AUTORIZADO');
    }
    assert.equal(llamadas, 0);
    const { accesoNavegador } = require('../src/middlewares/accesoNavegador');
    const remote = {
    method: 'POST',
    path: '/api/ventas',
    socket: {
        remoteAddress: '192.0.2.1',
        localAddress: '192.168.3.101'
    },
    get: (header) => ({
        Host: '192.168.3.101:3000',
        Origin: 'http://192.168.3.101:3000'
    })[header]
};

const response = {
    status(code) { assert.equal(code, 403); return this; },
    json(body) { assert.equal(body.codigo, 'HOST_NO_AUTORIZADO'); }
};

accesoNavegador(remote, response, () =>
    assert.fail('La escritura remota llegó al controlador'));
    for (const origin of ['http://127.0.0.1:5173', 'http://127.0.0.1:4173']) {
        const r = await fetch(url + '/api/ventas', { method: 'OPTIONS', headers: {
            Origin: origin, 'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'content-type,idempotency-key'
        } });
        assert.equal(r.status, 204);
        assert.equal(r.headers.get('Access-Control-Allow-Origin'), origin);
        assert.match(r.headers.get('Access-Control-Allow-Headers'), /Idempotency-Key/i);
    }
});

test('POST ventas mantiene el contrato 201 y 200 y el simulador interno conserva su acceso', async () => {
    const body = { id_cliente: 1, id_sucursal: 1, productos: [{ id_producto: 5, cantidad: 2 }] };
    const respuesta = { venta: { id_venta: 71, id_sucursal: 1, total: 0.35 }, eventos: 'pendientes' };
    let repetida = false;
    procesarVenta = async (solicitud, clave) => {
        assert.deepEqual(solicitud, body);
        assert.equal(clave, 'clave-simulada');
        return repetida ? { ...respuesta, repetida: true } : respuesta;
    };
    const opciones = { method: 'POST', body: JSON.stringify(body), headers: {
        'Content-Type': 'application/json', 'Idempotency-Key': 'clave-simulada', Origin: 'http://127.0.0.1:5173'
    } };
    assert.deepEqual(await pedir('/api/ventas', 201, opciones), { ok: true, ...respuesta });
    repetida = true;
    assert.deepEqual(await pedir('/api/ventas', 200, opciones), { ok: true, ...respuesta, repetida: true });
    delete opciones.headers.Origin;
    assert.equal((await pedir('/api/ventas', 200, opciones)).repetida, true);

    process.env.SIMULADOR_API_KEY = 'fixture-interna';
    mongo = () => ({ collection: nombre => {
        assert.equal(nombre, 'simulaciones');
        return { insertOne: async () => ({ insertedId: 'resumen-simulado' }) };
    } });
    try {
        assert.deepEqual(await pedir('/api/simulaciones/resumen', 201, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': 'fixture-interna' },
            body: JSON.stringify({ total: 1, exitosas: 1, fallidas: 0, duracion_ms: 10, concurrencia: 1, p50_ms: 3, p95_ms: 4 })
        }), { ok: true, id_simulacion: 'resumen-simulado' });
    } finally {
        delete process.env.SIMULADOR_API_KEY;
    }
});

test('categorías: primera y última página, total filtrado y cursores protegidos', async () => {
    mysql = (sql, args) => {
        if (sql.includes('COUNT')) return [{ total: 2 }];
        assert.match(sql, /ORDER BY id_categoria LIMIT \?/);
        assert.equal(args[1], 2);
        return [{ id_categoria: 1, nombre: 'Audio' }, { id_categoria: 2, nombre: 'Video' }]
            .filter(f => f.id_categoria > args[0]);
    };
    const primera = await pedir('/api/categorias?limite=1');
    assert.deepEqual(primera.items, [{ id_categoria: 1, nombre: 'Audio' }]);
    assert.equal(primera.paginacion.total, 2);
    const cursor = primera.paginacion.siguienteCursor;
    const segunda = await pedir('/api/categorias?limite=1&cursor=' + cursor);
    assert.deepEqual(segunda, { ok: true, items: [{ id_categoria: 2, nombre: 'Video' }],
        paginacion: { limite: 1, siguienteCursor: null, total: 2 } });
    await pedir('/api/clientes?cursor=' + cursor, 400);
    await pedir('/api/categorias?cursor=' + cursor + 'x', 400);
});

test('clientes: contacto nulo, proyección mínima y cursor ligado a filtros', async () => {
    mysql = (sql, args) => {
        assert.match(sql, /LEFT JOIN clientes_contacto/);
        assert.equal(args[0], 'Ana');
        if (sql.includes('COUNT')) return [{ total: 2 }];
        const filas = [nombreCliente, { id_cliente: 23, nombre: 'Ana B' }];
        if (!sql.includes('cc.direccion')) return filas;
        return filas.map(f => ({ ...f, correo: null, telefono: null, direccion: null }));
    };
    const clientes = await pedir('/api/clientes?q=Ana&limite=1');
    assert.deepEqual(clientes.items, [{ ...nombreCliente, correo: null, telefono: null, direccion: null }]);
    assert.deepEqual((await pedir('/api/clientes?q=Ana&vista=selector')).items[0], nombreCliente);
    await pedir('/api/clientes?q=Bea&cursor=' + clientes.paginacion.siguienteCursor, 400);
});

test('productos: filtros parametrizados, decimales y listados vacíos', async () => {
    const q = "abc%' OR 1=1 --";
    mysql = (sql, args) => {
        assert(!sql.includes(q));
        assert.match(sql, /LOCATE.+pr.nombre/);
        assert.match(sql, /p.id_categoria = \?/);
        assert.deepEqual(args.slice(0, 3), [q, q, 9]);
        if (sql.includes('COUNT')) return [{ total: 1 }];
        assert.match(sql, /CAST\(p.precio AS CHAR\)/);
        return [{ ...producto, id_categoria: 9, categoria: 'Accesorios', id_proveedor: 3, proveedor: 'Nexo' }];
    };
    const r = await pedir('/api/productos?id_categoria=9&q=' + encodeURIComponent(q));
    assert.equal(r.items[0].precio, '99999999.99');
    mysql = sql => sql.includes('COUNT') ? [{ total: 0 }] : [];
    assert.deepEqual(await pedir('/api/productos'), { ok: true, items: [],
        paginacion: { limite: 20, siguienteCursor: null, total: 0 } });
});

test('sucursales: el LEFT JOIN conserva sucursales vacías', async () => {
    postgres = sql => {
        assert.match(sql, /LEFT JOIN inventario/);
        return [{ id_sucursal: 1, nombre: 'Centro', ubicacion: null, unidades: '0' }];
    };
    assert.deepEqual(await pedir('/api/sucursales'), { ok: true, data: {
        sucursales: [{ id_sucursal: 1, nombre: 'Centro', ubicacion: null, unidades: 0 }]
    } });
});

test('inventario y resumen: IDs de MySQL primero, mismos filtros y catálogo por lote', async () => {
    const operaciones = [];
    mysql = (sql, args) => {
        if (sql.includes('AS id FROM')) {
            operaciones.push('filtrar');
            assert.deepEqual(args, ['Cable', 0, 1000]);
            return [{ id: 8 }, { id: 19 }];
        }
        operaciones.push('enriquecer');
        assert.match(sql, /IN \(\?\)/);
        assert.deepEqual(args, [8]);
        return [producto];
    };
    postgres = (sql, args) => {
        operaciones.push('postgres');
        assert.deepEqual(args.slice(0, 2), [2, [8, 19]]);
        assert.match(sql, /i.id_sucursal = \$1 AND i.id_producto = ANY\(\$2::int\[\]\) AND i.existencia BETWEEN 1 AND 14/);
        if (sql.includes('AS registros')) return [{ registros: '2', unidades: '15', bajo_stock: '2', agotados: '0' }];
        if (sql.includes('COUNT')) return [{ total: '2' }];
        assert.deepEqual(args.slice(2), [0, 2]);
        return [{ id_inventario: 30, id_producto: 8, id_sucursal: 2, sucursal: 'Norte', stock: 7 },
            { id_inventario: 37, id_producto: 19, id_sucursal: 2, sucursal: 'Norte', stock: 8 }];
    };
    const filtros = '?q=Cable&id_sucursal=2&disponibilidad=bajo';
    const r = await pedir('/api/inventario' + filtros + '&limite=1');
    assert.deepEqual(r.items, [{ id_producto: 8, id_sucursal: 2, sucursal: 'Norte', stock: 7,
        producto: 'Cable', precio: '99999999.99', disponibilidad: 'bajo' }]);
    assert.equal(r.paginacion.total, 2);
    assert.deepEqual(operaciones, ['filtrar', 'postgres', 'postgres', 'enriquecer']);
    assert.deepEqual((await pedir('/api/inventario/resumen' + filtros)).data,
        { registros: 2, unidades: 15, bajo_stock: 2, agotados: 0 });
});

test('historial: búsqueda entre motores, precisión temporal y desempate por clave compuesta', async () => {
    mysql = (sql, args) => {
        if (sql.includes('AS id FROM')) {
            assert.deepEqual(args, ['Ana', 'Ana', 0, 1000]);
            return [{ id: 22 }];
        }
        assert.deepEqual(args, [22]);
        return [nombreCliente];
    };
    postgres = (sql, args) => {
        assert.match(sql, /v.fecha >= \$1::timestamp AND v.id_cliente = ANY\(\$2::int\[\]\)/);
        assert.deepEqual(args.slice(0, 2), ['2026-12-01T00:00:00.000Z', [22]]);
        if (sql.includes('COUNT')) {
            assert.equal(args.length, 2);
            return [{ total: '2' }];
        }
        assert.match(sql, /v.id_venta DESC, v.id_sucursal DESC/);
        if (args.length === 3) return [venta, { ...venta, id_sucursal: 1 }];
        assert.deepEqual(args.slice(2), [fecha, 7, 2, 2]);
        assert.match(sql, /< \(\$3::timestamp, \$4, \$5\)/);
        return [{ ...venta, id_sucursal: 1 }];
    };
    const filtros = '/api/ventas?cliente=Ana&desde=2026-12-01&limite=1';
    const primera = await pedir(filtros);
    const segunda = await pedir(filtros + '&cursor=' + primera.paginacion.siguienteCursor);
    assert.deepEqual(primera.items, [{ ...venta, cliente: 'Ana' }]);
    assert.equal(segunda.items[0].id_sucursal, 1);
    assert.equal(segunda.paginacion.siguienteCursor, null);
    assert.equal(segunda.paginacion.total, 2);
});

test('inventario: una coincidencia de catálogo en otro lote participa en el total', async () => {
    mysql = (sql, args) => {
        assert.match(sql, /AS id FROM productos/);
        if (args[1] === 0) return Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 }));
        assert.deepEqual(args, ['Cable', 1000, 1000]);
        return [{ id: 8000 }];
    };
    postgres = (sql, [ids]) => {
        assert.match(sql, /i.id_producto = ANY/);
        assert.equal(ids.length, 1001);
        assert.equal(ids.at(-1), 8000);
        return [{ registros: '1', unidades: '0', bajo_stock: '0', agotados: '1' }];
    };
    assert.deepEqual((await pedir('/api/inventario/resumen?q=Cable')).data,
        { registros: 1, unidades: 0, bajo_stock: 0, agotados: 1 });
});

test('detalle: usa ambas columnas y el precio histórico, y devuelve 404', async () => {
    mysql = sql => sql.includes('FROM clientes') ? [nombreCliente] : [producto];
    postgres = (sql, [sucursal, folio]) => {
        assert.match(sql, /d.id_venta = v.id_venta AND d.id_sucursal = v.id_sucursal/);
        assert.match(sql, /d.precio_unitario::text/);
        return folio === 7 ? [{ ...venta, id_sucursal: sucursal, id_detalle: 9,
            id_producto: 8, cantidad: 3, precio_unitario: '0.10', subtotal: '0.30' }] : [];
    };
    const r = await pedir('/api/ventas/2/7');
    assert.deepEqual(r.data.productos, [{ id_producto: 8, cantidad: 3,
        precio_unitario: '0.10', subtotal: '0.30', producto: 'Cable' }]);
    assert.equal((await pedir('/api/ventas/1/7')).data.id_sucursal, 1);
    assert.equal((await pedir('/api/ventas/2/8', 404)).codigo, 'VENTA_NO_EXISTE');
});

test('Inicio: devuelve agregados históricos y las ocho operaciones recientes', async () => {
    mysql = sql => sql.includes('COUNT') ? [{ total: '8000' }] : [nombreCliente];
    postgres = sql => {
        if (sql.includes('GROUPING SETS')) return [
            { id_sucursal: 2, sucursal: 'Norte', ventas: '1', importe: venta.total },
            { id_sucursal: null, sucursal: null, ventas: '1', importe: venta.total }
        ];
        assert.match(sql, /LIMIT 8/);
        return [venta];
    };
    assert.deepEqual((await pedir('/api/resumen')).data, {
        periodo: 'todo_el_historial', ventas: 1, importe: venta.total, productos: 8000, sucursales: 1,
        por_sucursal: [{ id_sucursal: 2, sucursal: 'Norte', ventas: 1, importe: venta.total }],
        ultimas_ventas: [{ ...venta, cliente: 'Ana' }]
    });
});

function coincide(documento, filtro) {
    return Object.entries(filtro).every(([k, v]) => {
        if (k === '$or') return v.some(opcion => coincide(documento, opcion));
        const actual = documento[k];
        if (v && typeof v === 'object' && !(v instanceof Date)) {
            return Object.entries(v).every(([op, limite]) => {
                if (actual === null) return false;
                if (op === '$lt') return actual < limite;
                if (op === '$gte') return actual >= limite;
                return inesperada(op);
            });
        }
        return actual instanceof Date && v instanceof Date ? +actual === +v : actual === v;
    });
}

test('auditoría: mezcla colecciones, BSON e ISO, empates, filtros y última página', async () => {
    const comun = { id_venta: 7, id_sucursal: 2, tipo: 'VENTA_REGISTRADA', detalle: { lineas: 1 } };
    const reciente = '2026-12-01T12:00:00.123Z';
    const datos = {
        eventos_ventas: [{ ...comun, id_evento: 'a', fecha: reciente },
            { ...comun, id_evento: 'z', fecha: reciente }, { ...comun, id_evento: 'fuera', fecha: '2025-01-01' }],
        auditoria: [{ ...comun, id_evento: 'a', fecha: new Date(reciente) }],
        cambios_inventario: [{ ...comun, id_evento: 'a', fecha: new Date(reciente) },
            { ...comun, id_evento: 'c', fecha: '2026-12-01T11:00:00.000Z' }]
    };
    mongo = () => ({ collection: origen => ({
        aggregate(etapas, opciones) {
            assert.equal(opciones.collation.locale, 'simple');
            let filas = datos[origen].slice();
            for (const e of etapas) {
                if (e.$match) filas = filas.filter(f => coincide(f, e.$match));
                else if (e.$project) filas = filas.map(f => ({ ...f, fecha: new Date(f.fecha) }));
                else if (e.$sort) filas.sort((a, b) => b.fecha - a.fecha || b.id_evento.localeCompare(a.id_evento));
                else if (e.$limit) filas = filas.slice(0, e.$limit);
                else if (e.$count) filas = filas.length ? [{ total: filas.length }] : [];
                else inesperada(JSON.stringify(e));
            }
            return { toArray: async () => filas };
        },
        countDocuments: async filtro => datos[origen].filter(f => coincide(f, filtro)).length
    }) });
    const ruta = '/api/auditoria?limite=2&folio=7&id_sucursal=2&tipo=VENTA_REGISTRADA&desde=2026-12-01&hasta=2026-12-02';
    const recorridos = [];
    let cursor = null;
    for (let i = 0; i < 3; i++) {
        const r = await pedir(ruta + (cursor ? '&cursor=' + cursor : ''));
        assert.equal(r.paginacion.total, 5);
        recorridos.push(...r.items.map(e => e.id_evento + '/' + e.origen));
        cursor = r.paginacion.siguienteCursor;
    }
    assert.equal(cursor, null);
    assert.deepEqual(recorridos, ['z/eventos_ventas', 'a/cambios_inventario', 'a/auditoria', 'a/eventos_ventas', 'c/cambios_inventario']);
});

test('validación, errores de dependencia y 500 sin detalles internos', async () => {
    mysql = postgres = mongo = inesperada;
    for (const ruta of [
        '/api/clientes?limite=101', '/api/clientes?limite=0', '/api/ventas/0/1',
        '/api/inventario?id_sucursal=1.5', '/api/ventas?desde=2026-02-30',
        '/api/ventas?desde=2026-02-01&hasta=2026-02-01', '/api/auditoria?tipo%5B%24ne%5D=x',
        '/api/auditoria?folio=1&folio=2', '/api/inventario?disponibilidad=otro',
        '/api/clientes?q=' + 'a'.repeat(101), '/api/clientes?cursor=abc'
    ]) assert.equal((await pedir(ruta, 400)).codigo, 'PARAMETROS_INVALIDOS', ruta);
    mysql = () => { throw Object.assign(Error('datos internos'), { code: 'ECONNREFUSED' }); };
    postgres = () => { throw Object.assign(Error('datos internos'), { code: '57P01' }); };
    mongo = () => { throw Object.assign(Error('datos internos'), { name: 'MongoServerSelectionError' }); };
    for (const [ruta, motor] of [['productos', 'MYSQL'], ['sucursales', 'POSTGRESQL'], ['auditoria', 'MONGODB']]) {
        assert.deepEqual(await pedir('/api/' + ruta, 503),
            { ok: false, codigo: motor + '_NO_DISPONIBLE', mensaje: 'No se pudo consultar ' + motor + '.' });
    }
    mysql = inesperada;
    assert.deepEqual(await pedir('/api/clientes', 500),
        { ok: false, codigo: 'ERROR_INTERNO', mensaje: 'No fue posible completar la consulta.' });
});

test('compatibilidad: health, sonda de motores, métricas, POST venta y POST simulación', async () => {
    mysql = postgres = () => [{ ok: 1 }];
    mongo = () => ({ command: async () => ({ ok: 1 }) });
    delete process.env.SIMULADOR_API_KEY;
    assert.equal((await pedir('/api/health')).status, 'ok');
    for (const motor of ['mysql', 'postgresql', 'mongodb']) {
        assert.equal((await pedir('/api/database/' + motor)).status, 'conectado');
    }
    const prom = await fetch(url + '/metrics');
    assert.equal(prom.status, 200);
    assert.match(await prom.text(), /ventas_http_requests_total/);
    const opciones = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };
    assert.equal((await pedir('/api/ventas', 400, opciones)).codigo, 'SOLICITUD_INVALIDA');
    assert.equal((await pedir('/api/simulaciones/resumen', 500, opciones)).codigo, 'API_KEY_NO_CONFIGURADA');
});

test('MySQL: LIMIT parametrizado usa query y las demas consultas usan execute', async () => {
    const { motores } = require('../src/services/consultas/motores');
    const llamadas = [];
    const filas = [{ id_categoria: 1, nombre: 'Categoria 1' }];

    const mysqlSimulado = {
        async execute({ sql, timeout }, valores) {
            llamadas.push({ metodo: 'execute', sql, timeout, valores });

            if (/\bLIMIT\s+\?/i.test(sql)) {
                const error = new Error(
                    'Incorrect arguments to mysqld_stmt_execute'
                );
                error.code = 'ER_WRONG_ARGUMENTS';
                error.errno = 1210;
                throw error;
            }

            return [filas];
        },

        async query({ sql, timeout }, valores) {
            llamadas.push({ metodo: 'query', sql, timeout, valores });
            return [filas];
        }
    };

    const motor = motores({ mysql: mysqlSimulado });

    const casos = [
        {
            sql: 'SELECT COUNT(*) FROM categorias',
            valores: [],
            metodo: 'execute'
        },
        {
            sql: 'SELECT * FROM categorias LIMIT 5',
            valores: [],
            metodo: 'execute'
        },
        {
            sql: 'SELECT * FROM categorias LIMIT ?',
            valores: [5],
            metodo: 'query'
        },
        {
            sql: 'SELECT * FROM categorias WHERE id_categoria > ? ORDER BY id_categoria LIMIT ?',
            valores: [0, 5],
            metodo: 'query'
        }
    ];

    for (const caso of casos) {
        const resultado = await motor.mysql(caso.sql, caso.valores);

        assert.deepEqual(resultado, filas);
        assert.deepEqual(llamadas.at(-1), {
            metodo: caso.metodo,
            sql: caso.sql,
            timeout: 10000,
            valores: caso.valores
        });
    }

    assert.equal(llamadas.length, casos.length);
});
