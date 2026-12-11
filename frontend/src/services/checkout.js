import { generarUUID } from './uuid.js';
import { postSale } from './http.js';
import { invalidateQueries } from './queryRevision.js';

export const storageKey = 'nexo.venta.pendiente.v1';
const bounded = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;

function serialize({ id_cliente, id_sucursal, productos }) {
    if (!bounded(id_cliente, 22000) || !bounded(id_sucursal, 5) || !Array.isArray(productos) ||
        !productos.length || productos.some(p => !bounded(p?.id_producto, 8000) || !bounded(p?.cantidad, 2147483647)) ||
        new Set(productos.map(p => p.id_producto)).size !== productos.length) {
        throw Error('Revisa el cliente, la sucursal y las cantidades del carrito.');
    }
    const body = JSON.stringify({
        id_cliente, id_sucursal,
        productos: productos.map(({ id_producto, cantidad }) => ({ id_producto, cantidad }))
    });
    if (body.length > 16 * 1024) throw Error('El carrito supera el tamaño admitido para una venta.');
    return body;
}

function restore(storage) {
    const saved = storage.getItem(storageKey);
    if (saved === null) return null;
    const { key, body } = JSON.parse(saved);
    if (typeof key !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(key) ||
        typeof body !== 'string' || serialize(JSON.parse(body)) !== body) {
        throw Error('La operación guardada no tiene el formato esperado.');
    }
    return Object.freeze({ key, body });
}

const rejected = new Map([
    [400, ['SOLICITUD_INVALIDA', 'IDEMPOTENCY_KEY_INVALIDA', 'JSON_INVALIDO']],
    [403, ['ORIGEN_NO_AUTORIZADO', 'HOST_NO_AUTORIZADO', 'HTTP_403']],
    [413, ['SOLICITUD_DEMASIADO_GRANDE']],
    [404, ['CLIENTE_NO_EXISTE', 'PRODUCTO_NO_EXISTE', 'SUCURSAL_NO_EXISTE']],
    [409, ['STOCK_INSUFICIENTE']]
]);

export function createCheckout({ storage, submit = postSale, uuid = generarUUID, onConfirmed = () => {} }) {
    const listeners = new Set();
    let state = { phase: 'idle', intent: null, receipt: null, error: null, storageError: null };
    function update(patch) {
        state = { ...state, ...patch };
        for (const listener of listeners) listener();
    }

    try {
        const intent = restore(storage);
        if (intent) update({ phase: 'uncertain', intent });
    } catch {
        update({ storageError: 'No se pudo recuperar la operación de esta sesión. Revisa el historial antes de crear otra venta.' });
    }

    function clear() {
        try {
            storage.removeItem(storageKey);
            return null;
        } catch {
            return 'No se pudo limpiar la operación guardada. Revisa el historial antes de crear otra venta.';
        }
    }

    async function send(payload) {
        // La transición síncrona cubre dos clics antes del siguiente render y sobrevive a la navegación.
        if (state.phase === 'sending' || state.phase === 'conflict' || state.storageError) return;
        const previouslyUncertain = Boolean(state.intent);
        let intent = state.intent;
        if (!intent) {
            if (!payload) return;
            try {
                intent = Object.freeze({ body: serialize(payload), key: uuid() });
            } catch (error) {
                update({ phase: 'rejected', error });
                return;
            }
            try {
                storage.setItem(storageKey, JSON.stringify(intent));
            } catch {
                update({ storageError: 'No se pudo guardar la intención en esta sesión. La venta no se envió.' });
                return;
            }
        }

        update({ phase: 'sending', intent, error: null, receipt: null });
        let receipt;
        try {
            receipt = await submit(intent);
        } catch (error) {
            if (error.status === 409 && error.code === 'IDEMPOTENCY_KEY_REUTILIZADA') {
                update({ phase: 'conflict', error });
            } else if (!previouslyUncertain && (rejected.get(error.status)?.includes(error.code) || error.code === 'ORIGEN_API')) {
                update({ phase: 'rejected', intent: null, error, storageError: clear() });
            } else {
                update({ phase: 'uncertain', error });
            }
            return;
        }
        update({ phase: 'confirmed', receipt, intent: null, storageError: clear() });
        onConfirmed();
    }

    return {
        getSnapshot: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        send,
        abandon() {
            if (state.phase === 'sending' || (!state.intent && !state.storageError)) return;
            const storageError = clear();
            if (storageError) update({ storageError });
            else update({ phase: 'idle', intent: null, error: null, storageError: null });
        }
    };
}

let checkout;
export function sessionCheckout() {
    if (!checkout) {
        const storage = {
            getItem: key => sessionStorage.getItem(key),
            setItem: (key, value) => sessionStorage.setItem(key, value),
            removeItem: key => sessionStorage.removeItem(key)
        };
        checkout = createCheckout({ storage, onConfirmed: invalidateQueries });
    }
    return checkout;
}
