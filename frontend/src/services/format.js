const mxn = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const calendar = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

export function cents(value) {
    if (typeof value !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
    const [whole, fraction = ''] = value.split('.');
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

export function money(value) {
    const minor = typeof value === 'bigint' ? value : cents(value);
    if (minor === null) return typeof value === 'number' && Number.isFinite(value) ? mxn.format(value) : '—';
    return mxn.formatToParts(minor / 100n)
        .map(part => part.type === 'fraction' ? String(minor % 100n).padStart(2, '0') : part.value).join('');
}

export function date(value) {
    if (typeof value !== 'string' || !value) return '—';
    const utc = value.endsWith('Z') ? value : value + 'Z';
    const instant = new Date(utc.replace(/(\.\d{3})\d+Z$/, '$1Z'));
    return Number.isNaN(+instant) ? '—' : calendar.format(instant);
}

export function nextUtcDay(day) {
    if (!day) return undefined;
    const d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1);
    return Number.isNaN(+d) ? undefined : d.toISOString().split('T')[0];
}

export const saleKey = sale => sale.id_sucursal + '/' + sale.id_venta;
