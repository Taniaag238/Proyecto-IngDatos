const express = require('express');
const { resolve } = require('node:path');
const { loopback } = require('../middlewares/accesoNavegador');

function frontendRoutes(dist = resolve(__dirname, '../../../frontend/dist')) {
    const router = express.Router();
    router.use((req, res, next) => {
        if (!loopback.has(req.socket.remoteAddress)) return res.sendStatus(403);
        next();
    });
    router.use(express.static(dist, {
        dotfiles: 'deny',
        setHeaders(res, file) {
            res.setHeader('X-Content-Type-Options', 'nosniff');
            if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
        }
    }));
    router.get('/', (_req, res) => res.status(503).json({
        ok: false, codigo: 'FRONTEND_NO_COMPILADO', mensaje: 'Compila el frontend antes de abrir Nexo.'
    }));
    return router;
}

module.exports = { frontendRoutes };
