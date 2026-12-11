const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const express = require('express');
const { monitoreoRoutes } = require('../src/routes/monitoreoRoutes');
const { crearCliente } = require('../src/services/monitoreo/prometheus');
const { crearResumen } = require('../src/services/monitoreo/resumen');
const { consultas } = require('../src/services/monitoreo/consultas');
const { muestraMonitoreo, respuestaPrometheus } = require('./fixtures/prometheus');

let fake, api, url, destino;
let reloj = Date.parse('2026-12-08T12:00:00.000Z');
let peticiones = 0, simultaneas = 0, maximas = 0, writer = 1;
let fault = null;
let modificar = () => {};
const porExpresion = new Map(Object.entries(consultas).map(([k, q]) => [q, k]));

async function listen(server, port = 0) {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
}
async function close(server) {
    if (!server?.listening) return;
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
}

before(async () => {
    fake = createServer(async (req, res) => {
        peticiones++;
        simultaneas++;
        maximas = Math.max(maximas, simultaneas);
        res.once('close', () => simultaneas--);
        const target = new URL(req.url, 'http://127.0.0.1');
        const alerts = target.pathname === '/api/v1/alerts';
        const group = alerts ? 'alertas' : porExpresion.get(target.searchParams.get('query'));
        if (!group || (!alerts && (target.pathname !== '/api/v1/query' || target.searchParams.get('limit') !== '250'))) {
            res.writeHead(400).end();
            return;
        }
        const failure = fault?.(group);
        if (failure === 'timeout') return;
        await new Promise(r => setTimeout(r, 18));
        if (failure === 'http') return res.writeHead(502).end('fixture-privado');
        if (failure === 'html') return res.end('<main>fixture-privado</main>');
        if (failure === 'grande') return res.end('x'.repeat(1024 * 1024 + 1));
        if (failure === 'invalida') return res.end(JSON.stringify({ status: 'success', data: { resultType: 'string', result: [] } }));
        const now = alerts ? reloj / 1000 : Number(target.searchParams.get('time'));
        const { grupos, alerts: mockAlerts } = muestraMonitoreo(now, { writer });
        modificar(grupos);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(alerts ? { status: 'success', data: { alerts: mockAlerts } } : respuestaPrometheus(group, grupos[group])));
    });
    await listen(fake);
    destino = 'http://127.0.0.1:' + fake.address().port;
    const app = express();
    app.use('/api/monitoreo', monitoreoRoutes(crearResumen({
        cliente: crearCliente({ base: destino, timeout: 250 }), ahora: () => reloj
    })));
    api = createServer(app);
    await listen(api);
    url = 'http://127.0.0.1:' + api.address().port + '/api/monitoreo/resumen';
});
after(async () => {
    await close(api);
    await close(fake);
});

async function obtener(suffix = '') {
    const r = await fetch(url + suffix);
    return { status: r.status, body: await r.json() };
}
const adelantar = () => { reloj += 9000; };

