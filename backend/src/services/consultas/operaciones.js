// CONSULTA DE VENTAS E INVENTARIO

const { ErrorConsulta, listado } = require('./parametros');

function condiciones() {
    const valores = [];
    const partes = [];
    return {
        agregar(valor, sql) {
            if (valor === undefined) return;
            valores.push(valor);
            partes.push(sql('$' + valores.length));
        },
        valores,
        get sql() { return partes.length ? ' WHERE ' + partes.join(' AND ') : ''; }
    };
}

const disponibilidad = {
    agotado: 'i.existencia = 0',
    bajo: 'i.existencia BETWEEN 1 AND 14',
    disponible: 'i.existencia >= 15'
};

const origenInventario = 'inventario i JOIN sucursales s ON s.id_sucursal = i.id_sucursal';
const origenVentas = 'ventas v JOIN sucursales s ON s.id_sucursal = v.id_sucursal';
// TIMESTAMP sin zona en el esquema. El contrato interpreta los valores almacenados como UTC.
const fechaVenta = `to_char(v.fecha, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS fecha`;
const ordenFecha = "COALESCE(v.fecha, '-infinity'::timestamp)";
const ordenVentas = `${ordenFecha} DESC, v.id_venta DESC, v.id_sucursal DESC`;
const camposVenta = `v.id_venta, v.id_sucursal, s.nombre AS sucursal, v.id_cliente, v.total::text AS total, ${fechaVenta}`;

