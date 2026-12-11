import React from 'react';
import { Heading, SearchBox } from '../components/ui.jsx';
import { ResultTable } from '../components/queries.jsx';
import { useList, useSearch } from '../hooks/queries.js';

export default function Customers() {
    const s = useSearch();
    const query = useList('/clientes', { q: s.value }, { enabled: !s.waiting });
    return <>
        <Heading title="Clientes" subtitle="Información general y de contacto."/>
        <article className="card">
            <div className="toolbar"><SearchBox value={s.input} onChange={s.setInput} placeholder="Buscar nombre o correo"/></div>
            <ResultTable query={query} columns={['ID','Nombre','Correo','Teléfono','Dirección']} rowKey={c => c.id_cliente}
                render={c => [c.id_cliente, c.nombre, c.correo, c.telefono, c.direccion]}/>
        </article>
    </>;
}
