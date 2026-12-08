const { listado } = require('./parametros');

const origenes = ['eventos_ventas', 'auditoria', 'cambios_inventario'];
const compararId = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

function auditoria(mongo) {
    return p => mongo(async db => {
        const { tipo, folio, id_sucursal, desde, hasta } = p.valores;
        const filtro = {};
        if (tipo !== undefined) filtro.tipo = tipo;
        if (folio !== undefined) filtro.id_venta = folio;
        if (id_sucursal !== undefined) filtro.id_sucursal = id_sucursal;
        const fechas = {};
        if (desde) fechas.$gte = new Date(desde);
        if (hasta) fechas.$lt = new Date(hasta);

        const resultados = await Promise.all(origenes.map(async (origen, indice) => {
            const base = [{ $match: filtro }];
            // Las semillas escriben BSON Date y el outbox conserva el ISO del payload JSON.
            base.push({ $project: {
                _id: 0, id_evento: 1, tipo: 1, id_venta: 1, id_sucursal: 1, detalle: 1,
                fecha: { $convert: { input: '$fecha', to: 'date', onError: null, onNull: null } }
            } });
            if (desde || hasta) base.push({ $match: { fecha: fechas } });

            const pagina = base.slice();
            if (p.posicion) {
                const [iso, idEvento, origenAnterior] = p.posicion;
                const fecha = iso === null ? null : new Date(iso);
                const despues = [{ fecha, id_evento: { $lt: idEvento } }];
                if (fecha !== null) despues.push({ fecha: { $lt: fecha } }, { fecha: null });
                if (indice < origenAnterior) despues.push({ fecha, id_evento: idEvento });
                pagina.push({ $match: { $or: despues } });
            }
            pagina.push({ $sort: { fecha: -1, id_evento: -1 } }, { $limit: p.limite + 1 });

            const coleccion = db.collection(origen);
            const opciones = { collation: { locale: 'simple' }, maxTimeMS: 10000 };
            const [filas, conteo] = await Promise.all([
                coleccion.aggregate(pagina, opciones).toArray(),
                desde || hasta
                    ? coleccion.aggregate([...base, { $count: 'total' }], opciones).toArray().then(r => r[0]?.total ?? 0)
                    : coleccion.countDocuments(filtro, opciones)
            ]);
            return {
                total: conteo,
                filas: filas.map(f => ({ ...f, fecha: f.fecha?.toISOString() ?? null, detalle: f.detalle ?? null, origen }))
            };
        }));

        const filas = resultados.flatMap(r => r.filas).sort((a, b) => {
            const fecha = (b.fecha ?? '').localeCompare(a.fecha ?? '');
            return fecha || compararId(b.id_evento, a.id_evento) || origenes.indexOf(b.origen) - origenes.indexOf(a.origen);
        });
        const total = resultados.reduce((suma, r) => suma + r.total, 0);
        return listado(p, filas, total, f => [f.fecha, f.id_evento, origenes.indexOf(f.origen)]);
    });
}

module.exports = { auditoria };
