# Monitoreo centralizado

El PDF del proyecto exige Prometheus y Grafana para los tres motores distribuidos en una LAN y pruebas controladas de fallas durante la evaluación. Esta fase agrega instrumentación y procedimientos al backend, los laboratorios y el despliegue de tres equipos.

En la validación local se inició Prometheus por separado, se verificó su target propio y se recuperó su historial tras reiniciar. HAProxy sirvió el endpoint nativo en un contenedor aislado, con los dos destinos PostgreSQL detenidos. Grafana inició las migraciones de SQLite y se detuvo al vencer el sondeo de disponibilidad. Su volumen se conservó para continuar. Quedan pendientes el aprovisionamiento comprobado por API, la exportación con los motores activos y la validación integrada. La [bitácora](bitacora.md) detalla cobertura y consumo observado.

## Arquitectura y versiones

```text
MySQL / ProxySQL ─┐
PostgreSQL ───────┼── agente de bases (un proceso por PC) ──┐
MongoDB ──────────┘                                        │
Backend /metrics ──────────────────────────────────────────┼── Prometheus ── Grafana
HAProxy /metrics ──────────────────────────────────────────┤
windows_exporter /metrics ─────────────────────────────────┘
```

| Servicio | Versión | Puerto | Límite inicial |
|---|---|---:|---:|
| Prometheus | `prom/prometheus:v3.13.5` | 9090 | 256 MiB |
| Grafana | `grafana/grafana:12.4.14` | 3001, interno 3000 | 384 MiB |
| Agente de bases | Node `24.11.1-alpine` y drivers fijados por el lockfile del backend | 9469 | 128 MiB por equipo |
| HAProxy | Versión incluida en el laboratorio PostgreSQL. Exportación Prometheus nativa | 19404, interno 9404 | Comparte el límite del proxy |
| Windows Exporter | `0.32.1`, opcional | 9182 | Medir en el host durante el piloto |

