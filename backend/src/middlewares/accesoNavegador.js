const cors = require('cors');

const origenes = new Set(['http://127.0.0.1:5173', 'http://127.0.0.1:4173']);
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const seguros = new Set(['GET', 'HEAD', 'OPTIONS']);
const hostLocal = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/i;

function origenPermitido(origin) {
    if (origenes.has(origin)) return true;
    const port = Number(process.env.PORT || 3000);
    return process.env.NEXO_SERVIR_FRONTEND === '1' && Number.isInteger(port) && port > 0 && port <= 65535 &&
        origin === (port === 80 ? 'http://127.0.0.1' : 'http://127.0.0.1:' + port);
}

const cabecerasCors = cors({
    origin: (origin, done) => done(null, origenPermitido(origin)),
    methods: ['GET', 'HEAD', 'POST'],
    allowedHeaders: ['Content-Type', 'Idempotency-Key', 'x-api-key']
});

function accesoNavegador(req, res, next) {
    const local = loopback.has(req.socket.remoteAddress);
    const host = req.get('Host') ?? '';
    const metricsAddress = process.env.API_METRICS_ADDRESS || '192.168.3.101';
    const metricsPort = Number(process.env.PORT || 3000);
    const hostDeScrape = req.path === '/metrics' && ['GET','HEAD'].includes(req.method) && (
        host === 'host.docker.internal:' + metricsPort ||
        (req.socket.localAddress === metricsAddress && [metricsAddress, metricsAddress + ':' + metricsPort].includes(host))
    );
    if (local && !hostLocal.test(host) && !hostDeScrape) {
        return res.status(403).json({
            ok: false, codigo: 'HOST_NO_AUTORIZADO', mensaje: 'Usa una dirección de loopback para acceder a Nexo.'
        });
    }
    const origen = req.get('Origin');
    if (!seguros.has(req.method)) {
        const navegadorSinOrigen = origen === undefined && req.get('Sec-Fetch-Site') !== undefined;
        if (!local || navegadorSinOrigen || (origen !== undefined && !origenPermitido(origen))) {
            return res.status(403).json({
                ok: false, codigo: 'ORIGEN_NO_AUTORIZADO',
                mensaje: 'La escritura requiere un cliente local autorizado.'
            });
        }
    }
    return cabecerasCors(req, res, next);
}

module.exports = { accesoNavegador, loopback };
