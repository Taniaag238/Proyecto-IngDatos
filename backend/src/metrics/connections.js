const mysql = require('../database/mysql');
const postgres = require('../database/postgresql');
const { connectMongoDB } = require('../database/mongodb');
const { databaseUp } = require('./metrics');

const probes = {
    mysql: () => mysql.query({ sql: 'SELECT 1', timeout: 2000 }),
    postgresql: () => postgres.query({ text: 'SELECT 1', query_timeout: 2000 }),
    mongodb: async () => {
        const db = await connectMongoDB();
        return db.command({ ping: 1, maxTimeMS: 2000 });
    }
};
for (const engine of Object.keys(probes)) databaseUp.set({ engine }, 0);
let lastStarted = 0;
const active = new Set();

function refreshDatabaseMetrics() {
    if (Date.now() - lastStarted < 15000) return;
    lastStarted = Date.now();
    for (const [engine, probe] of Object.entries(probes)) {
        if (active.has(engine)) continue;
        active.add(engine);
        const timer = setTimeout(() => databaseUp.set({ engine }, 0), 3000);
        timer.unref();
        Promise.resolve().then(probe).then(
            () => databaseUp.set({ engine }, 1),
            () => databaseUp.set({ engine }, 0)
        ).finally(() => {
            clearTimeout(timer);
            active.delete(engine);
        });
    }
}

module.exports = { refreshDatabaseMetrics };
