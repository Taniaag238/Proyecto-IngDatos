import React from 'react';
import { Heading, Stat, Badge, Table } from '../components/ui.jsx';
import { demo } from '../services/mode.js';
import { useMonitoring } from '../hooks/monitoring.js';

const nombreEstado = {
    disponible: ['ok', 'Disponible'], degradado: ['warn', 'Degradado'],
    no_disponible: ['bad', 'No disponible'], desconocido: ['neutral', 'Desconocido'],
    obsoleta: ['warn', 'Medición obsoleta']
};
const numero = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 });
const fecha = new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'medium' });

function stamp(time) {
    const d = new Date(time);
    return time && Number.isFinite(+d) ? fecha.format(d) + ' UTC' : '—';
}

function Estado({ value }) {
    const [tone, label] = nombreEstado[value] ?? nombreEstado.desconocido;
    return <Badge tone={tone}>{label}</Badge>;
}

function estadoSonda(m) {
    if (m.estado === 'obsoleta') return 'obsoleta';
    if (m.valor === 1) return 'disponible';
    return m.valor === 0 ? 'no_disponible' : 'desconocido';
}

function Dato({ m, unit = '', divisor = 1 }) {
    if (m?.valor == null) return <span className="muted" title="No hay una muestra para esta métrica">—</span>;
    return <span title={stamp(m.fecha)}>
        {numero.format(m.valor / divisor)}{unit ? ' ' + unit : ''}
        {m.estado === 'obsoleta' && <> <Estado value={m.estado}/></>}
    </span>;
}

function Lecturas({ items }) {
    return <dl className="monitor-readings">{items.map(([label, m, unit, divisor]) =>
        <React.Fragment key={label}><dt>{label}</dt><dd><Dato m={m} unit={unit} divisor={divisor}/></dd></React.Fragment>
    )}</dl>;
}

function Equipos({ items }) {
    return <section className="card monitor-section"><h2>Equipos físicos</h2>
        <div className="branch-grid">{items.map(pc => <article className="card" key={pc.id}>
            <h2>{pc.id} · {pc.ip}</h2>
            <div className="service">Windows Exporter <Estado value={pc.estado}/></div>
            <div className="service">Agente de motores <Estado value={estadoSonda(pc.agente)}/></div>
            <small>Última muestra del exportador · {stamp(pc.exportador.fecha)}</small>
            <Lecturas items={[
                ['CPU (media, 5 min)', pc.cpu_pct, '%'], ['RAM física disponible', pc.ram_disponible_bytes, 'GiB', 1073741824],
                ['Memoria comprometida', pc.memoria_comprometida_pct, '%'],
                ...pc.discos.map(d => ['Disco ' + d.volumen + ' libre', d.libre_pct, '%'])
            ]}/>
            {!pc.discos.length && <p className="muted">Sin medición de discos.</p>}
        </article>)}</div>
    </section>;
}

function Seccion({ titulo, estado, children }) {
    return <section className="card monitor-section">
        <div className="section-head"><h2>{titulo}</h2>{estado && <Estado value={estado}/>}</div>
        {children}
    </section>;
}

