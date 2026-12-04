# Sistema de Ventas e Inventarios

Proyecto final de la materia de Ingeniería de Datos 1.

## Descripción

Aplicación web para administrar productos, clientes, sucursales, inventarios y ventas, utilizando una arquitectura distribuida con tres gestores de bases de datos.

El proyecto contempla fragmentación, replicación, simulación de transacciones y monitoreo de servicios.

## Despliegue distribuido

La [guía de despliegue en tres computadoras](docs/despliegue-distribuido.md) contiene roles, puertos, preparación sin Internet, operación y pruebas físicas.

## Tecnologías

- **Backend:** Node.js y Express.
- **Frontend:** HTML, CSS y JavaScript.
- **Bases de datos:** MySQL, PostgreSQL y MongoDB.
- **Contenedores:** Docker y Docker Compose.
- **Monitoreo:** Prometheus y Grafana.
- **Control de versiones:** Git y GitHub.

## Estructura del proyecto

- `backend/`: API REST y conexiones a las bases de datos.
- `databases/`: scripts de inicialización.
- `docker/`: configuración de contenedores.
- `frontend/`: interfaz web.
- `simulator/`: simulador de transacciones.
- `monitoring/`: configuración de monitoreo.
- `docs/`: documentación técnica.

## Configuración inicial

**Requisitos:**
- Node.js y npm.
- Docker Desktop con Docker Compose.
- Git.

**Instalación:**

1. Clonar el repositorio.
2. Crear `docker/.env` a partir de `docker/.env.example` y configurar las contraseñas.
3. Crear `backend/.env` a partir de `backend/.env.example`, utilizando las mismas contraseñas.
4. Levantar las bases de datos:

   `docker compose -f docker/docker-compose.yml up -d`

5. Instalar las dependencias del backend:

   `cd backend`

   `npm install`

6. Ejecutar el servidor:

   `npm run dev`

El backend estará disponible en `http://localhost:3000`.

## Clúster local de MySQL y ProxySQL en Windows

Usa PowerShell, Docker Desktop en modo de contenedores Linux y las dependencias del backend instaladas con `npm.cmd ci` en `backend/`. Ejecuta los siguientes comandos desde la raíz del repositorio.

### Instalación desde cero

1. Copia `docker/.env.example` a un archivo local, por ejemplo `docker/local-cluster/.env.local`. Genera un valor para `MYSQL_GROUP_UUID` con `[guid]::NewGuid()`. Configura `MYSQL_ROOT_PASSWORD`, `MYSQL_REPL_PASSWORD`, `MYSQL_PASSWORD` (para `ventas_app`), `MYSQL_MONITOR_PASSWORD` y `PROXYSQL_ADMIN_PASSWORD`. Para instalaciones nuevas, usa contraseñas distintas de 12 a 128 caracteres del conjunto `A–Z a–z 0–9 _ ! @ % + = . , -`. Conserva el archivo local para los reinicios.
2. Para ejecutar otro clúster simultáneamente, usa un archivo de entorno, un nombre de proyecto y un UUID distintos. Cambia también los cuatro nombres de contenedor y los cinco puertos publicados en ese archivo. Los puertos siguen enlazados a `127.0.0.1`. Compose crea una red y volúmenes por proyecto. Las variables exportadas en la sesión de PowerShell tienen precedencia sobre el archivo de entorno.
3. Levanta Compose, inicializa y carga los datos.

```powershell
$clusterEnv = 'docker/local-cluster/.env.local'
$clusterProject = 'ventas-mysql-cluster-local'
docker --context desktop-linux compose --project-name $clusterProject --env-file $clusterEnv -f docker/local-cluster/docker-compose.yml up -d
& docker/local-cluster/cluster.ps1 -Action Initialize -EnvFile $clusterEnv -Project $clusterProject
& docker/local-cluster/cluster.ps1 -Action Seed -EnvFile $clusterEnv -Project $clusterProject
& docker/local-cluster/cluster.ps1 -Action Verify -EnvFile $clusterEnv -Project $clusterProject
```

`Initialize` prepara el usuario y canal de recuperación en cada nodo, arranca un solo fundador si los tres volúmenes MySQL carecen de GTID ejecutados y certificados, incorpora los secundarios, aplica el esquema y configura las cuentas y ProxySQL. Puede repetirse con los tres miembros en línea y las mismas credenciales. La configuración administrativa de ProxySQL se aplica al entorno de ejecución y se guarda en su volumen. Durante la primera instalación, el script usa la cuenta de arranque para establecer la contraseña administrativa desde dentro del contenedor. Para administrar ese proxy, ejecuta el cliente dentro de su contenedor.

