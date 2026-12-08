import React, { useState } from 'react';
import { Heading, SearchBox } from '../components/ui.jsx';
import { BranchFilter, DateFilters, QueryState, dateParams } from '../components/queries.jsx';
import { SaleDetail, SalesTable } from '../components/sales.jsx';
import { useBranches, useList, useSearch } from '../hooks/queries.js';
import { saleKey } from '../services/format.js';
import { demo } from '../services/mode.js';

export default function History({ initialBranch }) {
    const search = useSearch();
    const branches = useBranches();
    const [filters, setFilters] = useState({ id_sucursal: initialBranch });
    const [detail, setDetail] = useState(null);
    const set = (key, value) => setFilters(old => ({ ...old, [key]: value }));
    const q = search.value;
    const lookup = demo ? { demo_q: q } : /^\d+$/.test(q) ? { folio: q } : { cliente: q };
    const query = useList('/ventas', {
        ...lookup, ...dateParams(filters), id_sucursal: filters.id_sucursal || undefined, id_cliente: filters.id_cliente
    }, { enabled: !search.waiting });
    return <>
        <Heading title="Historial de ventas" subtitle="Consulta las operaciones registradas."/>
        <article className="card">
            <div className="toolbar">
                <SearchBox value={search.input} onChange={search.setInput} placeholder="Buscar folio o cliente"/>
                <BranchFilter query={branches} value={filters.id_sucursal} onChange={v => set('id_sucursal', v)}/>
                {!demo && <>
                    <label>ID de cliente <input type="number" min="1" value={filters.id_cliente ?? ''}
                        onChange={e => set('id_cliente', e.target.value)}/></label>
                    <DateFilters filters={filters} setFilter={set}/>
                </>}
            </div>
            <QueryState query={query}><SalesTable rows={query.items} pagination={query.pagination} open={setDetail}/></QueryState>
        </article>
        {detail && <SaleDetail key={saleKey(detail)} sale={detail} close={() => setDetail(null)}/>}
    </>;
}