function Motores({ data }) {
    const { mysql, postgresql: pg, mongodb: mongo } = data;
    const estadoNodo = n => <>
        <Estado value={n.estado}/>
        {!!n.colectores_incompletos.length && <p className="muted">Colectores incompletos · {n.colectores_incompletos.join(', ')}</p>}
    </>;
    const celdasNodo = n => [n.id, n.equipo, estadoNodo(n), n.rol ?? '—'];
    const medida = (m, unit) => <Dato m={m} unit={unit}/>;
    const etiqueta = 'Estado del objetivo';
    return <>
        <Seccion titulo="MySQL / Group Replication" estado={mysql.estado}>
            <p>Miembros ONLINE observados · {mysql.miembros_online ?? '—'} / 3</p>
            <Table columns={['Miembro','Equipo',etiqueta,'Rol','Miembro ONLINE (1/0)','Cola de certificación','Cola de aplicación']}
                rowKeys={mysql.nodos.map(n => n.id)} rows={mysql.nodos.map(n => [
                    ...celdasNodo(n), medida(n.miembro_online), medida(n.cola_certificacion), medida(n.cola_aplicacion)
                ])}/>
        </Seccion>
        <Seccion titulo="PostgreSQL / Streaming Replication" estado={pg.estado}>
            <p>Primario observado · {pg.primario_observado ?? '—'}</p>
            <Table columns={['Instancia','Equipo',etiqueta,'Rol','Receptor (1/0)','Réplicas streaming','WAL primario','WAL receptor','Retraso replay']}
                rowKeys={pg.nodos.map(n => n.id)} rows={pg.nodos.map(n => [
                    ...celdasNodo(n), medida(n.receptor_streaming), medida(n.replicas_streaming),
                    medida(n.wal_primario_bytes,'B'), medida(n.wal_receptor_bytes,'B'), medida(n.retraso_replay_s,'s')
                ])}/>
        </Seccion>
        <Seccion titulo="MongoDB / Replica Sets y Sharding" estado={mongo.estado}>
            {mongo.replica_sets.map(set => <article className="monitor-section" key={set.id}>
                <div className="service"><b>{set.id}</b><Estado value={set.estado}/></div>
                <p>Miembros saludables · {set.saludables ?? '—'} / 3 · Mayoría observada · {
                    set.mayoria_observada == null ? '—' : set.mayoria_observada ? 'Sí' : 'No'
                }</p>
                <Table columns={['Miembro','Equipo',etiqueta,'Rol','Retraso']} rowKeys={set.nodos.map(n => n.id)}
                    rows={set.nodos.map(n => [...celdasNodo(n), medida(n.retraso_s,'s')])}/>
            </article>)}
            <h2>Routers mongos</h2>
            <Table columns={['Router','Equipo',etiqueta,'Shards registrados']} rowKeys={mongo.routers.map(n => n.id)}
                rows={mongo.routers.map(n => [n.id,n.equipo,estadoNodo(n),medida(n.shards_registrados)])}/>
        </Seccion>
    </>;
}

function Proxies({ data }) {
    const { proxysql: px, haproxy: ha } = data;
    return <div className="split">
        <Seccion titulo="ProxySQL" estado={px.estado}>
            <div className="service">Escritor · grupo 10 <Estado value={px.estado_escritor}/></div>
            <Lecturas items={px.grupos.map(g => ['Backends ONLINE · grupo ' + g.hostgroup, g.en_linea])}/>
        </Seccion>
        <Seccion titulo="HAProxy" estado={ha.estado}>
            <div className="service">Escritor · postgres_writer <Estado value={ha.estado_escritor}/></div>
            <Lecturas items={ha.destinos.map(d => [d.id + ' (UP 1/0)', d.en_linea])}/>
            {!ha.destinos.length && <p className="muted">Sin mediciones de los destinos.</p>}
        </Seccion>
    </div>;
}

function Servicios({ data }) {
    const { backend, outbox, simulador: sim } = data;
    return <>
        <div className="split">
            <Seccion titulo="Backend" estado={backend.estado}>
                <Lecturas items={[
                    ['Solicitudes HTTP acumuladas', backend.solicitudes], ['Solicitudes (5 min)', backend.solicitudes_s, 'solicitudes/s'],
                    ['Errores 5xx (5 min)', backend.errores_5xx_s, 'respuestas/s'], ['Latencia P95 HTTP (5 min)', backend.p95_ms, 'ms']
                ]}/>
                {backend.conexiones.map(c => <div className="service" key={c.motor}>
                    <span title={stamp(c.acceso.fecha)}>Conexión {c.motor}</span><Estado value={estadoSonda(c.acceso)}/>
                </div>)}
            </Seccion>
            <Seccion titulo="Outbox" estado={outbox.estado}>
                <Lecturas items={[
                    ['Pendientes',outbox.pendiente], ['Procesados',outbox.procesado], ['Conflictos',outbox.conflicto],
                    ['Antigüedad del pendiente más antiguo',outbox.antiguedad_s,'s'], ['Reintentos acumulados',outbox.reintentos]
                ]}/>
            </Seccion>
        </div>
        <Seccion titulo="Simulador">
            <Lecturas items={[
                ['Resúmenes acumulados',sim.ejecuciones], ['Exitosas acumuladas',sim.exitosas], ['Fallidas acumuladas',sim.fallidas],
                ['Exitosas reportadas (5 min)',sim.exitosas_s_5m,'operaciones/s'],
                ['Fallidas reportadas (5 min)',sim.fallidas_s_5m,'operaciones/s']
            ]}/>
            {sim.ultima ? <>
                <p>Último resumen aceptado · {stamp(sim.aceptada.valor * 1000)}</p>
                <Lecturas items={[
                    ['Exitosas',sim.ultima.exitosas], ['Fallidas',sim.ultima.fallidas], ['Duración',sim.ultima.duracion_ms,'ms'],
                    ['Latencia P50',sim.ultima.p50_ms,'ms'], ['Latencia P95',sim.ultima.p95_ms,'ms'],
                    ['Operaciones exitosas',sim.ultima.exitosas_s,'operaciones/s']
                ]}/>
            </> : <p className="muted">Sin una medición vigente del último resumen.</p>}
        </Seccion>
    </>;
}

