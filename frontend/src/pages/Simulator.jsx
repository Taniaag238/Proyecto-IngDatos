import React, { useRef, useState } from 'react';
import { Heading, Stat, date } from '../components/ui.jsx';
import { ResultTable } from '../components/queries.jsx';
import { useList } from '../hooks/queries.js';
import { useSimulation } from '../hooks/simulation.js';
import { demo } from '../services/mode.js';

const presets = [10, 100, 1000];
const concurrencias = [5, 10, 20];
const metric = (value, unit = '') => Number.isFinite(value) ? value.toLocaleString('es-MX') + unit : '—';

function Configuracion({ total, concurrencia, busy, changeTotal, changeConcurrency, submit }) {
    return <article className="card"><h2>Configuración</h2>
        <label>Transacciones</label>
        <div className="toolbar">{presets.map(n => <button key={n} disabled={busy}
            className={total === n ? 'primary' : 'secondary'} onClick={() => changeTotal(n)}>{n.toLocaleString('es-MX')}</button>)}</div>
        <label>Concurrencia<select disabled={busy} value={concurrencia} onChange={e => changeConcurrency(Number(e.target.value))}>
            {concurrencias.map(n => <option key={n}>{n}</option>)}
        </select></label>
        <button className="primary full" disabled={busy} onClick={submit}>{demo ? 'Preparar demostración' : 'Ejecutar simulación'}</button>
    </article>;
}

function Indicadores({ resultado }) {
    return <div className="stats">
        <Stat label="Exitosas" value={metric(resultado?.exitosas)} detail="Operaciones confirmadas"/>
        <Stat label="Fallidas" value={metric(resultado?.fallidas)} detail="Operaciones sin confirmación"/>
        <Stat label="Latencia" value={metric(resultado?.p50_ms, ' ms')} detail={'P50 · P95 ' + metric(resultado?.p95_ms, ' ms')}/>
        <Stat label="Operaciones/s" value={metric(resultado?.operaciones_por_segundo)} detail={'Exitosas/s ' + metric(resultado?.ventas_por_segundo)}/>
    </div>;
}

function Historial() {
    const query = useList('/simulaciones');
    return <article className="card"><h2>Historial de simulaciones</h2>
        <ResultTable query={query} columns={['Fecha (UTC)','Identificador','Operaciones','Exitosas','Fallidas','Concurrencia','Duración','P50','P95','Operaciones/s','Exitosas/s']}
            rowKey={r => r.id_simulacion} render={r => [
                date(r.fecha), r.id_ejecucion ?? r.id_simulacion, metric(r.total), metric(r.exitosas),
                metric(r.fallidas), metric(r.concurrencia), metric(r.duracion_ms, ' ms'),
                metric(r.p50_ms, ' ms'), metric(r.p95_ms, ' ms'), metric(r.operaciones_por_segundo), metric(r.ventas_por_segundo)
            ]}/>
    </article>;
}

