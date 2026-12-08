import { useEffect, useRef, useState } from 'react';
import { ApiError, get } from '../services/http.js';

const intervalo = 15000;
const secciones = ['prometheus','motores','proxies','backend','outbox','simulador','grafana'];

export function useMonitoring() {
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [loading, setLoading] = useState(true);
    const actualizar = useRef(() => {});

    useEffect(() => {
        let timer, controller, stopped = false;
        async function refresh() {
            if (controller || stopped || document.hidden) return;
            clearTimeout(timer);
            controller = new AbortController();
            const { signal } = controller;
            setLoading(true);
            try {
                const next = await get('/monitoreo/resumen', { signal, timeout: 12000 });
                if (typeof next.fecha_observacion !== 'string' || !Array.isArray(next.equipos) ||
                    secciones.some(key => !next[key] || typeof next[key] !== 'object')) {
                    throw new ApiError('El resumen de monitoreo no tiene el formato esperado.', 'CONTRATO');
                }
                if (!signal.aborted) {
                    setData(next);
                    setError(null);
                }
            } catch (failure) {
                if (!signal.aborted) setError(failure);
            } finally {
                controller = null;
                if (!stopped) {
                    setLoading(false);
                    if (!document.hidden) timer = setTimeout(refresh, signal.aborted ? 0 : intervalo);
                }
            }
        }
        function visibilidad() {
            if (document.hidden) {
                clearTimeout(timer);
                controller?.abort();
            } else void refresh();
        }
        actualizar.current = refresh;
        document.addEventListener('visibilitychange', visibilidad);
        void refresh();
        return () => {
            stopped = true;
            clearTimeout(timer);
            controller?.abort();
            document.removeEventListener('visibilitychange', visibilidad);
        };
    }, []);

    return { data, error, loading, refresh: () => { void actualizar.current(); } };
}
