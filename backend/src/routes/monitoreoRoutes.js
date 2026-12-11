const express = require('express');
const { loopback } = require('../middlewares/accesoNavegador');
const { crearResumen } = require('../services/monitoreo/resumen');

function monitoreoRoutes(obtener = crearResumen()) {
    const router = express.Router();
    router.get('/resumen', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (!loopback.has(req.socket.remoteAddress)) {
            return res.status(403).json({ ok: false, codigo: 'ACCESO_LOCAL_REQUERIDO', mensaje: 'La consulta requiere acceso local.' });
        }
        if (Object.keys(req.query).length) {
            return res.status(400).json({ ok: false, codigo: 'PARAMETROS_INVALIDOS', mensaje: 'El resumen no admite parámetros.' });
        }
        try {
            const { data, error } = await obtener();
            if (res.destroyed) return;
            if (error) return res.status(503).json({ ok: false, ...error });
            return res.json({ ok: true, data });
        } catch {
            if (!res.destroyed) return res.status(500).json({
                ok: false, codigo: 'ERROR_INTERNO', mensaje: 'No se pudo preparar el resumen de monitoreo.'
            });
        }
    });
    return router;
}

module.exports = { monitoreoRoutes };
