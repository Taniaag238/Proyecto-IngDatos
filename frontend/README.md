# Nexo · Ventas e inventarios

Desde el repositorio, ejecuta `npm.cmd ci --prefix frontend` y `npm.cmd --prefix frontend run dev`.
Abre `http://127.0.0.1:5173`. El modo predeterminado es API. Vite reenvía `/api` a
`http://127.0.0.1:3000` en desarrollo. En producción, sirve el frontend y la API desde el mismo origen.

Para abrir el modo demo sin API, usa `$env:VITE_DATA_MODE='demo'` antes de iniciar Vite. También puedes
copiar `.env.example` a `.env.local` y seleccionar el modo. Reinicia Vite después de cambiarlo.
Las variables `VITE_*` son públicas.

- Compilación: `npm.cmd --prefix frontend run build`
- Pruebas: `npm.cmd --prefix frontend test`
- Prueba de interfaz en Windows con Chrome: compila primero y ejecuta `node frontend/test/browser-check.js` desde el repositorio, con los puertos 3000 y 5173 libres.

En modo API se pueden registrar ventas mediante el proxy local. Usa `http://127.0.0.1:5173` en desarrollo
o `http://127.0.0.1:4173` en vista previa. Si el resultado es incierto, usa **Reintentar venta original**
para conservar la clave y el cuerpo. Una recarga no reenvía la venta automáticamente.
El simulador API registra ventas y modifica existencias. Solicita confirmación antes de iniciar y
permite retomar el seguimiento, sin cancelar ni volver a enviar la carga al recargar. El backend
mantiene el estado reciente en memoria y publica los resúmenes en MongoDB.
Monitoreo consulta Prometheus a través de la API. El servidor usa `http://127.0.0.1:9090` por defecto
y admite otro puerto en loopback mediante `NEXO_PROMETHEUS_URL`. Los enlaces a Grafana usan la sesión
existente de `http://127.0.0.1:3001`.

## Arranque definitivo en PC1

Con los motores y proxies verificados, ejecuta desde la raíz de la copia completa del repositorio:

```powershell
npm.cmd --prefix backend ci --omit=dev
npm.cmd --prefix frontend ci --include=dev
npm.cmd --prefix simulator ci --omit=dev
$env:VITE_DATA_MODE = 'api'
$env:VITE_API_URL = '/api'
npm.cmd --prefix frontend run build
$env:BACKEND_ENV_FILE = (Resolve-Path backend/.env.distributed).Path
$env:NEXO_SERVIR_FRONTEND = '1'
$env:NODE_ENV = 'production'
node backend/server.js
```

Abre `http://127.0.0.1:3000/nexo/`. En otra consola comprueba `/api/health` y las sondas de los
tres motores antes de registrar ventas. Grafana está en `http://127.0.0.1:3001`.
Para detener Express, espera a que concluya cualquier simulación y se drene el outbox, y usa Ctrl+C
en su consola. Se puede usar Vite en desarrollo con el mismo contrato de API.
El modo demo trabaja en memoria y se reinicia al recargar.
