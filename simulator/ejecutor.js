const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const rechazos = new Set([
    'SOLICITUD_INVALIDA', 'CLIENTE_NO_EXISTE', 'PRODUCTO_NO_EXISTE', 'SUCURSAL_NO_EXISTE', 'STOCK_INSUFICIENTE'
]);

function validarConfiguracion({ total, concurrencia, seed }) {
    if (!Number.isInteger(total) || total < 1 || total > 100000) {
        throw Error('El total de ventas debe estar entre 1 y 100000.');
    }
    if (!Number.isInteger(concurrencia) || concurrencia < 1 || concurrencia > 100) {
        throw Error('La concurrencia debe estar entre 1 y 100.');
    }
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
        throw Error('La semilla debe ser un entero entre 0 y 4294967295.');
    }
}

function crearGenerador(seed) {
    let estado = seed >>> 0;
    return (min, max) => {
        estado = (estado * 1664525 + 1013904223) >>> 0;
        return Math.floor(estado / 4294967296 * (max - min + 1)) + min;
    };
}

function generarVenta(azar) {
    const id_cliente = azar(1, 22000);
    const id_sucursal = azar(1, 5);
    const cantidadProductos = azar(1, 4);
    const productos = [];
    while (productos.length < cantidadProductos) {
        const id_producto = azar(1, 8000);
        if (!productos.some(p => p.id_producto === id_producto)) {
            productos.push({ id_producto, cantidad: azar(1, 3) });
        }
    }
    return { id_cliente, id_sucursal, productos };
}

async function enviarVenta(post, venta, numero, id, signal, log) {
    const inicio = performance.now();
    const clave = `${id}-${numero}`;
    let ultimo;
    let intentoIncierto = false;
    for (let intento = 1; intento <= 3; intento++) {
        signal?.throwIfAborted();
        try {
            const { status, data } = await post('/api/ventas', venta, {
                headers: { 'Idempotency-Key': clave }, signal, timeout: 10000
            });
            if (data?.ok !== true || !Number.isInteger(data.venta?.id_venta) ||
                (status !== 201 && !(status === 200 && data.repetida === true))) {
                throw Object.assign(Error('Respuesta de venta inválida'), { code: 'RESPUESTA_INVALIDA' });
            }
            log(`Venta ${data.venta.id_venta} ${status === 200 ? 'recuperada por idempotencia' : 'registrada correctamente'}.`);
            return { exitosa: true, repetida: status === 200, latencia: redondear(performance.now() - inicio) };
        } catch (error) {
            signal?.throwIfAborted();
            ultimo = error;
            const status = error.response?.status;
            // Una respuesta posterior de rechazo no descarta que un intento anterior se haya confirmado.
            if (!status || status >= 500) intentoIncierto = true;
            if ((status && status < 500) || intento === 3) break;
            log(`Reintentando venta ${numero}. Intento ${intento + 1} de 3...`);
            await esperar(500 * intento, undefined, { signal });
        }
    }
    const status = ultimo.response?.status;
    const raw = ultimo.response?.data?.codigo ?? ultimo.code;
    const codigo = typeof raw === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(raw)
        ? raw : status ? `HTTP_${status}` : 'ERROR_DESCONOCIDO';
    const operativo = intentoIncierto || !(status >= 400 && status < 500 && rechazos.has(codigo));
    log(`Venta ${operativo ? 'sin confirmación' : 'rechazada'} (${codigo}).`);
    return { exitosa: false, operativo, codigo,
        latencia: redondear(performance.now() - inicio) };
}

const redondear = n => Number(n.toFixed(2));

async function ejecutarCarga(config, { post, id = randomUUID(), signal, progreso = () => {}, log = () => {}, metadata = {} }) {
    validarConfiguracion(config);
    const { total, concurrencia, seed } = config;
    const azar = crearGenerador(seed);
    const inicio = performance.now();
    const latencias = [];
    const errores = Object.create(null);
    let exitosas = 0;
    let fallidas = 0;
    let repetidas = 0;
    let fallos_operativos = 0;
    for (let offset = 0; offset < total; offset += concurrencia) {
        signal?.throwIfAborted();
        const lote = Array.from({ length: Math.min(concurrencia, total - offset) }, () => generarVenta(azar));
        await Promise.all(lote.map(async (venta, i) => {
            const resultado = await enviarVenta(post, venta, offset + i + 1, id, signal, log);
            latencias.push(resultado.latencia);
            if (resultado.exitosa) {
                exitosas++;
                if (resultado.repetida) repetidas++;
            } else {
                fallidas++;
                if (resultado.operativo) fallos_operativos++;
                errores[resultado.codigo] = (errores[resultado.codigo] ?? 0) + 1;
            }
            progreso({ completadas: exitosas + fallidas, exitosas, fallidas });
        }));
    }
    const duracion_ms = redondear(performance.now() - inicio);
    const tasa = n => duracion_ms > 0 ? redondear(n * 1000 / duracion_ms) : 0;
    const promedio = redondear(latencias.reduce((suma, n) => suma + n, 0) / total);
    latencias.sort((a, b) => a - b);
    return {
        ...metadata, fecha: new Date(), total, solicitadas: total, exitosas, fallidas, duracion_ms, concurrencia, seed,
        ventas_por_segundo: tasa(exitosas), operaciones_por_segundo: tasa(total),
        latencia_promedio_ms: promedio, p50_ms: latencias[Math.ceil(0.5 * total) - 1],
        p95_ms: latencias[Math.ceil(0.95 * total) - 1],
        errores_por_codigo: errores, repetidas, fallos_operativos
    };
}

async function publicarResumen(post, resumen, clave, signal) {
    const respuesta = await post('/api/simulaciones/resumen', resumen, {
        headers: { 'x-api-key': clave }, signal, timeout: 20000
    });
    if (respuesta.status !== 201 || respuesta.data?.ok !== true || typeof respuesta.data?.id_simulacion !== 'string') {
        throw Error('No se pudo confirmar el almacenamiento del resumen.');
    }
    return respuesta.data.id_simulacion;
}

module.exports = { ejecutarCarga, publicarResumen, validarConfiguracion };
