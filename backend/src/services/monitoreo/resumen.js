const { consultas, alertas } = require('./consultas');
const { crearCliente } = require('./prometheus');

const disponible = 'disponible';
const degradado = 'degradado';
const caido = 'no_disponible';
const desconocido = 'desconocido';
const obsoleta = 'obsoleta';
const errores = {
    PROMETHEUS_CONFIGURACION: 'El destino de Prometheus no está configurado como un origen de loopback.',
    PROMETHEUS_TIMEOUT: 'Prometheus no respondió dentro del tiempo límite.',
    PROMETHEUS_RESPUESTA_INVALIDA: 'Prometheus devolvió una respuesta inválida.',
    PROMETHEUS_HTTP: 'Prometheus rechazó las consultas de monitoreo.',
    PROMETHEUS_LIMITE: 'Las respuestas de Prometheus superaron el límite admitido.',
    PROMETHEUS_NO_DISPONIBLE: 'No se pudo conectar con Prometheus u obtener sus mediciones.'
};
const sitios = ['pc1', 'pc2', 'pc3'];
const motores = ['mysql', 'postgresql', 'mongodb'];
const idsMongo = [
    ['configLab', ['cfg1', 'cfg2', 'cfg3']], ['shardA', ['a1', 'a2', 'a3']], ['shardB', ['b1', 'b2', 'b3']]
];
const dashboards = [
    ['ventas-general', 'Vista general del sistema'], ['ventas-infra', 'Disponibilidad e infraestructura'],
    ['ventas-backend', 'Backend, ventas y rendimiento'], ['ventas-mysql', 'MySQL y Group Replication'],
    ['ventas-postgres', 'PostgreSQL y Streaming Replication'], ['ventas-mongo', 'MongoDB, Replica Sets y sharding'],
    ['ventas-outbox', 'Outbox y consistencia de eventos'], ['ventas-simulador', 'Simulador']
].map(([uid, titulo]) => ({ uid, titulo, url: 'http://127.0.0.1:3001/d/' + uid, disponibilidad: 'sin_verificar' }));

function iso(seconds) {
    const fecha = new Date(seconds * 1000);
    return Number.isFinite(+fecha) ? fecha.toISOString() : null;
}

function medicion(sample, now, maxAge = 45, convertir = value => value) {
    if (!sample || sample.value === null || !Number.isFinite(sample.time) || sample.time > now + 10) {
        return { valor: null, fecha: null, estado: desconocido };
    }
    const valor = convertir(sample.value);
    if (!Number.isFinite(valor)) return { valor: null, fecha: null, estado: desconocido };
    return { valor, fecha: iso(sample.time), estado: now - sample.time > maxAge ? obsoleta : disponible };
}
const actual = m => m?.estado === disponible ? m.valor : null;
const estadoUp = m => actual(m) === 1 ? disponible : actual(m) === 0 ? caido : m.estado === obsoleta ? obsoleta : desconocido;
const previa = m => m.estado === disponible ? { ...m, estado: obsoleta } : m;
const selector = (rows, name, dimensions = {}) => rows.filter(row => (!name || row.labels.__name__ === name) &&
    Object.entries(dimensions).every(([k, v]) => row.labels[k] === v));
const reciente = rows => rows.reduce((last, row) => !last || row.time > last.time ? row : last, null);
const maxActual = ms => {
    const valores = ms.map(actual).filter(n => n !== null);
    return valores.length ? Math.max(...valores) : null;
};
const ficha = (primario, secundario, activo) => {
    if (activo !== disponible) return null;
    if (actual(primario) === 1 && actual(secundario) === 0) return 'primary';
    if (actual(primario) === 0 && actual(secundario) === 1) return 'secondary';
    return null;
};
const combinado = estados => estados.every(e => e === disponible) ? disponible :
    estados.every(e => e === caido) ? caido :
    estados.some(e => [disponible, caido, degradado].includes(e)) ? degradado :
    estados.some(e => e === obsoleta) ? obsoleta : desconocido;

