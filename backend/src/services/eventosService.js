const { getMongoDB } = require('../database/mongodb');
const { diferenciasEvento } = require('./contenidoEvento');

class ConflictoEvento extends Error {
    constructor(coleccion, id, campos) {
        super(`Colision de contenido en ${coleccion}/${id}: ${campos.join(', ')}`);
        this.code = 'OUTBOX_CONFLICTO';
    }
}

//Colecciones para los eventos
const COLECCIONES_PERMITIDAS = [
    'eventos_ventas',
    'auditoria',
    'cambios_inventario'
];

//Publicar evento en MongoDb
async function publicarEvento(coleccion, payload) {

    //Validar la coleccion destino
    if (!COLECCIONES_PERMITIDAS.includes(coleccion)) {
        throw new Error(
            `Coleccion de eventos no permitida: ${coleccion}`
        );
    }

    //Validar identiifcador del evento
    if (typeof payload?.id_evento !== 'string' || !payload.id_evento.trim()) {
        throw new Error(
            'El evento debe contener un id_evento.'
        );
    }

    //Conexion a MongoDb
    const database = getMongoDB();

    //Seleccionar coleccion
    const coleccionMongo = database.collection(coleccion);

    //Insertar
    const filtro = { id_evento: payload.id_evento };
    let insertado = false;
    try {
        const resultado = await coleccionMongo.updateOne(
            filtro,
            { $setOnInsert: payload },
            { upsert: true, writeConcern: { w: 'majority', wtimeoutMS: 10000 } }
        );
        insertado = resultado.upsertedCount === 1;
    } catch (error) {
        // Otro publicador puede ganar la insercion bajo el indice ux_id_evento.
        if (error.code !== 11000 || error.keyPattern?.id_evento !== 1 ||
            Object.keys(error.keyPattern).length !== 1) throw error;
    }

    if (!insertado) {
        const original = await coleccionMongo.findOne(filtro, {
            readConcern: { level: 'majority' },
            readPreference: 'primary',
            maxTimeMS: 10000
        });
        if (!original) throw new Error('El evento existente aun no es visible con lectura majority.');
        const campos = diferenciasEvento(original, payload);
        if (campos.length) throw new ConflictoEvento(coleccion, payload.id_evento, campos);
    }

    return {
        ok: true,
        id_evento: payload.id_evento,
        coleccion,
        insertado
    };
}

module.exports = {
    publicarEvento,
    ConflictoEvento
};
