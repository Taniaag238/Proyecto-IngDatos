import React from 'react';
import { BranchSelect, Table } from './ui.jsx';
import { nextUtcDay } from '../services/format.js';

export function QueryState({ query, children }) {
    if (query.loading) return <p className="muted" role="status">Cargando…</p>;
    if (query.error) return (
        <div className="error" role="alert">
            <p>{query.error.message}</p>
            <button className="secondary" onClick={query.retry}>{query.retryLabel ?? 'Reintentar'}</button>
        </div>
    );
    return children;
}

export function ResultTable({ query, columns, render, rowKey }) {
    return <QueryState query={query}>
        <Table columns={columns} rows={query.items.map(render)} rowKeys={rowKey && query.items.map(rowKey)}
            pagination={query.pagination}/>
    </QueryState>;
}

export function BranchFilter({ query, value, onChange }) {
    return <QueryState query={query}>
        <BranchSelect value={value ?? 0} onChange={onChange} branches={query.data?.sucursales ?? []}/>
    </QueryState>;
}

export function DateFilters({ filters, setFilter }) {
    return <>
        <label>Desde <input type="date" value={filters.desde ?? ''} onChange={e => setFilter('desde', e.target.value)}/></label>
        <label>Hasta <input type="date" min={filters.desde || undefined} value={filters.fin ?? ''}
            onChange={e => setFilter('fin', e.target.value)}/></label>
    </>;
}

export function dateParams({ desde, fin }) {
    return { desde: desde || undefined, hasta: nextUtcDay(fin) };
}