function construirResumen(series, alertRows, fallos, now) {
    const rows = group => series[group] ?? [];
    function leer(group, name, dims, age, convertir) {
        return medicion(reciente(selector(rows(group), name, dims)), now, age, convertir);
    }
    function medirDerivada(group, name, dims, age) {
        const data = reciente(selector(rows(group), null, { ...dims, indicador: name }));
        const source = reciente(selector(rows(group), null, { ...dims, indicador: name + '_fecha' }));
        return medicion(data && source && source.value !== null ? { ...data, time: source.value } : null, now, age);
    }
    function up(job, dims = {}) {
        return leer('objetivos', 'up', { job, ...dims }, job === 'windows' ? 90 : 45);
    }
    const agentes = new Map(sitios.map(site => [site, up('db-agent', { site })]));
    const equipos = sitios.map((site, i) => {
        const id = site.toUpperCase();
        const ip = '192.168.3.' + (101 + i);
        const instance = ip + ':9182';
        const exportador = up('windows', { instance });
        const estado = estadoUp(exportador);
        const vista = m => estado === disponible ? m : previa(m);
        const diskNames = [...new Set(selector(rows('windows'), 'windows_logical_disk_size_bytes', { instance })
            .map(r => r.labels.volume).filter(v => /^(?:[A-Za-z]:|(?:HarddiskVolume|Volume)\d+|Volume\{[\da-fA-F-]{36}\})$/.test(v)))].sort().slice(0, 16);
        function porcentaje(numerador, denominador, labels) {
            const n = reciente(selector(rows('windows'), numerador, { instance, ...labels }));
            const d = reciente(selector(rows('windows'), denominador, { instance, ...labels }));
            const sample = n?.value != null && d?.value > 0
                ? { value: 100 * n.value / d.value, time: Math.min(n.time, d.time) } : null;
            return vista(medicion(sample, now, 90));
        }
        return { id, ip, estado, exportador, agente: agentes.get(site),
            cpu_pct: vista(medirDerivada('cpu', 'cpu', { instance }, 90)),
            ram_disponible_bytes: vista(leer('windows', 'windows_memory_available_bytes', { instance }, 90)),
            memoria_comprometida_pct: porcentaje('windows_memory_committed_bytes', 'windows_memory_commit_limit_bytes'),
            discos: diskNames.map(volumen => ({ volumen, libre_pct:
                porcentaje('windows_logical_disk_free_bytes', 'windows_logical_disk_size_bytes', { volume: volumen }) }))
        };
    });

    function objetivo(target, engine, site) {
        const labels = { target, engine, site };
        const m = leer('objetivos', 'ventas_exporter_target_up', labels);
        const agente = estadoUp(agentes.get(site));
        return { id: target, equipo: site.toUpperCase(),
            estado: agente === disponible ? estadoUp(m) : agente === obsoleta ? obsoleta : desconocido,
            acceso: agente === disponible ? m : previa(m)
        };
    }

    function nodo(group, target, engine, site, indicators, roles, extra = {}) {
        const identidad = objetivo(target, engine, site);
        const leerNodo = (name, labels) => {
            const m = leer(group, name, { target, site, ...extra, ...labels });
            return identidad.estado === disponible ? m : previa(m);
        };
        const mediciones = Object.fromEntries(indicators.map(([key, name, labels]) => [key, leerNodo(name, labels)]));
        const [primary, secondary] = roles?.map(name => leerNodo(name)) ?? [];
        const areas = {
            mysql: ['status','group_replication','group_queue'], postgres: ['database','streaming'],
            mongo: ['server_status','replica_status','list_shards','shard_distribution']
        };
        const colectores_incompletos = identidad.estado === disponible ? areas[group].filter(area =>
            actual(leer('objetivos', 'ventas_exporter_feature_up', { target, site, engine, area })) === 0) : [];
        return { ...identidad, ...(roles && { rol: ficha(primary, secondary, identidad.estado) }),
            colectores_incompletos, ...mediciones };
    }

    const mysqlNodes = sitios.map((site, i) => nodo('mysql', 'mysql' + (i + 1), 'mysql', site, [
        ['miembros_grupo_online','ventas_mysql_group_online'], ['miembro_online','ventas_mysql_member_online'],
        ['cola_certificacion','ventas_mysql_group_queue', { stage: 'certifier' }],
        ['cola_aplicacion','ventas_mysql_group_queue', { stage: 'applier' }]
    ], ['ventas_mysql_primary','ventas_mysql_secondary']));
    const mysqlOnline = maxActual(mysqlNodes.map(n => n.miembros_grupo_online));
    const mysqlBase = combinado(mysqlNodes.map(n => n.estado));
    const mysqlHealthy = mysqlBase === disponible && mysqlOnline === 3 &&
        mysqlNodes.every(n => actual(n.miembro_online) === 1 && n.rol) && mysqlNodes.filter(n => n.rol === 'primary').length === 1;
    const mysqlLag = mysqlNodes.some(n => n.colectores_incompletos.length ||
        [n.cola_aplicacion, n.cola_certificacion].some(m => actual(m) > 100));
    const mysqlRoles = mysqlNodes.every(n => n.rol);
    const mysqlEstado = mysqlHealthy ? mysqlLag ? degradado : disponible :
        mysqlBase === caido ? caido : mysqlRoles || (mysqlOnline !== null && mysqlOnline < 3) ? degradado :
            mysqlNodes.some(n => n.estado === caido) ? degradado : mysqlBase === obsoleta ? obsoleta : desconocido;

    const pg = [['pg1','pc2'], ['pg2','pc3']].map(([target, site]) => {
        const n = nodo('postgres', target, 'postgresql', site, [
            ['receptor_streaming','ventas_postgres_receiver_streaming'], ['replicas_streaming','ventas_postgres_streaming_replicas'],
            ['wal_primario_bytes','ventas_postgres_wal_lag_bytes', { perspective: 'primary_replay' }],
            ['wal_receptor_bytes','ventas_postgres_wal_lag_bytes', { perspective: 'receive_replay' }],
            ['retraso_replay_s','ventas_postgres_replay_lag_seconds']
        ], ['ventas_postgres_primary','ventas_postgres_standby']);
        return { ...n, rol: n.rol === 'secondary' ? 'standby' : n.rol };
    });
    const primarios = pg.filter(n => n.rol === 'primary');
    const standby = pg.find(n => n.rol === 'standby');
    const pgBase = combinado(pg.map(n => n.estado));
    const pgMalo = pg.some(n => n.colectores_incompletos.length ||
        actual(n.receptor_streaming) === 0 || actual(n.replicas_streaming) === 0 ||
        actual(n.retraso_replay_s) > 30 || actual(n.wal_primario_bytes) > 16777216 || actual(n.wal_receptor_bytes) > 16777216);
    const pgEstado = pgBase === disponible ? pgMalo || primarios.length === 2 || pg.every(n => n.rol === 'standby') ? degradado :
        actual(primarios[0]?.replicas_streaming) >= 1 && actual(standby?.receptor_streaming) === 1 ? disponible : desconocido : pgBase;

    const replicaSets = idsMongo.map(([id, targets]) => {
        const nodos = targets.map((target, i) => nodo('mongo', target, 'mongodb', sitios[i], [
            ['miembros_saludables','ventas_mongo_members_healthy'],
            ['retraso_s','ventas_mongo_replication_lag_seconds']
        ], ['ventas_mongo_primary','ventas_mongo_secondary'], { cluster: id }));
        const saludables = maxActual(nodos.map(n => n.miembros_saludables));
        const mayoria_observada = saludables === null ? null : saludables >= 2;
        const base = combinado(nodos.map(n => n.estado));
        const electos = nodos.filter(n => n.rol === 'primary');
        const estado = base === caido ? caido : mayoria_observada === false || electos.length > 1 ? degradado :
            saludables === 3 && base === disponible && electos.length === 1 && nodos.every(n => n.rol)
                ? nodos.some(n => n.colectores_incompletos.length || actual(n.retraso_s) > 30) ? degradado : disponible
                : saludables !== null ? degradado : base === degradado || base === obsoleta ? base : desconocido;
        return { id, estado, nodos, saludables, mayoria_observada };
    });
    const routers = [['router1', 'pc1'], ['router2', 'pc2']].map(([target, site]) =>
        nodo('mongo', target, 'mongodb', site, [['shards_registrados','ventas_mongo_shards_registered']]));
    const estadoMongo = combinado([...replicaSets.map(s => s.estado), ...routers.map(r =>
        r.estado !== disponible ? r.estado : r.colectores_incompletos.length ? degradado : actual(r.shards_registrados) === null
            ? desconocido : actual(r.shards_registrados) < 2 ? degradado : disponible)]);

    const proxy = objetivo('proxysql', 'proxysql', 'pc1');
    const grupos = ['10', '20', '30', '40'].map(hostgroup => {
        const en_linea = leer('proxies', 'ventas_proxysql_backends_online', { target: 'proxysql', site: 'pc1', hostgroup });
        return { hostgroup, en_linea: proxy.estado === disponible ? en_linea : previa(en_linea) };
    });
    const escritoresProxy = actual(grupos[0].en_linea);
    const ha = up('haproxy', { site: 'pc1' });
    const haEstado = estadoUp(ha);
    const destinos = selector(rows('proxies'), 'haproxy_server_status', { job: 'haproxy', site: 'pc1', proxy: 'postgres_writer', state: 'UP' })
        .filter(r => ['pg1','pg2'].includes(r.labels.server)).slice(0, 16)
        .map(r => ({ id: r.labels.server, en_linea: haEstado === disponible ? medicion(r, now) : previa(medicion(r, now)) }));
    const writer = maxActual(destinos.map(d => d.en_linea));

    const backendTarget = reciente(selector(rows('objetivos'), 'up', { job: 'backend', site: 'pc1' })) ??
        reciente(selector(rows('objetivos'), 'up', { job: 'backend', site: 'local' }));
    const backendUp = medicion(backendTarget, now);
    const backendEstado = estadoUp(backendUp);
    const dims = { instance: backendTarget?.labels.instance ?? '' };
    const backendVista = m => backendEstado === disponible ? m : previa(m);
    const conexiones = motores.map(engine => ({ motor: engine, acceso: backendVista(leer('outbox', 'ventas_database_up', { ...dims, engine })) }));
    const backendInfo = Object.fromEntries(['solicitudes','solicitudes_s','errores_5xx_s','p95_ms']
        .map(key => [key, backendVista(medirDerivada('backend', key, dims))]));
    const bEstado = backendEstado === disponible && conexiones.some(c => actual(c.acceso) === 0) ? degradado : backendEstado;

    const snapshot = backendVista(leer('outbox', 'ventas_outbox_snapshot_up', dims));
    const filas = Object.fromEntries(['pendiente','procesado','conflicto'].map(state => [state,
        actual(snapshot) === 1 ? leer('outbox', 'ventas_outbox_rows', { ...dims, state }) : medicion(null, now)]));
    const antiguedad_s = actual(snapshot) === 1 ? leer('outbox', 'ventas_outbox_oldest_pending_seconds', dims) : medicion(null, now);
    const outboxEstado = actual(snapshot) === 1
        ? actual(filas.pendiente) > 100 || actual(filas.conflicto) > 0 || actual(antiguedad_s) > 300 ? degradado : disponible
        : actual(snapshot) === 0 ? degradado : snapshot.estado;

    const sim = (name, labels, convertir) =>
        backendVista(leer('simulador', 'ventas_simulation_' + name, { ...dims, ...labels }, 45, convertir));
    const aceptada = sim('last_timestamp_seconds');
    const ms = s => s * 1000;
    const recientes = actual(aceptada) !== null ? {
        exitosas: sim('last_requests', { result: 'success' }), fallidas: sim('last_requests', { result: 'failure' }),
        duracion_ms: sim('last_duration_seconds', {}, ms),
        p50_ms: sim('last_latency_seconds', { statistic: 'p50' }, ms),
        p95_ms: sim('last_latency_seconds', { statistic: 'p95' }, ms),
        exitosas_s: sim('last_requests_per_second')
    } : null;
    const prometheus = fallos.length ? degradado : disponible;
    const alertList = alertRows === null ? null : alertRows.filter(a =>
        alertas.has(a?.labels?.alertname) && ['pending','firing'].includes(a.state))
        .sort((a, b) => (a.state === 'firing' ? -1 : 0) - (b.state === 'firing' ? -1 : 0))
        .slice(0, 20).map(a => ({
            nombre: a.labels.alertname, estado: a.state,
            severidad: ['warning','critical'].includes(a.labels.severity) ? a.labels.severity : null,
            equipo: sitios.includes(a.labels.site) ? a.labels.site.toUpperCase() : null,
            desde: typeof a.activeAt === 'string' ? iso(Date.parse(a.activeAt) / 1000) : null
        }));
    const principales = [mysqlEstado, pgEstado, estadoMongo, bEstado];
    const infraestructura = [...principales, ...equipos.map(pc => pc.estado), proxy.estado, haEstado, outboxEstado];
    const estado = principales.every(e => e === caido) ? caido : fallos.length ||
        infraestructura.some(e => e === degradado || e === caido) || escritoresProxy === 0 || writer === 0 ? degradado :
            infraestructura.every(e => e === disponible) && escritoresProxy > 0 && writer === 1 ? disponible :
                infraestructura.some(e => e === obsoleta) ? obsoleta : desconocido;

    return {
        fecha_observacion: iso(now), estado, prometheus: { estado: prometheus, fallos },
        equipos,
        motores: {
            mysql: { estado: mysqlEstado, miembros_online: mysqlOnline, nodos: mysqlNodes },
            postgresql: { estado: pgEstado, primario_observado: primarios.length === 1 ? primarios[0].id : null, nodos: pg },
            mongodb: { estado: estadoMongo, replica_sets: replicaSets, routers }
        },
        proxies: {
            proxysql: { ...proxy, grupos, estado_escritor: escritoresProxy === null ? desconocido : escritoresProxy > 0 ? disponible : caido },
            haproxy: { estado: haEstado, acceso: ha, destinos, estado_escritor: writer === null ? desconocido : writer === 1 ? disponible : caido }
        },
        backend: { estado: bEstado, scrape: backendUp, ventana_s: 300, ...backendInfo, conexiones },
        outbox: { estado: outboxEstado, snapshot, ...filas, antiguedad_s, reintentos: backendVista(leer('outbox', 'ventas_outbox_retries_total', dims)) },
        simulador: { aceptada, ejecuciones: sim('runs_total'), exitosas: sim('requests_total', { result: 'success' }),
            fallidas: sim('requests_total', { result: 'failure' }),
            exitosas_s_5m: backendVista(medirDerivada('simulador_tasas', 'exitosas_s_5m', dims)),
            fallidas_s_5m: backendVista(medirDerivada('simulador_tasas', 'fallidas_s_5m', dims)), ultima: recientes },
        alertas: alertList, grafana: { estado: estadoUp(up('grafana')), dashboards }
    };
}

