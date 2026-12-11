//CONEXION DEL BACK

const { MongoClient } = require('mongodb');

let client;
let connectionPromise;

function connectMongoDB() {
    if (!connectionPromise) {
        const candidate = new MongoClient(process.env.MONGO_URI, {
            serverSelectionTimeoutMS: 5000,
            connectTimeoutMS: 3000,
            socketTimeoutMS: 15000,
            maxPoolSize: 12
        });
        connectionPromise = candidate.connect()
            .then(() => {
                client = candidate;
                return client.db(process.env.MONGO_DATABASE);
            })
            .catch(async error => {
                await candidate.close().catch(() => {});
                connectionPromise = undefined;
                throw error;
            });
    }
    return connectionPromise;
}

function getMongoDB() {
    if (!client) throw new Error('MongoDB no disponible');
    return client.db(process.env.MONGO_DATABASE);
}

async function closeMongoDB() {
    await connectionPromise?.catch(() => {});
    if (client) await client.close();
    client = undefined;
    connectionPromise = undefined;
}

module.exports = { connectMongoDB, getMongoDB, closeMongoDB };
