const { createHash } = require('node:crypto');
const { readFile, writeFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { parseArgs, isDeepStrictEqual } = require('node:util');
require('dotenv').config({ path: process.env.BACKEND_ENV_FILE || resolve(__dirname, '../../.env'), quiet: true });
const { Client } = require('pg');
const { MongoClient, BSON } = require('mongodb');
const { diferenciasEvento } = require('../services/contenidoEvento');

const tablas = ['ventas', 'detalle_venta', 'inventario', 'movimientos_inventario', 'eventos_pendientes'];
const opcionesLectura = { readConcern: { level: 'majority' }, readPreference: 'primary' };
const serializar = valor => BSON.EJSON.stringify(valor, { relaxed: false });
const sha256 = valor => createHash('sha256').update(valor).digest('hex');
const claveVenta = ({ id_venta, id_sucursal }) => `${id_venta}:${id_sucursal}`;
const tipos = { eventos_ventas: 'VENTA_CREADA', auditoria: 'VENTA_REGISTRADA', cambios_inventario: 'INVENTARIO_DESCONTADO' };

function agrupar(filas, clave) {
    const grupos = new Map();
    for (const fila of filas) {
        const id = clave(fila);
        if (!grupos.has(id)) grupos.set(id, []);
        grupos.get(id).push(fila);
    }
    return grupos;
}

async function leerPostgres(pg) {
    await pg.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
        await pg.query("SET LOCAL TIME ZONE 'UTC'");
        const huellas = {};
        for (const tabla of tablas) {
            const { rows: [fila] } = await pg.query(`
                SELECT count(*)::int AS filas,
                       encode(sha256(convert_to(coalesce(string_agg(t::text, E'\\n' ORDER BY t::text COLLATE "C"), ''), 'UTF8')), 'hex') AS sha256
                FROM (SELECT to_jsonb(registro) AS t FROM ${tabla} AS registro) AS datos
            `);
            huellas[tabla] = fila;
        }
        const { rows: eventos } = await pg.query(`
            SELECT id_evento, id_venta, id_sucursal, coleccion, estado, payload
            FROM eventos_pendientes
            ORDER BY coleccion COLLATE "C", id_evento COLLATE "C"
        `);
        const { rows: detalles } = await pg.query(`
            SELECT id_venta, id_sucursal, id_producto, cantidad, precio_unitario
            FROM detalle_venta ORDER BY id_venta, id_sucursal, id_producto
        `);
        await pg.query('COMMIT');
        return { huellas, eventos, detalles };
    } catch (error) {
        await pg.query('ROLLBACK');
        throw error;
    }
}

async function preparar(db, fuente) {
    const cambios = [];
    const trazabilidad = [];
    const diferencias = [];
    const resumen = {
        fechasPorColeccion: {}, equivalentes: 0, agrupadosAusentesEquivalentes: 0,
        proyeccionesEquivalentes: 0, unidadesEquivalentes: 0
    };
    const detalles = agrupar(fuente.detalles, claveVenta);
    for (const [coleccion, eventos] of agrupar(fuente.eventos, evento => evento.coleccion)) {
        if (!Object.hasOwn(tipos, coleccion)) {
            diferencias.push({ coleccion, motivo: 'coleccion_fuera_del_contrato' });
            continue;
        }
        const destino = db.collection(coleccion);
        const indices = await destino.indexes();
        if (!indices.some(i => i.name === 'ux_id_evento' && i.unique && i.key.id_evento === 1 &&
            Object.keys(i.key).length === 1 && !i.sparse && !i.partialFilterExpression)) {
            throw new Error(`Falta el índice único completo en ${coleccion}`);
        }
        for (let i = 0; i < eventos.length; i += 250) {
            const lote = eventos.slice(i, i + 250);
            const consulta = coleccion === 'cambios_inventario'
                ? { $or: lote.map(e => ({ id_venta: { $in: [e.id_venta, Number(e.id_venta)] }, id_sucursal: e.id_sucursal })) }
                : { id_evento: { $in: lote.map(e => e.id_evento) } };
            const docs = await destino.find(consulta, opcionesLectura).sort({ id_evento: 1 }).toArray();
            const porId = new Map(docs.map(doc => [doc.id_evento, doc]));
            const porVenta = agrupar(docs, claveVenta);
            for (const evento of lote) {
                const { id_evento, payload, estado } = evento;
                const reportar = (motivo, datos = {}) => diferencias.push({ coleccion, id_evento, estado, motivo, ...datos });
                if (payload.id_evento !== id_evento || payload.tipo !== tipos[coleccion] ||
                    claveVenta(payload) !== claveVenta(evento)) {
                    reportar('identidad_invalida');
                    continue;
                }
                if (coleccion === 'cambios_inventario') {
                    const ids = claveVenta(evento);
                    const resultado = compararInventario(evento, porVenta.get(ids) || [], detalles.get(ids) || []);
                    if (resultado.motivo) reportar(resultado.motivo, resultado.datos);
                    else {
                        trazabilidad.push(resultado);
                        resumen.agrupadosAusentesEquivalentes++;
                        resumen.proyeccionesEquivalentes += resultado.documentos.length;
                        resumen.unidadesEquivalentes += resultado.unidades;
                    }
                    continue;
                }
                const original = porId.get(id_evento);
                if (!original) {
                    reportar('documento_ausente');
                    continue;
                }
                const campos = diferenciasEvento(original, payload);
                if (!campos.length) {
                    resumen.equivalentes++;
                } else if (estado === 'procesado' && isDeepStrictEqual(campos, ['fecha']) &&
                    original.fecha instanceof Date && Number.isFinite(original.fecha.getTime()) &&
                    typeof payload.fecha === 'string' && new Date(payload.fecha).toJSON() === payload.fecha) {
                    const desfaseMs = Date.parse(payload.fecha) - original.fecha.getTime();
                    const grupo = resumen.fechasPorColeccion[coleccion] ||= { cantidad: 0, minimoMs: desfaseMs, maximoMs: desfaseMs };
                    grupo.cantidad++;
                    grupo.minimoMs = Math.min(grupo.minimoMs, desfaseMs);
                    grupo.maximoMs = Math.max(grupo.maximoMs, desfaseMs);
                    cambios.push({ coleccion, id_evento, original, payload });
                } else {
                    reportar('requiere_revision', { campos });
                }
            }
        }
    }
    return { resumen, cambios, trazabilidad, diferencias };
}

