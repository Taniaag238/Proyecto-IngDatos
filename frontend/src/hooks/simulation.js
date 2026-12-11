import { generarUUID } from '../services/uuid.js';
import { useEffect, useRef, useState } from 'react';
import { ApiError, get, postSimulation } from '../services/http.js';
import { invalidateQueries } from '../services/queryRevision.js';

const storageKey = 'nexo.simulacion.activa.v1';
const isId = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const terminal = job => ['finalizada','fallida'].includes(job?.estado);
const states = ['pendiente','ejecutando','finalizada','fallida'];

function previousId() {
    try {
        const id = sessionStorage.getItem(storageKey);
        return isId(id) ? id : null;
    } catch { return null; }
}

export function useSimulation() {
    const [id, setId] = useState(previousId);
    const [job, setJob] = useState(null);
    const [error, setError] = useState(null);
    const [notice, setNotice] = useState('');
    const [initializing, setInitializing] = useState(false);
    const [follow, setFollow] = useState(0);
    const starting = useRef(null);
    const updated = useRef(null);
    useEffect(() => () => { starting.current?.abort(); }, []);

    useEffect(() => {
        if (!id || initializing) return;
        const control = new AbortController();
        let timer;
        async function check() {
            try {
                const value = await get('/simulaciones/ejecuciones/' + id, { signal: control.signal });
                if (control.signal.aborted) return;
                if (value.id !== id || !states.includes(value.estado) || !Number.isInteger(value.completadas)) {
                    throw new ApiError('La API no devolvió un estado válido.', 'CONTRATO');
                }
                setJob(value);
                setError(null);
                if (terminal(value)) {
                    if (updated.current !== id) {
                        updated.current = id;
                        invalidateQueries();
                    }
                } else {
                    timer = setTimeout(check, 1500);
                }
            } catch (failure) {
                if (!control.signal.aborted) setError(failure);
            }
        }
        void check();
        return () => {
            control.abort();
            clearTimeout(timer);
        };
    }, [id, follow, initializing]);

    async function start(config) {
        if (starting.current || (id && !terminal(job))) return;
        let next;
        try {
            next = generarUUID();
            sessionStorage.setItem(storageKey, next);
        } catch {
            setError(new ApiError('No se pudo guardar el seguimiento en esta sesión. La ejecución no se inició.', 'SESION'));
            return;
        }
        const control = new AbortController();
        starting.current = control;
        setId(next);
        setJob(null);
        setError(null);
        setNotice('');
        setInitializing(true);
        try {
            const value = await postSimulation(next, config, control.signal);
            if (!control.signal.aborted) setJob(value);
        } catch (failure) {
            if (control.signal.aborted) return;
            if (failure.code === 'EJECUCION_ACTIVA' && isId(failure.executionId)) {
                try { sessionStorage.setItem(storageKey, failure.executionId); }
                catch { /* Seguir en esta página aunque se pierda el seguimiento al recargar. */ }
                setId(failure.executionId);
                setNotice('Ya había una ejecución activa. Ahora se muestra su seguimiento.');
            } else if (failure.status === 400 || failure.status === 403 || failure.code === 'SIMULADOR_NO_DISPONIBLE' || failure.code === 'ORIGEN_API') {
                clear();
                setError(failure);
            } else {
                setNotice('No se pudo confirmar el inicio. Se buscará la ejecución con el mismo identificador.');
            }
        } finally {
            if (!control.signal.aborted) setInitializing(false);
            starting.current = null;
        }
    }

    function clear() {
        try { sessionStorage.removeItem(storageKey); } catch { /* Se puede consultar el ID actual en pantalla. */ }
        setId(null);
        setJob(null);
        setError(null);
        setNotice('');
    }

    return {
        id, job, error, notice, start, clear, retry: () => setFollow(n => n + 1),
        busy: initializing || Boolean(id && !terminal(job))
    };
}
