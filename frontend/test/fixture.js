import { createServer } from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { accesoNavegador } = require('../../backend/src/middlewares/accesoNavegador');
const { construirResumen } = require('../../backend/src/services/monitoreo/resumen');
const { muestraMonitoreo } = require('../../backend/test/fixtures/prometheus');

const branches = [
    { id_sucursal: 1, nombre: 'Centro API', ubicacion: 'Centro', unidades: 247 },
    { id_sucursal: 2, nombre: 'Norte API', ubicacion: null, unidades: 0 }
];
const categories = Array.from({ length: 23 }, (_, i) => ({ id_categoria: i + 1, nombre: 'Categoría ' + (i + 1) }));
const customers = Array.from({ length: 18 }, (_, i) => ({
    id_cliente: i + 1, nombre: 'Cliente API ' + (i + 1), correo: null, telefono: null, direccion: null
}));
const products = categories.map(c => ({
    id_producto: c.id_categoria, nombre: 'Artículo API ' + c.id_categoria, precio: '0.10',
    id_categoria: c.id_categoria, categoria: c.nombre, id_proveedor: 1, proveedor: 'Proveedor API'
}));
const initialInventory = products.map(p => ({
    id_producto: p.id_producto, producto: p.nombre, precio: p.precio, id_sucursal: 1,
    sucursal: branches[0].nombre, stock: p.id_producto === 1 ? 5 : 20,
    disponibilidad: p.id_producto === 1 ? 'bajo' : 'disponible'
}));
const initialSales = [2, 1].map(id => ({
    id_venta: 7, id_sucursal: id, sucursal: branches[id - 1].nombre, id_cliente: id,
    cliente: customers[id - 1].nombre, total: id === 2 ? '5.20' : '6.10', fecha: '2026-12-01T12:00:00.123456Z'
}));
const events = ['eventos_ventas', 'auditoria', 'cambios_inventario'].map((origen, i) => ({
    id_evento: 'venta:7:1:' + i, tipo: ['VENTA_CREADA','VENTA_REGISTRADA','INVENTARIO_DESCONTADO'][i],
    id_venta: 7, id_sucursal: 1, fecha: '2026-12-01T12:00:00.123Z', origen, detalle: { lineas: 1 }
}));

const contains = (q, ...fields) => !q || fields.join(' ').toLowerCase().includes(q.toLowerCase());
const equals = (q, value) => !q || Number(q) === value;
const dates = (p, value) => (!p.desde || value.slice(0, 10) >= p.desde) && (!p.hasta || value.slice(0, 10) < p.hasta);
const fail = (codigo, mensaje) => ({ ok: false, codigo, mensaje });

