import React from 'react';
import { Heading, Table, money, date } from './ui.jsx';
import { QueryState } from './queries.jsx';
import { useQuery } from '../hooks/queries.js';
import { demo } from '../services/mode.js';
import { saleKey } from '../services/format.js';

export function SalesTable({ rows, pagination, open }) {
    return <Table columns={['Folio / sucursal','Cliente','Sucursal','Total', demo ? 'Fecha' : 'Fecha (UTC)','']}
        rowKeys={rows.map(saleKey)} pagination={pagination} rows={rows.map(v => [
            `${v.id_venta} / ${v.id_sucursal}`, v.cliente ?? v.id_cliente, v.sucursal, money(v.total), date(v.fecha),
            <button className="link" onClick={() => open(v)}>Ver detalle</button>
        ])}/>;
}

export function SaleDetail({ sale, close }) {
    const query = useQuery('/ventas/' + saleKey(sale));
    const detail = query.data;
    return <div className="modal-back" onClick={close}>
        <section role="dialog" aria-modal="true" aria-label="Detalle de venta" className="card modal" onClick={e => e.stopPropagation()}>
            <Heading title={`Venta ${sale.id_venta}`} subtitle={`Sucursal ${sale.sucursal ?? sale.id_sucursal}`}>
                <button className="secondary" onClick={close}>Cerrar</button>
            </Heading>
            <QueryState query={query}>{detail && <>
                {!demo && <p className="muted">{detail.cliente ?? detail.id_cliente} · {date(detail.fecha)} (UTC)</p>}
                <Table columns={demo ? ['Producto','Cantidad','Precio'] : ['Producto','Cantidad','Precio unitario','Subtotal']}
                    rows={detail.productos.map(p => {
                        const line = [p.producto ?? p.id_producto, p.cantidad, money(p.precio_unitario)];
                        return demo ? line : [...line, money(p.subtotal)];
                    })}/>
                <h2>Total: {money(detail.total)}</h2>
            </>}</QueryState>
        </section>
    </div>;
}
