const { ErrorConsulta } = require('../services/consultas/parametros');
const { uuid } = require('../services/ejecucionesSimulador');

function identificador(valor) {
    if (typeof valor !== 'string' || !uuid.test(valor)) {
        throw new ErrorConsulta(400, 'IDENTIFICADOR_INVALIDO', 'Se requiere un identificador UUID v4.');
    }
    return valor;
}

function parametros(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(c => !['total', 'concurrencia', 'seed'].includes(c)) ||
        ![10, 100, 1000].includes(body.total) || ![5, 10, 20].includes(body.concurrencia) ||
        (Object.hasOwn(body, 'seed') && (!Number.isInteger(body.seed) || body.seed < 0 || body.seed > 4294967295))) {
        throw new ErrorConsulta(400, 'CONFIGURACION_INVALIDA', 'Revisa el total, la concurrencia y la semilla.');
    }
    return { total: body.total, concurrencia: body.concurrencia, seed: body.seed ?? 2026 };
}

function ejecucionesController(servicio) {
    return {
        iniciar(req, res) {
            try {
                const id = identificador(req.get('Idempotency-Key'));
                const data = servicio.iniciar(id, parametros(req.body));
                return res.status(202).json({ ok: true, data });
            } catch (error) {
                if (!(error instanceof ErrorConsulta)) return res.status(500).json({
                    ok: false, codigo: 'ERROR_INTERNO', mensaje: 'No fue posible iniciar la ejecución.'
                });
                return res.status(error.status).json({
                    ok: false, codigo: error.codigo, mensaje: error.message,
                    ...(error.codigo === 'EJECUCION_ACTIVA' && { id: error.activo })
                });
            }
        },
        buscar: (_, params) => identificador(params.id)
    };
}

module.exports = { ejecucionesController };