test('proyecta los tres equipos, motores, proxies, backend, outbox y simulador', async () => {
    const { status, body } = await obtener();
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    const d = body.data;
    assert.deepEqual(d.equipos.map(pc => [pc.id, pc.ip, pc.estado]), [
        ['PC1','192.168.3.101','disponible'], ['PC2','192.168.3.102','no_disponible'], ['PC3','192.168.3.103','obsoleta']
    ]);
    const [pc1] = d.equipos;
    assert.equal(pc1.cpu_pct.valor, 31.25);
    assert.equal(pc1.cpu_pct.fecha, new Date(reloj - 12000).toISOString());
    assert.equal(pc1.ram_disponible_bytes.valor, 2147483648);
    assert.equal(pc1.memoria_comprometida_pct.valor, 75);
    assert.deepEqual(pc1.discos.map(disk => [disk.volumen,disk.libre_pct.valor]), [['C:',75],['D:',0]]);
    assert.equal(pc1.discos[0].libre_pct.fecha, new Date(reloj - 10000).toISOString());
    assert.equal(d.motores.mysql.miembros_online, 3);
    assert.equal(d.motores.mysql.nodos[0].rol, 'primary');
    assert.equal(d.motores.mysql.nodos[1].rol, 'secondary');
    assert.equal(d.motores.postgresql.primario_observado, 'pg1');
    assert.equal(d.motores.postgresql.nodos[0].retraso_replay_s.valor, 2);
    assert.equal(d.motores.postgresql.nodos[0].wal_primario_bytes.valor, 512);
    assert.equal(d.motores.postgresql.nodos[1].wal_receptor_bytes.valor, 256);
    assert.equal(d.motores.postgresql.nodos[1].retraso_replay_s.valor, null);
    assert.deepEqual(d.motores.mongodb.replica_sets.map(s => [s.id, s.estado, s.mayoria_observada]), [
        ['configLab','disponible',true], ['shardA','disponible',true], ['shardB','degradado',true]
    ]);
    assert.equal(d.motores.mongodb.routers[1].shards_registrados.valor, 2);
    assert.equal(d.proxies.proxysql.estado_escritor, 'disponible');
    assert.equal(d.proxies.haproxy.destinos.find(f => f.id === 'pg1').en_linea.valor, 1);
    assert.equal(d.backend.ventana_s, 300);
    assert.equal(d.backend.solicitudes.valor, 123);
    assert.equal(d.backend.solicitudes_s.valor, 2.5);
    assert.equal(d.backend.errores_5xx_s.valor, 0);
    assert.equal(d.backend.p95_ms.valor, 180);
    assert.equal(d.backend.conexiones[2].acceso.valor, null);
    assert.equal(d.outbox.pendiente.valor, 5);
    assert.equal(d.outbox.procesado.valor, 100);
    assert.equal(d.outbox.conflicto.valor, 0);
    assert.equal(d.outbox.reintentos.valor, 3);
    assert.equal(d.simulador.ultima.duracion_ms.valor, 1500);
    assert.equal(d.simulador.ultima.p50_ms.valor, 125);
    assert.equal(d.simulador.ultima.p95_ms.valor, 500);
    assert.equal(d.simulador.ultima.exitosas_s.valor, 5);
    assert.equal(d.simulador.exitosas_s_5m.valor, 0.2);
    assert.equal(d.simulador.aceptada.valor, reloj / 1000 - 7200);
    assert.equal(d.alertas.length, 1);
    assert.equal(d.alertas[0].equipo, 'PC2');
    const dir = join(__dirname, '../../monitoring/grafana/dashboards');
    const provisionados = readdirSync(dir).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')));
    assert.equal(d.grafana.dashboards.length, provisionados.length);
    for (const item of d.grafana.dashboards) {
        assert.equal(item.titulo, provisionados.find(dash => dash.uid === item.uid).title);
        assert.equal(item.url, 'http://127.0.0.1:3001/d/' + item.uid);
        assert.equal(item.disponibilidad, 'sin_verificar');
    }
    assert(!JSON.stringify(d).includes('fixture-privado'));
});

test('usa una caché breve, no altera las fechas y comparte un lote concurrente', async () => {
    const initial = peticiones;
    const a = await obtener();
    reloj += 3000;
    const b = await obtener();
    assert.deepEqual(a, b);
    assert.equal(peticiones, initial);
    adelantar();
    const responses = await Promise.all([obtener(), obtener(), obtener()]);
    assert.equal(peticiones - initial, Object.keys(consultas).length + 1);
    assert(maximas <= 4 && maximas >= 2);
    assert.deepEqual(responses[0], responses[1]);
    assert.notEqual(responses[0].body.data.fecha_observacion, a.body.data.fecha_observacion);
    const c = peticiones;
    for (const params of ['?query=up', '?url=http://127.0.0.1:9', '?time=0', '?host=localhost']) {
        assert.equal((await obtener(params)).status, 400);
    }
    assert.equal(peticiones,c);
});

