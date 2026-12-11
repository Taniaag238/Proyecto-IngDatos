const promClient = require('prom-client');

// Crear registro de metricas
const register = new promClient.Registry();

// Registrar metricas generales de Node.js
promClient.collectDefaultMetrics({ register });

// Contador de solicitudes de venta
const ventasSolicitudes = new promClient.Counter({
    name: 'ventas_solicitudes_total',
    help: 'Total de solicitudes de venta recibidas',
    labelNames: ['resultado'],
    registers: [register]
});

// Histograma de duracion de solicitudes
const ventasDuracion = new promClient.Histogram({
    name: 'ventas_duracion_segundos',
    help: 'Duracion de las solicitudes de venta en segundos',
    labelNames: ['resultado'],
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register]
});

// Indicador de eventos pendientes en PostgreSQL
const eventosPendientes = new promClient.Gauge({
    name: 'eventos_pendientes',
    help: 'Cantidad de eventos pendientes de procesar',
    registers: [register]
});

const buckets = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const define = (Metric, name, help, labelNames = [], extra = {}) =>
    new Metric({ name, help, labelNames, registers: [register], ...extra });

const httpRequests = define(promClient.Counter, 'ventas_http_requests_total', 'Completed HTTP responses',
    ['method', 'route', 'status']);
const httpDuration = define(promClient.Histogram, 'ventas_http_duration_seconds', 'HTTP response duration in seconds',
    ['method', 'route'], { buckets });
const databaseUp = define(promClient.Gauge, 'ventas_database_up', 'Result of the latest database connectivity check', ['engine']);
const outboxRows = define(promClient.Gauge, 'ventas_outbox_rows', 'PostgreSQL Outbox rows at last successful snapshot', ['state']);
const outboxOldest = define(promClient.Gauge, 'ventas_outbox_oldest_pending_seconds', 'Age of the oldest pending event in seconds');
const outboxSnapshot = define(promClient.Gauge, 'ventas_outbox_snapshot_up', 'Whether the last Outbox snapshot succeeded');
const outboxAttempts = define(promClient.Counter, 'ventas_outbox_attempts_total', 'Worker publication outcomes before PostgreSQL commit', ['result']);
const outboxRetries = define(promClient.Counter, 'ventas_outbox_retries_total', 'Automatic publication attempts after a prior failure');
const outboxDuration = define(promClient.Histogram, 'ventas_outbox_cycle_duration_seconds', 'Time spent in a worker cycle',
    ['result'], { buckets });

const simulationRuns = define(promClient.Counter, 'ventas_simulation_runs_total', 'Simulator summaries accepted by this process');
const simulationRequests = define(promClient.Counter, 'ventas_simulation_requests_total', 'Requests in accepted summaries', ['result']);
const simulationLastRequests = define(promClient.Gauge, 'ventas_simulation_last_requests', 'Requests in the latest summary', ['result']);
const simulationDuration = define(promClient.Gauge, 'ventas_simulation_last_duration_seconds', 'Latest run duration');
const simulationLatency = define(promClient.Gauge, 'ventas_simulation_last_latency_seconds', 'Latest run latency statistic', ['statistic']);
const simulationThroughput = define(promClient.Gauge, 'ventas_simulation_last_requests_per_second', 'Latest run throughput');
const simulationTimestamp = define(promClient.Gauge, 'ventas_simulation_last_timestamp_seconds', 'Time the latest summary was accepted');
for (const gauge of [outboxOldest, outboxSnapshot, simulationDuration, simulationThroughput, simulationTimestamp]) gauge.remove();

function observeSimulation(summary) {
    simulationRuns.inc();
    for (const [result, field] of Object.entries({ success: 'exitosas', failure: 'fallidas' })) {
        simulationRequests.inc({ result }, summary[field]);
        simulationLastRequests.set({ result }, summary[field]);
    }
    simulationDuration.set(summary.duracion_ms / 1000);
    for (const [statistic, field] of Object.entries({ mean: 'latencia_promedio_ms', p50: 'p50_ms', p95: 'p95_ms' })) {
        if (Number.isFinite(summary[field])) simulationLatency.set({ statistic }, summary[field] / 1000);
        else simulationLatency.remove(statistic);
    }
    if (Number.isFinite(summary.ventas_por_segundo)) simulationThroughput.set(summary.ventas_por_segundo);
    else simulationThroughput.remove();
    simulationTimestamp.setToCurrentTime();
}

module.exports = { register, ventasSolicitudes, ventasDuracion, eventosPendientes,
    httpRequests, httpDuration, databaseUp, outboxRows, outboxOldest,
    outboxSnapshot, outboxAttempts, outboxRetries, outboxDuration, observeSimulation };
