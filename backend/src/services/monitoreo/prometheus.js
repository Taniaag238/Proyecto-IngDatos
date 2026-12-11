const maxBytes = 1024 * 1024;
const maxSeries = 250;

class ErrorPrometheus extends Error {
    constructor(codigo) {
        super(codigo);
        this.codigo = codigo;
    }
}

function origenLocal(raw) {
    let url;
    try { url = new URL(raw); }
    catch { throw new ErrorPrometheus('PROMETHEUS_CONFIGURACION'); }
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        throw new ErrorPrometheus('PROMETHEUS_CONFIGURACION');
    }
    if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
    return url;
}

async function leerJson(res) {
    if (!res.body) throw new ErrorPrometheus('PROMETHEUS_RESPUESTA_INVALIDA');
    const reader = res.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > maxBytes) {
                void reader.cancel().catch(() => {});
                throw new ErrorPrometheus('PROMETHEUS_LIMITE');
            }
            chunks.push(value);
        }
        try { return JSON.parse(Buffer.concat(chunks, bytes)); }
        catch { throw new ErrorPrometheus('PROMETHEUS_RESPUESTA_INVALIDA'); }
    } finally {
        reader.releaseLock();
    }
}

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
function muestra(value) {
    if (!Array.isArray(value) || value.length !== 2 || !Number.isFinite(value[0]) || value[0] < 0 ||
        typeof value[1] !== 'string' || !value[1].length) {
        throw new ErrorPrometheus('PROMETHEUS_RESPUESTA_INVALIDA');
    }
    const [time, number] = value;
    const valueNumber = Number(number);
    return { time, value: Number.isFinite(valueNumber) ? valueNumber : null };
}

function crearCliente({ base = process.env.NEXO_PROMETHEUS_URL || 'http://127.0.0.1:9090', timeout = 2200 } = {}) {
    async function leer(path, params, signal) {
        const url = new URL(path, origenLocal(base));
        url.search = new URLSearchParams(params);
        const plazo = AbortSignal.timeout(timeout);
        const control = signal ? AbortSignal.any([plazo, signal]) : plazo;
        try {
            const res = await fetch(url, { signal: control, redirect: 'error', headers: { Accept: 'application/json' } });
            if (!res.ok) {
                void res.body?.cancel().catch(() => {});
                throw new ErrorPrometheus('PROMETHEUS_HTTP');
            }
            const json = await leerJson(res);
            if (json?.status !== 'success' || !object(json.data)) {
                throw new ErrorPrometheus('PROMETHEUS_RESPUESTA_INVALIDA');
            }
            return json.data;
        } catch (error) {
            if (signal?.aborted) throw signal.reason;
            if (plazo.aborted) throw new ErrorPrometheus('PROMETHEUS_TIMEOUT');
            if (error instanceof ErrorPrometheus) throw error;
            throw new ErrorPrometheus('PROMETHEUS_NO_DISPONIBLE');
        }
    }

    return {
        async consultar(query, time, signal) {
            const data = await leer('/api/v1/query', { query, time, limit: maxSeries }, signal);
            const matrix = data.resultType === 'matrix';
            if ((!matrix && data.resultType !== 'vector') || !Array.isArray(data.result)) {
                throw new ErrorPrometheus('PROMETHEUS_RESPUESTA_INVALIDA');
            }
            if (data.result.length >= maxSeries) throw new ErrorPrometheus('PROMETHEUS_LIMITE');
            return data.result.map(row => {
                if (!object(row?.metric) || (matrix && (!Array.isArray(row.values) || !row.values.length))) {
                    throw new ErrorPrometheus('PROMETHEUS_RESPUESTA_INVALIDA');
                }
                return { labels: row.metric, ...muestra(matrix ? row.values.at(-1) : row.value) };
            });
        },
        async alertas(signal) {
            const { alerts } = await leer('/api/v1/alerts', {}, signal);
            if (!Array.isArray(alerts)) throw new ErrorPrometheus('PROMETHEUS_RESPUESTA_INVALIDA');
            if (alerts.length > 250) throw new ErrorPrometheus('PROMETHEUS_LIMITE');
            return alerts;
        }
    };
}

module.exports = { crearCliente, ErrorPrometheus };
