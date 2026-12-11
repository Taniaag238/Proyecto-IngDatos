const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = join(__dirname, 'grafana/dashboards');
const files = readdirSync(dir).filter(file => file.endsWith('.json'));
const dashboards = files.map(file => JSON.parse(readFileSync(join(dir, file))));
const queries = new Set(dashboards.flatMap(d => d.panels.flatMap(p => p.targets.map(t => t.expr))));
const distributed = [1, 2, 3].flatMap(pc => JSON.parse(readFileSync(
    join(__dirname, 'targets/distributed', 'pc' + pc + '.agent.example.json')
)).targets);
assert.equal(distributed.filter(target => target.engine === 'mysql').length, 3);
assert.equal(distributed.filter(target => target.engine === 'postgresql').length, 2);
assert.equal(distributed.filter(target => target.mode === 'mongos').length, 2);
for (const set of ['configLab', 'shardA', 'shardB']) {
    assert.equal(distributed.filter(target => target.mode === 'replica' && target.set === set).length, 3);
}
assert.equal(dashboards.length, 8);
assert.equal(new Set(dashboards.map(d => d.uid)).size, 8);
for (const dashboard of dashboards) {
    assert(dashboard.panels.length >= 4);
    for (const panel of dashboard.panels) {
        assert.equal(panel.datasource.uid, 'ventas-prometheus');
        assert(panel.targets.length && panel.targets.every(query => query.expr));
    }
}
if (process.argv.includes('--static')) {
    console.log('8 dashboard files, datasource references and distributed database inventory verified');
} else {
    verify().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

async function json(url, options) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(8000) });
    assert(response.ok, 'HTTP ' + response.status + ' at ' + url);
    return response.json();
}

async function verify() {
    const prometheus = process.env.PROMETHEUS_URL || 'http://127.0.0.1:9090';
    const grafana = process.env.GRAFANA_URL || 'http://127.0.0.1:3001';
    const grafanaEnabled = !process.argv.includes('--prometheus-only');
    const prometheusEnabled = !process.argv.includes('--grafana-only');
    if (grafanaEnabled) {
        const password = readFileSync(process.env.GRAFANA_PASSWORD_FILE, 'utf8').trim();
        const headers = { Authorization: 'Basic ' + Buffer.from('admin:' + password).toString('base64') };
        const datasource = await json(grafana + '/api/datasources/uid/ventas-prometheus', { headers });
        assert.equal(datasource.url, 'http://prometheus:9090');
        for (const dashboard of dashboards) {
            const result = await json(grafana + '/api/dashboards/uid/' + dashboard.uid, { headers });
            assert.equal(result.dashboard.panels.length, dashboard.panels.length);
        }
    }
    if (!prometheusEnabled) {
        console.log(JSON.stringify({ dashboardFiles: dashboards.length, grafanaProvisioningChecked: true }));
        return;
    }
    for (const expression of queries) {
        const result = await json(prometheus + '/api/v1/query?' + new URLSearchParams({ query: expression }));
        assert.equal(result.status, 'success');
    }
    const targets = (await json(prometheus + '/api/v1/targets')).data.activeTargets;
    assert(targets.some(t => t.labels.job === 'prometheus' && t.health === 'up'), 'Prometheus must scrape itself');
    console.log(JSON.stringify({ dashboardFiles: dashboards.length, grafanaProvisioningChecked: grafanaEnabled, queries: queries.size,
        targets: targets.map(t => ({ job: t.labels.job, health: t.health })) }));
}
