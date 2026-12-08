const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');

class ErrorConsulta extends Error {
    constructor(status, codigo, mensaje) {
        super(mensaje);
        this.status = status;
        this.codigo = codigo;
    }
}

function invalido(campo) {
    throw new ErrorConsulta(400, 'PARAMETROS_INVALIDOS', `Parámetro inválido: ${campo}.`);
}

const entero = (valor, campo, max = 2147483647) => {
    if (typeof valor !== 'string' || !/^[0-9]{1,10}$/.test(valor)) invalido(campo);
    const numero = Number(valor);
    if (numero < 1 || numero > max) invalido(campo);
    return numero;
};

function texto(valor, campo) {
    if (typeof valor !== 'string' || !valor.trim() || valor.length > 100 || /[\u0000-\u001f]/.test(valor)) {
        invalido(campo);
    }
    return valor.trim();
}

const opciones = (...permitidas) => (valor, campo) => {
    if (!permitidas.includes(valor)) invalido(campo);
    return valor;
};

// Solo fechas completas o instantes UTC con precisión de milisegundos.
function fecha(valor, campo) {
    if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)?$/.test(valor)) {
        invalido(campo);
    }
    const instante = new Date(valor);
    let normalizado = valor;
    if (valor.length === 10) normalizado += 'T00:00:00.000Z';
    if (valor.length === 20) normalizado = valor.slice(0, -1) + '.000Z';
    if (valor.startsWith('0000') || !Number.isFinite(+instante) || instante.toISOString() !== normalizado) invalido(campo);
    return normalizado;
}

function filtros(query, reglas) {
    const valores = {};
    for (const campo of Object.keys(query)) {
        if (!Object.hasOwn(reglas, campo)) invalido('consulta');
    }
    for (const [campo, validar] of Object.entries(reglas)) {
        if (Object.hasOwn(query, campo)) valores[campo] = validar(query[campo], campo);
    }
    if (valores.desde && valores.hasta && valores.desde >= valores.hasta) invalido('hasta');
    return valores;
}

const clave = randomBytes(32);
const firmar = (ambito, valores, cuerpo) => createHmac('sha256', clave)
    .update(JSON.stringify([ambito, valores, cuerpo])).digest();

function paginar(ambito, query, reglas) {
    const { cursor, limite: limiteCrudo, ...resto } = query;
    const valores = filtros(resto, reglas);
    const limite = limiteCrudo === undefined ? 20 : entero(limiteCrudo, 'limite', 100);
    let posicion = null;
    if (cursor !== undefined) {
        if (typeof cursor !== 'string' || cursor.length > 512 || !/^[\w-]+\.[\w-]{43}$/.test(cursor)) invalido('cursor');
        const [cuerpo, firma] = cursor.split('.');
        const esperada = firmar(ambito, valores, cuerpo);
        if (!timingSafeEqual(Buffer.from(firma, 'base64url'), esperada) || firma !== esperada.toString('base64url')) {
            invalido('cursor');
        }
        posicion = JSON.parse(Buffer.from(cuerpo, 'base64url').toString('utf8'));
    }
    return {
        valores, limite, posicion,
        siguiente: posicionNueva => {
            const cuerpo = Buffer.from(JSON.stringify(posicionNueva)).toString('base64url');
            return cuerpo + '.' + firmar(ambito, valores, cuerpo).toString('base64url');
        }
    };
}

function listado(pagina, candidatos, total, obtenerPosicion) {
    const items = candidatos.slice(0, pagina.limite);
    return {
        items,
        paginacion: {
            limite: pagina.limite,
            siguienteCursor: candidatos.length > pagina.limite ? pagina.siguiente(obtenerPosicion(items.at(-1))) : null,
            total: Number(total)
        }
    };
}

module.exports = { ErrorConsulta, entero, texto, opciones, fecha, filtros, paginar, listado };
