const { connectMongoDB } = require('../database/mongodb');
const { observeSimulation } = require('../metrics/metrics');
const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');

// Guardar resumen de simulacion
async function guardarResumen(resumen) {

    // Obtener conexion existente a MongoDB
    const database = await connectMongoDB();

    // Seleccionar coleccion de simulaciones
    const coleccion = database.collection('simulaciones');

    if (resumen.id_ejecucion !== undefined) {
        // Mantener el tipo de los _id históricos y reutilizar su unicidad.
        const _id = new ObjectId(createHash('sha256').update(resumen.id_ejecucion).digest('hex').slice(0, 24));
        const filtro = { _id, id_ejecucion: resumen.id_ejecucion };
        try {
            const resultado = await coleccion.updateOne(filtro, { $setOnInsert: { ...resumen, fecha: new Date() } },
                { upsert: true, writeConcern: { w: 'majority' } });
            if (resultado.upsertedCount === 1) observeSimulation(resumen);
        } catch (error) {
            if (error.code !== 11000 || !await coleccion.findOne(filtro, { readConcern: { level: 'majority' } })) throw error;
        }
        return { ok: true, id_simulacion: _id };
    }

    // Las versiones anteriores de la CLI no incluyen id_ejecucion.
    const resultado = await coleccion.insertOne({
        ...resumen,
        fecha: new Date()
    });
    observeSimulation(resumen);

    return {
        ok: true,
        id_simulacion: resultado.insertedId
    };
}

module.exports = {
    guardarResumen
};