function crearResumen({ cliente = crearCliente(), ahora = Date.now, ttl = 8000, concurrencia = 4 } = {}) {
    let cache, pendiente;
    async function recopilar() {
        const now = ahora() / 1000;
        const tareas = [...Object.entries(consultas), ['alertas', null]];
        const results = new Map();
        const fallos = [];
        const signal = AbortSignal.timeout(10000);
        const worker = async () => {
            for (let task; (task = tareas.shift());) {
                const [seccion, query] = task;
                try {
                    if (signal.aborted) throw Object.assign(Error('Plazo'), { codigo: 'PROMETHEUS_TIMEOUT' });
                    const data = query ? await cliente.consultar(query, now, signal) : await cliente.alertas(signal);
                    results.set(seccion, data);
                } catch (error) {
                    fallos.push({ seccion, codigo: error.codigo ?? (signal.aborted ? 'PROMETHEUS_TIMEOUT' : 'PROMETHEUS_NO_DISPONIBLE') });
                }
            }
        };
        await Promise.all(Array.from({ length: concurrencia }, worker));
        if (!results.size) {
            const codigos = new Set(fallos.map(f => f.codigo));
            const codigo = codigos.size === 1 ? fallos[0].codigo : 'PROMETHEUS_NO_DISPONIBLE';
            return { error: { codigo, mensaje: errores[codigo] ?? errores.PROMETHEUS_NO_DISPONIBLE } };
        }
        const data = construirResumen(Object.fromEntries(results), results.get('alertas') ?? null,
            fallos.sort((a, b) => a.seccion.localeCompare(b.seccion)), now);
        return { data };
    }
    return async function obtener() {
        if (cache && ahora() < cache.vence) return cache.resultado;
        pendiente ??= recopilar().then(resultado => {
            if (resultado.data) cache = { vence: ahora() + ttl, resultado };
            return resultado;
        }).finally(() => { pendiente = null; });
        return pendiente;
    };
}
module.exports = { crearResumen, construirResumen };
