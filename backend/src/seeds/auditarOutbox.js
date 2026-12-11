const path = require('node:path');
require('dotenv').config({ path: process.env.BACKEND_ENV_FILE || path.resolve(__dirname, '../../.env'), quiet: true });

const { Client } = require('pg');
const { MongoClient } = require('mongodb');
const { diferenciasEvento } = require('../services/contenidoEvento');

async function auditar() {
    const pg = new Client({
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT || 5432),
        user: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
        database: process.env.POSTGRES_DATABASE
    });
    const mongo = new MongoClient(process.env.MONGO_URI);
    try {
        await pg.connect();
        await pg.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const db = mongo.db(process.env.MONGO_DATABASE);
        const colecciones = ['eventos_ventas', 'auditoria', 'cambios_inventario'];
        const resumen = [];
        for (const coleccion of colecciones) {
            const { rows } = await pg.query(
                'SELECT id_evento, estado, payload FROM eventos_pendientes WHERE coleccion = $1',
                [coleccion]
            );
            const porTipo = new Map();
            for (let i = 0; i < rows.length; i += 500) {
                const lote = rows.slice(i, i + 500);
                const documentos = await db.collection(coleccion).find(
                    { id_evento: { $in: lote.map(row => row.id_evento) } },
                    { readConcern: { level: 'majority' }, readPreference: 'primary' }
                ).toArray();
                const porId = new Map(documentos.map(doc => [doc.id_evento, doc]));
                for (const { id_evento, estado, payload } of lote) {
                    const tipo = payload.tipo;
                    if (!porTipo.has(tipo)) porTipo.set(tipo, {
                        coleccion, tipo, sinDocumento: 0, equivalentes: 0, colisiones: 0,
                        fechaBsonVsIso: 0, metadatosMongo: 0, diferencias: {}, estadosEnColision: {}
                    });
                    const grupo = porTipo.get(tipo);
                    const doc = porId.get(id_evento);
                    if (!doc) {
                        grupo.sinDocumento++;
                        continue;
                    }
                    const campos = diferenciasEvento(doc, payload);
                    if (Object.hasOwn(doc, '_id')) grupo.metadatosMongo++;
                    if (doc.fecha instanceof Date && typeof payload.fecha === 'string') grupo.fechaBsonVsIso++;
                    if (!campos.length) {
                        grupo.equivalentes++;
                        continue;
                    }
                    grupo.colisiones++;
                    grupo.estadosEnColision[estado] = (grupo.estadosEnColision[estado] || 0) + 1;
                    for (const campo of campos) {
                        const categoria = campo === 'fecha' ? 'fecha' : 'contenido';
                        const clave = `${categoria}:${campo}`;
                        grupo.diferencias[clave] = (grupo.diferencias[clave] || 0) + 1;
                    }
                }
            }
            resumen.push(...porTipo.values());
        }
        await pg.query('COMMIT');
        console.log(JSON.stringify(resumen, null, 2));
    } finally {
        await Promise.allSettled([pg.end(), mongo.close()]);
    }
}

auditar().catch(error => {
    console.error('Error en la auditoria de Outbox:', error.code || error.name);
    process.exitCode = 1;
});
