import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture } from './fixture.js';

const front = fileURLToPath(new URL('../', import.meta.url));
const origin = 'http://127.0.0.1:5173';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(description, check, timeout = 6000) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
        try { if (await check()) return; } catch (error) { last = error; }
        await pause(50);
    }
    throw new Error('Tiempo agotado: ' + description, { cause: last });
}

async function listen(server, port) {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
}

async function close(server) {
    if (server.listening) await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
    });
}

async function stop(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
}

function vite(mode) {
    return spawn(process.execPath, [join(front, 'node_modules/vite/bin/vite.js')], {
        cwd: front, windowsHide: true, stdio: 'inherit',
        env: { ...process.env, VITE_DATA_MODE: mode, VITE_API_URL: '/api' }
    });
}

async function connect(profile) {
    let port;
    await until('Chrome DevTools', async () => {
        port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
        return port;
    });
    const [tab] = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    const socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
    });
    const pending = new Map();
    const exceptions = [];
    const requests = [];
    const canceled = [];
    let accept = false;
    let sequence = 0;
    function send(method, params = {}) {
        return new Promise((resolve, reject) => {
            const id = ++sequence;
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(Error('DevTools: ' + method));
            }, 7000);
            pending.set(id, { resolve, reject, timer });
            socket.send(JSON.stringify({ id, method, params }));
        });
    }
    socket.addEventListener('message', ({ data }) => {
        const m = JSON.parse(data);
        if (m.id) {
            const p = pending.get(m.id);
            if (!p) return;
            pending.delete(m.id);
            clearTimeout(p.timer);
            if (m.error) p.reject(Error(JSON.stringify(m.error)));
            else p.resolve(m.result);
        }
        if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails);
        if (m.method === 'Network.requestWillBeSent') requests.push(m.params);
        if (m.method === 'Network.loadingFailed' && m.params.canceled) canceled.push(m.params.requestId);
        if (m.method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog', { accept });
    });
    async function run(expression) {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
        return r.result.value;
    }
    for (const domain of ['Page', 'Runtime', 'Network']) await send(domain + '.enable');
    return { send, run, exceptions, requests, canceled, socket, dialog: value => { accept = value; } };
}