Los valores anteriores son topes de contenedor y no son consumo observado. Prometheus conserva 7 días y rota bloques por el límite de 1 GB. Reserva espacio adicional para WAL, Grafana, imágenes y logs. Prometheus y Grafana almacenan datos en sendos volúmenes nombrados por proyecto. Grafana usa SQLite con WAL en su volumen local. El agente reutiliza los drivers MySQL, PostgreSQL y MongoDB del backend y tiene un único endpoint por PC. No instala plugins ni da acceso al socket de Docker. La elección de un agente pequeño permite usar tablas y comandos específicos de las versiones del proyecto y mantener una sola serie por instancia supervisada. [Prometheus 3.13 LTS](https://prometheus.io/download/) · [SQLite y WAL de Grafana](https://grafana.com/docs/grafana/latest/setup-grafana/configure-grafana/#wal)

## Inicio local por etapas

Desde la raíz del repositorio, con Docker Desktop activo y sin los clústeres completos. Verifica puertos con `Get-NetTCPConnection -LocalPort 9090,3001,9469 -State Listen`. Usa un nombre de proyecto dedicado. Si personalizas los archivos, conserva las rutas de ejemplo como referencia.

```powershell
Copy-Item monitoring/.env.example monitoring/.env.local
$secret = Join-Path (Resolve-Path monitoring).Path '.env.grafana-password'
if (!(Test-Path $secret)) {
    [IO.File]::WriteAllText($secret, [guid]::NewGuid().ToString('N'))
}
# Restringe el acceso al archivo al usuario que inicia el laboratorio.
$m = @{ Project = 'ventas-monitor-local'; EnvFile = 'monitoring/.env.local' }
& monitoring/lab.ps1 @m -Action Config
& monitoring/lab.ps1 @m -Action Validate
& monitoring/lab.ps1 @m -Action Start
# En otra terminal, durante las pruebas
& monitoring/lab.ps1 @m -Action Watch
```

En el primer arranque, accede a `http://127.0.0.1:9090/targets` y `http://127.0.0.1:3001`. El primer inicio de Grafana puede tardar mientras migra SQLite. Si el puerto aún no responde, revisa si avanzan las migraciones con `docker compose logs grafana`. Inicia sesión en Grafana como `admin` con la contraseña privada. El secreto inicial solo se aplica cuando Grafana crea su base local. Los ocho paneles de control están en la carpeta **Sistema de Ventas e Inventarios**. Prometheus busca el backend local en `host.docker.internal:3000`. Mantén otros targets deshabilitados hasta arrancar su servicio.

Para habilitar agentes localmente, crea un directorio privado `monitoring/.env.targets` y copia los cuatro JSON de `targets/local`. Usa `MONITOR_DISCOVERY_DIR=./.env.targets`. Cada archivo de Prometheus es una lista de objetos con `targets` y `labels`. Los sufijos válidos son `.backend.json`, `.agent.json`, `.haproxy.json` y `.windows.json`. Una lista vacía deshabilita esa fuente. Para el agente Compose en el mismo proyecto, pon `exporter:9469` en el archivo `.agent.json`, crea `monitoring/.env.agent.json` con el esquema de las plantillas y ejecuta `& monitoring/lab.ps1 @m -Action Start -Agent`. Compose construye el agente desde el lockfile. Alternativamente ejecuta el mismo agente en Windows, tras `npm.cmd ci --prefix backend`, con:

```powershell
$env:MONITOR_TARGETS_FILE = (Resolve-Path monitoring/.env.agent.json).Path
$env:MONITOR_EXPORTER_HOST = '127.0.0.1'
node monitoring/exporter/server.js
```

Si Docker necesita acceder al agente Windows, usa una interfaz accesible desde ese Docker y limita el acceso por firewall; valida desde Prometheus antes de probar alertas. La publicación de puertos de Docker puede comportarse distinto al acceso desde el host. Los valores `MONITOR_BIND` y `GRAFANA_BIND` enlazan las interfaces por separado. En local se mantienen en loopback.

### Seguridad y fuentes por motor

Crea cuentas dedicadas en destinos de laboratorio o ya autorizados. Escribe contraseñas en archivos privados con ACL del operador, fuera del índice. La configuración del agente solo admite targets declarados y no obtiene destinos de parámetros HTTP. Su endpoint contiene telemetría sin autenticación HTTP, por lo que se expone únicamente a Prometheus.

- **MySQL 8.4.** Crea `'ventas_monitor'@'<origen_autorizado>'` con contraseña privada. Concede `SELECT` a `performance_schema.global_status` y, en cada miembro de Group Replication, a `performance_schema.replication_group_members` y `performance_schema.replication_group_member_stats`. Ejecuta `SHOW GRANTS` para confirmar. El agente lee conexiones, hilos, consultas, transacciones explícitas, tráfico, errores, solo lectura, roles, ONLINE y colas de certificación y aplicación. La cola mide transacciones, no segundos. `Com_commit` y `Com_rollback` cuentan esos comandos y no equivalen al total de transacciones implícitas. Configura `group: true` y un `set` común para los tres miembros.
- **ProxySQL 3.0.2.** Usa la cuenta de estadísticas configurada con `admin-stats_credentials`, nunca la administrativa. Desde una sesión administrativa privada agrega un par `ventas_monitor:<secreto>` a dicha lista preservando los pares existentes, y ejecuta `LOAD ADMIN VARIABLES TO RUNTIME` y `SAVE ADMIN VARIABLES TO DISK` en el laboratorio autorizado. Valida con el usuario nuevo `SELECT hostgroup,status,ConnUsed,ConnFree,ConnERR FROM stats_mysql_connection_pool`. El agente agrega ONLINE, conexiones y errores por hostgroup, con cardinalidad acotada y sin instalar otro exportador. Restringe 6032 al agente y al administrador; evita publicar el puerto en toda la LAN. [Interfaz y estadísticas de ProxySQL](https://proxysql.com/documentation/the-admin-schemas/stats/stats-mysql/)
- **PostgreSQL 17.** Crea un LOGIN dedicado sin privilegios de escritura, concede `CONNECT` sobre la base supervisada y `GRANT pg_monitor TO ventas_monitor` en el primario. Autoriza su origen mediante `pg_hba.conf` según el procedimiento del laboratorio. El agente informa actividad en curso y bloqueada, transacciones, deadlocks, caché, tamaño, recuperación y receptor WAL. El retraso de bytes significa recibido menos reproducido en un standby o WAL actual menos WAL reproducido en el primario. El tiempo de `replay_lag` se omite cuando PostgreSQL no lo informa; en reposo puede ser `NULL`. El número de consultas ejecutadas por sentencia requeriría `pg_stat_statements`, que no se cambia en esta fase. Identifica ambos miembros con el mismo `set`. [Roles predefinidos de PostgreSQL 17](https://www.postgresql.org/docs/17/predefined-roles.html) · [Vistas de estadísticas](https://www.postgresql.org/docs/17/monitoring-stats.html)
- **HAProxy.** Usa `monitoring/haproxy.override.yml` como segundo `-f` al iniciar el HAProxy del laboratorio PostgreSQL. Considera esa publicación para la fase de despliegue general. El binario necesita la capacidad `PROMEX`, comprobable con `haproxy -vv` y `haproxy -c -f /etc/haproxy/haproxy.cfg` dentro de su contenedor. El usuario del proxy y sus checks del escritor conservan su configuración. El indicador observado es el estado real del servidor en el backend `postgres_writer`. [Endpoint nativo de HAProxy](https://www.haproxy.com/documentation/haproxy-configuration-tutorials/alerts-and-monitoring/prometheus/)
- **MongoDB 8.0.** Crea el usuario `ventasMonitor` en `admin` con `clusterMonitor` para `serverStatus` y `replSetGetStatus`. Para consultar cada shard directamente, crea el usuario en el primario de ese Replica Set, mediante administración de ese shard, y deja que replique. Para Mongos crea la cuenta de clúster usando un router. Si `listShards` o distribución requieren permisos adicionales, crea un rol específico en `admin` con `resource: {cluster: true}` y únicamente `actions: ['listShards', 'shardedDataDistribution']`, y asígnalo a la cuenta de router. Mantén `distribution: false` o ausente hasta autorizar la operación. El modo `replica` consulta un solo miembro explícito con `directConnection` y comprueba su `set`. Compara el `optimeDate` del secundario con el del primario observado. Los Config Servers usan `configLab`; los shards, `shardA` y `shardB`; los routers, `mongos`. La distribución usa documentos propios y huérfanos por colección, con un filtro de namespaces conocido. El número de shards registrados por sí solo no indica disponibilidad ni distribución. [Roles de MongoDB 8.0](https://www.mongodb.com/docs/v8.0/reference/built-in-roles/) · [Distribución MongoDB 8.0](https://www.mongodb.com/docs/v8.0/reference/operator/aggregation/shardeddatadistribution/)
- **Windows.** Tras autorización en cada equipo, descarga `windows_exporter` 0.32.1 del proyecto oficial, verifica el hash de la publicación y ejecuta manualmente el binario con `--collectors.enabled=cpu,memory,logical_disk --web.listen-address=<IPv4_LAN>:9182` o aprovisiona el servicio con una cuenta de privilegios reducidos. Habilita solo el acceso desde Prometheus. CPU, RAM disponible, memoria confirmada y discos provienen del host Windows. `docker stats` e `inspect` son evidencia manual de contenedores Linux, no una medida del host. Esta configuración no instala un colector para la VM de Docker o WSL. [Windows Exporter y permisos](https://github.com/prometheus-community/windows_exporter/tree/v0.32.1)

## Dashboards y alertas

| Dashboard | Indicadores |
|---|---|
| Vista general | Disponibilidad HTTP y de motores, ventas, estados Outbox |
| MySQL y Group Replication | Consultas, conexiones, roles, colas, ProxySQL |
| PostgreSQL y Streaming Replication | Conexiones activas o bloqueadas, transacciones, tamaño, WAL, HAProxy |
| MongoDB, Replica Sets y sharding | Roles, miembros, retraso, memoria residente, operaciones, documentos |
| Backend, ventas y rendimiento | HTTP 2xx/4xx/5xx, latencias, ventas por resultado, conexiones |
| Outbox y consistencia de eventos | Pendientes, procesados y conflictos en PostgreSQL, intentos, reintentos y edad |
| Simulador | Totales acumulados desde el arranque de API y métricas de la última ejecución |
| Disponibilidad e infraestructura | Endpoints, módulos, CPU, RAM y disco Windows, recolección y proceso Prometheus |

En los paneles de disponibilidad, **0** es un fallo observado y **Sin datos** indica una serie ausente. Un endpoint agente puede estar UP mientras un motor esté caído o un módulo carezca de privilegios. Los dashboards no sustituyen series ausentes por cero. Los histogramas de backend usan segundos y representan la ventana seleccionada. La etiqueta HTTP de ruta se limita al conjunto conocido y agrupa las demás en `other`. Las métricas de venta conservan sus nombres y resultados, entre ellos `ok`, `repetida`, `conflicto`, `sin_stock`, `validacion` y `error`.

Los conteos Outbox son de la última lectura y la antigüedad se mide desde `creado_en`. La serie de reintentos cuenta intentos automáticos con fallos previos y los conflictos quedan fuera de ellos. Los contadores de intentos miden resultados observados en el worker antes del commit de PostgreSQL. El histograma mide el ciclo completo. Los resúmenes del simulador se registran al persistirse. Las series de última ejecución corresponden al proceso API que recibió el resumen; se reinician con él. P50 y P95 son los del resumen, no percentiles que se puedan sumar entre procesos. Si el simulador se reenvía como resumen nuevo, se contabiliza otra recepción. Las colecciones conservan su persistencia habitual.

Edita `monitoring/prometheus/rules.yml` y verifica con `lab.ps1 -Action Validate` antes de reiniciar Prometheus. Los umbrales iniciales agrupan:

- **Disponibilidad.** 1 min de caída de endpoint, motor o primario evita alertar por un único scrape. Se vigilan módulos incompletos persistentemente. Para replicación degradada se esperan tres miembros MySQL y MongoDB y un standby PostgreSQL; ausencia de series requiere revisar /targets o el agente.
- **Replicación.** 100 transacciones MySQL en cola, 16 MiB de WAL o 30 s de retraso temporal durante 2 min son señales iniciales de acumulación. Dos shards registrados y 5 min sin limpiar huérfanos separan pérdidas persistentes de una migración breve.
- **Backend y Outbox.** Más de cinco respuestas 5xx en 5 min, P95 de ventas superior a 1 s con tráfico, más de 100 pendientes o edad superior a 5 min. Un conflicto activa su propia alerta en 30 s mientras la instantánea sea válida.
- **Windows.** Menos de 1 GiB disponible o más de 90 % de memoria confirmada durante 1 min. Más de 90 % de CPU o menos de 10 % de espacio libre durante 5 min. Ajusta valores con la línea base real del equipo.

## Pruebas y recuperación

```powershell
node monitoring/tests/smoke.js
node monitoring/verify.js --static
$env:GRAFANA_PASSWORD_FILE = (Resolve-Path monitoring/.env.grafana-password).Path
node monitoring/verify.js
```

El verificador comprueba el datasource, los ocho dashboards aprovisionados, el target propio y la ejecución de todas las expresiones PromQL. Los dashboards con fuentes sin montar pueden devolver un vector vacío. `promtool test rules rules.test.yml` desde `monitoring/prometheus` prueba transiciones de alertas con entradas unitarias. El laboratorio no requiere un Alertmanager.

Para automatizar la prueba de alerta HTTP, apunta temporalmente el archivo `.backend.json` a `host.docker.internal:3099` y ejecuta `monitoring/tests/alert-smoke.ps1`. En Windows Docker Desktop, indica con `-HttpBind` la interfaz accesible desde Docker si loopback queda aislado y restringe ese puerto de prueba a la red autorizada. El script inicia una API de prueba con conexiones deshabilitadas, la detiene y la vuelve a iniciar. Comprueba el estado `firing` y su resolución antes de apagar la API de prueba. Restaura el target original al terminar.

Para una prueba operativa, habilita un backend de laboratorio en el archivo de targets. Confirma `up{job="backend"} == 1`. Detén únicamente ese backend, observa `pending` y `firing` para `ServicioNoDisponible` en `/alerts` y restáuralo después de observar la alarma. Espera un scrape correcto y la resolución. Para cada motor en una prueba individual, valida `ventas_exporter_target_up == 1` y los módulos esperados; detén ese motor aislado y exige un 0 de motor con agente UP. Tras recuperarlo, compara los mismos paneles. Para HAProxy verifica el escritor mediante `haproxy_server_status` al hacer failover en el laboratorio; para ProxySQL compara los hostgroups con su vista de estadísticas. Prueba una ejecución mínima de simulador y una venta identificable con estados Outbox consultados en PostgreSQL. Si ejercitas el estado conflicto, usa una copia de prueba y conserva evidencia. Para MongoDB usa primero los miembros del perfil de Replica Set local solo si cabe y reserva las métricas de Config Servers, shards, Mongos, distribución y fallas para las tres PC.

Para probar un solo motor sin reutilizar datos, `monitoring/tests/compose.yml` declara volúmenes propios y perfiles excluidos del arranque por omisión. Inyecta en la sesión las credenciales efímeras `MONITOR_TEST_MYSQL_PASSWORD`, `MONITOR_TEST_PG_PASSWORD` o `MONITOR_TEST_MONGO_PASSWORD` para el motor elegido. Arranca uno por vez con `docker compose -p ventas-monitor-fixture -f monitoring/tests/compose.yml up -d MOTOR`, usando `mysql`, `postgresql` o `mongodb`. Conecta con la cuenta administrativa dentro del contenedor, crea la cuenta restringida descrita arriba y configura el agente Windows para leer loopback en 33306, 35432 o 37017 respectivamente. MongoDB de este archivo es standalone y se declara con `mode: "standalone"`, sin esperar métricas de replicación. MySQL standalone prescinde de `group`. Antes de cambiar de motor, usa `docker compose -p ventas-monitor-fixture -f monitoring/tests/compose.yml stop -t 60 MOTOR`. Vigila memoria y OOM, y conserva los volúmenes.

Si /targets falla, comprueba conectividad desde la red de Prometheus y el sufijo del JSON. Si un módulo aparece a 0, valida el comando SQL o MongoDB con la cuenta supervisora. Si no hay dashboards, revisa montajes de provisioning y `docker compose logs grafana` en privado. Para reiniciar, `& monitoring/lab.ps1 @m -Action Stop`, revisa `Inventory` y vuelve a iniciar con el mismo proyecto. Los volúmenes deben conservarse y las series históricas seguir consultables. Si Windows se mantiene bajo 1 GiB disponible, la memoria confirmada se aproxima al límite o aparece OOM, la acción `Watch` detiene solo ese proyecto. Mide con `Inventory` al agregar cualquier motor aislado.

## Tres computadoras

- **PC1.** Ubicación propuesta de Prometheus y Grafana. Agente para MySQL, ProxySQL, PostgreSQL, `cfg1`, `a1`, `b1` y `router1`. HAProxy se scrapea por su endpoint nativo.
- **PC2.** Agente para MySQL, PostgreSQL, `cfg2`, `a2`, `b2` y `router2`.
- **PC3.** Agente para MySQL, `cfg3`, `a3` y `b3`.
- Los tres pueden ejecutar Windows Exporter. Usa nombres o IPv4 privadas reales al llenar las plantillas `targets/distributed`. Copia los cuatro archivos de discovery a un directorio privado del host central y apunta `MONITOR_DISCOVERY_DIR` a él. Copia el `pcN.agent.example.json` correspondiente a `.env.agent.json` y sustituye todos los secretos y direcciones. Las plantillas MongoDB siguen la [guía distribuida de MongoDB](mongodb-distribuido.md). Confirma las asignaciones definitivas de MySQL y PostgreSQL en la fase general.
- Limita los puertos TCP 9469, 9182, 19404 y 3000 de los targets a la IP de Prometheus. Restringe 3001 a operadores; conserva 9090 en loopback a menos que se autorice otro acceso. Mantén los puertos de base entre agentes, miembros y clientes autorizados. Los Compose previos que publican solo en loopback se integrarán por interfaz privada o red compartida en esa fase. Si un agente está en el mismo host, puedes aprovechar el acceso local con Node y evitar publicar un puerto directo del motor a la LAN.
- Orden recomendado. Configura red, DNS/firewall y credenciales. Arranca y verifica los motores y proxies. Arranca cada agente y Windows Exporter. Habilita targets uno a uno al lanzar el recolector central. Consulta /targets, los dashboards y las alertas. Documenta CPU, memoria, disco, errores, failover y recuperación con la línea base obtenida.