function compararInventario({ id_evento, estado, payload }, docs, detalles) {
    const productos = payload.detalle?.productos;
    const prefijo = `venta:${claveVenta(payload)}:inventario`;
    if (estado !== 'procesado' || id_evento !== prefijo || docs.some(doc => doc.id_evento === id_evento) ||
        !Array.isArray(productos) || !productos.length) {
        return { motivo: 'agrupado_fuera_del_caso_historico' };
    }
    const porProducto = filas => [...filas].sort((a, b) => a.id_producto - b.id_producto);
    const agrupado = porProducto(productos);
    const lineas = porProducto(detalles);
    const individuales = docs.map(doc => doc.detalle || {});
    const cantidades = filas => porProducto(filas).map(({ id_producto, cantidad }) => ({ id_producto, cantidad }));
    const valido = agrupado.every(({ id_producto, cantidad }) =>
        Number.isSafeInteger(id_producto) && id_producto > 0 && Number.isSafeInteger(cantidad) && cantidad > 0);
    const proyeccionesValidas = docs.every(doc => doc.tipo === payload.tipo &&
        doc.id_evento === `${prefijo}:${doc.detalle?.id_producto}`);
    if (!valido || new Set(agrupado.map(p => p.id_producto)).size !== agrupado.length || !proyeccionesValidas ||
        !isDeepStrictEqual(cantidades(agrupado), cantidades(individuales)) ||
        !isDeepStrictEqual(cantidades(agrupado), cantidades(lineas)) ||
        !isDeepStrictEqual(porProducto(individuales).map(p => p.precio_unitario), lineas.map(p => Number(p.precio_unitario)))) {
        return { motivo: 'inventario_no_equivalente', datos: {
            agrupado, individuales: docs.map(({ id_evento, detalle }) => ({ id_evento, detalle })), detalles: lineas
        } };
    }
    return {
        id_evento, estado, agrupado: payload,
        documentos: docs.map(doc => ({ id_evento: doc.id_evento, sha256: sha256(serializar(doc)) })),
        unidades: agrupado.reduce((total, p) => total + p.cantidad, 0)
    };
}

