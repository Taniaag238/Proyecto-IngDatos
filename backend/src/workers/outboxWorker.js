// PUBLICACION DE EVENTOS EN MONGO

const { eventosPendientes, outboxRows, outboxOldest, outboxSnapshot,
    outboxAttempts, outboxRetries, outboxDuration } = require('../metrics/metrics');
const postgres = require('../database/postgresql');
const { connectMongoDB } = require('../database/mongodb');
const { publicarEvento, ConflictoEvento } = require('../services/eventosService');

let workerActivo = false;
let programacionActiva = false;
let temporizador = null;
let tiempoEspera = 5000;

//Procesar los eventos pendientes
async function procesarEventos() {

    if (workerActivo) {
        return;
    }

    workerActivo = true;
    const endCycle = outboxDuration.startTimer();
    let outcome = 'ok';

    let client;
    let huboErrores = false;

    try {

        //Conectar a PostgreSQL
        client = await postgres.connect();

        await client.query('BEGIN');

        //Obtener eventos pendientes
        const resultado = await client.query(`
            SELECT id_evento, coleccion, payload, intentos
            FROM eventos_pendientes
            WHERE estado = 'pendiente'
            ORDER BY creado_en ASC
            LIMIT 10
            FOR UPDATE SKIP LOCKED
        `);

        // Actualizar cantidad de eventos pendientes
        const pendientes = await client.query(`
            SELECT COUNT(*) FILTER (WHERE estado = 'pendiente') AS pendiente,
                   COUNT(*) FILTER (WHERE estado = 'procesado') AS procesado,
                   COUNT(*) FILTER (WHERE estado = 'conflicto') AS conflicto,
                   COALESCE(EXTRACT(EPOCH FROM (LOCALTIMESTAMP -
                       MIN(creado_en) FILTER (WHERE estado = 'pendiente'))), 0) AS edad
            FROM eventos_pendientes
        `);

        const snapshot = pendientes.rows[0];
        eventosPendientes.set(Number(snapshot.pendiente));
        for (const state of ['pendiente', 'procesado', 'conflicto']) outboxRows.set({ state }, Number(snapshot[state]));
        outboxOldest.set(Math.max(0, Number(snapshot.edad)));
        outboxSnapshot.set(1);

        //Procesar cada evento
        for (const evento of resultado.rows) {
            let published = false;

            try {
                if (evento.payload?.id_evento !== evento.id_evento) {
                    throw new ConflictoEvento(evento.coleccion, evento.id_evento, ['id_evento']);
                }
                if (evento.intentos > 0) outboxRetries.inc();

                //Conectar a MongoDB
                await connectMongoDB();

                //Publicar evento
                await publicarEvento(
                    evento.coleccion,
                    evento.payload
                );
                published = true;

                //Marcar como procesado
                await client.query(`
                    UPDATE eventos_pendientes
                    SET estado = 'procesado',
                        procesado_en = CURRENT_TIMESTAMP,
                        ultimo_error = NULL
                    WHERE id_evento = $1
                `, [evento.id_evento]);
                outboxAttempts.inc({ result: 'published' });

                console.log(
                    `[OUTBOX] Evento procesado: ${evento.id_evento}`
                );

            } catch (error) {

                const conflicto = error instanceof ConflictoEvento;
                outboxAttempts.inc({ result: conflicto ? 'conflict' : published ? 'database_error' : 'error' });
                huboErrores ||= !conflicto;

                //Registrar el error
                await client.query(`
                    UPDATE eventos_pendientes
                    SET estado = $3,
                        intentos = intentos + 1,
                        ultimo_error = $2
                    WHERE id_evento = $1
                `, [
                    evento.id_evento,
                    error.message,
                    conflicto ? 'conflicto' : 'pendiente'
                ]);

                console.error(
                    `[OUTBOX] Error en ${evento.id_evento}:`,
                    conflicto ? 'conflicto' : 'publicación sin confirmar'
                );
            }
        }

        await client.query('COMMIT');

        //Ajustar el tiempo de espera
        if (huboErrores) {
            outcome = 'retry';
            tiempoEspera = Math.min(tiempoEspera * 2, 60000);
        } else {
            tiempoEspera = 5000;
        }

    } catch (error) {
        outcome = 'error';
        outboxSnapshot.set(0);
        eventosPendientes.set(NaN);
        if (client) {
            await client.query('ROLLBACK').catch(() => {});
        }

        //Aumentar espera si falla el procesamiento general
        tiempoEspera = Math.min(tiempoEspera * 2, 60000);

        console.error('[OUTBOX] Error al procesar eventos.');

    } finally {
        endCycle({ result: outcome });

        if (client) {
            client.release();
        }

        workerActivo = false;
    }
}

//Programar la siguiente ejecución
function programarSiguienteEjecucion() {
    if (!programacionActiva) return;

    if (temporizador) {
        clearTimeout(temporizador);
    }

    temporizador = setTimeout(async () => {

        temporizador = null;

        await procesarEventos();

        programarSiguienteEjecucion();

    }, tiempoEspera);
}

//Iniciar el worker
function iniciarOutboxWorker() {

    if (programacionActiva) {
        return;
    }

    programacionActiva = true;
    console.log('[OUTBOX] Worker iniciado.');

    procesarEventos().finally(() => {
        programarSiguienteEjecucion();
    });
}

//Detener el worker
function detenerOutboxWorker() {
    programacionActiva = false;

    if (temporizador) {
        clearTimeout(temporizador);
        temporizador = null;
    }

    console.log('[OUTBOX] Worker detenido.');
}

module.exports = {
    iniciarOutboxWorker,
    detenerOutboxWorker,
    procesarEventos
};
