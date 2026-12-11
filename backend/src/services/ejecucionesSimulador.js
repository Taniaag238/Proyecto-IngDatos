const { ejecutarCarga, publicarResumen } = require('../../../simulator/ejecutor');
const { ErrorConsulta } = require('./consultas/parametros');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const retencionMs = 24 * 60 * 60 * 1000;

function crearEjecuciones({ ejecutar, publicar, disponible = () => true, ahora = Date.now, limite = 128 }) {
    const trabajos = new Map();
    const cierre = new AbortController();
    let activo = null;

    function depurar() {
        for (const [id, trabajo] of trabajos) {
            if (trabajo.finalizado && ahora() - Date.parse(trabajo.finalizado) >= retencionMs) trabajos.delete(id);
        }
    }

    async function procesar(trabajo, config) {
        const signal = cierre.signal;
        try {
            signal.throwIfAborted();
            Object.assign(trabajo, { estado: 'ejecutando', iniciado: new Date(ahora()).toISOString() });
            const resumen = await ejecutar(config, {
                id: trabajo.id, signal, progreso: datos => Object.assign(trabajo, datos)
            });
            Object.assign(trabajo, { resultado: resumen, completadas: resumen.total, exitosas: resumen.exitosas, fallidas: resumen.fallidas });
            try {
                const id_simulacion = await publicar({ ...resumen, id_ejecucion: trabajo.id }, signal);
                trabajo.persistencia = { estado: 'almacenado', id_simulacion };
            } catch {
                trabajo.persistencia = { estado: 'sin_confirmar', id_simulacion: null };
            }
            trabajo.estado = resumen.fallos_operativos > 0 ? 'fallida' : 'finalizada';
            if (trabajo.estado === 'fallida') trabajo.error = {
                codigo: 'FALLOS_OPERATIVOS', mensaje: 'Algunas operaciones no pudieron confirmarse con la API de ventas.'
            };
        } catch {
            trabajo.estado = 'fallida';
            trabajo.persistencia = { estado: 'no_generado', id_simulacion: null };
            trabajo.error = { codigo: 'EJECUCION_FALLIDA', mensaje: 'La carga se interrumpió. Algunas operaciones podrían haberse registrado.' };
        } finally {
            trabajo.finalizado = new Date(ahora()).toISOString();
            activo = null;
        }
    }

    function buscar(id) {
        depurar();
        const trabajo = trabajos.get(id);
        if (!trabajo) throw new ErrorConsulta(404, 'EJECUCION_NO_ENCONTRADA', 'La ejecución no está disponible en este proceso.');
        return { ...trabajo };
    }

    function iniciar(id, config) {
        depurar();
        const anterior = trabajos.get(id);
        if (anterior) {
            if (anterior.total !== config.total || anterior.concurrencia !== config.concurrencia || anterior.seed !== config.seed) {
                throw new ErrorConsulta(409, 'INTENCION_REUTILIZADA', 'El identificador ya se utilizó con otros parámetros.');
            }
            return { ...anterior };
        }
        if (activo) throw Object.assign(
            new ErrorConsulta(409, 'EJECUCION_ACTIVA', 'Hay una ejecución activa.'), { activo }
        );
        if (!disponible() || cierre.signal.aborted) {
            throw new ErrorConsulta(503, 'SIMULADOR_NO_DISPONIBLE', 'El servidor no está preparado para ejecutar y publicar la carga.');
        }
        if (trabajos.size >= limite) trabajos.delete(trabajos.keys().next().value);
        const trabajo = {
            id, estado: 'pendiente', total: config.total, concurrencia: config.concurrencia, seed: config.seed,
            completadas: 0, exitosas: 0, fallidas: 0, iniciado: null, finalizado: null,
            resultado: null, persistencia: { estado: 'pendiente', id_simulacion: null }, error: null
        };
        // La reserva se hace antes de ceder el control al event loop.
        activo = id;
        trabajos.set(id, trabajo);
        setImmediate(() => { void procesar(trabajo, config); });
        return { ...trabajo };
    }

    return { iniciar, buscar, detener: () => cierre.abort() };
}

async function postLocal(ruta, cuerpo, { headers, timeout, signal }) {
    const plazo = AbortSignal.timeout(timeout);
    const combinado = signal ? AbortSignal.any([plazo, signal]) : plazo;
    const respuesta = await fetch('http://127.0.0.1:' + (process.env.PORT || '3000') + ruta, {
        method: 'POST', redirect: 'error', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo), signal: combinado
    });
    const data = await respuesta.json().catch(() => null);
    combinado.throwIfAborted();
    if (!respuesta.ok) throw Object.assign(Error('La API local rechazó la solicitud.'), {
        response: { status: respuesta.status, data }
    });
    return { status: respuesta.status, data };
}

const ejecuciones = crearEjecuciones({
    ejecutar: (config, opciones) => ejecutarCarga(config, { ...opciones, post: postLocal }),
    publicar: (resumen, signal) => publicarResumen(postLocal, resumen, process.env.SIMULADOR_API_KEY, signal),
    disponible: () => Boolean(process.env.SIMULADOR_API_KEY?.trim()) &&
        /^\d{1,5}$/.test(process.env.PORT || '3000') && Number(process.env.PORT || 3000) > 0 &&
        Number(process.env.PORT || 3000) <= 65535
});

module.exports = { crearEjecuciones, ejecuciones, uuid };