El Compose local omite la importación de tablas de zonas horarias que realiza la imagen de MySQL al crear un volumen. El catálogo no usa esas tablas y la importación asignaría GTID independientes a los nodos antes de formar el grupo.

`Seed` ejecuta el seed existente a través del puerto de aplicación de ProxySQL solo si las cinco tablas están vacías. Con los 54 000 registros esperados, la acción verifica los datos y finaliza. Si encuentra una carga parcial, se detiene para que se revise el contenido. `Verify` comprueba las vistas del grupo, el escritor de ProxySQL, el acceso de `ventas_app`, los GTID y los conteos y checksums de las cinco tablas. Ejecuta la verificación con las escrituras del catálogo en pausa.

Para usar el clúster desde la API, configura `MYSQL_HOST=127.0.0.1`, `MYSQL_PORT` con el valor de `PROXYSQL_PORT` (6033 por defecto), `MYSQL_USER=ventas_app`, `MYSQL_DATABASE=ventas_catalogo` y la misma `MYSQL_PASSWORD` en el entorno del backend. Mantén la configuración correspondiente a tus instancias de PostgreSQL y MongoDB.

### Reinicio y recuperación

Para apagar el proyecto de forma controlada, usa `stop` con el mismo nombre de proyecto y archivo de entorno. Compose configura 120 s de espera para MySQL. El comando de apagado indica también ese límite de forma explícita. Para levantar el proyecto, usa `start` y ejecuta `Recover`.

```powershell
$composeArgs = @('--context', 'desktop-linux', 'compose', '--project-name', $clusterProject,
    '--env-file', $clusterEnv, '-f', 'docker/local-cluster/docker-compose.yml')
docker @composeArgs stop --timeout 120
docker @composeArgs start
& docker/local-cluster/cluster.ps1 -Action Recover -EnvFile $clusterEnv -Project $clusterProject
& docker/local-cluster/cluster.ps1 -Action Verify -EnvFile $clusterEnv -Project $clusterProject
```

Con dos miembros `ONLINE`, `Recover` reincorpora el tercero iniciado. Si los tres están `OFFLINE`, compara los GTID ejecutados y los recibidos en el canal de aplicación. Solo arranca un fundador si su conjunto combinado incluye los de todos los nodos y espera a que acepte escrituras antes de incorporar los secundarios. Si un arranque anterior dejó un solo miembro `ONLINE`, la recuperación continúa cuando ese nodo se ve a sí mismo como único integrante del grupo y es un primario habilitado para escritura. Si falta un contenedor o el grupo no cumple esas condiciones, revisa el estado antes de reintentar. Para un nodo que ya recibió tráfico, conserva el mismo volumen. Consulta la bitácora para ver el resultado de las pruebas de conmutación.

## Laboratorio local de replicación de PostgreSQL 17

Desde PowerShell y Docker Desktop en modo Linux, copia `docker/postgresql-cluster/.env.example` a `docker/postgresql-cluster/.env.local`. Asigna contraseñas distintas a `PG_ADMIN_PASSWORD`, `PG_APP_PASSWORD`, `PG_REPL_PASSWORD` y `PG_CHECK_PASSWORD`. Usa de 12 a 128 caracteres del conjunto `A–Z a–z 0–9 _ ! @ % + = . , -`. Para ejecutar otro laboratorio, asigna un nombre de proyecto, puertos, subred y directorio `PG_STATE_DIR` exclusivos.

```powershell
$pgEnv = 'docker/postgresql-cluster/.env.local'
$pgProject = 'ventas-pg-repl-local'
$pgArgs = @{ EnvFile = $pgEnv; Project = $pgProject }
& docker/postgresql-cluster/cluster.ps1 @pgArgs -Action Initialize
& docker/postgresql-cluster/cluster.ps1 @pgArgs -Action Verify
```

`Initialize` aplica el esquema existente al primario vacío, crea el secundario con `pg_basebackup -R` y levanta HAProxy. Para cargar el catálogo histórico usa `npm.cmd run seed:postgres` desde `backend/` con un primario vacío. Ajusta en el entorno de ese proceso `POSTGRES_HOST=127.0.0.1`, `POSTGRES_PORT` al valor de `PG_WRITER_PORT`, `POSTGRES_USER=ventas_app`, `POSTGRES_PASSWORD` al valor de `PG_APP_PASSWORD` y `POSTGRES_DATABASE=ventas_operaciones`. Configura también `MYSQL_*` para consultar el catálogo de 8 000 productos. Omite `--reset`. La misma configuración PostgreSQL conecta la API a HAProxy.

