import React, { useState } from 'react';
import { Search, ChevronLeft, ChevronRight } from 'lucide-react';

export { money, date } from '../services/format.js';

export function Heading({ title, subtitle, children }) {
    return <div className="heading"><div><h1>{title}</h1><p>{subtitle}</p></div>{children}</div>;
}

export function Stat({ label, value, detail, icon: Icon }) {
    return <article className="card stat"><div className="stat-label">{label}{Icon && <Icon size={19}/>}</div>
        <strong>{value}</strong><small>{detail}</small></article>;
}

export function Badge({ children, tone = 'ok' }) {
    return <span className={'badge ' + tone}>{children}</span>;
}

export function Table({ columns, rows, rowKeys, pagination }) {
    const [localPage, setLocalPage] = useState(1);
    const total = pagination?.total ?? rows.length;
    const limit = pagination?.limit ?? 8;
    const last = Math.max(1, Math.ceil(total / limit));
    const page = pagination?.page ?? Math.min(localPage, last);
    const offset = (page - 1) * limit;
    const visible = pagination ? rows : rows.slice(offset, offset + limit);
    const previous = pagination ? pagination.previous : page > 1 ? () => setLocalPage(page - 1) : null;
    const next = pagination ? pagination.next : page < last ? () => setLocalPage(page + 1) : null;
    return <>
        <div className="table-scroll"><table><thead><tr>{columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
            <tbody>{visible.map((r, i) => <tr key={rowKeys?.[pagination ? i : offset + i] ?? i}>
                {r.map((c, j) => <td key={j}>{c ?? '—'}</td>)}
            </tr>)}
            {!visible.length && <tr><td colSpan={columns.length} className="empty">No hay resultados.</td></tr>}</tbody>
        </table></div>
        <div className="pagination"><small>{total} registros</small><div>
            <button type="button" aria-label="Página anterior" disabled={!previous} onClick={previous}><ChevronLeft size={16}/></button>
            <span>{page} / {Math.max(page, last)}</span>
            <button type="button" aria-label="Página siguiente" disabled={!next} onClick={next}><ChevronRight size={16}/></button>
        </div></div>
    </>;
}

export function SearchBox({ value, onChange, placeholder = 'Buscar...', type = 'search' }) {
    return <label className="search"><Search size={17}/><input aria-label={placeholder} placeholder={placeholder}
        type={type} maxLength={100} value={value} onChange={e => onChange(e.target.value)}/></label>;
}

export function BranchSelect({ value, onChange, branches, all = true, disabled = false }) {
    return <select aria-label="Sucursal" value={value} disabled={disabled} onChange={e => onChange(Number(e.target.value))}>
        {all && <option value={0}>Todas las sucursales</option>}
        {!all && !value && <option value={0} disabled>Seleccionar sucursal</option>}
        {branches.map(s => <option key={s.id_sucursal} value={s.id_sucursal}>{s.nombre}</option>)}
    </select>;
}

export const matches = (q, ...values) => values.join(' ').toLocaleLowerCase().includes(q.toLocaleLowerCase());
