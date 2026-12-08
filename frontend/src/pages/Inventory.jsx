import React, { useState } from 'react';
import { Badge, Heading, SearchBox, Stat } from '../components/ui.jsx';
import { BranchFilter, QueryState, ResultTable } from '../components/queries.jsx';
import { useBranches, useList, useQuery, useSearch } from '../hooks/queries.js';
import { demo } from '../services/mode.js';

const states = { agotado: ['bad','Agotado'], bajo: ['warn','Stock bajo'], disponible: ['ok','Disponible'] };

export default function Inventory({ initialBranch }) {
    const [branch, setBranch] = useState(initialBranch);
    const [availability, setAvailability] = useState('');
    const s = useSearch();
    const branches = useBranches();
    const filters = { id_sucursal: branch || undefined, q: s.value, disponibilidad: availability };
    const config = { enabled: !s.waiting };
    const query = useList('/inventario', filters, config);
    const summary = useQuery('/inventario/resumen', filters, config);
    const stats = summary.data;
    return <>
        <Heading title="Inventario" subtitle="Existencias por sucursal."/>
        <QueryState query={summary}>{stats && <div className="stats">
            <Stat label="Registros" value={stats.registros} detail="Según filtros"/>
            <Stat label="Unidades" value={stats.unidades} detail="Existencias"/>
            <Stat label="Stock bajo" value={stats.bajo_stock} detail="Menos de 15 unidades"/>
            <Stat label="Agotados" value={stats.agotados} detail="Sin existencias"/>
        </div>}</QueryState>
        <article className="card">
            <div className="toolbar"><SearchBox value={s.input} onChange={s.setInput}/>
                <BranchFilter query={branches} value={branch} onChange={setBranch}/>
                {!demo && <select aria-label="Disponibilidad" value={availability} onChange={e => setAvailability(e.target.value)}>
                    <option value="">Cualquier disponibilidad</option>
                    {Object.entries(states).map(([id, [, label]]) => <option key={id} value={id}>{label}</option>)}
                </select>}
            </div>
            <ResultTable query={query} columns={['ID','Producto','Sucursal','Stock','Estado']}
                rowKey={i => i.id_sucursal + '/' + i.id_producto} render={i => {
                    const [tone, label] = states[i.disponibilidad] ?? ['neutral', 'Sin clasificación'];
                    return [i.id_producto, i.producto, i.sucursal, i.stock, <Badge tone={tone}>{label}</Badge>];
                }}/>
        </article>
    </>;
}
