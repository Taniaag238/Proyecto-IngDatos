import { obtenerDatos } from './data.js';

const matches = (q, ...fields) => !q || fields.join(' ').toLocaleLowerCase().includes(q.toLocaleLowerCase());
const matchId = (id, current) => id == null || Number(id) === current;
const decimal = number => number.toFixed(2);

export async function demoQuery(path, params) {
    const d = await obtenerDatos();
    const branch = id => d.sucursales.find(x => x.id_sucursal === id)?.nombre ?? null;
    const product = id => d.productos.find(x => x.id_producto === id);
    const stock = d.inventario.filter(i => matchId(params.id_sucursal, i.id_sucursal))
        .map(i => ({
            ...i, producto: product(i.id_producto)?.nombre, precio: decimal(product(i.id_producto).precio),
            sucursal: branch(i.id_sucursal), disponibilidad: i.stock === 0 ? 'agotado' : i.stock < 15 ? 'bajo' : 'disponible'
        })).filter(i => matches(params.q, i.id_producto, i.producto) &&
            (!params.disponibilidad || params.disponibilidad === i.disponibilidad));
    const sales = d.ventas.map(v => ({
        ...v, sucursal: branch(v.id_sucursal), cliente: d.clientes.find(c => c.id_cliente === v.id_cliente)?.nombre,
        total: decimal(v.total)
    }));
    const units = records => records.reduce((sum, i) => sum + i.stock, 0);
    const dates = row => (!params.desde || row.fecha?.slice(0, 10) >= params.desde) &&
        (!params.hasta || row.fecha?.slice(0, 10) < params.hasta);
    const categories = [...new Set(d.productos.map(p => p.categoria))].map((nombre, i) => ({ id_categoria: i + 1, nombre }));
    const list = items => {
        const offset = Number(params.cursor ?? 0);
        const end = offset + params.limite;
        return {
            items: items.slice(offset, end),
            paginacion: { limite: params.limite, total: items.length, siguienteCursor: end < items.length ? String(end) : null }
        };
    };

    switch (path) {
        case '/clientes':
            return list(d.clientes.filter(c => matches(params.q, c.id_cliente, c.nombre, c.correo))
                .map(c => params.vista === 'selector' ? { id_cliente: c.id_cliente, nombre: c.nombre } : c));
        case '/categorias': return list(categories);
        case '/productos':
            return list(d.productos.filter(p => matches(params.q, p.id_producto, p.nombre, p.proveedor) &&
                matchId(params.id_categoria, categories.find(c => c.nombre === p.categoria)?.id_categoria))
                .map(p => ({ ...p, precio: decimal(p.precio) })));
        case '/sucursales':
            return { sucursales: d.sucursales.map(s => ({
                ...s, unidades: units(d.inventario.filter(i => i.id_sucursal === s.id_sucursal))
            })) };
        case '/inventario': return list(stock);
        case '/inventario/resumen':
            return { registros: stock.length, unidades: units(stock),
                bajo_stock: stock.filter(i => i.disponibilidad === 'bajo').length,
                agotados: stock.filter(i => i.disponibilidad === 'agotado').length };
        case '/ventas':
            return list(sales.filter(v => matchId(params.id_sucursal, v.id_sucursal) && dates(v) &&
                matches(params.demo_q, v.id_venta, v.cliente, v.sucursal)));
        case '/resumen': {
            const sum = rows => decimal(rows.reduce((total, v) => total + Number(v.total), 0));
            return {
                ventas: sales.length, importe: sum(sales), productos: d.productos.length, sucursales: d.sucursales.length,
                ultimas_ventas: sales.slice(0, 8), por_sucursal: d.sucursales.map(s => ({
                    id_sucursal: s.id_sucursal, sucursal: s.nombre,
                    importe: sum(sales.filter(v => v.id_sucursal === s.id_sucursal))
                }))
            };
        }
        case '/auditoria':
            return list(d.eventos.map((e, i) => ({ ...e, id_evento: String(i), sucursal: branch(e.id_sucursal) }))
                .filter(e => matches(params.demo_q, e.tipo, e.id_venta)));
        default: {
            const [, , sucursal, folio] = path.split('/');
            const sale = sales.find(v => v.id_sucursal === Number(sucursal) && v.id_venta === Number(folio));
            if (!sale) throw Error('La venta indicada no existe.');
            return { ...sale, productos: sale.productos.map(p => ({
                id_producto: p.id_producto, producto: product(p.id_producto)?.nombre, cantidad: p.cantidad,
                precio_unitario: decimal(p.precio), subtotal: decimal(p.precio * p.cantidad)
            })) };
        }
    }
}
