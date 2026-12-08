const axios = require('axios');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { ejecutarCarga, publicarResumen, validarConfiguracion } = require('./ejecutor');

function informacionGit() {
    const cwd = path.resolve(__dirname, '..');
    const git = args => execFileSync('git', args, {
        cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    try {
        return { version_commit: git(['rev-parse', 'HEAD']), cambios_sin_commit: Boolean(git(['status', '--porcelain'])) };
    } catch {
        return { version_commit: 'no_disponible', cambios_sin_commit: null };
    }
}

function configuracionCli(args) {
    return { total: Number(args[0] || 10), concurrencia: Number(args[1] || 1), seed: Number(args[2] || 2026) };
}

async function iniciarSimulador(args) {
    const config = configuracionCli(args);
    validarConfiguracion(config);
    require('dotenv').config({
        path: process.env.BACKEND_ENV_FILE || path.resolve(__dirname, '../backend/.env'),
        quiet: true
    });
    const base = (process.env.SIMULADOR_API_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
    const post = (ruta, datos, opciones) => axios.post(base + ruta, datos, { ...opciones, maxRedirects: 0 });
    const clave = process.env.SIMULADOR_API_KEY;

    console.log('SIMULADOR DE VENTAS');
    console.log(`Ventas solicitadas: ${config.total} · Concurrencia: ${config.concurrencia} · Semilla: ${config.seed}`);
    const id_ejecucion = randomUUID();
    const resumen = await ejecutarCarga(config, { post, id: id_ejecucion,
        metadata: { ...informacionGit(), id_ejecucion }, log: console.log });
    console.log('RESULTADOS FINALES');
    console.log(`Ventas exitosas: ${resumen.exitosas} · Ventas fallidas: ${resumen.fallidas} · Total procesadas: ${resumen.total}`);
    console.log(`Tiempo total: ${resumen.duracion_ms} ms · Ventas por segundo: ${resumen.ventas_por_segundo}`);
    console.log(`Latencia promedio: ${resumen.latencia_promedio_ms} ms · P50: ${resumen.p50_ms} ms · P95: ${resumen.p95_ms} ms`);
    try {
        const id = await publicarResumen(post, resumen, clave);
        console.log(`Resumen enviado y guardado correctamente. ID de simulacion: ${id}`);
    } catch {
        throw Error('La carga terminó, pero no se pudo confirmar el almacenamiento del resumen.');
    }
}

if (require.main === module) iniciarSimulador(process.argv.slice(2)).catch(error => {
    console.error('Error al ejecutar el simulador:', error.message);
    process.exitCode = 1;
});

module.exports = { configuracionCli };
