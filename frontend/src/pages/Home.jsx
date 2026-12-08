import React, { useState } from 'react';
import { ArrowUpRight, Package, ShoppingCart, Store, Wallet } from 'lucide-react';
import { Heading, Stat, money } from '../components/ui.jsx';
import { QueryState } from '../components/queries.jsx';
import { SaleDetail, SalesTable } from '../components/sales.jsx';
import { useQuery } from '../hooks/queries.js';
import { saleKey } from '../services/format.js';
import { demo } from '../services/mode.js';

export default function Home({ go }) {
    const query = useQuery('/resumen');
    const [detail, setDetail] = useState(null);
    const data = query.data;
    const latest = data?.ultimas_ventas ?? [];
    const totals = data?.por_sucursal ?? [];
    // Number solo dimensiona las barras; los importes visibles conservan su representación decimal.
    const saleMax = Math.max(1, ...latest.map(v => Number(v.total)));
    const branchMax = Math.max(1, ...totals.map(v => Number(v.importe)));
    const period = 'Todo el historial';
    return <>
        <Heading title="Resumen general" subtitle={demo ? 'Consulta la actividad de tu sistema.' : 'Periodo · ' + period}>
            <button className="primary" onClick={() => go('Ventas')}>+ Nueva venta</button>
        </Heading>
        <QueryState query={query}>{data && <>
            <div className="stats">
                <Stat label="Importe de ventas" value={money(data.importe)} detail={demo ? 'Total de la muestra' : period} icon={Wallet}/>
                <Stat label="Operaciones" value={data.ventas} detail={demo ? 'Ventas de demostración' : period} icon={ShoppingCart}/>
                <Stat label="Productos" value={data.productos} detail={demo ? 'Catálogo de muestra' : 'Catálogo actual'} icon={Package}/>
                <Stat label="Sucursales" value={data.sucursales} detail="Distribución" icon={Store}/>
            </div>
            <div className="split">
                <article className="card"><h2>Actividad de ventas</h2><p className="muted">Importe por operación · últimas 8</p>
                    {!latest.length && <p className="empty">No hay ventas registradas.</p>}
                    <div className="chart">{latest.slice().reverse().map(v => <div key={saleKey(v)}>
                        <span>{money(v.total)}</span><i style={{ height: Math.max(5, Number(v.total) / saleMax * 120) }}/><small>{v.id_venta}</small>
                    </div>)}</div>
                </article>
                <article className="card"><h2>Ventas por sucursal</h2>
                    {!totals.length && <p className="empty">No hay sucursales.</p>}
                    {totals.map(s => <div className="bar-row" key={s.id_sucursal}>
                        <div>{s.sucursal}<b>{money(s.importe)}</b></div>
                        <div className="track"><i style={{ width: Number(s.importe) / branchMax * 100 + '%' }}/></div>
                    </div>)}
                </article>
            </div>
            <article className="card"><div className="section-head"><h2>Ventas recientes</h2>
                <button className="link" onClick={() => go('Historial')}>Ver historial <ArrowUpRight size={15}/></button>
            </div><SalesTable rows={latest.slice(0, 5)} open={setDetail}/></article>
        </>}</QueryState>
        {detail && <SaleDetail key={saleKey(detail)} sale={detail} close={() => setDetail(null)}/>}
    </>;
}
