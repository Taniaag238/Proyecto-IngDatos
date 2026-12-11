# Validación distribuida de MongoDB 8.0

La implementación local quedó cerrada tras la validación parcial del 1 de diciembre de 2026. El clúster físico, la distribución de datos y la tolerancia a fallos se validarán en una LAN privada usando datos de laboratorio. La bitácora registra el arranque local de `configLab` y el apagado anticipado al caer Windows por debajo de 1 GiB disponible.

## Equipos, nombres y puertos

Usa registros A del DNS de la LAN o la superposición de direcciones estáticas descrita abajo. Asocia cada nombre con la IPv4 real de su equipo. El sufijo `mongo.test` es un ejemplo reservado para pruebas. Si el equipo usa otro, cambia `MONGO_DNS_SUFFIX` y las tres listas `*_HOSTS` por igual en todas las copias del entorno.

| PC | Servicios y direcciones anunciadas | Límite de contenedores | Mínimo visible para Docker |
|---|---|---:|---:|
| 1 | `cfg1.mongo.test:27019`, `a1.mongo.test:27118`, `b1.mongo.test:27218`, `router1.mongo.test:27431` | 1 472 MiB | 2 240 MiB |
| 2 | `cfg2.mongo.test:27019`, `a2.mongo.test:27118`, `b2.mongo.test:27218`, `router2.mongo.test:27432` | 1 472 MiB | 2 240 MiB |
| 3 | `cfg3.mongo.test:27019`, `a3.mongo.test:27118`, `b3.mongo.test:27218` | 1 280 MiB | 2 048 MiB |

