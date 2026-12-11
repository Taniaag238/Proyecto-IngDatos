import * as mock from '../mocks/data.js';

const copy = x => structuredClone(x);

let state = copy({ ...mock });

let events = state.ventas.flatMap(v =>
    [
        'VENTA_CREADA',
        'VENTA_REGISTRADA',
        'INVENTARIO_DESCONTADO'
    ].map(tipo => ({
        tipo,
        id_venta: v.id_venta,
        id_sucursal: v.id_sucursal,
        fecha: v.fecha,
        estado: 'procesado'
    }))
);
export async function obtenerDatos(){return copy({...state,eventos:events});}
export async function registrarVenta(payload){
 const {id_cliente,id_sucursal,productos}=payload;
 if(!state.clientes.some(c=>c.id_cliente===id_cliente)||!state.sucursales.some(s=>s.id_sucursal===id_sucursal)||!productos.length)throw Error('Selecciona cliente, sucursal y productos.');
 if(new Set(productos.map(p=>p.id_producto)).size!==productos.length)throw Error('Productos duplicados.');
 const lineas=productos.map(p=>{const item=state.productos.find(x=>x.id_producto===p.id_producto),stock=state.inventario.find(x=>x.id_producto===p.id_producto&&x.id_sucursal===id_sucursal);if(!item||!stock||!Number.isInteger(p.cantidad)||p.cantidad<=0||stock.stock<p.cantidad)throw Error('Existencias insuficientes o cantidad inválida.');return {...p,precio:item.precio};});
 const venta={id_venta:Math.max(5000,...state.ventas.map(v=>v.id_venta))+1,id_sucursal,id_cliente,productos:lineas,total:lineas.reduce((a,p)=>a+p.precio*p.cantidad,0),fecha:new Date().toISOString()};
 lineas.forEach(p=>state.inventario.find(x=>x.id_producto===p.id_producto&&x.id_sucursal===id_sucursal).stock-=p.cantidad);state.ventas.unshift(venta);events.unshift(...['VENTA_CREADA','VENTA_REGISTRADA','INVENTARIO_DESCONTADO'].map(tipo=>({tipo,id_venta:venta.id_venta,id_sucursal,fecha:venta.fecha,estado:'procesado'})));return {ok:true,venta:copy(venta),eventos:'registrados'};
}
export async function ejecutarSimulacion(cantidad,concurrencia){return {cantidad,concurrencia,modo:'demo',exitosas:null,fallidas:null,latencia:null};}
