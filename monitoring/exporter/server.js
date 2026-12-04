const { readFileSync } = require('node:fs');
const http = require('node:http');
const collectors = require('./collectors');

function loadTargets(file) {
    const { targets } = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(targets) || targets.length > 32) throw new Error('Invalid targets list');
    const valid = /^[a-zA-Z0-9_.-]{1,50}$/;
    const ids = new Set();
    for (const target of targets) {
        if (!Object.hasOwn(collectors, target.engine) || !valid.test(target.name || '') || ids.has(target.name) ||
            (target.set !== undefined && !valid.test(target.set)) ||
            (target.engine === 'mongodb' && (!['replica', 'mongos', 'standalone'].includes(target.mode) ||
                typeof target.uri !== 'string' || (target.mode === 'replica' && !target.set))) ||
            (target.engine !== 'mongodb' && (!target.connection?.host || !target.connection?.user))) {
            throw new Error('Invalid or duplicate target');
        }
        ids.add(target.name);
    }
    return targets;
}

async function exposition(targets) {
    const metricTypes = new Map();
    const escape = value => String(value).replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('"', '\\"');
    const families = new Map();
    await Promise.all(targets.map(async target => {
        const base = { target: target.name, engine: target.engine, cluster: target.set || 'standalone', mode: target.mode || 'server' };
        const emit = (name, value, labels = {}, type = 'gauge') => {
            if (value == null || value === '' || !Number.isFinite(Number(value))) return;
            const dimensions = Object.entries({ ...base, ...labels }).map(([k, v]) => k + '="' + escape(v) + '"').join(',');
            if (metricTypes.has(name) && metricTypes.get(name) !== type) throw new Error('Metric type mismatch');
            metricTypes.set(name, type);
            if (!families.has(name)) families.set(name, []);
            families.get(name).push(name + '{' + dimensions + '} ' + Number(value));
        };
        let up = 0;
        const start = performance.now();
        try {
            await collectors[target.engine](target, emit, () => { up = 1; });
        } catch {
            // Configuration and connection errors can contain credentials.
        }
        emit('ventas_exporter_target_up', up);
        emit('ventas_exporter_target_scrape_seconds', (performance.now() - start) / 1000);
    }));
    return ['# TYPE ventas_exporter_build_info gauge', 'ventas_exporter_build_info 1',
        ...Array.from(families, ([name, samples]) => '# TYPE ' + name + ' ' + metricTypes.get(name) + '\n' + samples.join('\n')), ''].join('\n');
}

function start() {
    let targets;
    try {
        targets = loadTargets(process.env.MONITOR_TARGETS_FILE);
    } catch {
        console.error('Cannot load monitoring targets. Check the private JSON and its permissions.');
        process.exitCode = 1;
        return;
    }
    let scrape;
    http.createServer(async (req, res) => {
        if (req.method !== 'GET' || req.url !== '/metrics') {
            res.writeHead(404).end();
            return;
        }
        scrape ||= exposition(targets).finally(() => { scrape = null; });
        try {
            res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' }).end(await scrape);
        } catch {
            if (!res.headersSent) res.writeHead(503);
            res.end();
        }
    }).listen(Number(process.env.MONITOR_EXPORTER_PORT || 9469), process.env.MONITOR_EXPORTER_HOST || '0.0.0.0');
}
if (require.main === module) start();
module.exports = { exposition, loadTargets };

