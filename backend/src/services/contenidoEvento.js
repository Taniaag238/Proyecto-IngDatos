const { isDeepStrictEqual } = require('node:util');

function normalizarFecha(fecha) {
    if (fecha instanceof Date ||
        (typeof fecha === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(fecha))) {
        const instante = new Date(fecha);
        if (Number.isFinite(instante.getTime())) return instante.toISOString();
    }
    return fecha;
}

function diferenciasEvento(original, entrante) {
    const diferencias = [];

    function comparar(a, b, ruta) {
        if (isDeepStrictEqual(a, b)) return;
        if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
            a.forEach((valor, i) => comparar(valor, b[i], `${ruta}[${i}]`));
        } else if (a && b && Object.getPrototypeOf(a) === Object.prototype &&
            Object.getPrototypeOf(b) === Object.prototype) {
            for (const campo of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
                const subruta = ruta ? `${ruta}.${campo}` : campo;
                if (Object.hasOwn(a, campo) !== Object.hasOwn(b, campo)) diferencias.push(subruta);
                else comparar(a[campo], b[campo], subruta);
            }
        } else {
            diferencias.push(ruta);
        }
    }

    const { _id: idOriginal, ...contenidoOriginal } = original;
    const { _id: idEntrante, ...contenidoEntrante } = entrante;
    for (const contenido of [contenidoOriginal, contenidoEntrante]) {
        if (Object.hasOwn(contenido, 'fecha')) contenido.fecha = normalizarFecha(contenido.fecha);
    }
    comparar(contenidoOriginal, contenidoEntrante, '');
    return diferencias;
}

module.exports = { diferenciasEvento };