Antes de promover, pausa las escrituras para una conmutación planificada y usa `Verify` para esperar el LSN del primario en el secundario. Una caída imprevista puede perder commits aún ausentes del WAL recibido por el secundario. HAProxy comprueba por SQL `pg_is_in_recovery()` y `transaction_read_only` además de la autorización.

**La replicación es asíncrona, la promoción es manual y HAProxy es un punto único de fallo.** Si HAProxy cae, el backend pierde su endpoint aunque el primario siga operativo. El pool registra los fallos de conexiones ociosas. Los errores de consultas y transacciones activas se devuelven al llamador, que decide cómo recuperarse.

```powershell
& docker/postgresql-cluster/cluster.ps1 @pgArgs -Action Promote -Target pg2
& docker/postgresql-cluster/cluster.ps1 @pgArgs -Action Rewind
& docker/postgresql-cluster/cluster.ps1 @pgArgs -Action Verify
& docker/postgresql-cluster/cluster.ps1 @pgArgs -Action Stop
& docker/postgresql-cluster/cluster.ps1 @pgArgs -Action Start
```

`Promote` detiene HAProxy y el escritor anterior, verifica que ese contenedor esté detenido, revoca su autorización, promueve al candidato y reabre el acceso por el mismo puerto. Si se interrumpe después de revocar la autorización, conserva el estado cerrado, comprueba los dos roles y aísla el antiguo primario antes de intervenir. El archivo `writer` puede autorizar solo al nodo que se haya comprobado como primario después de resolver el incidente. Conserva el directorio de autoridad junto con los volúmenes.

`Rewind` reincorpora el antiguo escritor. Si falla por falta de WAL, conserva el volumen y el directorio de autoridad. Mantén el primario actual operativo. En el mismo archivo de entorno, asigna un nombre de volumen nuevo al nodo que será secundario, mediante `PG1_VOLUME` o `PG2_VOLUME`. El nombre debe empezar por el proyecto y un guion bajo. Por ejemplo, usa `PG1_VOLUME=ventas-pg-repl-local_pg1_replacement` si `pg2` es el primario. Ejecuta los comandos con ese archivo de entorno, también en arranques posteriores.

```powershell
& docker/postgresql-cluster/cluster.ps1 @pgArgs -Action Clone
& docker/postgresql-cluster/cluster.ps1 @pgArgs -Action Verify
```

La copia base exige un volumen vacío. Un segundo `Clone` con el mismo volumen de destino es rechazado. `Stop` da hasta 120 s para el cierre y `Start` verifica la réplica y el endpoint. Los resultados de la recuperación y el reinicio están en la [bitácora](docs/bitacora.md).

El laboratorio usa SCRAM-SHA-256, checksums de datos y `wal_log_hints`. Mantiene WAL reciente con `PG_WAL_KEEP_MB`, configura `max_wal_size=512MB` como objetivo de checkpoint y prescinde de slots persistentes. Si se recicla WAL requerido por un nodo ausente, habrá que volver a clonarlo.

Los identificadores lógicos `pg1` y `pg2` representan inicialmente PC2 y PC3. `PG_NODE1_HOST`, `PG_NODE2_HOST` y sus puertos permiten usar DNS o IPv4 accesibles entre equipos. Los tres CIDR se aplican al inicializar `pg_hba.conf`. En un volumen existente, cambiar las reglas requiere actualizar y recargar ese archivo. Si cambia la dirección del primario para una réplica existente, actualiza también su `primary_conninfo` y su archivo de contraseña. El script PowerShell opera en un solo motor Docker. La promoción física requerirá adaptar el aislamiento del escritor y la distribución de la autorización entre equipos.

## Laboratorio de MongoDB 8.0

El Compose tiene dos perfiles. `replica` levanta tres miembros de un Replica Set. `sharded` define dos shards de tres miembros, tres config servers y dos `mongos`. Usa un proyecto y una red distintos para cada perfil. Los datos se conservan en volúmenes por proyecto. La topología completa pasa por un control de capacidad antes de arrancar.

