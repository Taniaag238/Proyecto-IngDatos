import React from 'react';
import { Heading, Table, money } from './ui.jsx';
import { cents } from '../services/format.js';

export function CheckoutReview({ customer, branch, lines, total, close, submit }) {
    return <div className="modal-back" onClick={close}>
        <section role="dialog" aria-modal="true" aria-label="Revisar venta" className="card modal" onClick={e => e.stopPropagation()}
            onKeyDown={e => { if (e.key === 'Escape') close(); }}>
            <Heading title="Revisar venta" subtitle="Verifica los datos antes de registrar la operación."/>
            <p>Cliente <b>{customer.nombre}</b> · Sucursal <b>{branch.nombre}</b></p>
            <Table columns={['Producto','Cantidad','Subtotal estimado']} rowKeys={lines.map(p => p.id_producto)}
                rows={lines.map(p => [p.producto ?? p.id_producto, p.quantity, money(cents(p.precio) * BigInt(p.quantity))])}/>
            <div className="total">Total estimado <b>{money(total)}</b></div>
            <p className="muted">La API confirma el importe y las existencias al registrar la venta.</p>
            <div className="toolbar">
                <button className="secondary" onClick={close} autoFocus>Cancelar</button>
                <button className="primary" onClick={submit}>Registrar venta</button>
            </div>
        </section>
    </div>;
}

export function CheckoutStatus({ state, branches, retry, abandon, open }) {
    const { phase, intent, error, receipt, storageError } = state;
    const pending = intent && JSON.parse(intent.body);
    const confirmedBranch = receipt && branches.find(b => b.id_sucursal === receipt.id_sucursal);
    return <>
        {phase === 'sending' && <p className="muted" role="status">Registrando venta…</p>}
        {(phase === 'uncertain' || phase === 'conflict') && <div className="error" role="alert">
            <b>{phase === 'conflict' ? 'Conflicto de idempotencia' : 'Confirmación incierta'}</b>
            {error && <p>{error.message}</p>}
            <p>{phase === 'conflict'
                ? 'Revisa el historial antes de iniciar otra operación.'
                : 'La venta pudo haberse registrado. Reintenta la solicitud original para recuperar su resultado.'}</p>
            <details><summary>Solicitud original</summary>
                <p>Cliente {pending.id_cliente} · Sucursal {pending.id_sucursal}</p>
                <ul>{pending.productos.map(p => <li key={p.id_producto}>Producto {p.id_producto} · Cantidad {p.cantidad}</li>)}</ul>
                <p>Clave <code>{intent.key}</code></p>
            </details>
            <div className="toolbar">
                {phase === 'uncertain' && !storageError &&
                    <button className="secondary" onClick={retry}>Reintentar venta original</button>}
                <button className="secondary" onClick={abandon}>Abandonar operación</button>
            </div>
        </div>}
        {phase === 'rejected' && error && <p className="error" role="alert">{error.message}</p>}
        {storageError && <div className="error" role="alert">
            <p>{storageError}</p>
            {!intent && <button className="secondary" onClick={abandon}>Restablecer operación de sesión</button>}
        </div>}
        {receipt && <div className="success" role="status">
            <b>{receipt.repetida ? 'Venta recuperada' : 'Venta registrada'} · Folio {receipt.id_venta}</b>
            <p>Sucursal {confirmedBranch?.nombre ?? receipt.id_sucursal} · Importe definitivo {money(receipt.total)}</p>
            <p>Los eventos se publican de forma asíncrona.</p>
            <button className="link" onClick={() => open({ ...receipt, sucursal: confirmedBranch?.nombre })}>Ver detalle de la venta</button>
        </div>}
    </>;
}
