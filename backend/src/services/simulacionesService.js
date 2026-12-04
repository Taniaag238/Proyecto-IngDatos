const { connectMongoDB } = require('../database/mongodb');
const { observeSimulation } = require('../metrics/metrics');

// Guardar resumen de simulacion
async function guardarResumen(resumen) {

    // Obtener conexion existente a MongoDB
    const database = await connectMongoDB();

    // Seleccionar coleccion de simulaciones
    const coleccion = database.collection('simulaciones');

    // Insertar resumen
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