export function fixture({ compiled = false } = {}) {
    let generation = 0;
    const inventory = structuredClone(initialInventory);
    const sales = structuredClone(initialSales);
    const requests = [];
    const errors = new Map();
    const delays = new Map();
    const attempts = [];
    const confirmed = new Map();
    const outcomes = [];
    const simulations = new Map();
    const simulationHistory = Array.from({ length: 10 }, (_, i) => ({
        id_simulacion: 'resumen-fixture-' + i, fecha: '2026-12-01T12:00:00Z',
        total: 10, exitosas: 9, fallidas: 1, concurrencia: 5, duracion_ms: 200, p50_ms: 11, p95_ms: 22,
        ventas_por_segundo: 45, operaciones_por_segundo: 50
    }));
    let cancelled = 0;

    async function handle(req, res) {
        const url = new URL(req.url, 'http://127.0.0.1');
        const path = url.pathname.slice(4);
        const p = Object.fromEntries(url.searchParams);
        requests.push({ method: req.method, path, p });
        const send = (body, status = 200) => {
            if (!res.destroyed) res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
        };
        const data = value => send({ ok: true, data: value });
        const list = items => {
            const limit = Number(p.limite ?? 20);
            const [, epoch, offset] = (p.cursor ?? 'n.' + generation + '.0').split('.');
            if (Number(epoch) !== generation) return send(fail('PARAMETROS_INVALIDOS','Parámetro inválido: cursor.'), 400);
            const end = Number(offset) + limit;
            send({ ok: true, items: items.slice(Number(offset), end), paginacion: {
                limite: limit, total: items.length, siguienteCursor: end < items.length ? 'n.' + generation + '.' + end : null
            } });
        };
        if (req.method === 'POST' && path === '/simulaciones/ejecuciones') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const { total, concurrencia } = JSON.parse(Buffer.concat(chunks));
            const id = req.headers['idempotency-key'];
            if (req.headers['x-api-key']) return send(fail('INTERNO','La prueba recibió una clave privada inesperada.'), 500);
            const old = simulations.get(id);
            if (old) return send({ ok: true, data: old }, 202);
            const job = {
                id, estado: 'pendiente', total, concurrencia, seed: 2026, completadas: 0,
                exitosas: 0, fallidas: 0, iniciado: null, finalizado: null, resultado: null,
                persistencia: { estado: 'pendiente', id_simulacion: null }, error: null
            };
            simulations.set(id, job);
            return send({ ok: true, data: job }, 202);
        }
        if (req.method === 'POST' && path === '/ventas') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const raw = Buffer.concat(chunks).toString('utf8');
            const { id_cliente, id_sucursal, productos } = JSON.parse(raw);
            const key = req.headers['idempotency-key'];
            attempts.push({ key, raw, body: { id_cliente, id_sucursal, productos } });
            const known = confirmed.get(key);
            if (known) return known.raw === raw ? send({ ...known.reply, repetida: true }, 200) :
                send(fail('IDEMPOTENCY_KEY_REUTILIZADA', 'La clave ya se utilizó con datos diferentes.'), 409);
            const outcome = outcomes.shift();
            if (outcome === 'disconnect') return res.destroy();
            if (outcome === 'html') return res.writeHead(502, { 'Content-Type': 'text/html' }).end('<p>Error de proxy</p>');
            if (Array.isArray(outcome)) return send(fail(outcome[1], outcome[2]), outcome[0]);

            for (const p of productos) {
                const row = inventory.find(i => i.id_sucursal === id_sucursal && i.id_producto === p.id_producto);
                if (!row || row.stock < p.cantidad) {
                    return send(fail('STOCK_INSUFICIENTE', 'No existe suficiente inventario del producto ' + p.id_producto + '.'), 409);
                }
            }
            const lines = productos.map(p => {
                const row = inventory.find(i => i.id_sucursal === id_sucursal && i.id_producto === p.id_producto);
                row.stock -= p.cantidad;
                row.disponibilidad = row.stock === 0 ? 'agotado' : row.stock < 15 ? 'bajo' : 'disponible';
                return { ...p, producto: row.producto, precio_unitario: '0.35', subtotal: (p.cantidad * 0.35).toFixed(2) };
            });
            const total = (productos.reduce((sum, p) => sum + p.cantidad, 0) * 0.35).toFixed(2);
            const sale = {
                id_venta: 101 + confirmed.size, id_sucursal, id_cliente, total,
                sucursal: branches.find(b => b.id_sucursal === id_sucursal).nombre,
                cliente: customers.find(c => c.id_cliente === id_cliente).nombre, fecha: '2026-12-02T12:00:00.000000Z'
            };
            const reply = {
                ok: true, venta: { id_venta: sale.id_venta, id_sucursal, total: Number(total) }, eventos: 'pendientes'
            };
            confirmed.set(key, { raw, reply, lines });
            sales.unshift(sale);
            // Simula un COMMIT exitoso seguido de una respuesta que nunca llega.
            if (outcome === 'hold') return;
            if (outcome === 'inventory-error') errors.set('/inventario', [503, 'POSTGRESQL_NO_DISPONIBLE', 'Inventario no disponible.']);
            return send(reply, 201);
        }
        if (req.method !== 'GET') return send(fail('METODO','Método no admitido.'), 405);
        if (delays.has(p.q)) {
            const stop = () => { if (!res.writableEnded) cancelled++; };
            res.once('close', stop);
            await new Promise(resolve => setTimeout(resolve, delays.get(p.q)));
        }
        if (errors.has(path)) {
            const [status, code, message] = errors.get(path);
            return send(fail(code, message), status);
        }

        if (path === '/clientes') {
            const rows = customers.filter(c => contains(p.q, c.id_cliente, c.nombre, c.correo));
            return list(p.vista === 'selector' ? rows.map(({ id_cliente, nombre }) => ({ id_cliente, nombre })) : rows);
        }
        if (path === '/categorias') return list(categories);
        if (path === '/monitoreo/resumen') {
            const now = Date.now() / 1000;
            const { grupos, alerts } = muestraMonitoreo(now);
            return data(construirResumen(grupos, alerts, [], now));
        }
        if (path === '/simulaciones') return list(simulationHistory);
        if (path.startsWith('/simulaciones/ejecuciones/')) {
            const job = simulations.get(path.split('/').at(-1));
            return job ? data(job) : send(fail('EJECUCION_NO_ENCONTRADA','La ejecución no está disponible.'), 404);
        }
        if (path === '/productos') return list(products.filter(c =>
            equals(p.id_categoria, c.id_categoria) && contains(p.q, c.id_producto, c.nombre, c.proveedor)));
        if (path === '/sucursales') return data({ sucursales: branches.map(b => ({
            ...b, unidades: b.unidades - initialInventory.filter(i => i.id_sucursal === b.id_sucursal)
                .reduce((sum, i) => sum + i.stock, 0) + inventory.filter(i => i.id_sucursal === b.id_sucursal)
                .reduce((sum, i) => sum + i.stock, 0)
        })) });
        if (path === '/inventario' || path === '/inventario/resumen') {
            const rows = inventory.filter(i => equals(p.id_sucursal, i.id_sucursal) &&
                (/^\d+$/.test(p.q ?? '') ? equals(p.q, i.id_producto) : contains(p.q, i.id_producto, i.producto)) &&
                (!p.disponibilidad || p.disponibilidad === i.disponibilidad));
            if (path === '/inventario') return list(rows);
            return data({ registros: rows.length, unidades: rows.reduce((sum, i) => sum + i.stock, 0),
                bajo_stock: rows.filter(i => i.stock > 0 && i.stock < 15).length, agotados: rows.filter(i => !i.stock).length });
        }
        if (path === '/ventas') return list(sales.filter(v => equals(p.folio, v.id_venta) &&
            equals(p.id_sucursal, v.id_sucursal) && equals(p.id_cliente, v.id_cliente) &&
            contains(p.cliente, v.cliente) && dates(p, v.fecha)));
        if (path.startsWith('/ventas/')) {
            const [, , branch, folio] = path.split('/');
            const row = sales.find(v => equals(branch, v.id_sucursal) && equals(folio, v.id_venta));
            const created = [...confirmed.values()].find(v => v.reply.venta.id_venta === row?.id_venta);
            return row ? data({ ...row, productos: created?.lines ?? [{
                id_producto: row.id_sucursal, producto: 'Histórico sucursal ' + row.id_sucursal,
                cantidad: 1, precio_unitario: row.total, subtotal: row.total
            }] }) : send(fail('VENTA_NO_EXISTE','La venta indicada no existe.'), 404);
        }
        if (path === '/resumen') return data({
            periodo: 'todo_el_historial', ventas: sales.length,
            importe: sales.reduce((sum, v) => sum + Number(v.total), 0).toFixed(2), productos: products.length, sucursales: 2,
            ultimas_ventas: sales.slice(0, 8),
            por_sucursal: branches.map(b => {
                const rows = sales.filter(v => v.id_sucursal === b.id_sucursal);
                return { id_sucursal: b.id_sucursal, sucursal: b.nombre, ventas: rows.length,
                    importe: rows.reduce((sum, v) => sum + Number(v.total), 0).toFixed(2) };
            })
        });
        if (path === '/auditoria') return list(events.filter(e => (!p.tipo || p.tipo === e.tipo) &&
            equals(p.folio, e.id_venta) && equals(p.id_sucursal, e.id_sucursal) && dates(p, e.fecha)));
        send(fail('NO_ENCONTRADO','Ruta ausente.'), 404);
    }
    let production;
    if (compiled) {
        const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url));
        production = backendRequire('express')();
        production.use(accesoNavegador);
        production.use('/nexo', backendRequire('./src/routes/frontendRoutes').frontendRoutes());
    }
    const server = createServer((req, res) => {
        if (production && /^\/nexo(?:\/|$)/.test(req.url)) return production(req, res);
        req.get = name => req.headers[name.toLowerCase()];
        res.status = status => { res.statusCode = status; return res; };
        res.json = body => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(body));
        accesoNavegador(req, res, () => handle(req, res).catch(() => {
            if (!res.destroyed && !res.headersSent) res.writeHead(500).end();
        }));
    });
    return { server, requests, errors, delays, attempts, confirmed, outcomes, simulations, simulationHistory,
        setStock: (id, stock) => { inventory.find(i => i.id_producto === id).stock = stock; },
        restartCursors: () => generation++, cancelled: () => cancelled };
}
