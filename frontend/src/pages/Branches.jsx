import React from 'react';
import { Store } from 'lucide-react';
import { Heading } from '../components/ui.jsx';
import { QueryState } from '../components/queries.jsx';
import { useBranches } from '../hooks/queries.js';
import { demo } from '../services/mode.js';

export default function Branches({ go }) {
    const query = useBranches();
    const branches = query.data?.sucursales ?? [];
    return <>
        <Heading title="Sucursales" subtitle="Distribución de las operaciones."/>
        <QueryState query={query}>
            {!branches.length && <p className="empty">No hay sucursales.</p>}
            <div className="branch-grid">{branches.map(s => <article className="card" key={s.id_sucursal}>
                <Store size={26}/><h2>Sucursal {s.nombre}</h2>
                <p className="muted">Identificador {s.id_sucursal}</p>
                {s.ubicacion && <p className="muted">{s.ubicacion}</p>}
                <p>{s.unidades} {demo ? 'unidades de muestra' : 'unidades disponibles'}</p>
                <button className="secondary" onClick={() => go('Inventario', s.id_sucursal)}>Ver inventario</button>
            </article>)}</div>
        </QueryState>
    </>;
}
