import React, { useState } from 'react';
import { Badge, Heading, SearchBox, date } from '../components/ui.jsx';
import { BranchFilter, DateFilters, ResultTable, dateParams } from '../components/queries.jsx';
import { useBranches, useList, useSearch } from '../hooks/queries.js';
import { demo } from '../services/mode.js';

export default function Audit() {
    const s = useSearch();
    const [filters, setFilters] = useState({});
    const set = (key, value) => setFilters(old => ({ ...old, [key]: value }));
    const branches = useBranches();
    const lookup = demo ? { demo_q: s.value } : /^\d+$/.test(s.value) ? { folio: s.value } : { tipo: s.value.toUpperCase() };
    const query = useList('/auditoria', { ...lookup, ...dateParams(filters), id_sucursal: filters.id_sucursal || undefined },
        { enabled: !s.waiting });
    const names = new Map(branches.data?.sucursales.map(b => [b.id_sucursal, b.nombre]));
    return <>
        <Heading title="Auditoría" subtitle={demo ? 'Eventos de las ventas de demostración.' : 'Eventos publicados de ventas e inventario.'}/>
        <article className="card">
            <div className="toolbar">
                <SearchBox value={s.input} onChange={s.setInput} placeholder={demo ? 'Buscar evento o folio' : 'Buscar tipo exacto o folio'}/>
                {!demo && <>
                    <BranchFilter query={branches} value={filters.id_sucursal} onChange={v => set('id_sucursal', v)}/>
                    <DateFilters filters={filters} setFilter={set}/>
                </>}
            </div>
            <ResultTable query={query} columns={['Evento','Venta','Sucursal',demo ? 'Fecha' : 'Fecha (UTC)', demo ? 'Estado' : 'Origen']}
                rowKey={e => e.origen + '/' + e.id_evento} render={e => [
                    e.tipo, e.id_venta, e.sucursal ?? names.get(e.id_sucursal) ?? e.id_sucursal, date(e.fecha),
                    demo ? <Badge>{e.estado}</Badge> : <Badge tone="neutral">{e.origen}</Badge>
                ]}/>
        </article>
    </>;
}
