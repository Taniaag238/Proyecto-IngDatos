const { listado } = require('./parametros');

function buscar(q, id, columnas) {
    if (q === undefined) return { condicion: '', valores: [] };
    if (/^[0-9]+$/.test(q) && Number(q) > 0 && Number(q) <= 2147483647) {
        return { condicion: id + ' = ?', valores: [Number(q)] };
    }
    return {
        condicion: '(' + columnas.map(col => `LOCATE(LOWER(?), LOWER(${col})) > 0`).join(' OR ') + ')',
        valores: columnas.map(() => q)
    };
}

const donde = condiciones => condiciones.filter(Boolean).length
    ? ' WHERE ' + condiciones.filter(Boolean).join(' AND ') : '';

function catalogos(mysql) {
    async function pagina(p, { id, campos, origen, condiciones = [], valores = [] }) {
        const [total, filas] = await Promise.all([
            mysql('SELECT COUNT(*) AS total FROM ' + origen + donde(condiciones), valores),
            mysql(`SELECT ${campos} FROM ${origen}` +
                donde([...condiciones, id + ' > ?']) + ` ORDER BY ${id} LIMIT ?`,
            [...valores, p.posicion ?? 0, p.limite + 1])
        ]);
        return listado(p, filas, total[0].total, fila => fila[id.split('.').at(-1)]);
    }

    const origenClientes = 'clientes c LEFT JOIN clientes_contacto cc ON cc.id_cliente = c.id_cliente';

    async function idsCoincidentes(q, id, origen, columnas) {
        const { condicion, valores } = buscar(q, id, columnas);
        const ids = [];
        const tamano = 1000;
        let ultimo = 0;
        for (;;) {
            const filas = await mysql(`SELECT ${id} AS id FROM ${origen}` +
                donde([condicion, id + ' > ?']) + ` ORDER BY ${id} LIMIT ?`, [...valores, ultimo, tamano]);
            ids.push(...filas.map(fila => fila.id));
            if (filas.length < tamano) return ids;
            ultimo = ids.at(-1);
        }
    }

    async function porId(ids, consulta, clave) {
        const unicos = [...new Set(ids)];
        const resultado = new Map();
        for (let i = 0; i < unicos.length; i += 1000) {
            const lote = unicos.slice(i, i + 1000);
            const filas = await mysql(consulta + ` IN (${lote.map(() => '?').join(',')})`, lote);
            for (const fila of filas) resultado.set(fila[clave], fila);
        }
        return resultado;
    }

    return {
        categorias: p => pagina(p, { id: 'id_categoria', campos: 'id_categoria, nombre', origen: 'categorias' }),
        clientes(p) {
            const { q, vista } = p.valores;
            const { condicion, valores } = buscar(q, 'c.id_cliente', ['c.nombre', 'cc.correo']);
            return pagina(p, {
                id: 'c.id_cliente',
                campos: vista === 'selector' ? 'c.id_cliente, c.nombre' : 'c.id_cliente, c.nombre, cc.correo, cc.telefono, cc.direccion',
                origen: origenClientes, condiciones: [condicion], valores
            });
        },
        productos(p) {
            const { q, id_categoria } = p.valores;
            const { condicion, valores } = buscar(q, 'p.id_producto', ['p.nombre', 'pr.nombre']);
            return pagina(p, {
                id: 'p.id_producto',
                campos: 'p.id_producto, p.nombre, CAST(p.precio AS CHAR) AS precio, p.id_categoria, c.nombre AS categoria, p.id_proveedor, pr.nombre AS proveedor',
                origen: 'productos p JOIN categorias c ON c.id_categoria = p.id_categoria JOIN proveedores pr ON pr.id_proveedor = p.id_proveedor',
                condiciones: [condicion, id_categoria && 'p.id_categoria = ?'],
                valores: id_categoria ? [...valores, id_categoria] : valores
            });
        },
        idsProductos: q => idsCoincidentes(q, 'id_producto', 'productos', ['nombre']),
        idsClientes: q => idsCoincidentes(q, 'c.id_cliente', origenClientes, ['c.nombre', 'cc.correo']),
        datosProductos: ids => porId(ids, 'SELECT id_producto, nombre, CAST(precio AS CHAR) AS precio FROM productos WHERE id_producto', 'id_producto'),
        datosClientes: ids => porId(ids, 'SELECT id_cliente, nombre FROM clientes WHERE id_cliente', 'id_cliente'),
        contarProductos: async () => Number((await mysql('SELECT COUNT(*) AS total FROM productos'))[0].total)
    };
}

module.exports = { catalogos };