- Los puertos internos y publicados coinciden. Dentro de la red Compose de cada PC, los alias apuntan al contenedor local. En los otros equipos, el DNS de la LAN apunta al puerto publicado. Desde cada contenedor debe funcionar la resolución de los nueve nombres de miembros. Una entrada en el archivo hosts de Windows por sí sola no garantiza resolución en Docker.
- Abre TCP 27019, 27118 y 27218 solo entre las tres IP privadas de los equipos y desde el puesto de pruebas autorizado para consultar `hello`. Abre 27431 y 27432 solo desde los clientes y operadores autorizados. El backend, el seed y el simulador operan a través de los routers o la API. El tráfico directo a miembros se usa para replicación y diagnosis. La configuración exige una IPv4 concreta en `MONGO_LAN_BIND`; queda pendiente comprobar que Docker Desktop la publique y que las reglas de firewall sean efectivas en los tres equipos.
- Cada Replica Set anuncia sus tres DNS estables, uno por computadora. `configLab` es dedicado a configuración. Los dos Mongos comparten su lista. Los shards se registran como `shardA` y `shardB`. Los eventos se fragmentan por rango único de `id_evento`; las otras dos colecciones quedan sin fragmentar.
- Usa Docker con contenedores Linux y Compose 2.24.4 o posterior para la superposición con `!override`. Instala Node.js 24 en el puesto de pruebas; usa `npm.cmd ci --prefix backend` y `npm.cmd ci --prefix simulator` desde la raíz. Usa el mismo código y la misma imagen MongoDB 8.0 en los tres equipos. Ejecuta `docker pull mongo:8.0` y compara con `docker image inspect mongo:8.0 --format '{{json .RepoDigests}}'` antes de arrancar.
- El mínimo Docker incluye 768 MiB de reserva por equipo. Suma el consumo y los límites de PostgreSQL, MySQL, backend y otros servicios que compartan el host. Para planificar el inicio con el host en reposo, reserva además 1 GiB de RAM física libre después del consumo previsto. Mide memoria disponible y confirmada, disco y OOM en cada etapa con `Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory`, `Get-PSDrive -PSProvider FileSystem`, `docker stats --no-stream` e `Inventory`. Empieza con dos vCPU o más por host y varios GiB libres para volúmenes, logs y respaldos; el mínimo operativo de CPU y disco depende de la carga y queda por medir. Detén el avance bajo 1 GiB disponible de forma sostenida, cerca del límite de memoria confirmada o ante inestabilidad.
- El keyFile autentica miembros y no cifra el tráfico. Conserva el laboratorio en una LAN privada, sin exposición pública y con acceso por firewall. Verifica TLS y política de red antes de usarlo con datos sensibles o en una red compartida. [Guía MongoDB 8.0 de keyFile](https://www.mongodb.com/docs/v8.0/tutorial/deploy-sharded-cluster-with-keyfile-access-control/)

## Configuración e inicialización

**Objetivo y requisitos.** Obtener 9 mongod y 2 mongos en 3 motores Docker, cada Replica Set con un primario y dos secundarios. Usa un proyecto nuevo, volúmenes propios, puertos libres y fuentes PostgreSQL/MySQL aisladas. Los volúmenes del ensayo local siguen en su proyecto original.

1. En PC1 genera un keyFile con las instrucciones del README y guárdalo como `docker/mongodb-cluster/.env.distributed-key`. Copia exactamente los mismos bytes a PC2 y PC3 por un canal privado. Compara localmente `Get-FileHash` y restringe la ACL de los archivos de secretos a los operadores de cada equipo. Al arrancar, el proceso lo copia con modo `0400`. Configura cinco contraseñas privadas distintas, de al menos 16 caracteres. El mismo conjunto se usa en los tres hosts. `labAdmin` administra el laboratorio, `ventasLoader` carga datos, `ventasApp` publica y `ventasDiag` permite lectura diagnóstica. Para el agente, `InitSets` e `InitRouter` crean `ventasMonitor` con el rol `clusterMonitor` y su propia credencial privada. Evita imprimir la configuración Compose expandida.
2. Copia `docker/mongodb-cluster/distributed.env.example` a `docker/mongodb-cluster/.env.distributed` en cada equipo. Completa `MONGO_LAN_BIND` local, una subred CIDR privada para `MONGO_NETWORK_SUBNET` que no se solape con la LAN, VPN ni redes Docker existentes, y las contraseñas. Los nombres anunciados y puertos deben coincidir. Desde la raíz ejecuta los pasos de cada PC cambiando el valor de `PC`. Usa `-Context` para indicar el contexto de Docker cuando difiera de `desktop-linux`.
3. Para una LAN sin DNS común, configura `MONGO_PC1_IP`, `MONGO_PC2_IP` y `MONGO_PC3_IP` con las mismas tres IPv4 en los tres archivos. Añade `$d.StaticPeers = $true` antes del primer `Config` y úsalo en todas las invocaciones. `compose.lan-hosts.yml` registra los miembros remotos en cada contenedor y conserva los alias locales de Docker. Los clientes externos pueden usar las IPv4 privadas de ambos routers en sus URI. Para observar miembros sin DNS en el puesto de pruebas, usa `DIST_MEMBER_CONNECT_HOSTS` con tres pares IPv4:puerto en el mismo orden de `DIST_MEMBER_HOSTS`. El observador verifica por `hello.me` que alcanzó al miembro con el nombre anunciado.

```powershell
$dir = 'docker/mongodb-cluster'
$d = @{ PC = 1; Project = 'ventas-mongo-dist-equipo'; EnvFile = "$dir/.env.distributed" }
# Si se usa el mapa estático, ejecutar $d.StaticPeers = $true
& "$dir/distributed.ps1" @d -Action Config
& "$dir/distributed.ps1" @d -Action StartMembers
& "$dir/distributed.ps1" @d -Action Inventory
# Cuando los tres equipos hayan arrancado sus miembros, en cada uno
& "$dir/distributed.ps1" @d -Action Preflight
# Solo en PC1, tras los tres Preflight exitosos
& "$dir/distributed.ps1" @d -Action InitSets
& "$dir/distributed.ps1" @d -Action Health
& "$dir/distributed.ps1" @d -Action StartRouter
& "$dir/distributed.ps1" @d -Action InitRouter
# En PC2 con PC = 2
& "$dir/distributed.ps1" @d -Action StartRouter
& "$dir/distributed.ps1" @d -Action Preflight
```

**Aprobación.** `Preflight` confirma TCP desde cada contenedor a los nueve miembros. `InitSets` imprime los tres estados saludables. `InitRouter` registra ambos shards, crea colecciones, índices y cuentas. `Health` exige nueve miembros saludables en total. Para los routers, configura las URI del bloque siguiente y ejecuta `node docker/mongodb-cluster/tests/distributed.js routers none`.

**Recuperación.** Si falla, revisa `Inventory`, DNS de contenedores, publicación LAN, coincidencia del keyFile y logs del servicio. Conserva el proyecto y los volúmenes. Repite la etapa cuando haya conectividad y mayoría. Si la primera creación de usuario se interrumpe antes de confirmar, verifica qué miembro es el primario y permite que el primero vuelva a serlo antes de repetir `InitSets`. Si el error indica nombres anunciados distintos, compara la configuración persistida con el entorno original. Evita forzar reconfiguraciones o reutilizar los volúmenes con otra lista.

## Seed, distribución y verificación de datos

**Objetivo y requisitos.** Comparar contenido y unidades con una fuente PostgreSQL aislada, demostrar que ambas réplicas de shard almacenan documentos propios y obtener una línea base. Ejecuta este bloque con escrituras de backend y simulador pausadas. Prepara una copia de prueba de PostgreSQL que contenga esquema, ventas y detalles consistentes. Para crear datos desde cero usa los seeds MySQL y PostgreSQL del README con destinos aislados. Configura el entorno PostgreSQL del seed y `TZ=UTC` para el timestamp local del esquema.

En el puesto de pruebas inyecta estos valores como variables de proceso. Codifica los caracteres especiales del secreto como parte de la URI y usa los DNS reales de la tabla si cambiaste el sufijo.

| Variable | Valor |
|---|---|
| `MONGO_DATABASE` | `ventas_eventos` |
| `MONGO_URI` para cargar | `mongodb://ventasLoader:<secreto>@router1.mongo.test:27431,router2.mongo.test:27432/?authSource=admin&w=majority` |
| `DIST_APP_URI` | URI combinada con `ventasApp` y los dos hosts |
| `DIST_APP_URI_1`, `DIST_APP_URI_2` | URI de `ventasApp` con el host de cada router, `authSource=admin&w=majority` |
| `DIST_DIAG_URI_1`, `DIST_DIAG_URI_2` | URI de `ventasDiag` con el host de cada router y `readConcernLevel=majority` |
| `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DATABASE` | Fuente aislada de lectura para seed y comprobaciones |

```powershell
$env:TZ = 'UTC'
node docker/mongodb-cluster/tests/distributed.js uris
if ($LASTEXITCODE) { throw 'La URI de aplicación no coincide con los dos routers' }
npm.cmd run seed:mongo --prefix backend
if ($LASTEXITCODE) { throw 'Falló el seed' }
# En PC1, con backend y simulador pausados
& "$dir/distributed.ps1" @d -Action Distribute
& "$dir/distributed.ps1" @d -Action Verify | Tee-Object ".env.mongo-router1-audit"
& "$dir/distributed.ps1" @d -Action Snapshot | Set-Content ".env.mongo-router1-baseline"
# En PC2, con PC = 2
& "$dir/distributed.ps1" @d -Action Verify | Tee-Object ".env.mongo-router2-audit"
& "$dir/distributed.ps1" @d -Action Snapshot | Set-Content ".env.mongo-router2-baseline"
# En el puesto con PostgreSQL configurado, una vez por router
$env:MONGO_URI = $env:DIST_DIAG_URI_1
npm.cmd run seed:mongo --prefix backend -- --verify
if ($LASTEXITCODE) { throw 'Difieren los datos por router1' }
$env:MONGO_URI = $env:DIST_DIAG_URI_2
npm.cmd run seed:mongo --prefix backend -- --verify
if ($LASTEXITCODE) { throw 'Difieren los datos por router2' }
```

Reúne los cuatro resultados en un directorio privado del puesto de pruebas. Compara los snapshots y las auditorías con `Compare-Object (Get-Content ARCHIVO_PC1) (Get-Content ARCHIVO_PC2) -SyncWindow 0`. Una comparación equivalente no devuelve filas.

**Aprobación.** Ambos routers entregan conteos y SHA-256 iguales para las cinco colecciones. La auditoría comprueba el índice único y el compuesto, tipos de IDs y duplicados, chunks y límites, documentos propios en ambos shards, huérfanos cero y suma de documentos propios igual al conteo vía Mongos. Indica el propietario de cada colección sin fragmentar. Para cada colección de eventos, un ID real de cada shard se dirige a un solo shard, mientras la consulta por venta y sucursal consulta ambos y devuelve los mismos IDs por ambos routers. Los comandos de permisos comprueban autenticación, lectura y actualización permitidas y rechazos de acciones no concedidas. El seed en modo `--verify` compara por ID y contenido con el PostgreSQL de origen, usando una instantánea PostgreSQL de lectura y lecturas de mayoría en MongoDB. Los conteos deben corresponder a cuatro eventos y cuatro auditorías por venta más un cambio por detalle.

**Recuperación.** Ante fallo del seed conserva el destino para diagnóstico. Revisa el origen y la etapa fallida. Si hubo inserciones parciales, usa un proyecto aislado nuevo con su propio keyFile, puertos y volúmenes. Ante discrepancias de distribución espera la limpieza de rangos, revisa los chunks y vuelve a ejecutar `Verify`. `Distribute` divide por la mediana real de ID cuando un solo shard posee documentos y solicita limpieza del rango movido. Evita repetir migraciones mientras una anterior está en curso. [Distribución y huérfanos en MongoDB 8.0](https://www.mongodb.com/docs/v8.0/reference/operator/aggregation/shardeddatadistribution/)

## Disponibilidad y recuperación

**Requisitos comunes.** Ten la línea base de ambas vistas, ambos Mongos operativos y `Health` satisfactorio. Pausa las escrituras del backend y del simulador durante las interrupciones. Usa los IDs dirigidos de `eventos_ventas` que imprime `Verify` y guárdalos como `$idA` y `$idB` en el puesto de pruebas. Los comandos `probe` envían al router una actualización dirigida sin coincidencias y con `w:majority`. Permiten medir disponibilidad de esa ruta sin modificar la línea base. La publicación efectiva con mayoría se mide en la sección siguiente.

En la terminal coordinadora define `$t = 'docker/mongodb-cluster/tests/distributed.js'`. Para cada caso de réplica, inyecta `DIST_MEMBER_SET` con el nombre del set y `DIST_MEMBER_HOSTS` con su lista de tres DNS y puertos. Obtén el nombre primario con `distributed.ps1 -Action Primary -Set configLab|shardA|shardB` desde un PC activo, con los argumentos `@d`. Selecciona el equipo de ese nombre. Ejecuta el observador antes de detener miembros en las terminales respectivas.

| Caso individual | Acción y comprobación de aprobación | Recuperación |
|---|---|---|
| Caída de Mongos 1 | Inicia `node $t routers 1`. En PC1, `& "$dir/distributed.ps1" @d -Action StopRouter`. Observa router1 caído, router2 y la URI combinada disponibles. Ejecuta `node $t probe ok $idA` y repite con `$idB`. | En PC1 ejecuta `StartRouter`. Comprueba `node $t routers none`. |
| Primario de `shardA` | Inicia `node $t members changed $primarioAnterior`. En su equipo ejecuta `StopNode -Node aN` con el nombre real. El observador detecta otro primario. Ejecuta `node $t probe ok $idA` y el control en `$idB`. | `StartNode -Node aN`, luego `node $t members healthy`. |
| Primario de `shardB` | Mismo comando de observación con los hosts de `shardB`. Ejecuta `StopNode -Node bN` en el equipo primario. Exige nuevo primario y `node $t probe ok $idB`; prueba también `$idA`. | `StartNode -Node bN`, luego `node $t members healthy`. |
| Primario de `configLab` | Configura los hosts de `configLab` y ejecuta `members changed`. Usa `StopNode -Node cfgN` en su equipo. Exige nuevo primario y verifica continuidad de ambos routers y rutas de datos con `routers none` y los dos `probe ok`. | `StartNode -Node cfgN`, luego `members healthy`. |
| Pérdida de mayoría de `shardA` | Deja un secundario conocido activo. Inicia `node $t members no-majority $sobreviviente`; detén el primario y el otro secundario, cada uno en su PC, con `StopNode`. El observador exige un único secundario alcanzable sin primario. Ejecuta `node $t probe unavailable $idA` y exige que `node $t probe ok $idB` siga operativo. | Reinicia los dos miembros, espera `members healthy` y exige `probe ok` para ambos IDs. |

En cada fila `StopNode`, `StartNode`, `StopRouter` y `StartRouter` son valores de `-Action` de `distributed.ps1`, usando `@d` del equipo correspondiente. Al terminar cada caso, guarda `Inventory` y `Health`, ejecuta `Verify` y `Snapshot` de ambos routers y compara con sus líneas base. Registra hora UTC de la orden, `stopped` de Docker, primer estado esperado y primer probe exitoso. El observador imprime UTC, milisegundos desde que comenzó a medir y errores de conexión. Calcula el intervalo desde la detención efectiva hasta la primera observación de recuperación. Registra toda demora de sondeo y los errores. Si una prueba supera 120 s o falla una condición, restaura inmediatamente los nodos detenidos y conserva la evidencia antes de continuar. Evita iniciar la fila siguiente hasta recuperar salud y consistencia.

**Apagado y reinicio completo.** Tras guardar otro snapshot si hiciste escrituras de integración, detén consumidores y espera a que termine el Outbox. En PC1 y PC2 ejecuta `StopRouter`, luego en los tres PC ejecuta `StopMembers`. `Inventory` debe mostrar contenedores detenidos, salida 0, sin OOM y los tres volúmenes de datos por PC. Ejecuta `StartMembers` en los tres, pasa `Preflight` y `Health`, y luego `StartRouter` en PC1 y PC2. Espera `routers none`, compara `Verify`, `Snapshot` e inventario con la línea base. Ante fallo, conserva contenedores y volúmenes, revisa la etapa y arranca los mismos servicios del mismo proyecto. El reinicio conserva la configuración de los sets sin reinicializarlos.

## Integración con backend, Outbox y simulador

**Objetivo y requisitos.** Publicar una venta real del entorno de prueba, observar confirmaciones de mayoría y consultar el mismo resultado desde ambos Mongos. Usa el backend con el MySQL y PostgreSQL aislados habilitados. Configura `MYSQL_*`, `POSTGRES_*` y `SIMULADOR_API_KEY` según `backend/.env.example`. Confirma disponibilidad de cliente 1, sucursal y un producto con stock. Mantén MongoDB como servicio distribuido independiente.

```powershell
$env:MONGO_URI = $env:DIST_APP_URI
$env:MONGO_DATABASE = 'ventas_eventos'
Push-Location backend
node --require ../docker/mongodb-cluster/tests/monitor-majority.js server.js
# En una segunda terminal desde la raíz, con URI y PostgreSQL de lectura definidos
$env:DIST_API_URL = 'http://localhost:3000'
$env:DIST_CONFIRM = 'isolated-mongodb-lab'
$t = 'docker/mongodb-cluster/tests/distributed.js'
node $t sale 1 1 mongo-dist-venta-01
# Usa una clave diferente para otra venta. Repite la misma clave para consultar la operación previa.
```

El monitor registra la colección, ID, `majority:true` y `confirmed:true` sin imprimir comandos completos. `sale` comprueba las conexiones de los tres motores a través de la API, reenvía la misma venta con la misma clave y valida las tres filas procesadas de Outbox y exactamente un documento equivalente por ID con lectura de mayoría desde cada router. Correlaciona los tres IDs con el monitor. Para demostrar publicación de una venta durante la caída de un Mongos, detén un router antes de ejecutar la venta, observa confirmaciones en la terminal del backend y restáuralo antes del límite de sondeo de la comprobación de ambos routers. Usa una clave nueva para ese ensayo.

Ejecuta el simulador junto a la API en el mismo equipo y puerto 3000, con la misma clave privada. Con las dependencias ya instaladas desde la raíz:

```powershell
node simulator/simulador.js 1 1 2026
node $t simulation ID_IMPRESO_POR_EL_SIMULADOR
```

**Aprobación y recuperación.** Exige una venta exitosa, un resumen idéntico en ambos Mongos y las tres confirmaciones de mayoría para la prueba de venta. Ante timeout conserva la clave de idempotencia, recupera los motores y repite con la misma clave para verificar la venta existente. Consulta `estado`, `intentos` y `ultimo_error` en PostgreSQL y los registros del monitor. Si aparece `conflicto`, usa la auditoría de solo lectura y revisa la discrepancia según el README. Tras las escrituras de integración captura una línea base nueva antes de probar persistencia. Ejecuta cualquier ensayo de reconciliación en una copia aislada conforme al procedimiento histórico del README.

## Archivos y cobertura

- `docker/mongodb-cluster/docker-compose.yml` y `cluster.ps1` conservan el laboratorio local. `compose.distributed.yml`, `compose.lan-hosts.yml`, `distributed.env.example` y `distributed.ps1` preparan MongoDB en tres motores. La integración Compose de todos los motores por PC corresponde a la fase general de despliegue.
- `config/start.sh` arranca los procesos con keyFile y `config/cluster.js` inicializa, verifica salud, distribuye y audita.
- `tests/distributed.js` observa disponibilidad, sondea rutas y comprueba la integración. `tests/monitor-majority.js` registra confirmaciones del backend durante la prueba.
- Se validó el arranque local parcial y se verificó estáticamente la configuración distribuida. Quedan pendientes las pruebas físicas de red, inicialización, datos, fallos, integración y rendimiento. Los mínimos de MongoDB se calcularon a partir de los límites. La capacidad conjunta de los demás servicios depende de la asignación final por equipo.
## Actualización de permisos de simulaciones

Coloca la versión corregida de `distributed.ps1` y `config/cluster.js` en la copia del repositorio usada por el Compose de PC1 y PC2. Los routers montan `config` en `/lab` y leen el script en cada ejecución. Desde la raíz del repositorio, ejecuta en PC2:

```powershell
$mongo = @{PC=2; Project='ventas-mongo-dist-pc2'; EnvFile='docker/mongodb-cluster/.env.distributed'; StaticPeers=$true}
& .\docker\mongodb-cluster\distributed.ps1 @mongo -Action InspectPublisherRole
```

Confirma que `ventasApp@admin` solo tenga `ventasPublisher@admin`, que el rol carezca de roles heredados y que `simulaciones` tenga `insert` en el estado anterior. Las tres colecciones de eventos deben tener `find`, `insert`, `update`, y `errores_sistema` debe tener solo `insert`. Con la revisión autorizada, ejecuta una vez en PC2:

```powershell
& .\docker\mongodb-cluster\distributed.ps1 @mongo -Action UpdatePublisherRole
& .\docker\mongodb-cluster\distributed.ps1 @mongo -Action VerifyPublisherRole
```

El cambio se escribe con confirmación de mayoría. Si el rol ya está actualizado, la acción termina sin escribir. Si detecta otro estado, se detiene para revisión. Evita cambios concurrentes al rol durante la operación. Un error de confirmación de mayoría puede dejar el resultado indeterminado. En ese caso, inspecciona ambos routers antes de reintentar. En PC1, comprueba el mismo rol compartido:

```powershell
$mongo = @{PC=1; Project='ventas-mongo-dist-pc1'; EnvFile='docker/mongodb-cluster/.env.distributed'; StaticPeers=$true}
& .\docker\mongodb-cluster\distributed.ps1 @mongo -Action VerifyPublisherRole
```

Espera `Publisher permissions verified` en ambos. Si router1 todavía muestra los permisos anteriores, vuelve a verificar tras la propagación de la caché de autorización. Esta acción comprueba la lista exacta de permisos y prueba lecturas de `simulaciones`. Con `explain` comprueba que se autoriza el upsert y se rechaza el borrado de `simulaciones` sin escribir documentos. También exige código 13 al intentar leer `errores_sistema` o listar shards como `ventasApp`.

En PC1, comprueba que el GET local devuelve HTTP 200 y busca el resumen por su `id_ejecucion` en el historial paginado:

```powershell
$historial = Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3000/api/simulaciones
$historial.StatusCode
$historial.Content | ConvertFrom-Json
```

Para comprobar la publicación, usa el JSON original completo de la ejecución con su UUID original en `resumen-original.json`, desde la raíz del repositorio en PC1. Cada POST puede insertar el resumen si falta. Repetir el mismo POST con ese UUID debe devolver el mismo ID. Si falta el JSON original o su UUID, deja pendiente la republicación de esa ejecución. La CLI no guarda por sí sola ese JSON ni imprime el UUID del resumen en su salida final.

```powershell
@'
const { readFileSync } = require('node:fs');
const { parse } = require('./simulator/node_modules/dotenv');
const axios = require('./simulator/node_modules/axios');
const { publicarResumen } = require('./simulator/ejecutor');

async function verificar() {
    const resumen = JSON.parse(readFileSync('resumen-original.json', 'utf8'));
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(resumen.id_ejecucion)) {
        throw new Error('UUID original requerido');
    }
    const { SIMULADOR_API_KEY: clave } = parse(readFileSync('backend/.env.distributed'));
    if (!clave) throw new Error('Clave de simulador ausente');
    const post = (ruta, datos, opciones) => axios.post('http://127.0.0.1:3000' + ruta, datos,
        { ...opciones, maxRedirects: 0 });
    const id = await publicarResumen(post, resumen, clave);
    const repetido = await publicarResumen(post, resumen, clave);
    if (!/^[0-9a-f]{24}$/i.test(id) || id !== repetido) throw new Error('ID inconsistente');
    console.log(`HTTP 201 y mismo id_simulacion en ambos POST: ${id}`);
}

verificar().catch(error => {
    console.error('Fallo al verificar el resumen. HTTP', error.response?.status ?? 'sin respuesta válida');
    process.exitCode = 1;
});
'@ | node
```

Con el ID devuelto, en PC1 y PC2 ejecuta `& .\docker\mongodb-cluster\distributed.ps1 @mongo -Action VerifyPublisherRole -SummaryId '<id_simulacion>'` usando la configuración `$mongo` de cada PC. Vuelve a consultar el historial en PC1 y confirma que contiene una sola entrada con ese ID. Los POST del ejemplo solo invocan la ruta de resumen.
