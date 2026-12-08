const { ErrorConsulta } = require('../services/consultas/parametros');

function consultar(validar, ejecutar) {
    return async (req, res) => {
        try {
            const parametros = validar(req.query, req.params);
            const resultado = await ejecutar(parametros);
            res.json({ ok: true, ...resultado });
        } catch (error) {
            const conocido = error instanceof ErrorConsulta;
            res.status(conocido ? error.status : 500).json({
                ok: false,
                codigo: conocido ? error.codigo : 'ERROR_INTERNO',
                mensaje: conocido ? error.message : 'No fue posible completar la consulta.'
            });
        }
    };
}

module.exports = { consultar };
