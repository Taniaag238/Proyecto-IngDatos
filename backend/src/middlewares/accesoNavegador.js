const cors = require('cors');

const origenes = new Set(['http://127.0.0.1:5173', 'http://127.0.0.1:4173']);
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function clienteAutorizado(req) {
    const ip = req.socket.remoteAddress || '';

    if (loopback.has(ip)) return true;

    if (process.env.API_LAN_ENABLED !== '1') return false;

    const permitidas = (process.env.API_LAN_ALLOWED_IPS || '')
        .split(',')
        .map(ip => ip.trim())
        .filter(Boolean);

    return req.socket.localAddress?.replace(/^::ffff:/, '') ===
        process.env.API_METRICS_ADDRESS &&
        permitidas.includes(ip.replace(/^::ffff:/, ''));
}
const seguros = new Set(['GET', 'HEAD', 'OPTIONS']);
const hostLocal = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/i;

function origenPermitido(origin) {
    if (origenes.has(origin)) return true;

    const port = Number(process.env.PORT || 3000);

    if (process.env.NEXO_SERVIR_FRONTEND !== '1' ||
        !Number.isInteger(port) || port <= 0 || port > 65535) {
        return false;
    }

    const sufijo = port === 80 ? '' : ':' + port;

    if (origin === 'http://127.0.0.1' + sufijo ||
        origin === 'http://localhost' + sufijo) {
        return true;
    }

    return process.env.API_LAN_ENABLED === '1' &&
        origin === 'http://' + process.env.API_METRICS_ADDRESS + sufijo;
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
    const autorizado = clienteAutorizado(req);

const hostLan = process.env.API_LAN_ENABLED === '1' &&
    [metricsAddress, metricsAddress + ':' + metricsPort].includes(host);

if (!hostDeScrape &&
    (!autorizado || !((local && hostLocal.test(host)) || hostLan))) {
        return res.status(403).json({
            ok: false, codigo: 'HOST_NO_AUTORIZADO', mensaje: 'Usa una dirección de loopback para acceder a Nexo.'
        });
    }
    const origen = req.get('Origin');
    if (!seguros.has(req.method)) {
        const navegadorSinOrigen = origen === undefined && req.get('Sec-Fetch-Site') !== undefined;
        if (!autorizado || navegadorSinOrigen ||
    (!local && origen !== 'http://' + metricsAddress +
        (metricsPort === 80 ? '' : ':' + metricsPort)) ||
    (origen !== undefined && !origenPermitido(origen))) {
            return res.status(403).json({
                ok: false, codigo: 'ORIGEN_NO_AUTORIZADO',
                mensaje: 'La escritura requiere un cliente local autorizado.'
            });
        }
    }
    return cabecerasCors(req, res, next);
}

module.exports = { accesoNavegador, loopback,
    clienteAutorizado };