Desde la raíz, copia `docker/mongodb-cluster/.env.example` a un archivo privado como `docker/mongodb-cluster/.env.local`. Completa cuatro contraseñas diferentes de al menos 16 caracteres. Genera un keyFile privado por laboratorio y usa el mismo archivo en todos sus miembros. En Windows puedes generarlo y restringir el acceso con PowerShell:

```powershell
$dir = 'docker/mongodb-cluster'
$key = Join-Path (Resolve-Path $dir).Path '.env.cluster-key'
if (Test-Path -LiteralPath $key) { throw 'Ya existe un keyFile para este laboratorio' }
$bytes = New-Object byte[] 512
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
[IO.File]::WriteAllText($key, ([Convert]::ToBase64String($bytes) + "`n"), [Text.Encoding]::ASCII)
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
icacls $key /inheritance:r /grant:r "${identity}:(F)"
```

Restringe también el acceso al archivo de entorno. Dentro de cada contenedor, el arranque copia el secreto al usuario `mongodb` con modo `0400`. `Initialize` crea los índices antes de aprovisionar la cuenta de aplicación. Usa `ventasApp` para la API, `ventasLoader` para la carga, `ventasDiag` para diagnóstico y `labAdmin` para administrar el laboratorio.

```powershell
$mongoArgs = @{ Mode = 'replica'; Project = 'ventas-mongo-replica-local'; EnvFile = "$dir/.env.local" }
& "$dir/cluster.ps1" @mongoArgs -Action Initialize
& "$dir/cluster.ps1" @mongoArgs -Action Status
& "$dir/cluster.ps1" @mongoArgs -Action Verify
& "$dir/cluster.ps1" @mongoArgs -Action Snapshot
```

Ejecuta `npm.cmd run seed:mongo` desde `backend/` con `MONGO_DATABASE=ventas_eventos` y una URI de `ventasLoader` con `authSource=admin&w=majority`. En el perfil local de tres nodos, `directConnection=true` permite usar el puerto publicado del primario actual. Carga colecciones vacías del laboratorio. El seed lee una instantánea de PostgreSQL y reutiliza el payload del Outbox para los IDs compartidos de `VENTA_CREADA` y `VENTA_REGISTRADA`. Conserva las demás proyecciones históricas, incluido el inventario por producto. El evento transaccional de inventario agrupa productos y tiene otro ID. Para comprobar contenido, conteos e índices después de cargar, ejecuta `npm.cmd run seed:mongo -- --verify` con una URI de lectura y el mismo PostgreSQL. Mantén las escrituras pausadas durante la comprobación.

El publicador exige `w: majority`. En un ID existente lee el documento con confirmación de mayoría y compara el contenido. Ignora el `_id` de MongoDB, el orden de claves y las distintas representaciones de un mismo instante. Un instante distinto, una diferencia de negocio o un campo adicional producen `OUTBOX_CONFLICTO`. El worker registra `estado='conflicto'`, incrementa `intentos` una vez, guarda los campos distintos en `ultimo_error` y continúa con los demás pendientes.

Para auditar datos existentes, configura una conexión de lectura a PostgreSQL y una URI MongoDB con permiso de lectura en las tres colecciones. Ejecuta `node backend/src/seeds/auditarOutbox.js` desde la raíz con las escrituras pausadas para una comparación estable entre motores. El informe incluye conteos por colección, tipo, campo y estado, sin volcar payloads.

### Reconciliación del histórico de MongoDB

`backend/src/seeds/reconciliarOutbox.js` corrige únicamente fechas BSON de `VENTA_CREADA` y `VENTA_REGISTRADA` cuando la fecha es la única diferencia con el payload transaccional de una fila ya procesada. Para los eventos agrupados de inventario ausentes, compara la composición por venta, sucursal y producto con los documentos individuales y con `detalle_venta`. El respaldo vincula el ID del evento agrupado y su payload con los IDs y huellas de los documentos individuales. El histórico conserva una sola representación cuantitativa en MongoDB. Los eventos agrupados nuevos siguen su flujo normal por el Outbox. Para informes de unidades, suma por producto una sola representación de cada venta y sucursal. Si un informe detecta ambas representaciones para la misma venta, revisa la incidencia antes de sumar sus unidades.

1. Con aprobación para el destino, pausa el backend, el simulador y los workers. Prepara y verifica respaldos completos de MongoDB y PostgreSQL. Usa una cuenta PostgreSQL de solo lectura y confirma manualmente el nombre de la base MongoDB. Guarda el manifiesto en un directorio privado fuera del control de versiones. Contiene payloads y documentos completos.
2. Genera el plan con una cuenta MongoDB de lectura que pueda consultar colecciones e índices. El plan registra el nombre de la base y los UUID de las colecciones. El script exige que el archivo sea nuevo.

   ```powershell
   node backend/src/seeds/reconciliarOutbox.js --dry-run --respaldo $rutaPrivada
   Get-FileHash -Algorithm SHA256 -LiteralPath $rutaPrivada
   ```

3. Revisa el manifiesto y aprueba su SHA-256. Si aparecen diferencias fuera del caso histórico, revisa el detalle en el respaldo y genera otro plan después de resolverlas. Un dry-run con diferencias devuelve código 2.
4. Usa una cuenta MongoDB autorizada para actualizar las dos colecciones de fechas. Mantén las escrituras pausadas y ejecuta la aplicación con el hash aprobado en minúsculas.

   ```powershell
   node backend/src/seeds/reconciliarOutbox.js --apply --respaldo $rutaPrivada --sha256 $hashAprobado
   ```

5. Comprueba las actualizaciones y `postgresSinCambios`. Conserva el respaldo y el informe juntos. Ante una interrupción, vuelve a ejecutar el mismo plan con el mismo hash. Una fecha ya aplicada se reconoce por el contenido completo del documento. Si aparece una divergencia nueva, pausa la operación y revísala contra el respaldo. Para revertir un cambio aprobado, recupera la fecha BSON original del respaldo y condiciona la escritura con mayoría al documento reconciliado exacto. Verifica huellas, conteos e índices antes de reanudar el worker.

### Revisión manual de eventos en conflicto

1. Consulta `eventos_pendientes` con `estado='conflicto'`. Revisa `id_evento`, `coleccion`, `payload`, `intentos`, `ultimo_error` y `procesado_en`. Recupera el documento MongoDB correspondiente con lectura de mayoría y verifica el contrato del evento y sus datos de origen. Guarda ambas versiones, sus huellas y la decisión de revisión.
2. Si el original debe corregirse, aplica solo el cambio aprobado con respaldo, escritura de mayoría y una condición sobre el original revisado. Si las dos versiones describen hechos distintos, consulta al responsable del contrato para decidir la identidad del segundo hecho. Conserva el conflicto hasta resolver esa identidad. Para los 1 115 agrupados históricos cubiertos por las proyecciones por producto, conserva el vínculo de trazabilidad del manifiesto y evita republicarlos automáticamente.
3. Si la revisión confirma que el ID y el contenido ya son equivalentes, devuelve solo esa fila a `pendiente` en una transacción. Condiciona el `UPDATE` al ID, estado `conflicto`, payload JSONB, contador de intentos y mensaje observados. Exige una fila afectada, deja `procesado_en=NULL` y conserva el contador y el diagnóstico hasta el intento del worker. Comprueba que el worker marque el evento como `procesado` y que MongoDB conserve una sola copia.

   ```sql
   UPDATE eventos_pendientes
   SET estado = 'pendiente', procesado_en = NULL
   WHERE id_evento = $1 AND coleccion = $2 AND estado = 'conflicto'
     AND payload = $3::jsonb AND intentos = $4
     AND ultimo_error IS NOT DISTINCT FROM $5
   RETURNING id_evento, estado;
   ```

   Ejecuta la consulta parametrizada con los valores del caso revisado. Confirma la transacción si retorna exactamente la fila esperada. Si no retorna una fila, revierte la transacción y vuelve a leer el caso.

La métrica `eventos_pendientes` cuenta la cola elegible. Consulta por separado `SELECT count(*) FROM eventos_pendientes WHERE estado = 'conflicto';` durante la revisión y después de restaurar un respaldo.

Para probar el límite de confirmación del Outbox, configura la URI de `ventasApp` con `w=majority` y el PostgreSQL desechable en `127.0.0.1:27450` con el esquema existente. Ejecuta `node docker/mongodb-cluster/tests/outbox-boundary.js` desde la raíz. La prueba interrumpe un proceso hijo antes de marcar el evento, verifica su reintento, concurrencia y continuidad tras una colisión. Con `--venta` también ejecuta una venta sintética y su reintento usando un catálogo MySQL accesible para lectura. Deja evidencia en el laboratorio y reserva IDs altos en el PostgreSQL desechable.

Para el perfil `sharded`, prepara otro archivo de entorno, keyFile, subred, puertos y proyecto. Tras `Initialize` y la carga a través de `mongos`, usa `Distribute` y `Verify` con las escrituras pausadas. El procedimiento exige documentos propios en ambos shards en cada colección fragmentada y compara huellas. Los rangos se seleccionan sobre el orden real de `id_evento`. `simulaciones` y `errores_sistema` se mantienen sin fragmentar. El perfil completo queda por validar.

`Stop` espera hasta 120 s por contenedor y conserva los volúmenes. Para reiniciar usa `Start`, seguido de `Initialize` y `Verify` con los mismos parámetros. Consulta las [mediciones y los resultados](docs/bitacora.md).

### Capacidad para validar sharding

El perfil dedicado limita los seis miembros de shards a 448 MiB cada uno, los tres Config Servers a 384 MiB cada uno y los dos Mongos a 192 MiB cada uno. Son 4 224 MiB en límites y 768 MiB de reserva, con un mínimo de **4 992 MiB visibles para Docker** antes de sumar otros contenedores.

Revisa `docker info`, `docker stats --no-stream` y los contadores `AvailableMBytes`, `CommittedBytes` y `CommitLimit` de `Win32_PerfFormattedData_PerfOS_Memory`. Para la validación local, arranca un Replica Set a la vez, comprueba su salud y mide antes de agregar el siguiente grupo. Detén el proyecto con `compose stop` si Windows permanece por debajo de 1 GiB de memoria física disponible, si la memoria confirmada se acerca a su límite o si aparece inestabilidad. Conserva los volúmenes.

### Validación pendiente en tres computadoras

La implementación local quedó cerrada con una validación parcial. `configLab` llegó a un primario y dos secundarios. Windows permaneció bajo 1 GiB disponible durante el arranque de `shardA`; los seis contenedores iniciados se apagaron con código 0 y sus volúmenes quedaron intactos. La [bitácora](docs/bitacora.md) detalla el consumo observado y las pruebas pendientes.

La [guía de validación distribuida](docs/mongodb-distribuido.md) contiene los comandos de instalación, configuración, arranque por equipo, carga, pruebas de red, auditoría, fallos, recuperación, apagado e integración. Usa la plantilla `docker/mongodb-cluster/distributed.env.example` y el script `distributed.ps1` para las operaciones de cada host.


| Equipo futuro | Miembros |
|---|---|
| PC1 | `cfg1`, `a1`, `b1`, `router1` |
| PC2 | `cfg2`, `a2`, `b2`, `router2` |
| PC3 | `cfg3`, `a3`, `b3` |

`MONGO_CONFIG_HOSTS`, `MONGO_SHARD_A_HOSTS` y `MONGO_SHARD_B_HOSTS` anuncian nombres DNS estables. El perfil local mantiene los puertos de shards y Config Servers dentro de su red Docker. La superposición distribuida publica los puertos en la interfaz privada de cada equipo y cada invocación de PowerShell opera sobre el motor Docker de ese equipo. La comunicación física, las reglas de red y la configuración de TLS quedan por validar.

## Monitoreo centralizado

El laboratorio de `monitoring/` instala Prometheus en el puerto **9090** y Grafana en el **3001**. Grafana aprovisiona automáticamente el datasource y ocho dashboards. El agente recopila MySQL, ProxySQL, PostgreSQL y MongoDB. HAProxy ofrece su endpoint nativo y Windows Exporter es una fuente opcional por equipo. El backend mantiene `/metrics` y añade disponibilidad de motores, tráfico HTTP, estados de Outbox y resúmenes del simulador.

Consulta la [guía de monitoreo](docs/monitoreo.md) para configurar las cuentas, validar los targets, iniciar por etapas y reproducir las pruebas de falla. Las plantillas distribuidas conservan un Prometheus central que consulta los tres equipos.

## Estado actual

El backend registra ventas e inventario en PostgreSQL, usa el catálogo de MySQL y publica eventos en MongoDB mediante Outbox. El repositorio incluye seeds, un simulador y laboratorios locales de MySQL con ProxySQL y PostgreSQL con HAProxy. La implementación de MongoDB está preparada para validar sharding, disponibilidad e integración en tres computadoras.

## Integrantes

- Tania Paola Garcia Meza
- Lorenzo Antonio Pacheco Leyva
- Maria Fernanda Resendiz Mejia
- Miguel de Jesus Zavala Romo
