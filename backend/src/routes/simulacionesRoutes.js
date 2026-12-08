const express = require('express');
const simulacionesController = require('../controllers/simulacionesController');
const verificarApiKey = require('../middlewares/apiKeyMiddleware');
const { loopback } = require('../middlewares/accesoNavegador');
const { consultar } = require('../controllers/consultasController');
const { ejecucionesController } = require('../controllers/ejecucionesController');
const { paginar } = require('../services/consultas/parametros');
const { motores } = require('../services/consultas/motores');
const { historialSimulaciones } = require('../services/historialSimulaciones');

function soloLocal(req, res, next) {
    if (loopback.has(req.socket.remoteAddress)) return next();
    return res.status(403).json({ ok: false, codigo: 'ACCESO_LOCAL_REQUERIDO', mensaje: 'La consulta requiere acceso local.' });
}

function soloClienteInterno(req, res, next) {
    if (req.get('Origin') === undefined && req.get('Sec-Fetch-Site') === undefined) return next();
    return res.status(403).json({ ok: false, codigo: 'ACCESO_INTERNO_REQUERIDO', mensaje: 'El resumen requiere un cliente interno.' });
}

function crearRutasSimulaciones({ ejecuciones, connectMongoDB }) {
    const router = express.Router();
    const trabajos = ejecucionesController(ejecuciones);
    const historial = historialSimulaciones(motores({ connectMongoDB }).mongo);
    router.post('/resumen', soloClienteInterno, verificarApiKey, simulacionesController.registrarResumen);
    router.post('/ejecuciones', soloLocal, trabajos.iniciar);
    router.get('/ejecuciones/:id', soloLocal, consultar(trabajos.buscar, id => ({ data: ejecuciones.buscar(id) })));
    router.get('/', soloLocal, consultar(query => paginar('simulaciones', query, {}), historial));
    return router;
}

module.exports = { crearRutasSimulaciones };
