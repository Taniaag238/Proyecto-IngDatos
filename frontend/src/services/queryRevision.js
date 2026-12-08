let revision = 0;
const listeners = new Set();

export function invalidateQueries() {
    revision++;
    for (const listener of listeners) listener();
}

export const queryRevision = () => revision;
export function subscribeQueries(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
