import { useEffect, useState, useSyncExternalStore } from 'react';
import { get } from '../services/http.js';
import { demo } from '../services/mode.js';
import { queryRevision, subscribeQueries } from '../services/queryRevision.js';

export function useSearch() {
    const [input, setInput] = useState('');
    const [value, setValue] = useState('');
    const trimmed = input.trim();
    useEffect(() => {
        if (trimmed === value) return;
        const timer = setTimeout(() => setValue(trimmed), 300);
        return () => clearTimeout(timer);
    }, [trimmed, value]);
    return { input, setInput, value, waiting: trimmed !== value };
}

export function useQuery(path, params = {}, { kind = 'data', enabled = true } = {}) {
    const filters = JSON.stringify(params);
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);
    const revision = useSyncExternalStore(subscribeQueries, queryRevision);
    const key = JSON.stringify([path, filters, kind, enabled, attempt, revision]);

    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        const params = JSON.parse(filters);
        const response = demo ? import('../services/demoQueries.js').then(m => m.demoQuery(path, params)) :
            get(path, { params, kind, signal: controller.signal });
        response.then(
            data => { if (!controller.signal.aborted) setResult({ key, data }); },
            error => { if (!controller.signal.aborted) setResult({ key, error }); }
        );
        return () => controller.abort();
    }, [path, filters, kind, enabled, key]);

    const current = enabled && result?.key === key ? result : null;
    return { data: current?.data, error: current?.error, loading: !current, retry: () => setAttempt(n => n + 1) };
}

export function useList(path, filters = {}, { enabled = true, limit = 8 } = {}) {
    const key = JSON.stringify([path, filters, limit]);
    const [navigation, setNavigation] = useState({ key, cursors: [null] });
    if (navigation.key !== key) setNavigation({ key, cursors: [null] });
    const cursors = navigation.key === key ? navigation.cursors : [null];
    const cursor = cursors.at(-1);
    const query = useQuery(path, { ...filters, limite: limit, cursor }, { kind: 'list', enabled });
    const next = query.data?.paginacion.siguienteCursor;
    const reset = () => {
        setNavigation({ key, cursors: [null] });
        query.retry();
    };
    const cursorRejected = cursor && query.error?.status === 400 && query.error?.code === 'PARAMETROS_INVALIDOS';
    return {
        ...query,
        retry: cursorRejected ? reset : query.retry,
        retryLabel: cursorRejected ? 'Volver a la primera página' : undefined,
        items: query.data?.items ?? [],
        pagination: {
            page: cursors.length, total: query.data?.paginacion.total, limit,
            previous: cursors.length > 1 ? () => setNavigation({ key, cursors: cursors.slice(0, -1) }) : null,
            next: next && !cursors.includes(next) ? () => setNavigation({ key, cursors: [...cursors, next] }) : null
        }
    };
}

export function useBranches() {
    return useQuery('/sucursales');
}
