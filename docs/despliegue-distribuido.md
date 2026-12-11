# Despliegue distribuido en tres equipos

## Topología y alcance

Este procedimiento conserva el catálogo y la fragmentación vertical en MySQL, las operaciones y el Outbox en PostgreSQL y los eventos en MongoDB. El backend y el simulador se ejecutan en Windows en PC1. Los proxys y las bases se ejecutan en contenedores Linux de Docker Desktop. Prometheus y Grafana residen en PC1.

~~~mermaid
flowchart LR
    R["Huawei AX3 · 192.168.3.1/24"]
    R --- PC1["PC1 · .101 · API, simulador, MySQL 1, ProxySQL, HAProxy, cfg1/a1/b1, Mongos 1, monitoreo"]
    R --- PC2["PC2 · .102 · MySQL 2, pg1, cfg2/a2/b2, Mongos 2, agente"]
    R --- PC3["PC3 · .103 · MySQL 3, pg2, cfg3/a3/b3, agente"]
    PC1 <-->|Group Replication y Replica Sets| PC2
    PC2 <-->|WAL, Group Replication y Replica Sets| PC3
    PC3 <-->|Group Replication y Replica Sets| PC1
~~~

### Puertos y orígenes

IP LAN significa la IPv4 asignada al equipo. Los orígenes de la tabla se refieren a las IP probadas por Windows antes de la traducción NAT. El firewall de cada equipo debe tener el perfil Privado. Cuando un flujo iniciado dentro de Docker falle, comprueba su IP de origen efectiva y autoriza solo esa dirección si corresponde al entorno; mantén la evidencia. Los contenedores también escuchan dentro de su bridge.

| PC | Servicio | Interno TCP | Publicado TCP | Escucha publicada | Origen y finalidad | Firewall |
|---|---|---:|---:|---|---|---|
| 1, 2, 3 | MySQL | 3306 | 3307 | IP LAN | Tres PC para recuperación, ProxySQL y agentes | MySQL, revisar regla previa |
| 1, 2, 3 | MySQL XCom | 33061 | 33061 | IP LAN | Tres PC para comunicación del grupo | MySQL, revisar regla previa |
| 1 | ProxySQL admin / aplicación | 6032 / 6033 | 6032 / 6033 | 127.0.0.1 | Operadores / backend y carga; el agente usa el bridge de MySQL para estadísticas | Local |
| 2, 3 | PostgreSQL | 5433 | 5433 | IP LAN | PC1 vía HAProxy, otro nodo para WAL/rewind y agente local | PostgreSQL, revisar regla previa |
| 1 | HAProxy SQL / métricas | 5432 / 9404 | 15433 / 9404 | 127.0.0.1 | Backend, operador; Prometheus usa el bridge de HAProxy | Local |
| 1, 2, 3 | MongoDB config / shard A / shard B | 27019 / 27118 / 27218 | mismos | IP LAN | Tres PC, réplicas, routers y agentes | MongoMembers |
| 1 | Mongos 1 | 27431 | 27431 | 192.168.3.101 | PC1, API/carga y agente | MongoRouter |
| 2 | Mongos 2 | 27432 | 27432 | 192.168.3.102 | PC1 y PC2, alternativa al primer router y agente | MongoRouter |
| 1, 2, 3 | Agente DB / Windows Exporter | 9469 / 9182 nativo | 9469 / 9182 | IP LAN | PC1, Prometheus | Monitoring |
| 1 | Node.js | 3000 nativo | 3000 | IPv4 de Windows | API desde loopback; métricas desde el Docker local | BackendMetrics |
| 1 | Prometheus / Grafana | 9090 / 3000 | 9090 / 3001 | 127.0.0.1 | Operadores en PC1 | Local |

Conserva ICMPv4 de la LAN. En PowerShell, desde la raíz, revisa las reglas previstas con el primer comando. El segundo requiere elevación y autorización del operador. Actualiza solo reglas con el nombre propio de este despliegue. Las reglas previas más amplias siguen activas hasta que el administrador las revise.

