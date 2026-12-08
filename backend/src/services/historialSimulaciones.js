const { ObjectId } = require('mongodb');
const { listado } = require('./consultas/parametros');
const { uuid } = require('./ejecucionesSimulador');

const indicadores = [
    'id_ejecucion', 'total', 'solicitadas', 'exitosas', 'fallidas', 'concurrencia', 'duracion_ms', 'seed',
    'latencia_promedio_ms', 'p50_ms', 'p95_ms', 'ventas_por_segundo', 'operaciones_por_segundo', 'repetidas', 'fallos_operativos'
];
const projection = Object.fromEntries(['fecha', ...indicadores].map(campo => [campo, 1]));

function historialSimulaciones(mongo) {
    return pagina => mongo(async db => {
        const coleccion = db.collection('simulaciones');
        let filtro = {};
        if (pagina.posicion) {
            const [iso, id] = pagina.posicion;
            const fecha = new Date(iso);
            filtro = { $or: [{ fecha: { $lt: fecha } }, { fecha, _id: { $lt: new ObjectId(id) } }] };
        }
        const [total, filas] = await Promise.all([
            coleccion.countDocuments({}, { maxTimeMS: 10000 }),
            coleccion.find(filtro, { projection, maxTimeMS: 10000 }).sort({ fecha: -1, _id: -1 })
                .limit(pagina.limite + 1).toArray()
        ]);
        const items = filas.map(({ _id, fecha, ...fila }) => ({
            id_simulacion: _id.toHexString(), fecha: fecha.toISOString(),
            ...Object.fromEntries(indicadores.filter(c => c === 'id_ejecucion'
                ? typeof fila[c] === 'string' && uuid.test(fila[c]) : Number.isFinite(fila[c])).map(c => [c, fila[c]]))
        }));
        return listado(pagina, items, total, item => [item.fecha, item.id_simulacion]);
    });
}

module.exports = { historialSimulaciones };