test('observa nuevos roles y separa agente, motor y escritor', async () => {
    adelantar();
    writer = 2;
    modificar = grupos => {
        grupos.objetivos.find(r => r.labels.job === 'db-agent' && r.labels.site === 'pc3').value = 0;
        grupos.proxies.find(r => r.labels.hostgroup === '10').value = 0;
        grupos.proxies.find(r => r.labels.server === 'pg2').value = 0;
        grupos.objetivos.find(r => r.labels.target === 'router2').value = 0;
        grupos.outbox.find(r => r.labels.__name__ === 'ventas_outbox_snapshot_up').value = 0;
    };
    const { body: { data: d } } = await obtener();
    assert.equal(d.motores.mysql.nodos[1].rol, 'primary');
    assert.equal(d.motores.mysql.nodos[2].estado, 'desconocido');
    assert.equal(d.motores.mysql.nodos[2].rol, null);
    assert.equal(d.proxies.proxysql.estado, 'disponible');
    assert.equal(d.proxies.proxysql.estado_escritor, 'no_disponible');
    assert.equal(d.proxies.haproxy.estado_escritor, 'no_disponible');
    assert.equal(d.motores.mongodb.routers[1].estado, 'no_disponible');
    assert.equal(d.outbox.pendiente.valor, null);
    assert.equal(d.outbox.reintentos.valor, 3);
    modificar = () => {};
    adelantar();
    const pg = (await obtener()).body.data.motores.postgresql;
    assert.equal(pg.primario_observado, 'pg2');
    assert.equal(pg.nodos[0].rol, 'standby');
});

test('preserva mediciones válidas cuando fallan consultas individuales', async () => {
    adelantar();
    fault = group => ({ mysql: 'http', alertas: 'html', windows: 'grande', simulador_tasas: 'invalida' })[group];
    const { body: { data: d } } = await obtener();
    assert.equal(d.prometheus.estado, 'degradado');
    assert.deepEqual(d.prometheus.fallos, [
        { seccion:'alertas', codigo:'PROMETHEUS_RESPUESTA_INVALIDA' }, { seccion:'mysql', codigo:'PROMETHEUS_HTTP' },
        { seccion:'simulador_tasas', codigo:'PROMETHEUS_RESPUESTA_INVALIDA' }, { seccion:'windows', codigo:'PROMETHEUS_LIMITE' }
    ]);
    assert.equal(d.alertas, null);
    assert.equal(d.equipos[0].cpu_pct.valor, 31.25);
    assert.equal(d.equipos[0].ram_disponible_bytes.valor, null);
    assert.equal(d.motores.mysql.nodos[0].rol, null);
    assert.equal(d.outbox.conflicto.valor, 0);
    assert.equal(d.simulador.ultima.p95_ms.valor, 500);
});

test('timeout, respuesta inválida, desconexión y recuperación producen estados diferentes', async () => {
    adelantar();
    for (const [modo, codigo] of [['timeout','PROMETHEUS_TIMEOUT'], ['html','PROMETHEUS_RESPUESTA_INVALIDA']]) {
        fault = () => modo;
        const r = await obtener();
        assert.equal(r.status, 503);
        assert.equal(r.body.codigo, codigo);
        assert.equal(r.body.data, undefined);
    }
    const port = fake.address().port;
    await close(fake);
    assert.equal((await obtener()).body.codigo, 'PROMETHEUS_NO_DISPONIBLE');
    fault = null;
    await listen(fake, port);
    assert.equal((await obtener()).body.data.prometheus.estado, 'disponible');
});

test('el cliente rechaza destinos externos incluso si se configuran en el servidor', async () => {
    for (const base of ['http://192.168.3.101:9090', 'http://localhost:9090/secreto', 'http://u:p@127.0.0.1:9090']) {
        await assert.rejects(crearCliente({ base }).consultar('up', 0), { codigo: 'PROMETHEUS_CONFIGURACION' });
    }
});

test('las familias declaradas existen en código, dashboards o reglas versionadas', () => {
    const root = join(__dirname, '../..');
    const dashboardPath = join(root, 'monitoring/grafana/dashboards');
    const evidencia = [
        ...readdirSync(dashboardPath).map(f => readFileSync(join(dashboardPath,f),'utf8')),
        readFileSync(join(root,'monitoring/prometheus/rules.yml'),'utf8'),
        readFileSync(join(root,'backend/src/metrics/metrics.js'),'utf8'),
        readFileSync(join(root,'monitoring/exporter/collectors.js'),'utf8')
    ].join('\n');
    const familias = new Set(Object.values(consultas).join(' ').match(/(?:ventas|windows|haproxy)_[a-z0-9_]+/g));
    for (const familia of familias) assert(evidencia.includes(familia), familia);
    assert.match(consultas.cpu, /rate\(windows_cpu_time_seconds_total.+\[5m\]/);
    assert.match(consultas.backend, /1000 \* histogram_quantile\(0.95/);
});