function operaciones(postgres, catalogo) {
    async function filtroInventario({ id_sucursal, q, disponibilidad: estado }) {
        const f = condiciones();
        f.agregar(id_sucursal, p => 'i.id_sucursal = ' + p);
        if (q !== undefined) f.agregar(await catalogo.idsProductos(q), p => `i.id_producto = ANY(${p}::int[])`);
        const extra = estado === undefined ? '' : (f.sql ? ' AND ' : ' WHERE ') + disponibilidad[estado];
        return { sql: f.sql + extra, valores: f.valores };
    }

    async function filtroVentas({ folio, id_sucursal, id_cliente, cliente, desde, hasta }) {
        const f = condiciones();
        f.agregar(folio, p => 'v.id_venta = ' + p);
        f.agregar(id_sucursal, p => 'v.id_sucursal = ' + p);
        f.agregar(id_cliente, p => 'v.id_cliente = ' + p);
        f.agregar(desde, p => `v.fecha >= ${p}::timestamp`);
        f.agregar(hasta, p => `v.fecha < ${p}::timestamp`);
        if (cliente !== undefined) f.agregar(await catalogo.idsClientes(cliente), p => `v.id_cliente = ANY(${p}::int[])`);
        return f;
    }

    async function enriquecerVentas(filas) {
        const datos = await catalogo.datosClientes(filas.map(v => v.id_cliente));
        return filas.map(v => ({ ...v, cliente: datos.get(v.id_cliente)?.nombre ?? null }));
    }

    return {
        async sucursales() {
            const filas = await postgres(`SELECT s.id_sucursal, s.nombre, s.ubicacion,
                COALESCE(SUM(i.existencia), 0) AS unidades
                FROM sucursales s LEFT JOIN inventario i ON i.id_sucursal = s.id_sucursal
                GROUP BY s.id_sucursal ORDER BY s.id_sucursal`);
            return { data: { sucursales: filas.map(f => ({ ...f, unidades: Number(f.unidades) })) } };
        },

        async inventario(p) {
            const f = await filtroInventario(p.valores);
            const base = origenInventario + f.sql;
            const indice = f.valores.length;
            const [total, filas] = await Promise.all([
                postgres('SELECT COUNT(*) AS total FROM ' + base, f.valores),
                postgres(`SELECT i.id_inventario, i.id_producto, i.id_sucursal, s.nombre AS sucursal, i.existencia AS stock
                    FROM ${base}${f.sql ? ' AND ' : ' WHERE '}i.id_inventario > $${indice + 1}
                    ORDER BY i.id_inventario LIMIT $${indice + 2}`,
                [...f.valores, p.posicion ?? 0, p.limite + 1])
            ]);
            const resultado = listado(p, filas, total[0].total, f => f.id_inventario);
            const datos = await catalogo.datosProductos(resultado.items.map(f => f.id_producto));
            resultado.items = resultado.items.map(({ id_inventario, ...f }) => {
                const producto = datos.get(f.id_producto);
                return {
                    ...f, producto: producto?.nombre ?? null, precio: producto?.precio ?? null,
                    disponibilidad: f.stock === 0 ? 'agotado' : f.stock >= 15 ? 'disponible' : f.stock >= 1 ? 'bajo' : null
                };
            });
            return resultado;
        },

        async resumenInventario(valores) {
            const f = await filtroInventario(valores);
            const [fila] = await postgres(`SELECT COUNT(*) AS registros, COALESCE(SUM(i.existencia), 0) AS unidades,
                COUNT(*) FILTER (WHERE ${disponibilidad.bajo}) AS bajo_stock,
                COUNT(*) FILTER (WHERE ${disponibilidad.agotado}) AS agotados
                FROM ${origenInventario}${f.sql}`, f.valores);
            return { data: Object.fromEntries(Object.entries(fila).map(([k, v]) => [k, Number(v)])) };
        },

        async ventas(p) {
            const f = await filtroVentas(p.valores);
            const conteo = postgres('SELECT COUNT(*) AS total FROM ' + origenVentas + f.sql, f.valores.slice());
            if (p.posicion) {
                const [fecha, folio, sucursal] = p.posicion;
                f.agregar(fecha, fp => {
                    const base = f.valores.length;
                    return `(${ordenFecha}, v.id_venta, v.id_sucursal) < (${fp}::timestamp, $${base + 1}, $${base + 2})`;
                });
                f.valores.push(folio, sucursal);
            }
            const [total, filas] = await Promise.all([
                conteo,
                postgres(`SELECT ${camposVenta} FROM ${origenVentas}${f.sql}
                    ORDER BY ${ordenVentas} LIMIT $${f.valores.length + 1}`, [...f.valores, p.limite + 1])
            ]);
            const resultado = listado(p, filas, total[0].total, v => [v.fecha ?? '-infinity', v.id_venta, v.id_sucursal]);
            resultado.items = await enriquecerVentas(resultado.items);
            return resultado;
        },

        async detalleVenta({ id_sucursal, id_venta }) {
            // Una sola sentencia mantiene cabecera y líneas en la misma instantánea.
            const filas = await postgres(`SELECT ${camposVenta}, d.id_detalle, d.id_producto, d.cantidad,
                    d.precio_unitario::text AS precio_unitario, (d.cantidad * d.precio_unitario)::text AS subtotal
                FROM ${origenVentas} LEFT JOIN detalle_venta d
                    ON d.id_venta = v.id_venta AND d.id_sucursal = v.id_sucursal
                WHERE v.id_sucursal = $1 AND v.id_venta = $2 ORDER BY d.id_detalle`, [id_sucursal, id_venta]);
            if (!filas.length) throw new ErrorConsulta(404, 'VENTA_NO_EXISTE', 'La venta indicada no existe.');
            const productos = [];
            let cabecera;
            for (const { id_detalle, id_producto, cantidad, precio_unitario, subtotal, ...venta } of filas) {
                cabecera = venta;
                if (id_detalle !== null) productos.push({ id_producto, cantidad, precio_unitario, subtotal });
            }
            const [[venta], nombres] = await Promise.all([
                enriquecerVentas([cabecera]), catalogo.datosProductos(productos.map(p => p.id_producto))
            ]);
            return { data: { ...venta, productos: productos.map(p => ({ ...p, producto: nombres.get(p.id_producto)?.nombre ?? null })) } };
        },

        async resumen() {
            const [filas, ultimas, productos] = await Promise.all([
                postgres(`SELECT s.id_sucursal, s.nombre AS sucursal, COUNT(v.id_venta) AS ventas,
                    COALESCE(SUM(v.total), 0)::numeric(100,2)::text AS importe
                    FROM sucursales s LEFT JOIN ventas v ON v.id_sucursal = s.id_sucursal
                    GROUP BY GROUPING SETS ((s.id_sucursal, s.nombre), ())
                    ORDER BY id_sucursal NULLS LAST`),
                postgres(`SELECT ${camposVenta} FROM ${origenVentas} ORDER BY ${ordenVentas} LIMIT 8`),
                catalogo.contarProductos()
            ]);
            const total = filas.at(-1);
            return { data: {
                periodo: 'todo_el_historial', ventas: Number(total.ventas), importe: total.importe,
                productos, sucursales: filas.length - 1,
                por_sucursal: filas.slice(0, -1).map(f => ({ ...f, ventas: Number(f.ventas) })),
                ultimas_ventas: await enriquecerVentas(ultimas)
            } };
        }
    };
}

module.exports = { operaciones };