async function aplicar(db, informe, respaldo, huellas, destino) {
    if (respaldo.version !== 1 || !isDeepStrictEqual(respaldo.destino, destino) ||
        !isDeepStrictEqual(respaldo.postgres, huellas) ||
        !isDeepStrictEqual(respaldo.trazabilidad, informe.trazabilidad) ||
        respaldo.diferencias.length || informe.diferencias.length) {
        throw new Error('El plan, la base destino o las huellas no coinciden con el respaldo aprobado');
    }
    const clave = c => `${c.coleccion}/${c.id_evento}`;
    const aprobados = new Map(respaldo.cambios.map(c => [clave(c), c]));
    if (informe.cambios.some(c => serializar(c) !== serializar(aprobados.get(clave(c)) ?? null))) {
        throw new Error('Se detectaron cambios fuera del plan aprobado');
    }
    const pendientes = [];
    for (const cambio of respaldo.cambios) {
        const { coleccion, id_evento, original, payload } = cambio;
        const destino = db.collection(coleccion);
        const actual = await destino.findOne({ id_evento }, opcionesLectura);
        if (serializar(actual) === serializar({ ...original, fecha: new Date(payload.fecha) })) continue;
        if (serializar(actual) !== serializar(original)) throw new Error(`Cambió el documento ${id_evento}`);
        pendientes.push(cambio);
    }
    let aplicados = 0;
    for (const { coleccion, id_evento, original, payload } of pendientes) {
        const resultado = await db.collection(coleccion).updateOne(
            { id_evento, _id: original._id, $expr: { $eq: ['$$ROOT', { $literal: original }] } },
            { $set: { fecha: new Date(payload.fecha) } },
            { writeConcern: { w: 'majority', wtimeoutMS: 10000 } }
        );
        if (resultado.modifiedCount !== 1) throw new Error(`Precondición incumplida en ${id_evento}; revisar el respaldo antes de reintentar`);
        aplicados++;
    }
    return { aplicados, yaAplicados: respaldo.cambios.length - aplicados };
}

async function main() {
    const { values } = parseArgs({ options: {
        'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, respaldo: { type: 'string' }, sha256: { type: 'string' }
    } });
    if (Boolean(values['dry-run']) === Boolean(values.apply) || !values.respaldo ||
        (values.apply && !/^[0-9a-f]{64}$/.test(values.sha256 || '')) ||
        !process.env.MONGO_URI || !process.env.MONGO_DATABASE) {
        throw new Error('Uso: --dry-run --respaldo ARCHIVO o --apply --respaldo ARCHIVO --sha256 HASH');
    }
    const pg = new Client({
        host: process.env.POSTGRES_HOST, port: Number(process.env.POSTGRES_PORT || 5432),
        user: process.env.POSTGRES_USER, password: process.env.POSTGRES_PASSWORD, database: process.env.POSTGRES_DATABASE
    });
    const mongo = new MongoClient(process.env.MONGO_URI);
    try {
        await pg.connect();
        const db = mongo.db(process.env.MONGO_DATABASE);
        const colecciones = await db.listCollections({ name: { $in: Object.keys(tipos) } }).toArray();
        if (colecciones.length !== Object.keys(tipos).length || colecciones.some(c => !c.info?.uuid)) {
            throw new Error('No fue posible identificar las colecciones destino');
        }
        const destino = {
            base: db.databaseName,
            colecciones: Object.fromEntries(colecciones.map(c => [c.name, serializar(c.info.uuid)]))
        };
        const fuente = await leerPostgres(pg);
        const informe = await preparar(db, fuente);
        const resultado = { ...informe.resumen, diferencias: informe.diferencias.length, postgres: fuente.huellas };
        if (values.apply) {
            const archivo = await readFile(values.respaldo, 'utf8');
            if (sha256(archivo) !== values.sha256) throw new Error('SHA-256 del respaldo incorrecto');
            const respaldo = BSON.EJSON.parse(archivo);
            Object.assign(resultado, await aplicar(db, informe, respaldo, fuente.huellas, destino));
            const posterior = await preparar(db, fuente);
            if (posterior.cambios.length || posterior.diferencias.length ||
                !isDeepStrictEqual(posterior.trazabilidad, informe.trazabilidad) ||
                !isDeepStrictEqual((await leerPostgres(pg)).huellas, fuente.huellas)) {
                throw new Error('Falló la verificación posterior; consultar el respaldo antes de continuar');
            }
            resultado.postgresSinCambios = true;
        } else {
            const archivo = serializar({ version: 1, destino, postgres: fuente.huellas, ...informe });
            await writeFile(values.respaldo, archivo, { flag: 'wx', mode: 0o600, flush: true });
            resultado.sha256 = sha256(archivo);
        }
        console.log(JSON.stringify(resultado, null, 2));
        if (informe.diferencias.length) process.exitCode = 2;
    } finally {
        await Promise.allSettled([pg.end(), mongo.close()]);
    }
}

main().catch(error => {
    console.error('Reconciliación interrumpida:', error.code || error.message);
    process.exitCode = 1;
});
