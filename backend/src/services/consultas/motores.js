const { ErrorConsulta } = require('./parametros');

const erroresConexion = new Set([
    'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN', 'ENOTFOUND',
    'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_SEQUENCE_TIMEOUT', 'ER_CON_COUNT_ERROR', 'ER_SERVER_SHUTDOWN',
    'ER_ACCESS_DENIED_ERROR', 'ER_QUERY_TIMEOUT', 'ER_LOCK_WAIT_TIMEOUT', 'ER_QUERY_INTERRUPTED',
    '53300', '57P01', '57P02', '57P03', '57014', '55P03', '28P01',
    6, 7, 50, 89, 91, 189, 262, 9001, 10107, 11600, 11602, 13435, 13436
]);

async function ejecutar(motor, operacion) {
    try {
        return await operacion();
    } catch (error) {
        if (erroresConexion.has(error.code) || /^08\d{3}$/.test(error.code) ||
            /^Mongo(?:ServerSelection|Network|NetworkTimeout|NotConnected|OperationTimeout|TopologyClosed)Error$/.test(error.name) ||
            /^(?:timeout expired|Connection terminated(?: unexpectedly| due to connection timeout)?|Query read timeout|Queue limit reached\.)$/.test(error.message)) {
            throw new ErrorConsulta(503, motor + '_NO_DISPONIBLE', `No se pudo consultar ${motor}.`);
        }
        throw error;
    }
}

function motores({ mysql, postgres, connectMongoDB }) {
    return {
        mysql: (sql, valores = []) => ejecutar('MYSQL', async () => {
            const metodo = /\bLIMIT\s+\?/i.test(sql)
                ? 'query'
                : 'execute';

            const [rows] = await mysql[metodo](
                { sql, timeout: 10000 },
                valores
            );

            return rows;
        }),
        postgres: (sql, valores = []) => ejecutar('POSTGRESQL', async () => {
            const { rows } = await postgres.query({ text: sql, values: valores, query_timeout: 16000 });
            return rows;
        }),
        mongo: consulta => ejecutar('MONGODB', async () => consulta(await connectMongoDB()))
    };
}

module.exports = { motores };
