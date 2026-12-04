const express = require('express');
const cors = require('cors');
const databaseRoutes = require('./routes/databaseRoutes');
const app = express();
const ventasRoutes = require('./routes/ventasRoutes');
const { register, httpRequests, httpDuration } = require('./metrics/metrics');
const { refreshDatabaseMetrics } = require('./metrics/connections');
const simulacionesRoutes = require('./routes/simulacionesRoutes');

// Middlewares
const monitoredPaths = new Set(['/', '/api/health', '/api/ventas', '/api/simulaciones/resumen',
    '/api/database/mysql', '/api/database/postgresql', '/api/database/mongodb']);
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
app.use(cors());
app.use(express.json({ limit: '16kb' }));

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
app.use('/api/simulaciones', simulacionesRoutes);

module.exports = app;
