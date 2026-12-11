// CONFIGURACION DE EXPRESS Y API REST

const express = require('express');
const { accesoNavegador, clienteAutorizado } = require('./middlewares/accesoNavegador');
const databaseRoutes = require('./routes/databaseRoutes');
const app = express();
const ventasRoutes = require('./routes/ventasRoutes');
const { register, httpRequests, httpDuration } = require('./metrics/metrics');
const { refreshDatabaseMetrics } = require('./metrics/connections');
const { crearRutasSimulaciones } = require('./routes/simulacionesRoutes');
const { ejecuciones } = require('./services/ejecucionesSimulador');
const { consultasRoutes } = require('./routes/consultasRoutes');
const { monitoreoRoutes } = require('./routes/monitoreoRoutes');
const { frontendRoutes } = require('./routes/frontendRoutes');
const mysql = require('./database/mysql');
const postgres = require('./database/postgresql');
const { connectMongoDB } = require('./database/mongodb');

// Middlewares
const monitoredPaths = new Set(['/', '/api/health', '/api/ventas', '/api/simulaciones/resumen',
    '/api/database/mysql', '/api/database/postgresql', '/api/database/mongodb', '/api/monitoreo/resumen']);
const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
app.use((req, res, next) => {
    const path = req.path.toLowerCase().replace(/\/$/, '') || '/';
    if (path === '/metrics') return next();
    const route = monitoredPaths.has(path) ? path : 'other';
    const method = methods.has(req.method) ? req.method : 'OTHER';
    const end = httpDuration.startTimer({ method, route });
    res.once('finish', () => {
        end();
        httpRequests.inc({ method, route, status: String(res.statusCode) });
    });
    next();
});
if (process.env.API_LOCAL_ONLY === '1') {
    const metricsAddress = process.env.API_METRICS_ADDRESS || '192.168.3.101';

    app.use((req, res, next) => {
        if (clienteAutorizado(req)) return next();

        if (req.path === '/metrics' &&
            ['GET', 'HEAD'].includes(req.method) &&
            req.socket.localAddress?.replace(/^::ffff:/, '') === metricsAddress) {
            return next();
        }

        res.sendStatus(403);
    });
}
app.use(accesoNavegador);
app.use(express.json({ limit: '16kb' }));
app.use((error, req, res, next) => {
    if (error.type === 'entity.parse.failed') return res.status(400).json({
        ok: false, codigo: 'JSON_INVALIDO', mensaje: 'El cuerpo de la solicitud no contiene JSON válido.'
    });
    if (error.type === 'entity.too.large') return res.status(413).json({
        ok: false, codigo: 'SOLICITUD_DEMASIADO_GRANDE', mensaje: 'La solicitud supera el tamaño permitido.'
    });
    return next(error);
});

// Endpoint de metricas para Prometheus
app.get('/metrics', async (req, res) => {
    refreshDatabaseMetrics();
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
});

// Ruta principal
app.get('/', (req, res) => {
    res.send('Bienvenido al Sistema de Ventas e Inventarios');
});

// Verificar funcionamiento del servidor
app.get('/api/health', (req, res) => {
    res.status(200).json({
        status: 'ok',
        message: 'API de Ventas e Inventarios funcionando'
    });
});

// Rutas para comprobar conexiones
app.use('/api/database', databaseRoutes);
app.use('/api/ventas', ventasRoutes);
app.use('/api/simulaciones', crearRutasSimulaciones({ ejecuciones, connectMongoDB }));
app.use('/api/monitoreo', monitoreoRoutes());
app.use('/api', consultasRoutes({ mysql, postgres, connectMongoDB }));
if (process.env.NEXO_SERVIR_FRONTEND === '1') app.use('/nexo', frontendRoutes());

module.exports = app;