const j = JSON.stringify;
let chrome, dev, tab, profile;
const api = fixture({ compiled: true });
try {
    await listen(api.server, 3000);
    dev = vite('api');
    await until('Vite API', async () => (await fetch(origin)).ok);
    const external = await fetch(origin + '/api/ventas', {
        method: 'POST', headers: { Origin: 'https://externo.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_cliente: 1, id_sucursal: 1, productos: [{ id_producto: 1, cantidad: 1 }] })
    });
    assert.equal(external.status, 403);
    assert.equal(external.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(api.attempts.length, 0);
    profile = await mkdtemp(join(tmpdir(), 'nexo76-chrome-'));
    chrome = spawn(process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
        ['--headless=new','--disable-background-networking','--no-first-run','--no-default-browser-check',
            '--remote-debugging-port=0','--user-data-dir=' + profile,'about:blank'],
        { windowsHide: true, stdio: 'ignore' });
    chrome.on('error', e => console.error(e.message));
    tab = await connect(profile);

    const run = tab.run;
    const has = (selector, text) => run('document.querySelector(' + j(selector) + ')?.innerText.includes(' + j(text) + ')');
    const see = (selector, text) => until(text, () => has(selector, text));
    const click = (selector, text, index = 0) => until(text ?? selector, () => run(`(() => {
        const nodes = [...document.querySelectorAll(${j(selector)})];
        const node = ${text === undefined ? 'nodes' : 'nodes.filter(n => n.textContent.trim() === ' + j(text) + ')'}[${index}];
        if (!node || node.disabled) return false;
        node.click();
        return true;
    })()`));
    const field = (selector, value) => run(`(() => {
        const field = document.querySelector(${j(selector)});
        if (!field) throw Error('Campo ausente');
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${j(value)});
        field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    })()`);
    const go = async (screen, title = screen) => {
        await click('button.nav', screen);
        await see('h1', title);
    };
    const requested = (path, pred = () => true) => api.requests.some(r => r.path === path && pred(r.p));
    const next = 'button[aria-label="Página siguiente"]';
    const prev = 'button[aria-label="Página anterior"]';
    const query = 'input[aria-label="Buscar..."]';

    await tab.send('Page.navigate', { url: origin });
    await see('.header-right', 'Modo API');
    await see('.stats', '$11.30');
    await see('main table', '7 / 2');
    assert(requested('/resumen'));
    await click('button.link', 'Ver detalle');
    await see('[role=dialog]', 'Histórico sucursal 2');
    await click('[role=dialog] button', 'Cerrar');

    await go('Clientes');
    await see('main table', 'Cliente API 8');
    await see('main table', '—');
    await click(next);
    await see('main table', 'Cliente API 9');
    await click(prev);
    await see('main table', 'Cliente API 1');
    api.restartCursors();
    await click(next);
    await see('[role=alert]', 'cursor');
    await click('[role=alert] button', 'Volver a la primera página');
    await see('main table', 'Cliente API 8');
    const customerSearch = 'input[aria-label="Buscar nombre o correo"]';
    api.delays.set('lento', 1200);
    await field(customerSearch, 'lento');
    await until('búsqueda lenta en vuelo', () => requested('/clientes', p => p.q === 'lento'));
    await field(customerSearch, 'Cliente API 18');
    await see('main table', 'Cliente API 18');
    await until('solicitud anterior cancelada', () => tab.requests.some(r =>
        r.request.url.includes('q=lento') && tab.canceled.includes(r.requestId)));
    await pause(1100);
    assert(await has('main table', 'Cliente API 18'));
    await field(customerSearch, 'sin-resultados');
    await see('main table', 'No hay resultados.');
    for (const [status, code] of [[500,'ERROR_INTERNO'],[503,'MYSQL_NO_DISPONIBLE']]) {
        api.errors.set('/clientes', [status, code, 'Error de prueba ' + status]);
        await field(customerSearch, 'Cliente API ' + status);
        await see('[role=alert]', 'Error de prueba ' + status);
        assert.equal(await run('document.querySelector("main table")'), null);
        api.errors.delete('/clientes');
        await click('[role=alert] button', 'Reintentar');
        await see('main table', 'No hay resultados.');
    }

    await go('Productos');
    await see('main table', 'Artículo API 8');
    await click('button[aria-label="Más categorías"]');
    await until('última categoría', () => run('!!document.querySelector(' + j('select[aria-label="Categoría"] option[value="23"]') + ')'));
    await field('select[aria-label="Categoría"]', '23');
    await see('main table', 'Artículo API 23');
    await field(query, 'Proveedor API');
    await until('filtros de productos', () => requested('/productos', p => p.id_categoria === '23' && p.q === 'Proveedor API'));

    await go('Sucursales');
    await see('.branch-grid', '0 unidades disponibles');
    await click('.branch-grid button', 'Ver inventario');
    await see('h1', 'Inventario');
    await see('main table', 'Artículo API 8');
    await click(next);
    await see('main table', 'Artículo API 9');
    await field('select[aria-label="Disponibilidad"]', 'bajo');
    await field(query, 'Artículo API 1');
    await see('main table', 'Artículo API 1');
    await until('mismos filtros en inventario', () => ['/inventario', '/inventario/resumen'].every(path =>
        requested(path, p => p.id_sucursal === '1' && p.q === 'Artículo API 1' && p.disponibilidad === 'bajo')));
    await see('.stats', '5');

    await go('Historial', 'Historial de ventas');
    await see('main table', '7 / 1');
    await field('input[aria-label="Buscar folio o cliente"]', '7');
    await field('input[type=date]:first-of-type', '2026-12-01');
    await field('label:has(input[type=date]):last-child input', '2026-12-01');
    await until('fecha final inclusiva convertida', () => requested('/ventas', p => p.folio === '7' && p.hasta === '2026-12-02'));
    await click('button.link', 'Ver detalle', 1);
    await see('[role=dialog]', 'Histórico sucursal 1');
    await click('[role=dialog] button', 'Cerrar');
    api.errors.set('/ventas/1/7', [404,'VENTA_NO_EXISTE','La venta indicada no existe.']);
    await click('button.link', 'Ver detalle', 1);
    await see('[role=dialog] [role=alert]', 'no existe');
    api.errors.delete('/ventas/1/7');
    await click('[role=dialog] [role=alert] button', 'Reintentar');
    await see('[role=dialog]', 'Histórico sucursal 1');

    await go('Auditoría');
    await see('main table', 'cambios_inventario');
    await see('main table', 'eventos_ventas');
    await see('main table', 'Origen');
    await go('Ventas', 'Nueva venta');
    await click('#client-picker-button');
    await see('.client-picker table', 'Cliente API 8');
    await click('.client-picker ' + next);
    await see('.client-picker table', 'Cliente API 9');
    await field('input[aria-label="Buscar cliente"]', 'Cliente API 18');
    await see('.client-picker table', 'Cliente API 18');
    await click('.client-picker button', 'Elegir');
    await see('#client-picker-button', 'Cliente API 18');
    await see('.sale table', 'Artículo API 1');
    await click('.sale table button', 'Agregar');
    await click('.cart-item button[aria-label^="Agregar"]');
    await see('.total', '$0.20');
    await click(next);
    await see('.sale table', 'Artículo API 9');
    await see('.cart-item', 'Artículo API 1');
    tab.dialog(false);
    await field('select[aria-label="Sucursal"]', '2');
    await see('.cart-item', 'Artículo API 1');
    tab.dialog(true);
    await field('select[aria-label="Sucursal"]', '2');
    await see('.sale', 'Carrito vaciado');
    await see('.sale table', 'No hay resultados.');
    assert(await run('document.querySelector(".sale button.primary").disabled'));

    // Primera venta: cambia el stock después de agregar al carrito, se corrige y se registra.
    await field('select[aria-label="Sucursal"]', '1');
    await field('input[aria-label="Buscar producto"]', '1');
    await see('.sale table', 'Artículo API 1');
    await click('.sale table button', 'Agregar');
    await click('.cart-item button[aria-label^="Agregar"]');
    await see('.total', '$0.20');
    api.setStock(1, 1);
    await click('.sale button.primary', 'Confirmar venta');
    await see('[role=dialog]', '$0.20');
    await click('[role=dialog] button.primary', 'Registrar venta');
    await see('.sale .error', 'No existe suficiente inventario');
    await see('.cart-item [role=alert]', 'Stock consultado insuficiente');
    assert.equal(api.confirmed.size, 0);
    await click('.cart-item button[aria-label^="Quitar"]');
    await see('.total', '$0.10');
    api.outcomes.push('inventory-error');
    await click('.sale button.primary', 'Confirmar venta');
    await run(`(() => {
        const button = document.querySelector('[role=dialog] button.primary');
        button.click();
        button.click();
    })()`);
    await see('.sale .success', 'Venta registrada · Folio 101');
    await see('.sale .success', '$0.35');
    await see('.sale .success', 'asíncrona');
    await see('.sale', 'La venta se confirmó. Reintenta');
    assert.equal(api.attempts.length, 2);
    assert.notEqual(api.attempts[0].key, api.attempts[1].key);
    assert.deepEqual(api.attempts[1].body, { id_cliente: 18, id_sucursal: 1, productos: [{ id_producto: 1, cantidad: 1 }] });
    assert.equal(api.confirmed.size, 1);
    api.errors.delete('/inventario');
    await click('.sale .error button', 'Reintentar');
    await until('stock confirmado en la tabla', () => run('document.querySelector(".sale table tbody tr").cells[2].textContent === "0"'));
    await click('.sale .success button', 'Ver detalle de la venta');
    await see('[role=dialog]', 'Venta 101');
    await see('[role=dialog]', '$0.35');
    await click('[role=dialog] button', 'Cerrar');

    // Segunda venta: el servidor confirma pero retiene la respuesta hasta que vence el cliente.
    await field('input[aria-label="Buscar producto"]', '2');
    await see('.sale table', 'Artículo API 2');
    await click('.sale table button', 'Agregar');
    await click('.cart-item button[aria-label^="Agregar"]');
    await see('.total', '$0.20');
    api.outcomes.push('hold');
    await click('.sale button.primary', 'Confirmar venta');
    await click('[role=dialog] button.primary', 'Registrar venta');
    await until('confirmación incierta por timeout', () => has('.sale .error', 'superó el tiempo de espera'), 25000);
    assert.equal(api.confirmed.size, 2);
    assert.equal(api.attempts.length, 3);
    await tab.send('Page.reload');
    await see('.sale .error', 'Confirmación incierta');
    assert.equal(api.attempts.length, 3);
    await click('.sale .error button', 'Reintentar venta original');
    await see('.sale .success', 'Venta recuperada · Folio 102');
    await see('.sale .success', '$0.70');
    assert.deepEqual(api.attempts[2], api.attempts[3]);
    assert.notEqual(api.attempts[1].key, api.attempts[2].key);
    assert.equal(api.confirmed.size, 2);
    assert.equal(await run('sessionStorage.getItem("nexo.venta.pendiente.v1")'), null);
    console.log('Registro, rechazo por stock y recuperación idempotente verificados.');
    await go('Historial', 'Historial de ventas');
    await see('main table', '102 / 1');
    await click('button.link', 'Ver detalle');
    await see('[role=dialog]', 'Venta 102');
    await see('[role=dialog]', '$0.70');
    await go('Sucursales');
    await see('.branch-grid', '240 unidades disponibles');
    await go('Simulador');
    await see('main table', 'resumen-fixture-7');
    await click(next);
    await see('main table', 'resumen-fixture-9');
    await click(prev);
    await see('main table', 'resumen-fixture-0');
    await click('.split button', '10');
    await field('.split select', '10');
    tab.dialog(false);
    await click('.split button.primary.full', 'Ejecutar simulación');
    assert.equal(api.simulations.size, 0);
    tab.dialog(true);
    await run(`(() => {
        const button = document.querySelector('.split button.primary.full');
        button.click();
        button.click();
    })()`);
    await until('ejecución iniciada', () => api.simulations.size === 1);
    const [simId, job] = [...api.simulations][0];
    assert.equal(job.total, 10);
    assert.equal(job.concurrencia, 10);
    const simPath = '/simulaciones/ejecuciones/' + simId;
    Object.assign(job, { estado: 'ejecutando', completadas: 4, exitosas: 3, fallidas: 1, iniciado: '2026-12-01T12:00:00Z' });
    await see('.split', '4 de 10 operaciones completadas');
    assert(await run('document.querySelector(".split button.primary.full").disabled'));
    await go('Monitoreo');
    await see('main', 'Equipos físicos');
    await go('Simulador');
    await see('.split', '4 de 10 operaciones completadas');
    api.errors.set(simPath, [503, 'MONGODB_NO_DISPONIBLE', 'Seguimiento temporalmente no disponible.']);
    await see('.split [role=alert]', 'Seguimiento temporalmente no disponible');
    api.errors.delete(simPath);
    await click('.split button.secondary', 'Reanudar seguimiento');
    await until('sin error de seguimiento', async () => !(await has('.split', 'Seguimiento temporalmente')));
    await tab.send('Page.reload');
    await see('.split', '4 de 10 operaciones completadas');
    const simPosts = () => api.requests.filter(r => r.method === 'POST' && r.path === '/simulaciones/ejecuciones').length;
    assert.equal(simPosts(), 1);
    const simResult = {
        total: 10, exitosas: 8, fallidas: 2, concurrencia: 10, duracion_ms: 400,
        p50_ms: 15, p95_ms: 30, operaciones_por_segundo: 25, ventas_por_segundo: 20, repetidas: 1
    };
    Object.assign(job, { estado: 'finalizada', completadas: 10, exitosas: 8, fallidas: 2,
        finalizado: '2026-12-01T12:00:01Z', resultado: simResult,
        persistencia: { estado: 'almacenado', id_simulacion: 'resumen-nuevo' } });
    api.simulationHistory.unshift({ ...simResult, id_simulacion: 'resumen-nuevo', id_ejecucion: simId, fecha: job.finalizado });
    await see('.split', 'Resumen almacenado.');
    await see('.stats', '30 ms');
    await see('main table', simId);
    assert.equal(simPosts(), 1);
    await go('Monitoreo');
    for (const label of [
        'PC1 · 192.168.3.101', 'PC2 · 192.168.3.102', 'PC3 · 192.168.3.103',
        'MySQL / Group Replication', 'PostgreSQL / Streaming Replication', 'MongoDB / Replica Sets y Sharding',
        'configLab', 'shardA', 'shardB', 'Routers mongos', 'ProxySQL', 'HAProxy', 'Solicitudes HTTP acumuladas',
        'Antigüedad del pendiente más antiguo', 'Último resumen aceptado', '125 ms', '1,500 ms',
        'Desconocido', 'Medición obsoleta'
    ]) await see('main', label);
    const links = await run('[...document.querySelectorAll("main a")].map(a => a.href)');
    assert.equal(links.length, 8);
    assert(links.includes('http://127.0.0.1:3001/d/ventas-infra'));
    assert(links.every(link => link.startsWith('http://127.0.0.1:3001/d/ventas-')));
    const monitorPath = '/monitoreo/resumen';
    const monitorCalls = () => api.requests.filter(r => r.path === monitorPath).length;
    const initialMonitoring = monitorCalls();
    await until('actualización automática de monitoreo', () => monitorCalls() > initialMonitoring, 18000);
    await until('actualización automática completada', () => run('document.querySelector(".heading button").disabled === false'));
    const previousDate = await run('document.querySelector(".stats article:last-child small").textContent');
    const afterAuto = monitorCalls();
    api.errors.set(monitorPath, [503, 'PROMETHEUS_NO_DISPONIBLE', 'Prometheus no responde.']);
    await click('.heading button', 'Actualizar');
    await see('[role=alert]', 'Prometheus no responde');
    await see('[role=alert]', 'Medición obsoleta');
    assert.equal(await run('document.querySelector(".stats article:last-child small").textContent'), previousDate);
    assert.equal(monitorCalls(), afterAuto + 1);
    api.errors.delete(monitorPath);
    await click('[role=alert] button', 'Reintentar');
    await until('monitoreo recuperado', async () => !(await has('main','Prometheus no responde.')));
    assert.equal(monitorCalls(), afterAuto + 2);
    assert(!tab.requests.some(r => r.request.url.includes(':9090/')));
    assert(api.requests.filter(r => r.method === 'POST').every(r => ['/ventas', '/simulaciones/ejecuciones'].includes(r.path)));

    await close(api.server);
    await go('Inicio', 'Resumen general');
    await see('[role=alert]', 'servicio de consultas no está disponible');
    assert(!(await has('main', 'Total de la muestra')));
    await listen(api.server, 3000);
    await click('[role=alert] button', 'Reintentar');
    await see('.stats', '$12.35');
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await click('button[aria-label="Abrir menú"]');
    await go('Clientes');
    await see('main table', 'Cliente API');
    assert(await run('document.querySelector(".shell").scrollWidth <= window.innerWidth'));
    await tab.send('Emulation.clearDeviceMetricsOverride');

    process.env.NEXO_SERVIR_FRONTEND = '1';
    process.env.PORT = '3000';
    const productionRequestIndex = tab.requests.length;
    await tab.send('Page.navigate', { url: 'http://127.0.0.1:3000/nexo/#Inicio' });
    await see('.header-right','Modo API');
    await see('.stats','$12.35');
    assert(tab.requests.slice(productionRequestIndex).some(r => /:3000\/nexo\/assets\/.+\.js$/.test(r.request.url)));
    assert(!tab.requests.slice(productionRequestIndex).some(r => r.request.url.includes('/@vite/')));
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await click('button[aria-label="Abrir menú"]');
    await go('Monitoreo');
    await see('main','Equipos físicos');
    assert(await run('document.querySelector(".shell").scrollWidth <= window.innerWidth'));
    await tab.send('Emulation.clearDeviceMetricsOverride');
    await go('Ventas', 'Nueva venta');
    await click('#client-picker-button');
    await click('.client-picker button', 'Elegir');
    await field('input[aria-label="Buscar producto"]', '2');
    await see('.sale table','Artículo API 2');
    await click('.sale table button', 'Agregar');
    await click('.sale button.primary', 'Confirmar venta');
    await click('[role=dialog] button.primary', 'Registrar venta');
    await see('.sale .success', 'Folio 103');
    assert.equal((await fetch('http://127.0.0.1:3000/api/ruta-ausente')).status, 404);
    assert.equal((await fetch('http://127.0.0.1:3000/nexo/.env')).status, 404);
    console.log('Bundle de producción servido por Express y venta simulada del mismo origen verificados.');

    const count = api.requests.length;
    await stop(dev);
    dev = vite('demo');
    await until('Vite demo', async () => (await fetch(origin)).ok);
    await tab.send('Page.navigate', { url: origin + '/?demo-check=1' });
    await see('.header-right', 'Modo demo');
    await see('h1','Resumen general');
    await go('Ventas', 'Nueva venta');
    await field('.fields label select', '1');
    await click('.sale table button', 'Agregar');
    await click('.sale button.primary', 'Confirmar venta demo');
    await see('.success', 'Venta demo 5004 registrada');
    await go('Historial', 'Historial de ventas');
    await see('main table', '5004 / 1');
    await go('Inventario');
    await see('main table', '119');
    await go('Simulador');
    await click('button.primary', 'Preparar demostración');
    await see('main', 'Configuración preparada');
    await go('Monitoreo');
    await see('main', 'No consultado');
    assert.equal(api.requests.length, count);
    assert.deepEqual(tab.exceptions, []);
    console.log('Chrome API y demo: verificaciones correctas.');
} finally {
    if (tab) {
        try { await tab.send('Browser.close'); } catch { /* Chrome se puede cerrar antes de responder. */ }
        tab.socket.close();
    }
    await stop(chrome);
    await stop(dev);
    await close(api.server);
    if (profile) {
        const generated = await realpath(profile);
        if (dirname(generated) !== await realpath(tmpdir()) || !basename(generated).startsWith('nexo76-chrome-')) {
            throw Error('El perfil temporal está fuera de la carpeta prevista.');
        }
        await rm(generated, { recursive: true, maxRetries: 4, retryDelay: 200 });
    }
}