function Paneles({ data }) {
    return <div className="split">
        <Seccion titulo="Alertas de Prometheus">
            {data.alertas === null ? <p className="muted">No se pudo consultar el listado de alertas.</p> :
                data.alertas.length ? <ul>{data.alertas.map((alerta,i) => <li key={alerta.nombre + '/' + i}>
                    {alerta.nombre} · {alerta.severidad ?? '—'} · {alerta.estado === 'firing' ? 'Activa' : 'Pendiente'}
                    {alerta.equipo && ' · ' + alerta.equipo}{' · '}{stamp(alerta.desde)}
                </li>)}</ul> : <p className="muted">Sin alertas relevantes devueltas.</p>}
        </Seccion>
        <Seccion titulo="Dashboards de Grafana" estado={data.grafana.estado}>
            <p className="muted">Enlaces configurados. El estado del objetivo Grafana y el acceso a cada tablero se verifican por separado.</p>
            {data.grafana.dashboards.map(d => <div className="service" key={d.uid}>
                <a className="link" href={d.url} target="_blank" rel="noopener noreferrer">{d.titulo}</a>
                <Badge tone="neutral">Acceso sin verificar</Badge>
            </div>)}
        </Seccion>
    </div>;
}

function ApiMonitoring() {
    const { data, error, loading, refresh } = useMonitoring();
    const total = data?.prometheus;
    return <>
        <Heading title="Monitoreo" subtitle="Infraestructura y disponibilidad de servicios.">
            <button className="secondary" onClick={refresh} disabled={loading}>Actualizar</button>
        </Heading>
        {loading && <p className="muted" role="status">{data ? 'Actualizando…' : 'Consultando monitoreo…'}</p>}
        {error && <div className="error" role="alert">
            <p>{error.message}</p>
            {data && <p><Estado value="obsoleta"/> Última observación disponible · {stamp(data.fecha_observacion)}</p>}
            <button className="secondary" onClick={refresh} disabled={loading}>Reintentar</button>
        </div>}
        {data && <>
            <div className="stats">
                <Stat label="Equipos" value={data.equipos.length} detail="Inventario supervisado"/>
                <Stat label="Motores" value={Object.keys(data.motores).length} detail="Arquitectura"/>
                <Stat label="Dashboards" value={data.grafana.dashboards.length} detail="Configurados"/>
                <Stat label="Estado general" value={<Estado value={error ? 'obsoleta' : data.estado}/>} detail={stamp(data.fecha_observacion)}/>
            </div>
            <p>Prometheus <Estado value={error ? 'obsoleta' : total.estado}/></p>
            {!!total.fallos.length && <p className="error" role="alert">Consultas incompletas · {total.fallos.map(f => f.seccion).join(', ')}.</p>}
            <Equipos items={data.equipos}/>
            <Motores data={data.motores}/>
            <Proxies data={data.proxies}/>
            <Servicios data={data}/>
            <Paneles data={data}/>
        </>}
    </>;
}

function DemoMonitoring() {
    const services = [
        'MySQL / Group Replication', 'PostgreSQL / Streaming Replication', 'MongoDB / Replica Set y Sharding',
        'ProxySQL', 'HAProxy', 'Backend', 'Prometheus', 'Grafana'
    ];
    return <>
        <Heading title="Monitoreo" subtitle="Infraestructura y disponibilidad de servicios."/>
        <div className="stats">
            <Stat label="Equipos previstos" value="3" detail="Red local"/>
            <Stat label="Motores" value="3" detail="Arquitectura"/>
            <Stat label="Dashboards previstos" value="8" detail="Grafana"/>
            <Stat label="Estado" value="—" detail="Sin medición real"/>
        </div>
        <article className="card"><h2>Servicios distribuidos</h2>
            {services.map(service => <div className="service" key={service}>{service}<Badge tone="neutral">No consultado</Badge></div>)}
            <p className="muted">Los tableros y las métricas reales se consultan en modo API.</p>
        </article>
    </>;
}

export default function Monitoring() {
    return demo ? <DemoMonitoring/> : <ApiMonitoring/>;
}
