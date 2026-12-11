// ARRANQUE DE SERVIDOR Y SERVICIOS

const { join } = require('node:path');
require('dotenv').config({ path: process.env.BACKEND_ENV_FILE || join(__dirname, '.env'), quiet: true });

const app = require('./src/app');
const { ejecuciones } = require('./src/services/ejecucionesSimulador');
const { connectMongoDB } = require('./src/database/mongodb');
const { iniciarOutboxWorker, detenerOutboxWorker } = require('./src/workers/outboxWorker');

const PORT = process.env.PORT || 3000;

async function iniciarServidor() {
    const servidor = app.listen(PORT, process.env.API_BIND, () => {
        console.log(`Servidor ejecutándose en http://localhost:${PORT}`);
    });

    let cerrando = false;
    function cerrar() {
        if (cerrando) return;
        cerrando = true;
        ejecuciones.detener();
        detenerOutboxWorker();
        servidor.close(() => process.exit(0));
    }
    process.on('SIGINT', cerrar);
    process.on('SIGTERM', cerrar);

    try {
        await connectMongoDB();
        console.log('Conexión a MongoDB establecida.');
    } catch (error) {
        console.error('MongoDB no está disponible:', error.code || error.name);
        console.log('Los eventos permanecerán pendientes hasta recuperar la conexión.');
    }

    if (!cerrando) iniciarOutboxWorker();
}

iniciarServidor();