function Resultado({ id, job, error, notice, retry, clear, busy }) {
    const resultado = job?.resultado;
    const guardado = job?.persistencia?.estado;
    return <article className="card"><h2>Resultado</h2>
        {notice && <p role="status">{notice}</p>}
        {id && <p>Ejecución <code>{id}</code></p>}
        {job ? <>
            <p role="status">Estado <b>{job.estado}</b> · {job.completadas} de {job.total} operaciones completadas</p>
            <progress className="simulation-progress" value={job.completadas} max={job.total} aria-label="Progreso de la simulación"/>
            <p>Exitosas {job.exitosas} · Fallidas {job.fallidas} · Concurrencia {job.concurrencia}</p>
            {job.iniciado && <p>Inicio {date(job.iniciado)} (UTC)</p>}
            {job.finalizado && <p>Fin {date(job.finalizado)} (UTC)</p>}
            {resultado && <p>Duración {metric(resultado.duracion_ms, ' ms')} · Respuestas idempotentes {metric(resultado.repetidas)}</p>}
            {Number.isInteger(resultado?.fallos_operativos) && <p>
                Rechazos confirmados {resultado.fallidas - resultado.fallos_operativos}
                {' · '}Fallos operativos o sin confirmación {resultado.fallos_operativos}
            </p>}
            {job.error && <p className="error" role="alert">{job.error.mensaje}</p>}
            {guardado === 'almacenado' && <p className="success">Resumen almacenado.</p>}
            {guardado === 'no_generado' && <p className="muted">La ejecución terminó sin generar un resumen.</p>}
            {guardado === 'sin_confirmar' && <p className="error" role="alert">No se pudo confirmar el almacenamiento del resumen. El resultado de la carga sigue disponible.</p>}
        </> : !error && <p className="empty">{id ? 'Consultando la ejecución…' : 'Sin ejecución.'}</p>}
        {error && <div className="error" role="alert">
            <p>{error.message}</p>
            {id && <>
                <p>El fallo de seguimiento no determina el estado de la carga.</p>
                <button className="secondary" onClick={retry}>Reanudar seguimiento</button>
                {error.status === 404 && <button className="secondary" onClick={() => {
                    if (window.confirm('La carga podría haberse ejecutado. ¿Olvidar este seguimiento sin iniciar otra carga?')) clear();
                }}>Olvidar seguimiento</button>}
            </>}
        </div>}
        {busy && <p className="muted">La ejecución continúa al salir de esta pantalla. No admite cancelación desde Nexo.</p>}
        {job?.finalizado && job.completadas > 0 && <p className="muted">Los eventos de ventas pueden aparecer después en Auditoría.</p>}
    </article>;
}

function useConfig() {
    const [total, changeTotal] = useState(100);
    const [concurrencia, changeConcurrency] = useState(5);
    return { total, concurrencia, changeTotal, changeConcurrency };
}

function SimuladorApi() {
    const config = useConfig();
    const execution = useSimulation();
    const confirming = useRef(false);
    function submit() {
        if (execution.busy || confirming.current) return;
        confirming.current = true;
        if (!window.confirm(
            `¿Ejecutar ${config.total} operaciones con concurrencia ${config.concurrencia}? La carga registra ventas reales y modifica las existencias.`
        )) {
            confirming.current = false;
            return;
        }
        void execution.start({ total: config.total, concurrencia: config.concurrencia })
            .finally(() => { confirming.current = false; });
    }
    return <>
        <Heading title="Simulador" subtitle="Configura y supervisa una carga de ventas."/>
        <div className="split">
            <Configuracion {...config} busy={execution.busy} submit={submit}/>
            <Resultado {...execution}/>
        </div>
        <Indicadores resultado={execution.job?.resultado}/>
        <Historial/>
    </>;
}

function SimuladorDemo() {
    const config = useConfig();
    const [result, setResult] = useState(null);
    async function prepare() {
        const { ejecutarSimulacion } = await import('../services/data.js');
        setResult(await ejecutarSimulacion(config.total, config.concurrencia));
    }
    return <>
        <Heading title="Simulador" subtitle="Configura una carga de demostración."/>
        <div className="split">
            <Configuracion {...config} submit={prepare}
                changeTotal={n => { config.changeTotal(n); setResult(null); }}
                changeConcurrency={n => { config.changeConcurrency(n); setResult(null); }}/>
            <article className="card"><h2>Resultado</h2>
                {result ? <>
                    <p>Configuración preparada: {result.cantidad} operaciones, concurrencia {result.concurrencia}.</p>
                    <p className="muted">No se ejecutó carga real. Las métricas aparecerán al conectar el simulador.</p>
                </> : <p className="empty">Sin ejecución.</p>}
            </article>
        </div>
        <div className="stats">{['Exitosas','Fallidas','Latencia','Operaciones/s'].map(label =>
            <Stat key={label} label={label} value="—" detail="Sin medición real"/>)}</div>
    </>;
}

export default function Simulator() {
    return demo ? <SimuladorDemo/> : <SimuladorApi/>;
}
