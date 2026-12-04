const assert = require('node:assert/strict');
const { once } = require('node:events');

process.env.MYSQL_HOST = '127.0.0.1';
process.env.MYSQL_PORT = '1';
process.env.POSTGRES_HOST = '127.0.0.1';
process.env.POSTGRES_PORT = '1';
process.env.MONGO_URI = 'mongodb://127.0.0.1:1/?directConnection=true';
process.env.MONGO_DATABASE = 'ventas_eventos';
const app = require('../../backend/src/app');
const { observeSimulation } = require('../../backend/src/metrics/metrics');
const { exposition } = require('../exporter/server');

async function run() {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const origin = 'http://127.0.0.1:' + server.address().port;
        const request = (path, options) => fetch(origin + path, { ...options, signal: AbortSignal.timeout(2000) });
        assert.equal((await request('/api/health')).status, 200);
        assert.equal((await request('/api/ventas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
        assert.equal((await request('/anything/unique-test-id')).status, 404);
        const beforeSummary = await (await request('/metrics')).text();
        assert(!/^ventas_simulation_last_duration_seconds\s/m.test(beforeSummary));
        // Isolated unit inputs. No summary is inserted into MongoDB.
        observeSimulation({ exitosas: 1, fallidas: 0, duracion_ms: 1000, p50_ms: 50, p95_ms: 100,
            latencia_promedio_ms: 100, ventas_por_segundo: 1 });
        await request('/metrics');
        await new Promise(resolve => setTimeout(resolve, 200));
        const metrics = await (await request('/metrics')).text();
        assert.match(metrics, /ventas_http_requests_total\{method="GET",route="\/api\/health",status="200"\} 1/);
        assert.match(metrics, /ventas_http_requests_total\{method="POST",route="\/api\/ventas",status="400"\} 1/);
        assert.match(metrics, /route="other",status="404"/);
        assert(!metrics.includes('unique-test-id'));
        assert.match(metrics, /ventas_solicitudes_total\{resultado="validacion"\} 1/);
        assert.match(metrics, /ventas_simulation_runs_total 1/);
        assert.match(metrics, /ventas_simulation_last_latency_seconds\{statistic="p95"\} 0.1/);
        assert.match(metrics, /ventas_database_up\{engine="mongodb"\} 0/);
        const exporter = await exposition([
            { engine: 'mysql', name: 'closed-port', connection: { host: '127.0.0.1', user: 'selftest', port: 1 } }
        ]);
        assert.match(exporter, /ventas_exporter_target_up\{target="closed-port"[^}]*\} 0/);
        assert(!exporter.includes('ventas_mysql_connections'));
        console.log('HTTP 200/400/404, bounded labels, sales compatibility, simulator units, and unavailable engine verified');
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

if (process.argv.includes('--serve')) {
    const port = Number(process.env.MONITOR_TEST_HTTP_PORT || 3099);
    app.listen(port, process.env.MONITOR_TEST_HTTP_BIND || '127.0.0.1', () => console.log('Isolated HTTP fixture listening on ' + port));
} else {
    run().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
