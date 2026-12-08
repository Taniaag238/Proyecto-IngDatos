const base = import.meta.env?.VITE_API_URL?.trim() || '/api';

export class ApiError extends Error {
    constructor(message, code, status = 0, executionId = null) {
        super(message);
        this.code = code;
        this.status = status;
        this.executionId = executionId;
    }
}

export function requestUrl(path, params, apiBase = base) {
    const root = apiBase.replace(/\/+$/, '');
    const resource = path.replace(/^\/+/, '').replace(/^api\//, '');
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(params ?? {})) {
        if (value !== undefined && value !== null && value !== '') search.set(name, value);
    }
    const query = search.toString();
    return root + '/' + resource + (query ? '?' + query : '');
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function validData(path, data) {
    if (!object(data)) return false;
    if (path === '/sucursales') return Array.isArray(data.sucursales) && data.sucursales.every(object);
    if (path === '/resumen') return Array.isArray(data.por_sucursal) && data.por_sucursal.every(object) &&
        Array.isArray(data.ultimas_ventas) && data.ultimas_ventas.every(object);
    if (path.startsWith('/ventas/')) return Array.isArray(data.productos) && data.productos.every(object);
    return true;
}

function validResponse(json, kind, path) {
    if (!object(json) || json.ok !== true) return false;
    if (kind === 'data') return validData(path, json.data);
    const p = json.paginacion;
    return Array.isArray(json.items) && json.items.every(object) && object(p) &&
        Number.isInteger(p.limite) && p.limite >= 1 && p.limite <= 100 &&
        json.items.length <= p.limite && Number.isSafeInteger(p.total) && p.total >= json.items.length &&
        (p.siguienteCursor === null || (typeof p.siguienteCursor === 'string' && p.siguienteCursor.length > 0 &&
            p.siguienteCursor.length <= 512 && json.items.length > 0));
}

async function request(path, { params, signal, timeout = 20000, post } = {}) {
    const url = requestUrl(path, params);
    if (post && globalThis.location && new URL(url, location.href).origin !== location.origin) {
        throw new ApiError('La escritura requiere la API del mismo origen.', 'ORIGEN_API');
    }
    const control = new AbortController();
    const abort = () => control.abort(signal.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => control.abort(new ApiError('La solicitud superó el tiempo de espera.', 'TIMEOUT')), timeout);
    try {
        control.signal.throwIfAborted();
        const headers = { Accept: 'application/json' };
        if (post) {
            headers['Content-Type'] = 'application/json';
            headers['Idempotency-Key'] = post.key;
        }
        const response = await fetch(url, {
            headers, signal: control.signal,
            ...(post && { method: 'POST', body: post.body, redirect: 'error' })
        });
        const raw = await response.text();
        let json;
        try { json = JSON.parse(raw); } catch { /* El proxy también puede devolver texto o HTML. */ }
        if (!response.ok) {
            const code = typeof json?.codigo === 'string' ? json.codigo : 'HTTP_' + response.status;
            const message = typeof json?.mensaje === 'string' ? json.mensaje :
                response.status >= 500 ? (post ? 'El servicio solicitado no está disponible.' : 'El servicio de consultas no está disponible.') :
                'La API rechazó la consulta (HTTP ' + response.status + ').';
            throw new ApiError(message, code, response.status, code === 'EJECUCION_ACTIVA' ? json.id : null);
        }
        return { json, status: response.status };
    } catch (error) {
        if (control.signal.aborted) throw control.signal.reason;
        if (error instanceof ApiError) throw error;
        throw new ApiError('No se pudo conectar con la API.', 'RED');
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}

export async function get(path, { kind = 'data', ...options } = {}) {
    const { json, status } = await request(path, options);
    if (!validResponse(json, kind, path)) {
        throw new ApiError('La respuesta de la API no tiene el formato esperado.', 'CONTRATO', status);
    }
    return kind === 'data' ? json.data : json;
}

export async function postSale(intent, options) {
    const { json, status } = await request('/ventas', { ...options, post: intent });
    const sale = json?.venta;
    const repeated = status === 200 && json?.repetida === true;
    const created = status === 201 && (json?.repetida === undefined || json.repetida === false);
    if ((!created && !repeated) || json?.ok !== true || json.eventos !== 'pendientes' ||
        !Number.isSafeInteger(sale?.id_venta) || sale.id_venta < 1 ||
        sale.id_sucursal !== JSON.parse(intent.body).id_sucursal ||
        !Number.isFinite(sale.total) || sale.total < 0 || sale.total >= 10000000000) {
        throw new ApiError('La respuesta no permite verificar el registro de la venta.', 'CONTRATO', status);
    }
    return { ...sale, repetida: repeated, eventos: json.eventos };
}

export async function postSimulation(id, config, signal) {
    const { json, status } = await request('/simulaciones/ejecuciones', {
        post: { key: id, body: JSON.stringify(config) }, signal
    });
    if (status !== 202 || json?.ok !== true || json.data?.id !== id) {
        throw new ApiError('No se pudo verificar el inicio de la carga. Consulta su estado.', 'CONTRATO', status);
    }
    return json.data;
}
