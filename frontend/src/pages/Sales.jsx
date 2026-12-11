import React, { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { BranchSelect, Heading, SearchBox, money } from '../components/ui.jsx';
import { QueryState, ResultTable } from '../components/queries.jsx';
import { CheckoutReview, CheckoutStatus } from '../components/checkout.jsx';
import { SaleDetail } from '../components/sales.jsx';
import { useBranches, useList, useSearch } from '../hooks/queries.js';
import { cents } from '../services/format.js';
import { demo } from '../services/mode.js';
import { sessionCheckout } from '../services/checkout.js';
import { invalidateQueries } from '../services/queryRevision.js';

const DemoSale = lazy(() => import('./DemoSale.jsx'));

function ClientPicker({ selected, choose, disabled }) {
    const [open, setOpen] = useState(false);
    const s = useSearch();
    const query = useList('/clientes', { vista: 'selector', q: s.value }, { enabled: open && !s.waiting && !disabled });
    return <div>
        <span id="client-label">Cliente</span>
        <button id="client-picker-button" type="button" className="secondary picker-button"
            aria-labelledby="client-label client-picker-button" aria-expanded={open && !disabled}
            disabled={disabled} onClick={() => setOpen(v => !v)}>
            {selected?.nombre ?? 'Seleccionar cliente'}
        </button>
        {open && !disabled && <div className="client-picker">
            <SearchBox value={s.input} onChange={s.setInput} placeholder="Buscar cliente"/>
            <ResultTable query={query} columns={['Cliente', '']} rowKey={c => c.id_cliente} render={c => [
                c.nombre, <button className="secondary" onClick={() => { choose(c); setOpen(false); }}>Elegir</button>
            ]}/>
        </div>}
    </div>;
}

function ApiSale() {
    const checkout = sessionCheckout();
    const sale = useSyncExternalStore(checkout.subscribe, checkout.getSnapshot);
    const [customer, setCustomer] = useState(null);
    const [branch, setBranch] = useState(0);
    const [cart, setCart] = useState({});
    const [branchNotice, setBranchNotice] = useState(false);
    const [reviewing, setReviewing] = useState(false);
    const [detail, setDetail] = useState(null);
    const branches = useBranches();
    const branchList = branches.data?.sucursales ?? [];
    const currentBranch = branch || branchList[0]?.id_sucursal || 0;
    const branchInfo = branchList.find(b => b.id_sucursal === currentBranch);
    const s = useSearch();
    const products = useList('/inventario', { id_sucursal: currentBranch, q: s.value },
        { enabled: currentBranch > 0 && !s.waiting });
    const stockError = sale.error?.code === 'STOCK_INSUFICIENTE' ? sale.error : null;
    // Los dos mensajes actuales del controlador identifican el producto al final.
    const affected = stockError?.message.match(/producto (\d+)\.$/)?.[1];
    const stockBranch = sale.intent ? JSON.parse(sale.intent.body).id_sucursal : currentBranch;
    const stock = useList('/inventario', { id_sucursal: stockBranch, q: affected }, {
        enabled: Boolean(affected && stockBranch), limit: 1
    });
    const checked = stock.data;
    const received = products.data;
    useEffect(() => {
        if (!received) return;
        setCart(previous => {
            let updated = previous;
            for (const p of received.items) {
                const old = previous[p.id_producto];
                if (old && (old.stock !== p.stock || old.precio !== p.precio)) {
                    if (updated === previous) updated = { ...previous };
                    updated[p.id_producto] = { ...old, stock: p.stock, precio: p.precio };
                }
            }
            return updated;
        });
    }, [received]);

    useEffect(() => { if (stockError) invalidateQueries(); }, [stockError]);
    useEffect(() => {
        if (!checked || stockBranch !== currentBranch) return;
        setCart(previous => {
            const line = previous[affected];
            if (!line) return previous;
            const fresh = checked.items.find(p => p.id_producto === line.id_producto);
            return { ...previous, [affected]: { ...line, stock: fresh?.stock ?? 0, precio: fresh?.precio ?? line.precio } };
        });
    }, [affected, checked, currentBranch, stockBranch]);
    useEffect(() => {
        if (sale.receipt) setCart({});
    }, [sale.receipt]);

    const lines = Object.values(cart);
    const hasPrice = p => cents(p.precio) !== null;
    const total = lines.every(hasPrice) ? lines.reduce((sum, p) => sum + cents(p.precio) * BigInt(p.quantity), 0n) : null;
    const locked = Boolean(sale.intent || reviewing);
    const ready = !sale.intent && !sale.storageError && customer && branchInfo && products.data &&
        (!affected || (checked && !stock.error)) && total !== null && lines.length > 0 &&
        lines.every(p => Number.isInteger(p.quantity) && p.quantity > 0 && p.quantity <= p.stock);

    function changeBranch(id) {
        if (locked || id === currentBranch) return;
        if (lines.length && !window.confirm('¿Cambiar de sucursal y vaciar el carrito?')) return;
        setBranch(id);
        setCart({});
        setBranchNotice(lines.length > 0);
    }

    function adjust(product, delta) {
        if (locked) return;
        setCart(previous => {
            const id = product.id_producto;
            const next = (previous[id]?.quantity ?? 0) + delta;
            if (delta > 0 && (!hasPrice(product) || next > product.stock)) return previous;
            const updated = { ...previous };
            if (next < 1) delete updated[id];
            else updated[id] = { ...product, quantity: next };
            return updated;
        });
        setBranchNotice(false);
    }

    function submit() {
        if (!ready || !reviewing) return;
        setReviewing(false);
        void checkout.send({
            id_cliente: customer.id_cliente, id_sucursal: currentBranch,
            productos: lines.map(p => ({ id_producto: p.id_producto, cantidad: p.quantity }))
        });
    }

    function abandon() {
        if (window.confirm('La operación podría haberse registrado. Una nueva clave podría generar otra venta. ¿Abandonar esta operación sin reenviarla?')) {
            checkout.abandon();
        }
    }

    return <>
        <Heading title="Nueva venta" subtitle="Selecciona cliente, sucursal y productos."/>
        <div className="split sale">
            <article className="card"><h2>Información de venta</h2>
                <div className="fields">
                    <ClientPicker selected={customer} choose={setCustomer} disabled={locked}/>
                    <div><span>Sucursal</span><QueryState query={branches}>
                        <BranchSelect value={currentBranch} onChange={changeBranch} branches={branchList} all={false} disabled={locked}/>
                    </QueryState></div>
                </div>
                <h2>Catálogo</h2>
                <SearchBox value={s.input} onChange={s.setInput} placeholder="Buscar producto"/>
                {currentBranch ? <ResultTable query={products} columns={['Producto','Precio','Stock','']}
                    rowKey={p => p.id_producto} render={p => [
                        p.producto ?? p.id_producto, money(p.precio), p.stock,
                        <button className="secondary" disabled={locked || !hasPrice(p) || p.stock <= (cart[p.id_producto]?.quantity ?? 0)}
                            onClick={() => adjust(p, 1)}>Agregar</button>
                    ]}/> : !branches.loading && !branches.error && <p className="empty">No hay sucursales disponibles.</p>}
            </article>
            <article className="card"><h2>Resumen de venta</h2>
                {!lines.length && <p className="empty">Agrega productos al carrito.</p>}
                {branchNotice && <p role="status">Carrito vaciado al cambiar de sucursal.</p>}
                {lines.map(p => <div className="cart-item" key={p.id_producto}>
                    <b>{p.producto ?? p.id_producto}</b>
                    <div><button aria-label={`Quitar ${p.producto ?? p.id_producto}`} disabled={locked} onClick={() => adjust(p, -1)}>−</button>
                        <span>{p.quantity}</span>
                        <button aria-label={`Agregar ${p.producto ?? p.id_producto}`} disabled={locked || !hasPrice(p) || p.quantity >= p.stock}
                            onClick={() => adjust(p, 1)}>+</button>
                        <strong>{money(hasPrice(p) ? cents(p.precio) * BigInt(p.quantity) : null)}</strong>
                    </div>
                    {p.quantity > p.stock && <small role="alert">Stock consultado insuficiente. Ajusta la cantidad.</small>}
                </div>)}
                <div className="total">Total estimado <b>{money(total)}</b></div>
                <p className="muted">El stock consultado puede cambiar antes de registrar la venta.</p>
                <button className="primary full" disabled={!ready || locked} onClick={() => setReviewing(true)}>Confirmar venta</button>
                {affected && <QueryState query={stock}/>}
                {sale.receipt && (products.error || branches.error) &&
                    <p className="muted" role="status">La venta se confirmó. Reintenta las consultas que no se pudieron actualizar.</p>}
                <CheckoutStatus state={sale} branches={branchList} retry={() => { void checkout.send(); }} abandon={abandon} open={setDetail}/>
            </article>
        </div>
        {reviewing && <CheckoutReview customer={customer} branch={branchInfo ?? { nombre: currentBranch }} lines={lines}
            total={total} close={() => setReviewing(false)} submit={submit}/>}
        {detail && <SaleDetail key={detail.id_sucursal + '/' + detail.id_venta} sale={detail} close={() => setDetail(null)}/>}
    </>;
}

export default function Sales() {
    return demo ? <Suspense fallback={<p role="status">Cargando…</p>}><DemoSale/></Suspense> : <ApiSale/>;
}
