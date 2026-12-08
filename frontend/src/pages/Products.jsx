import React, { useState } from 'react';
import { Heading, SearchBox, money } from '../components/ui.jsx';
import { QueryState, ResultTable } from '../components/queries.jsx';
import { useList, useSearch } from '../hooks/queries.js';

function Categories({ selected, onChange }) {
    const query = useList('/categorias', {}, { limit: 20 });
    const { previous, next, page } = query.pagination;
    const categories = query.items;
    const visible = !selected || categories.some(c => c.id_categoria === selected.id_categoria);
    return <>
        <select aria-label="Categoría" value={selected?.id_categoria ?? 0}
            onChange={e => onChange(categories.find(c => c.id_categoria === Number(e.target.value)) ?? null)}>
            <option value={0}>Todas las categorías</option>
            {!visible && <option value={selected.id_categoria}>{selected.nombre}</option>}
            {categories.map(c => <option key={c.id_categoria} value={c.id_categoria}>{c.nombre}</option>)}
        </select>
        <QueryState query={query}>
            {(previous || next) && <div className="pagination" aria-label="Páginas de categorías">
                <button className="secondary" disabled={!previous} onClick={previous} aria-label="Categorías anteriores">‹</button>
                <span>{page} / {Math.ceil(query.pagination.total / query.pagination.limit)}</span>
                <button className="secondary" disabled={!next} onClick={next} aria-label="Más categorías">›</button>
            </div>}
        </QueryState>
    </>;
}

export default function Products() {
    const s = useSearch();
    const [category, setCategory] = useState(null);
    const query = useList('/productos', { q: s.value, id_categoria: category?.id_categoria }, { enabled: !s.waiting });
    return <>
        <Heading title="Productos" subtitle="Catálogo, categorías y proveedores."/>
        <article className="card">
            <div className="toolbar"><SearchBox value={s.input} onChange={s.setInput}/>
                <Categories selected={category} onChange={setCategory}/>
            </div>
            <ResultTable query={query} columns={['ID','Producto','Categoría','Proveedor','Precio']} rowKey={p => p.id_producto}
                render={p => [p.id_producto, p.nombre, p.categoria, p.proveedor, money(p.precio)]}/>
        </article>
    </>;
}