~~~powershell
.\scripts\distributed-host.ps1 -PC $pc -Action Firewall -WhatIf
.\scripts\distributed-host.ps1 -PC $pc -Action Firewall
~~~

### Con Internet y conexión al router

1. Antes de salir de Internet, iguala la revisión de Git en los tres equipos tras la revisión y publicación del equipo. Confirma Windows, PowerShell 5.1 o posterior, Docker Desktop en modo Linux, Compose v2.24.4 o posterior con soporte para !override y Node.js 24 en PC1. Ejecuta en PC1 npm.cmd ci --prefix backend y npm.cmd ci --prefix simulator. Conserva node_modules para el ensayo sin Internet.
2. Revisa las etiquetas con docker image ls. Los roles están fijados a mysql:8.4 y mongo:8.0 en las tres PC, postgres:17 en PC2 y PC3, proxysql/proxysql:3.0.2, prom/prometheus:v3.13.5 y grafana/grafana:12.4.14 en PC1. PC1 ya tiene la imagen ventas-postgresql-proxy-distributed-haproxy:latest. Si se necesita reconstruirla antes de desconectar, ejecuta docker compose --env-file docker/postgresql-distributed/.env -f docker/postgresql-distributed/compose.proxy.yml build haproxy. Su base postgres:17 instala HAProxy desde APT durante la construcción.
3. La imagen ventas-monitor-agent:local se construye en PC1 con docker compose -f monitoring/compose.yml -f monitoring/compose.distributed.yml --profile agent build exporter (usa node:24.11.1-alpine y npm ci). El TAR preparado en PC1 está en monitoring/.env.agent-image.tar, ignorado por Git. Cópialo a PC2 y PC3, comprueba su SHA-256 y ejecuta docker load -i monitoring/.env.agent-image.tar. Para reconstruir el archivo en otro equipo con la imagen disponible, usa docker image save -o monitoring/.env.agent-image.tar ventas-monitor-agent:local. Usa docker save/load también para una imagen faltante. Guarda los IDs y digests usados durante la demostración para comparar revisiones entre PCs.
4. Descarga el MSI amd64 de Windows Exporter desde las [publicaciones oficiales](https://github.com/prometheus-community/windows_exporter/releases) y conserva el mismo instalador y su SHA-256 en los tres equipos. En el asistente, elige la IP LAN de ese equipo y el puerto 9182. Activa cpu, memory, logical_disk, os y system; omite la característica Firewall Exception para aplicar la regla limitada de esta guía. Si ya existe el servicio, verifica la versión, argumentos y alcance de su regla antes de reinstalar. Comprueba Get-Service windows_exporter y el endpoint /metrics.
5. Conecta las tres PC al mismo SSID principal o a puertos LAN del Huawei AX3. Usa la subred 192.168.3.0/24 con gateway 192.168.3.1. Conserva las reservas DHCP o direcciones fijas verificadas de PC1 .101, PC2 .102 y PC3 .103; evita el SSID de invitados, aislamiento de clientes y direcciones duplicadas. Confirma ipconfig en cada PC. Desde cada una ejecuta Test-Connection 192.168.3.1 -Count 2 y repite para las otras dos PC. Después de arrancar cada servicio usa Test-NetConnection -ComputerName <IP> -Port <puerto>. Comprueba también las rutas dentro de los contenedores según cada etapa.
6. En cada equipo abre PowerShell desde la raíz y asigna $pc a 1, 2 o 3. Ejecuta .\scripts\distributed-host.ps1 -PC $pc -Action Check. Revisa imágenes, capacidad Docker, espacio y puertos ocupados. Comprueba con docker network ls/inspect que ninguna red previa intercepte 192.168.3.0/24 o las subredes nuevas.

### Archivos privados

Ejecuta .\scripts\distributed-host.ps1 -PC $pc -Action Prepare. Crea las plantillas privadas faltantes con el rol seleccionado y conserva íntegros los archivos existentes. Los archivos privados se distribuyen por un canal privado, con ACL de lectura limitada a operadores y Docker Desktop cuando corresponda. Compara el SHA-256 del keyfile en cada equipo. El operador genera una vez los secretos faltantes; reutiliza las credenciales MySQL/PostgreSQL establecidas en los .env privados. Si los valores que estuvieron versionados coinciden con credenciales en uso, coordina su rotación antes de exponer los servicios y conserva los valores actuales hasta acordarla. El cambio de plantilla no retira los valores de la historia de Git.

| Destino privado | Equipos | Valores compartidos | Valores por rol |
|---|---|---|---|
| docker/mysql-distributed/.env | 1–3 | IP de las tres PC, MYSQL_GROUP_UUID y contraseñas existentes; conservar las credenciales de los usuarios | NODE_ID 1/2/3 y NODE_IP .101/.102/.103 |
| docker/postgresql-distributed/.env | 1–3 | PG_NODE1_HOST .102, PG_NODE2_HOST .103, PG_CHECK_PASSWORD para HAProxy y nodos; PG_ADMIN_PASSWORD, PG_APP_PASSWORD, PG_REPL_PASSWORD, PG_MONITOR_PASSWORD en los nodos que los necesitan | NODE_IP por equipo, PG_NODE vacío/pg1/pg2, PG_DOCKER_NAT_CIDR opcional, PG_DATA_VOLUME_NAME solo para recuperación |
| docker/postgresql-distributed/.env.state/writer | 1–3 | Inicialmente pg1; cada copia se administra con el procedimiento de autoridad | fenced en el escritor anterior cuando se cerca |
| docker/mongodb-cluster/.env.distributed | 1–3 | DNS, IP de pares, puertos, claves admin/app/carga/diagnóstico/monitoreo | MONGO_LAN_BIND, MONGO_NETWORK_SUBNET sin solapamientos; ejemplo 172.31.71.0/24, .72.0/24, .73.0/24 |
| docker/mongodb-cluster/.env.distributed-key | 1–3 | Los mismos bytes de un keyfile privado de MongoDB | Ruta local; contenedor copia a modo 0400 |
| backend/.env.distributed | 1 | Contraseñas de aplicación de los tres motores y SIMULADOR_API_KEY privada | URLs del perfil Windows |
| monitoring/.env.distributed | 1–3 | Archivos definidos en la plantilla | MONITOR_AGENT_BIND es la IP LAN propia |
| monitoring/.env.agent.json | 1–3 | Desde targets/distributed/pcN.agent.example.json; usa MYSQL_MONITOR_PASSWORD, PG_MONITOR_PASSWORD y MONGO_MONITOR_PASSWORD codificada en URI | Solo targets del rol |
| monitoring/.env.grafana-password | 1 | Contraseña privada de Grafana | Archivo sin BOM; una línea |

Genera un keyfile únicamente si el despliegue carece de él. Con Node.js en PC1 puedes usar este comando que falla si el archivo ya existe y guarda la salida sin mostrarla en consola.

~~~powershell
node -e "require('node:fs').writeFileSync('docker/mongodb-cluster/.env.distributed-key',require('node:crypto').randomBytes(512).toString('base64')+'\n',{flag:'wx'})"
git check-ignore backend/.env.distributed monitoring/.env.agent.json monitoring/.env.grafana-password docker/mysql-distributed/.env docker/postgresql-distributed/.env.state/writer docker/mongodb-cluster/.env.distributed-key
~~~

No captures docker compose config expandido, Docker inspect sin formato, historial de terminal con secretos o URI. Evita guardar TAR y capturas en Git.

## Orden del despliegue

Desde la raíz en cada PC, prepara los argumentos una vez. Detén la secuencia al primer fallo y conserva los volúmenes.

~~~powershell
# Asignar 1, 2 o 3 en el equipo correspondiente.
$pc = 1
$my = 'docker/mysql-distributed/cluster.ps1'
$pg = 'docker/postgresql-distributed/cluster.ps1'
$mo = 'docker/mongodb-cluster/distributed.ps1'
$m = @{ PC=$pc; Project="ventas-mongo-dist-pc$pc"; StaticPeers=$true; EnvFile='docker/mongodb-cluster/.env.distributed' }
& $my Config
& $pg -PC $pc -Action Config
& $mo @m -Action Config
~~~

### 1. MySQL y ProxySQL

- En las tres PC ejecuta & $my Start, espera MySQL y ejecuta & $my Prepare. Comprueba el mismo UUID de grupo y tres UUID de servidor distintos. La etapa de preparación se limita a volúmenes nuevos y prepara la cuenta de recuperación local sin generar GTID. Comprueba el puerto 3307 desde los otros equipos y ejecuta & $my Preflight en los tres contenedores antes de Bootstrap.
- En PC1 ejecuta & $my Verify para comprobar los nombres locales y remotos y ejecuta Bootstrap una sola vez, tras confirmar las tres salidas de Prepare. Exporta un Snapshot en cada equipo, recíbelos en PC1 y pasa las tres rutas con -Snapshots. Los archivos caducan a los 15 minutos; las tres PC deben permanecer sin Group Replication durante esa comprobación. El marcador persistente bloquea otro intento en ese volumen.

  ~~~powershell
  & $my Snapshot | Set-Content -LiteralPath ".env.mysql-recovery-pc$pc.json" -Encoding ASCII
  # En PC1, después de recibir los JSON de PC2 y PC3.
  $snapshots = @('.env.mysql-recovery-pc1.json','.env.mysql-recovery-pc2.json','.env.mysql-recovery-pc3.json')
  & $my Bootstrap -Snapshots $snapshots
  ~~~
- En PC2 y PC3 verifica TCP 33061 de PC1 y ejecuta & $my Join en cada nodo. Ejecuta Verify en los tres y exige la misma vista, 3 ONLINE, un PRIMARY y puertos de recuperación 3307. PC1 tiene mayor peso electoral inicial. El primario real puede cambiar.
- Ejecuta & $my Catalog en el primario real, luego & $my Proxy en PC1. ProxySQL monitoriza la viabilidad, read_only y cola de aplicación para los grupos 10 escritura, 20 respaldo, 30 lectura y 40 fuera de línea. La aplicación usa 6033 y el grupo de escritura. Las cuentas repl/app/monitor se autentican por separado. Las conexiones de recuperación, XCom y los backends del proxy usan TLS con los certificados del motor y sin comprobación de identidad. La cuenta de catálogo tiene SELECT e INSERT para permitir la carga inicial. Comprueba que la cuenta root solo tenga ámbito local si partes de un volumen previamente inicializado.
- En PC1, con el grupo íntegro, ejecuta & $my Seed. En cada PC ejecuta & $my Integrity con escrituras pausadas, espera que converjan los GTID de Verify y compara los checksums. El seed espera 1000 categorías, 1000 proveedores, 22000 clientes, 22000 contactos y 8000 productos; total 54000. Si hay carga parcial o conteos distintos revisa antes de reintentar.

Cada nombre mysql-N.gr.test resuelve a la interfaz del propio contenedor en su PC y a .101, .102 o .103 en los demás. Docker publica TCP 33061 hacia esa interfaz. La recuperación usa DEFAULT: report_host y report_port anuncian la IP LAN y TCP 3307. Una lista explícita de endpoints exigiría direcciones locales del servidor MySQL, una condición que la IP Windows no cumple. XCom conserva un puerto dedicado y su allowlist permite las tres IP LAN, la dirección y el gateway del bridge. Si se observa otro origen NAT legítimo, ajusta MYSQL_GR_IP_ALLOWLIST con las cinco direcciones previstas más esa IP exacta y coordina el cambio antes de formar el grupo. Se descartó usar la IP Windows para el bind de XCom porque no está asignada dentro del contenedor. La pila MYSQL comparte el listener SQL y exige direcciones de escucha válidas, por lo que requeriría reevaluar el diseño de puertos. Host networking de Docker Desktop tampoco asigna directamente IP Windows a procesos Linux. Valida las rutas y la vista anunciada antes de cargar. [Direcciones XCom](https://dev.mysql.com/doc/refman/8.4/en/group-replication-configuring-instances.html) · [Recuperación](https://dev.mysql.com/doc/refman/8.4/en/group-replication-distributed-recovery-connections.html) · [ProxySQL](https://proxysql.com/documentation/group-replication-configuration/)

Para probar elección, pausa carga, identifica el primario y ejecuta & $my Leave en ese equipo para retirar su membresía dejando la instancia y, en PC1, ProxySQL en ejecución. Verifica nuevo primario y retorno de escrituras por 6033. Incorpora el nodo mediante Join. Si se detiene todo el grupo, inicia instancias en las tres PC con Start, mantén clientes detenidos y confirma que todas están OFFLINE. En cada PC exporta & $my Snapshot | Set-Content .env.mysql-recovery-pcN.json -Encoding ASCII. Reúne los tres JSON actuales y ejecuta Recover -Snapshots con sus tres rutas en un único candidato. El script exige que su GTID ejecutado cubra los ejecutados y recibidos de todos. Luego usa Join en los otros dos. Si faltan binlogs, hay divergencia o no hay candidato completo, conserva los datos y procede con un respaldo o restauración aprobada. Con pérdida de mayoría no uses bootstrap ni fuerces membresía. ProxySQL es un punto único en PC1.

### 2. PostgreSQL y HAProxy

1. Con el servicio parado, ejecuta & $pg -PC $pc -Action AuthorizeInitial en las tres PC. Usa un volumen nuevo para la primera instalación. La autoridad inicial es pg1.
2. En PC2 ejecuta & $pg -PC 2 -Action Start y luego Verify. Crea la cuenta de monitoreo con & $pg -PC 2 -Action Monitor después de completar su contraseña. PostgreSQL inicializa el esquema fragmentado por cinco sucursales y el Outbox.
3. En PC3 ejecuta & $pg -PC 3 -Action BaseBackup, luego Start y Verify. Verifica pg1 writable con réplica streaming y pg2 en recuperación, con instrucciones de replicación persistidas. Se usa WAL replica, 128 MiB de retención mínima, 512 MiB de valor objetivo de max_wal_size y comprobaciones de páginas para recuperación. La réplica es asíncrona.
4. En PC1 ejecuta & $pg -PC 1 -Action Start y Verify. El check de HAProxy requiere autoridad local, conexión SCRAM y servidor writable. Consulta /metrics de 127.0.0.1:9404. El puerto de escrituras es 15433.
5. En PC1 selecciona el archivo distribuido con $env:BACKEND_ENV_FILE = (Resolve-Path backend/.env.distributed).Path y ejecuta npm.cmd --prefix backend run seed:postgres. Usa el MySQL cargado y el HAProxy verificado. El seed genera cinco sucursales, 40 000 existencias, 5 000 ventas por defecto y un detalle y movimiento por cada línea generada. Registra los conteos observados y las validaciones del seed. 70 163 es una referencia histórica. Con escrituras pausadas, ejecuta Integrity en PC2 y PC3 y compara particiones, filas y hashes. Las escrituras del seed deben verse también en pg2.

El HBA distribuido delimita app/check a PC1, monitor al host propio y replicación/rewind al otro host PostgreSQL. Si Windows/Docker oculta el origen, identifica el mensaje no pg_hba.conf entry en logs, comprueba que sea el NAT legítimo y configura PG_DOCKER_NAT_CIDR con ese IPv4/32 exacto. Recrea solo el contenedor de ese nodo durante una etapa segura; conserva el volumen. Si varios orígenes legítimos se traducen a una misma IP, aplica el filtrado por IP en Windows antes del NAT. SCRAM autentica clientes; PostgreSQL y MongoDB operan sobre la LAN del laboratorio sin TLS configurado. Verifica permisos del HBA, que ventas_monitor tenga pg_monitor y solo conexión, y que pgrepl tenga REPLICATION sin superuser. El pgadmin de rewind es un usuario privilegiado limitado al par y al origen NAT observado.

#### Conmutación y recuperación PostgreSQL

1. Designa un único operador. Pausa API/simulador. En una conmutación programada compara sent_lsn y replay_lsn con Verify antes de parar. En una falla no planificada registra posible pérdida de WAL asíncrono.
2. En PC1 ejecuta & $pg -PC 1 -Action Stop. En el primario anterior ejecuta Fence y verifica el contenedor parado y el token fenced. Si el equipo es inaccesible exige aislamiento físico verificable y mantenlo fuera de la red hasta cercarlo localmente. Si la condición no puede verificarse, detén el procedimiento.
3. En la réplica ejecuta Promote y confirma que el servidor salga de recuperación, con la autoridad actualizada a sí mismo. En PC1 ejecuta SwitchProxy -Writer pg2 (o pg1 si se conmuta de vuelta). La acción exige que el proxy esté detenido; su configuración de inicio deshabilita al servidor no autorizado.
4. En el antiguo primario cercado, tras un respaldo verificable de su volumen y con el servicio detenido, ejecuta Follow -Writer pg2 y Rewind. Si falla por falta de WAL, conserva el volumen anterior, asigna un PG_DATA_VOLUME_NAME nuevo y vacío y ejecuta BaseBackup. Luego Start y Verify. El archivo de réplica se genera desde el servidor realmente autorizado. Rehabilita API tras verificar ruta de escritura y streaming. Una interfaz obtenida desde una copia antigua del repositorio o una edición manual del token invalida este protocolo.

### 3. MongoDB

En las tres PC ejecuta StartMembers y Preflight con & $mo @m -Action <acción>. PC1 ejecuta InitSets, Health, StartRouter e InitRouter. PC2 ejecuta StartRouter y Preflight. Espera un primario y dos secundarios por cada conjunto. Los alias internos resuelven los miembros locales y compose.lan-hosts.yml asigna los otros miembros a sus IP físicas. Los clientes Windows y los agentes emplean IPv4 LAN. SCRAM y keyfile autentican las conexiones. El script provisiona labAdmin, ventasApp, ventasLoader, ventasDiag y ventasMonitor para sus funciones. El usuario de monitoreo usa MONGO_MONITOR_PASSWORD y el rol de lectura clusterMonitor.

En PC1 crea una copia privada temporal del perfil de backend con MONGO_URI de ventasLoader y ambos routers, sin modificar el perfil de aplicación. Selecciónala mediante BACKEND_ENV_FILE y usa npm.cmd --prefix backend run seed:mongo. La carga conserva mayoría y utiliza PostgreSQL como origen. Para V ventas y D detalles espera 4V documentos de eventos, 4V de auditoría y D de cambios de inventario. Simulaciones y errores se alimentan durante el flujo funcional. Ejecuta seed:mongo -- --verify con el mismo perfil contra ambos routers. Desde PC1 ejecuta Distribute; desde ambas ejecuta Verify y Snapshot y compara SHA-256. Comprueba distribución, enrutamiento, índices únicos y huérfanos según la [guía MongoDB](mongodb-distribuido.md). Los tres conjuntos y las tres colecciones de eventos se distribuyen. simulaciones y errores_sistema conservan su ubicación sin fragmentar.

### 4. Backend y monitoreo

En PC1 selecciona el perfil de aplicación en PowerShell y arranca el backend. Mantén la configuración del simulador en una segunda consola con el mismo perfil.

~~~powershell
$env:BACKEND_ENV_FILE = (Resolve-Path backend/.env.distributed).Path
npm.cmd --prefix backend start
# En otra consola, desde la raíz
Invoke-RestMethod http://127.0.0.1:3000/api/health
'mysql','postgresql','mongodb' | ForEach-Object { Invoke-RestMethod "http://127.0.0.1:3000/api/database/$_" }
~~~

El backend usa ProxySQL y HAProxy por loopback y ambos Mongos por LAN. API_LOCAL_ONLY reserva los endpoints de negocio y diagnóstico a loopback; la excepción /metrics exige la interfaz LAN de PC1 y filtrado por firewall. La versión contenerizada requeriría redes compartidas y nombres de servicio para llegar a los proxys, ningún cambio de esa clase es necesario para este despliegue. El Pool de PostgreSQL y el cliente Mongo recuperan conexiones sin reintentar la venta automáticamente. El simulador mantiene claves de idempotencia y usa la clave privada para la carga de resúmenes.

En cada PC inicia el agente. Solo en PC1 añade el overlay para compartir las redes de ProxySQL y HAProxy y arranca ambos servicios centrales.

~~~powershell
$monitor = @{ PC=$pc; Project="ventas-monitor-dist-pc$pc"; EnvFile='monitoring/.env.distributed' }
& monitoring/lab.ps1 @monitor -Agent -Action Config
& monitoring/lab.ps1 @monitor -Agent -Action Start
# Solo PC1
& monitoring/lab.ps1 @monitor -Action Start
(Invoke-RestMethod http://127.0.0.1:9090/api/v1/targets).data.activeTargets |
    Select-Object @{n='Job';e={$_.labels.job}}, scrapeUrl, health, lastError
$env:GRAFANA_PASSWORD_FILE = (Resolve-Path monitoring/.env.grafana-password).Path
node monitoring/verify.js
~~~

Verifica métricas de cada motor, Outbox, tasas, errores, latencias, CPU, RAM y disco. La administración de ProxySQL se realiza por su CLI dentro del contenedor; el usuario admin está limitado al loopback del propio servicio. El agente de PC1 consulta ProxySQL por su nombre interno y Prometheus consulta HAProxy en su bridge. Las métricas de backend, agentes y Windows se obtienen por IP LAN. Consulta Grafana en http://127.0.0.1:3001. Los volúmenes de Prometheus/Grafana están separados del proyecto local por el nombre Compose. Prometheus retiene 7 días con límite de 1 GB para la TSDB. Amplía el margen de disco para WAL de Prometheus, WAL de PostgreSQL, binlogs y oplogs. [Monitoreo y dashboards](monitoreo.md)

### 5. Pruebas físicas y apagado

- En PC1, tras confirmar que el perfil apunta al despliegue distribuido, ejecuta node simulator/simulador.js 20 1, luego 200 4 y finalmente 2000 8 si hay margen. Conserva el resumen, latencias, throughput y errores. Repite una solicitud con la misma idempotency key y confirma que no duplica la venta; prueba stock insuficiente y una clave repetida con otro contenido. Comprueba inventario, detalle, movimientos y publicación de eventos. Usa node backend/src/seeds/auditarOutbox.js para la auditoría. Evalúa correcciones históricas por separado.
- Prueba elección MySQL, conmutación manual PostgreSQL y caída de cada Mongos. Para MongoDB sigue la sección de [disponibilidad y recuperación](mongodb-distribuido.md#disponibilidad-y-recuperación). Retira un miembro de un conjunto, verifica elección con mayoría, retira un segundo y observa el rechazo de escrituras de mayoría, luego restituye e inspecciona convergencia. Vuelve a comprobar duplicados, huérfanos, índices y huellas después de la recuperación. Usa ventas de prueba y registra qué intentos llegaron a persistir.
- Apagado coordinado. Detén simulador, espera Outbox drenado y detén API. Guarda métricas finales. Para PostgreSQL detén HAProxy, réplica y luego escritor. Para MySQL detén ProxySQL al retirar PC1, y retira cada instancia con Stop; detén al escritor al final si sigue estable. El arranque después de un apagado completo requiere Recover. En MongoDB detén routers primero y luego miembros, con StopRouter/StopMembers. Finalmente detén monitoreo con & monitoring/lab.ps1 @monitor -Agent -Action Stop. Comprueba que los volúmenes se conservan.
- Guarda como evidencia una captura de ipconfig y pruebas TCP por equipo, versiones y digests de imágenes, vistas de los miembros, checksum y conteos, autoridad PostgreSQL y WAL antes y después, distribución y huellas MongoDB, /targets, alertas, métricas del simulador, tiempos de recuperación, CPU/RAM/disco y un registro de las acciones. Omite credenciales, URI privadas, configuraciones expandidas y datos de contacto.

## Recursos

| PC | Límite de contenedores | RAM Docker disponible | Consumo activo orientativo dentro de Docker | CPU lógica |
|---|---:|---:|---:|---:|
| 1 | 3296 MiB | 5423 MiB medidos aprox. | 1.8–3.2 GiB | 4 medidas |
| 2 | 2880 MiB | 7.46 GiB declarados | 1.4–2.6 GiB | 16 declaradas |
| 3 | 2688 MiB | 7.61 GiB declarados | 1.3–2.4 GiB | 12 declaradas |

El total de PC1 incluye 768 MiB de MySQL, 192 MiB de ProxySQL, 96 MiB de HAProxy, 1472 MiB de MongoDB, 256 MiB de Prometheus, 384 MiB de Grafana y 128 MiB de agente. PC2 y PC3 incluyen 512 MiB de PostgreSQL cada una. Cada mongod reserva hasta 0.256 GiB para WiredTiger dentro de su límite. Windows, backend, simulador y Windows Exporter consumen RAM aparte de esos límites; reserva orientativamente 0.3–0.8 GiB para los procesos de la aplicación de PC1 además de Windows y el overhead de Docker. Durante actividad espera 1–3 CPU en PC1 y hasta las 4 disponibles durante picos. MySQL y PostgreSQL tienen límite de 1.5 CPU, los proxys 0.5 CPU y MongoDB/monitoreo compiten por las CPU restantes. Las cifras de uso activo son estimaciones. La capacidad de PC1 permite iniciar por etapas; la carga simultánea requiere medición.

Ejecuta .\scripts\distributed-host.ps1 -PC $pc -Action Pressure al finalizar cada etapa y durante la simulación. Si Windows baja de 1 GiB disponible, supera 90 % de commit o Docker reporta OOM, pausa la carga y registra estadísticas. Si PC1 sigue saturada con carga reducida, aumenta RAM disponible para Docker solo si Windows tiene margen, o propone una redistribución a PC2/PC3 para aprobación previa.

## Requisitos oficiales y validación

Consulta el [informe de preparación y validaciones](validacion-distribuida.md) para las pruebas ejecutadas en PC1 y su resultado.

| Requisito del PDF | Cobertura en el repositorio | Evidencia pendiente |
|---|---|---|
| Tres PC físicas, replicación y recuperación | Roles, Compose, procedimientos y cuentas privadas | Tráfico real, elección, recuperación y resultados de integridad |
| MySQL 5 tablas, 50 000 registros y fragmentación vertical | Cinco tablas, 54 000 previstos; venta consulta clientes y clientes_contacto por la clave común | Carga, checksums y failover por ProxySQL |
| PostgreSQL 5 tablas, 50 000 registros y fragmentación horizontal | Cinco tablas principales más Outbox, ventas por sucursal y seed por encima del mínimo previsto | Conteos, replay, promoción y reincorporación |
| MongoDB 5 colecciones, 50 000 documentos, Replica Sets y sharding | Cinco colecciones, semilla prevista superior al mínimo de 50 000, tres Replica Sets y dos Mongos | Conteos observados, distribución, mayoría, permisos y huérfanos |
| Proceso funcional, simulador, Prometheus y Grafana | Venta y eventos, auditoría, inventario, resúmenes y errores; dashboards y reglas existentes | Demostración integrada, fallas y cargas de 20, 200 y 2000 |
| Entregable y demostración | Guía, bitácora y matriz de evidencias | Capturas, defensa y resultados físicos |

### Revisión de Git

Ejecuta git status --short, git diff --stat y git diff --check. Revisa también los archivos nuevos, que git diff no muestra hasta que estén en el índice. Después de la aprobación, agrega explícitamente los archivos de este trabajo. Excluye el PDF, docker/mysql/, docker/pc1/, docker/pc2/, docker/pc3/, los secretos y los artefactos que se distribuyen fuera de Git.

```powershell
git status --short
git diff --stat
git diff --check
# Solo después de revisar los cambios
git add -u
git add -- backend/.env.distributed.example docker/postgresql-distributed/.gitattributes docker/postgresql-distributed/cluster.ps1 docker/postgresql-distributed/start.sh docs/despliegue-distribuido.md docs/validacion-distribuida.md monitoring/.env.distributed.example monitoring/compose.distributed.yml monitoring/compose.distributed.pc1.yml scripts/distributed-host.ps1
git diff --cached --stat
git diff --cached --check
```