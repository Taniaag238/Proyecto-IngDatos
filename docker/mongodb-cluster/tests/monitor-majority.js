const path = require.resolve('../../../backend/node_modules/mongodb');
const driver = require(path);
const collections = new Set(['eventos_ventas', 'auditoria', 'cambios_inventario']);

require.cache[path].exports = {
    ...driver,
    MongoClient: class extends driver.MongoClient {
        constructor(uri, options) {
            super(uri, { ...options, monitorCommands: true });
            const pending = new Map();
            this.on('commandStarted', ({ commandName, command, requestId }) => {
                if (commandName !== 'update' || !collections.has(command.update)) return;
                pending.set(requestId, {
                    collection: command.update,
                    ids: command.updates.map(operation => operation.q.id_evento),
                    majority: command.writeConcern?.w === 'majority'
                });
            });
            const record = ({ requestId, reply, failure }) => {
                const entry = pending.get(requestId);
                if (!entry) return;
                pending.delete(requestId);
                const confirmed = reply?.ok === 1 && !reply.writeConcernError && !reply.writeErrors?.length;
                console.log(JSON.stringify({ outboxMongo: { ...entry, confirmed, error: failure?.codeName } }));
            };
            this.on('commandSucceeded', record);
            this.on('commandFailed', record);
        }
    }
};
