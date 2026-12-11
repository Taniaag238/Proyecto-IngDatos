# Bitácora de desarrollo
## Sistema de Ventas e Inventarios

**Proyecto:** Ingeniería de Datos  
**Módulo:** Lógica de negocio y generación de datos  
**Fase:** 1 — Implementación y validación  
**Estado:** En revisión de cierre

---

## 1. Objetivo

Documentar las actividades de desarrollo, configuración, pruebas y validación realizadas durante la primera fase del Sistema de Ventas e Inventarios.

Se registran las implementaciones realizadas, los resultados obtenidos y las actividades pendientes para completar la fase.

## 2. Infraestructura implementada

El sistema utiliza tres motores de bases de datos:

| Motor | Base de datos | Puerto local |
|---|---|---:|
| MySQL | ventas_catalogo | 3307 |
| PostgreSQL | ventas_operaciones | 5433 |
| MongoDB | ventas_eventos | 27018 |

El backend está desarrollado con Node.js y Express.

Se implementó comunicación entre los motores mediante los servicios del backend y un patrón Outbox para garantizar la recuperación de eventos.

## 3. Contrato de integración

Se creó el archivo `docs/contrato.md`, que establece:

- Estructura de las solicitudes y respuestas de la API.
- Reglas de validación de los datos.
- Códigos de error.
- Responsabilidades de cada motor de base de datos.
- Estructura de los eventos registrados en MongoDB.

## 4. Generación y carga de datos

Se ejecutaron los procesos de generación de datos iniciales en los tres motores.

Resultados registrados:

| Base de datos | Registros generados |
|---|---:|
| MySQL | 54,000 |
| PostgreSQL | 70,163 |
| MongoDB | 52,579 |

Los tres motores superan el requisito mínimo de 50,000 registros.

## 5. Implementación de la API de ventas

Se desarrolló el endpoint:

`POST /api/ventas`

Se implementaron las siguientes funcionalidades:

- Validación de identificadores de clientes y sucursales.
- Validación de productos y cantidades.
- Rechazo de productos duplicados.
- Consulta de clientes y productos existentes.
- Consulta de precios desde MySQL.
- Validación de inventario disponible.
- Bloqueo de registros de inventario durante las operaciones.
- Registro de ventas, detalles y movimientos de inventario.
- Uso de transacciones para mantener la integridad de los datos.
- Registro de eventos pendientes mediante Outbox.

## 6. Registro de errores de negocio

Se implementó el servicio `erroresService.js`, encargado de registrar errores de negocio en la colección `errores_sistema` de MongoDB.

Se probaron los siguientes escenarios:

| Escenario | Código | Resultado |
|---|---|---|
| Cliente inexistente | CLIENTE_NO_EXISTE | Registrado en MongoDB |
| Producto inexistente | PRODUCTO_NO_EXISTE | Registrado en MongoDB |
| Inventario insuficiente | STOCK_INSUFICIENTE | Registrado en MongoDB |

Se verificó que los errores de inventario insuficiente no modifican las existencias en PostgreSQL.

## 7. Implementación y pruebas del patrón Outbox

Se implementó el registro de eventos pendientes dentro de las transacciones de PostgreSQL.

Posteriormente, un worker procesa los eventos y los publica en las colecciones correspondientes de MongoDB.

Se realizaron pruebas de recuperación:

1. Se detuvo el contenedor de MongoDB.
2. Se realizaron operaciones de venta desde la API.
3. Se verificó que las ventas se registraran en PostgreSQL y que los eventos permanecieran pendientes.
4. Se inició nuevamente MongoDB.
5. Se comprobó que el worker recuperara y procesara los eventos pendientes.
6. Se verificó que los eventos no se duplicaran durante su procesamiento.

## 8. Simulador de ventas

Se desarrolló un simulador en Node.js para generar solicitudes de venta con datos controlados y distintos niveles de concurrencia.

Se ejecutaron pruebas de 10, 100 y 1,000 solicitudes.

### Resultados obtenidos

| Solicitudes | Exitosas | Fallidas | Duración |
|---:|---:|---:|---:|
| 10 | 10 | 0 | 69.85 ms |
| 100 | 100 | 0 | 403.66 ms |
| 1,000 | 1,000 | 0 | 3,376.22 ms |

### Métricas de rendimiento

| Solicitudes | Ventas por segundo | Latencia promedio | P50 | P95 |
|---:|---:|---:|---:|---:|
| 10 | 143.16 | 49.96 ms | 50.23 ms | 55.97 ms |
| 100 | 247.73 | 31.93 ms | 28.17 ms | 68.48 ms |
| 1,000 | 296.22 | 26.88 ms | 26.06 ms | 37.68 ms |

Los resultados de las simulaciones se almacenaron en la colección `simulaciones` de MongoDB.

## 9. Prueba de integridad y concurrencia del inventario

Se realizó una prueba utilizando el producto 433 en la sucursal 1.

**Datos iniciales de la prueba:**

- Producto: Mesa Sin marca de Metal.
- Existencias iniciales: 85 unidades.
- Precio unitario: $3,945.43.

Primero se realizó una venta de 50 unidades, dejando 35 disponibles.

Posteriormente se prepararon dos solicitudes de venta de 25 unidades cada una.

**Resultados:**

- Una solicitud fue aceptada y registró la venta con ID 7625.
- La otra solicitud fue rechazada con el código `STOCK_INSUFICIENTE`.
- El inventario final quedó en 10 unidades.

Se consultó directamente PostgreSQL para verificar las existencias y los detalles de venta.

**Resultado:** no se registraron unidades negativas y la solicitud rechazada no consumió inventario.

## 10. Verificación de conectividad

Se probaron los siguientes endpoints:

| Endpoint | Resultado |
|---|---|
| GET /api/health | API funcionando |
| GET /api/database/mysql | Conectado |
| GET /api/database/postgresql | Conectado |
| GET /api/database/mongodb | Conectado |

Los cuatro endpoints respondieron correctamente.

## 11. Actividades pendientes

Antes de considerar cerrada la primera fase, se requiere:

- Revisar el mecanismo de reintentos progresivos del worker Outbox.
- Revisar que la respuesta del endpoint de ventas refleje correctamente el estado de los eventos.
- Completar la recopilación de evidencias de las pruebas.
- Revisar los cambios pendientes en Git.
- Verificar que los archivos innecesarios y las credenciales no se incluyan en el repositorio.
- Preparar la entrega de la rama y la solicitud de integración correspondiente.

## 12. Conclusión

Durante la primera fase se implementaron los componentes principales del Sistema de Ventas e Inventarios.

Se cuenta con tres motores de bases de datos conectados, procesos de generación de datos, una API transaccional, registro de errores de negocio, procesamiento de eventos mediante Outbox y un simulador de carga.

Las pruebas realizadas permitieron comprobar el funcionamiento de las operaciones de venta, la recuperación de eventos, la validación de inventario y la conectividad de los motores.

La fase se encuentra en revisión final, con actividades de documentación y ajustes técnicos pendientes.

## Prueba de resiliencia y recuperación del Outbox

**Fecha:** 18 de noviembre de 2026  
**Venta utilizada:** 7626  
**Objetivo:** Comprobar que el sistema pueda registrar ventas y recuperar los eventos pendientes cuando MongoDB deja de estar disponible temporalmente.

### Procedimiento

1. Se detuvo el contenedor `ventas-mongodb` mediante `docker stop ventas-mongodb`.
2. Con MongoDB desconectado, se envió una solicitud `POST /api/ventas`.
3. La API respondió correctamente y registró la venta 7626 en PostgreSQL, con un total de $1,587.72.
4. La respuesta indicó que los eventos estaban pendientes.
5. El worker intentó publicar los tres eventos, pero recibió errores `ECONNREFUSED` debido a que MongoDB estaba apagado.
6. Se inició nuevamente MongoDB mediante `docker start ventas-mongodb`.
7. El worker recuperó y publicó los tres eventos pendientes.

### Resultados

La consulta a `eventos_pendientes` confirmó:

| Evento | Estado final | Intentos |
|---|---|---:|
| venta:7626:1:creada | procesado | 3 |
| venta:7626:1:registrada | procesado | 2 |
| venta:7626:1:inventario | procesado | 2 |

Los tres eventos terminaron con estado `procesado` y contaron con fecha de procesamiento.

### Conclusión

La prueba fue satisfactoria. La desconexión temporal de MongoDB no impidió registrar la venta en PostgreSQL. Los eventos permanecieron almacenados en la tabla `eventos_pendientes` y fueron publicados correctamente cuando MongoDB volvió a estar disponible.

No fue necesario registrar nuevamente la venta para recuperar sus eventos.

**Observación:** Se comprobó la recuperación mediante reintentos, aunque queda pendiente medir y documentar formalmente los intervalos de espera progresiva del worker.

---

# Fase 2 — Mejoras opcionales

## 13. Implementación de métricas con Prometheus

Se integró la dependencia `prom-client` en el backend para recopilar métricas de funcionamiento y rendimiento.

Se creó el archivo `backend/src/metrics/metrics.js`, donde se definieron las siguientes métricas:

| Métrica | Tipo | Descripción |
|---|---|---|
| ventas_solicitudes_total | Counter | Total de solicitudes de venta clasificadas por resultado |
| ventas_duracion_segundos | Histogram | Duración de las solicitudes de venta |
| eventos_pendientes | Gauge | Cantidad de eventos pendientes de procesamiento |

Se configuraron etiquetas de resultado para clasificar las solicitudes: `ok`, `repetida`, `conflicto`, `sin_stock`, `validacion` y `error`.

También se incorporó la recopilación de métricas generales del proceso de Node.js.

Se habilitó el endpoint:

`GET /metrics`

Este endpoint expone las métricas en el formato compatible con Prometheus.

El indicador de eventos pendientes se actualiza durante los ciclos del worker Outbox. En caso de error al consultar PostgreSQL, se evita conservar un valor anterior como si fuera actual.

## 14. Cálculo de percentiles en el simulador

Se incorporó el cálculo de los percentiles P50 y P95 en `simulator/simulador.js`.

Se utilizó el método Nearest-Rank, ordenando las latencias y seleccionando la posición correspondiente al percentil solicitado.

Los resultados se incorporan al resumen de cada simulación mediante los campos:

- `p50_ms`
- `p95_ms`

Se verificó que el simulador pudiera calcular y mostrar ambos valores durante su ejecución.

## 15. Endpoint protegido para registrar simulaciones

Se implementó el endpoint:

`POST /api/simulaciones/resumen`

Se agregó un middleware de autenticación mediante una clave API enviada en el encabezado `x-api-key`.

La clave se configura mediante la variable de entorno `SIMULADOR_API_KEY`, evitando incluir credenciales directamente en el código fuente.

Se realizaron las siguientes validaciones:

- Comprobación de la clave de acceso.
- Validación de los campos numéricos del resumen.
- Comprobación de que las ventas exitosas y fallidas coincidan con el total.
- Validación de que P50 no sea mayor que P95.
- Límite de tamaño de 16 KB para las solicitudes JSON.

Los resúmenes se almacenan en la colección `simulaciones` de MongoDB.

Se modificó el simulador para enviar sus resultados al backend mediante este endpoint, eliminando su conexión directa con MongoDB.

Se comprobó el funcionamiento mediante una solicitud autorizada y una ejecución completa del simulador.

## 16. Implementación de idempotencia en las ventas

Se incorporó un mecanismo de idempotencia para evitar que una misma solicitud de venta se registre más de una vez cuando se repite su envío.

La funcionalidad utiliza el encabezado:

`Idempotency-Key`

Se agregaron los siguientes campos a la tabla particionada `ventas`:

- `idempotency_key`: identifica la solicitud.
- `request_hash`: almacena el hash SHA-256 del contenido normalizado de la solicitud.

Se agregó una restricción de unicidad sobre la combinación de sucursal y clave de idempotencia:

`UNIQUE (id_sucursal, idempotency_key)`

También se creó la migración:

`databases/postgresql/migrations/agregar_idempotencia_ventas.sql`

La migración se ejecutó correctamente y se verificó la conservación de las cinco particiones de ventas.

El servicio de ventas calcula el hash del contenido normalizado y comprueba si la clave ya fue utilizada.

El comportamiento implementado es:

- Una clave nueva permite registrar una venta.
- Una clave repetida con el mismo contenido devuelve la venta original.
- Una clave repetida con contenido diferente genera un conflicto HTTP 409.
- Las solicitudes sin clave conservan el comportamiento anterior.
- Las solicitudes simultáneas con la misma clave no generan ventas ni eventos duplicados.

La lógica utiliza bloqueos transaccionales y comprobaciones posteriores a errores para atender posibles colisiones o resultados de confirmación ambiguos.

## 17. Adaptación del simulador para idempotencia y reintentos

Se modificó `simulator/simulador.js` para generar un identificador único por ejecución y una clave de idempotencia diferente para cada venta.

Cuando ocurre un error de red, timeout o respuesta HTTP 5xx, el simulador puede realizar hasta tres intentos.

Los reintentos conservan la misma clave de idempotencia de la solicitud original.

Se configuró un timeout de 10 segundos y esperas progresivas entre intentos.

Los errores HTTP 4xx no se reintentan, ya que normalmente representan errores de validación o conflictos que requieren corregir la solicitud.

## 18. Pruebas de idempotencia

Se realizaron pruebas para verificar el comportamiento del mecanismo:

| Escenario | Resultado |
|---|---|
| Repetición de una solicitud con el mismo contenido | Se recuperó la venta original |
| Misma clave con contenido diferente | HTTP 409 |
| Dos solicitudes simultáneas con la misma clave | Una venta registrada y una respuesta repetida |
| Reutilización de la clave en otra sucursal | Permitida |
| Solicitud sin clave de idempotencia | Funcionamiento normal |
| Repetición después de reiniciar el backend | Se recuperó la venta original |

Durante la prueba de concurrencia se verificó que las dos solicitudes devolvieran el mismo identificador de venta y que el inventario disminuyera únicamente una vez.

También se comprobó que se generara un solo conjunto de tres eventos Outbox para esa venta.

La prueba posterior al reinicio devolvió HTTP 200 y el identificador de la venta original, con `repetida: true`.

## 19. Prueba del simulador con las mejoras de la fase 2

Se ejecutó el siguiente comando:

`node simulator\simulador.js 10 1 2026`

Resultados obtenidos:

| Métrica | Resultado |
|---|---:|
| Ventas exitosas | 10 |
| Ventas fallidas | 0 |
| Total procesadas | 10 |
| Duración | 490.49 ms |
| Ventas por segundo | 20.39 |
| Latencia promedio | 48.33 ms |
| P50 | 35.32 ms |
| P95 | 133.84 ms |

El resumen se envió correctamente al endpoint protegido y se almacenó en MongoDB.

## 20. Conclusión de la fase 2

Durante la segunda fase se incorporaron mecanismos adicionales de observabilidad, protección y confiabilidad.

Se integraron métricas compatibles con Prometheus, cálculo de percentiles, registro protegido de simulaciones e idempotencia en las operaciones de venta.

Las pruebas realizadas comprobaron la repetición segura de solicitudes, el comportamiento ante solicitudes simultáneas, la conservación de la información después de reiniciar el backend y la integración del simulador con el nuevo endpoint.

Queda pendiente completar la revisión integral de los cambios, verificar las evidencias y preparar la entrega final del proyecto.

## 21. Prueba local de failover con MySQL y ProxySQL

La prueba comenzó el 28 de noviembre de 2026 a las 00:13:58 UTC (27 de noviembre en Ciudad de México). Se utilizaron MySQL 8.4.11, ProxySQL 3.0.2 y los volúmenes existentes de los tres nodos y del proxy.

### Estado inicial y recuperación del grupo

Los contenedores estaban encendidos y los tres miembros de Group Replication estaban `OFFLINE`. El arranque automático del grupo estaba deshabilitado. Los tres nodos tenían el mismo GTID ejecutado, `ce8b1a12-ecf6-4877-8188-a144a968f98a:1-20:1000001`. Al restar los GTID ejecutados de los recibidos en `group_replication_applier`, el resultado fue vacío en los tres nodos.

Con los conjuntos equivalentes, se recuperó el grupo desde `mysql-test-1` con bootstrap temporal, se desactivó el ajuste inmediatamente y se incorporaron los otros dos nodos. Los tres quedaron `ONLINE`. En MySQL se verificaron los usuarios `replicador`, `proxysql_monitor` y `ventas_app`. Desde el interior del contenedor de ProxySQL se confirmaron el monitor activo, SSL hacia MySQL, los hostgroups 10/20/30/40, un máximo de un escritor y `ventas_app` con hostgroup 10. El pool del backend leyó 54 000 registros a través de `127.0.0.1:6033` y confirmó a `mysql-test-1` como destino.

### Conmutación, escritura y reincorporación

| Evidencia | Resultado |
|---|---|
| Elección observada desde el inicio de la orden de parada | `mysql-test-3` a los 3,43 s |
| Primera conexión nueva del pool confirmada en el nuevo primario | 4,46 s desde el mismo origen de tiempo, aproximadamente 1,03 s después de observar la elección |
| Hostgroup 10 tras la conmutación | `mysql-test-3`, `ONLINE` |
| Escritura por `127.0.0.1:6033` | Una categoría de prueba con ID `-20261127`, confirmada en los dos nodos activos |
| Reincorporación | `mysql-test-1` volvió como `SECONDARY` y recibió la categoría por recuperación incremental |
| Limpieza | Una fila eliminada vía ProxySQL y cero filas con ese ID en cada nodo |

Los tiempos son observaciones por sondeo desde el inicio de la orden de parada. La primera espera al arrancar el contenedor antiguo se agotó antes de que MySQL aceptara conexiones. Tras esperar al servidor se ejecutó `START GROUP_REPLICATION` y el nodo volvió a `ONLINE`. Al final quedaron un primario (`mysql-test-3`) y dos secundarios, con igual GTID ejecutado en todos (`ce8b1a12-ecf6-4877-8188-a144a968f98a:1-22:1000001`).

| Tabla | Filas en cada nodo | `CHECKSUM TABLE … EXTENDED` en los tres nodos |
|---|---:|---:|
| categorias | 1 000 | 1850072196 |
| proveedores | 1 000 | 3030758824 |
| clientes | 22 000 | 3126403535 |
| clientes_contacto | 22 000 | 2652333598 |
| productos | 8 000 | 1591396420 |

Se midió la recuperación de conexiones nuevas. La prueba no midió qué sucede con una transacción que ya estaba en curso al detener el primario.

### Venta de extremo a extremo después del failover

Se inició una instancia temporal de la API en localhost con el pool existente apuntando a `127.0.0.1:6033`. El destino MySQL comprobado fue `mysql-test-3`. Se solicitó una unidad del producto 1 para el cliente 15 en la sucursal 1, con precio de catálogo de $1 587,72.

| Verificación | Resultado |
|---|---|
| Primera solicitud | HTTP 201, venta `6115`, total $1 587,72 |
| Mismo cuerpo y misma `Idempotency-Key` | HTTP 200, venta `6115`, `repetida: true` |
| Misma clave con cantidad distinta | HTTP 409, `IDEMPOTENCY_KEY_REUTILIZADA` |
| PostgreSQL | Una venta, un detalle y existencias de 38 a 37 |
| Outbox y MongoDB | `venta:6115:1:creada`, `venta:6115:1:inventario` y `venta:6115:1:registrada` quedaron procesados, con exactamente un documento por evento en su colección |

La primera verificación de MongoDB agotó el límite de ciclos previsto porque había eventos anteriores en cola. Se continuó con el worker existente hasta verificar los tres eventos, sin enviar otra venta. La venta 6115 y sus eventos quedaron como evidencia de la prueba.

## 22. Instalación reproducible de MySQL y ProxySQL

Se probó el script `docker/local-cluster/cluster.ps1` desde Windows con Docker Desktop, MySQL 8.4.11 y ProxySQL 3.0.2. El proyecto de validación `ventas-mysql-fase3-limpio` utilizó tres contenedores MySQL en los puertos 23311–23313, ProxySQL en 26032–26033, una red propia y cuatro volúmenes nuevos. El clúster original siguió atendiendo por el puerto 6033 con sus volúmenes originales.

La protección de bootstrap rechazó el primer conjunto de volúmenes nuevos. La imagen importaba las tablas de zonas horarias antes de arrancar el servidor principal y generaba cinco GTID con el UUID local de cada nodo. El Compose del catálogo se ajustó para omitir esa importación. La segunda instalación usó otro proyecto y volúmenes nuevos. Los volúmenes de ambas pruebas se conservaron.

| Verificación | Resultado |
|---|---|
| Bootstrap e incorporación | Tres miembros `ONLINE`, con `mysql-test-1` como primario inicial |
| ProxySQL | Usuario de aplicación autenticado, monitor activo, hostgroup 10 apuntando al primario y `use_ssl=1` en los tres destinos |
| Carga por el puerto 26033 | 54 000 filas y cero incidencias en las comprobaciones de integridad del seed |
| Catálogo replicado | Conteos 1 000 / 1 000 / 22 000 / 22 000 / 8 000, los cinco checksums iguales y GTID `e6223114-04d0-4819-b080-c4f6e47f7dce:1-12` en los tres nodos |
| Repetición de `Initialize` y `Seed` | Los conteos, checksums y GTID se conservaron |

La verificación inicial de la carga agotó la espera de 30 s antes de que el secundario aplicara la transacción del seed. Los tres nodos alcanzaron el mismo GTID y la verificación posterior confirmó los datos. El script ahora espera hasta cinco minutos para que cada nodo alcance el GTID del primario antes de comparar.

### Transacción abierta durante la caída del primario

El 28 de noviembre de 2026 a las 00:51:49 UTC se abrió una transacción por ProxySQL y se insertó la categoría de prueba `-20261128` sin ejecutar `COMMIT`. La fila era visible desde esa conexión y estaba ausente en una segunda sesión.

Se detuvo `mysql-test-1` de forma controlada. A los 2,804 s desde el inicio de la parada, una conexión nueva por el mismo puerto 26033 llegó a `mysql-test-2` con escritura habilitada. El intento de `COMMIT` en la conexión original falló en `mysql2` con `Can't add new command when connection is in closed state`. La consulta al nuevo primario encontró cero filas con el ID de prueba. La conmutación restableció las conexiones nuevas y la transacción abierta quedó sin confirmar.

`Recover` reincorporó a `mysql-test-1` como secundario. Cada nodo devolvió cero filas para el ID `-20261128` y el mismo conjunto GTID que se registró antes de la parada.

### Reinicio completo

Se detuvo y se volvió a iniciar el proyecto aislado con sus mismos volúmenes. Con los tres servidores fuera del grupo, `Initialize` rechazó el bootstrap porque detectó GTID existentes. `Recover` leyó los conjuntos ejecutados y recibidos de los tres nodos y encontró un conjunto completo en `mysql-test-1`. El grupo volvió a quedar con tres miembros `ONLINE`, ProxySQL dirigió las conexiones a ese primario y el catálogo conservó los 54 000 registros, con los mismos GTID y checksums.

Al detener el entorno aislado al final con la espera predeterminada de Compose, los tres MySQL salieron con código 137. El README incluye una espera explícita de 120 s para el apagado. Se conservaron los cuatro volúmenes del entorno y se comprobó que el clúster original seguía con tres miembros `ONLINE`.

### Revisión final del apagado

En los tres contenedores que salieron con código 137, Docker registró `OOMKilled=false` y una espera efectiva de 1 s. Los eventos muestran primero `SIGTERM` y después `SIGKILL`. Los logs de MySQL registraron el inicio del apagado. La terminación forzada se debió a la espera de parada insuficiente.

Se configuró `stop_grace_period: 120s` en los tres servicios MySQL. Para aplicar el cambio, se recrearon exclusivamente los contenedores del proyecto `ventas-mysql-fase3-limpio` con los mismos volúmenes. En la recuperación inicial se observó un estado transitorio del fundador después de `START GROUP_REPLICATION`. El script ahora espera a que el fundador esté `ONLINE`, sea el único integrante de su vista y tenga escritura habilitada. Si ese arranque ya se completó, una nueva ejecución de `Recover` puede incorporar los dos nodos `OFFLINE` sin repetir el bootstrap.

El 28 de noviembre de 2026 a las 01:07:40 UTC se ejecutó `docker compose stop --timeout 120` en el proyecto aislado. Compose tardó **20,73 s** en completar la parada. Docker registró `SIGTERM` y salida `0` para cada MySQL, con `OOMKilled=false`. Los tres logs incluyeron `Received SHUTDOWN` y `Shutdown complete`. ProxySQL también salió con código `0`.

Tras ejecutar `docker compose start` y `cluster.ps1 -Action Recover`, los tres nodos volvieron a `ONLINE`. ProxySQL recuperó el hostgroup 10 con `mysql-test-1` como escritor y los tres nodos conservaron los **54 000 registros**, los cinco checksums y el GTID `e6223114-04d0-4819-b080-c4f6e47f7dce:1-12`. Las pruebas operaron exclusivamente sobre el proyecto aislado y conservaron sus volúmenes.

## 23. Streaming Replication de PostgreSQL

El laboratorio `ventas-pg-repl-test` usa PostgreSQL 17.11, HAProxy 3.0.11, los puertos 15431–15433, una red independiente y dos volúmenes PostgreSQL propios. La instalación aplicó el esquema existente y creó el secundario con `pg_basebackup -R`. El catálogo MySQL se consultó a través de la implementación existente. Las pruebas de Outbox usan un MongoDB temporal con su propio volumen y puerto 27029.

En el primario se comprobaron `data_checksums=on`, `wal_log_hints=on` y `wal_keep_size=128MB`. Tanto la aplicación como el monitor y el usuario de replicación tienen verificador SCRAM-SHA-256. Solo `pgrepl` tiene el atributo de replicación y los tres roles carecen de superusuario.

Se pausó la aplicación de WAL en el secundario con `pg_wal_replay_pause()` y se insertó una sucursal de prueba. `pg_stat_replication` mostró `streaming|async` y 6 328 bytes de diferencia entre el WAL confirmado en el primario y el aplicado en la réplica. La fila estaba ausente en el secundario. Tras `pg_wal_replay_resume()`, la primera comprobación a los 549 ms confirmó el LSN y la fila. Después se retiró el marcador. Esta prueba mide retraso de aplicación. Si el primario cae antes de que el secundario reciba un commit, ese commit puede perderse al promoverlo.

HAProxy 3.0.11 rechazó la directiva `init-state` en el primer arranque. La configuración resultante comprueba por SQL el escritor autorizado antes de abrir el puerto, deshabilita el otro destino y vuelve a comprobar el rol durante la operación.

Se ejecutó `npm run seed:postgres` por HAProxy sin `--reset`. La carga confirmó **70 163 filas** y las pruebas de integridad del seed devolvieron los valores esperados. Tras aplicar el LSN `0/3D0B908`, los conteos y las huellas coincidieron en ambos nodos.

| Tabla | Filas tras el seed |
|---|---:|
| sucursales | 5 |
| inventario | 40 000 |
| ventas | 5 000 |
| detalle_venta | 12 579 |
| movimientos_inventario | 12 579 |
| eventos_pendientes | 0 |

Las cinco particiones de ventas quedaron con 1 002, 1 020, 975, 977 y 1 026 filas. Una verificación preliminar detectó avance del WAL durante la lectura. La verificación actual toma una instantánea de solo lectura por nodo y, si el WAL avanzó, vuelve a comprobar que el contenido del primario siga coincidiendo.

### Promoción manual y reconexión del backend

Una inserción directa en el secundario devolvió SQLSTATE `25006`. Durante una prueba previa, la desconexión de un cliente ocioso de `pg` terminó Node.js con un evento `error` sin manejador. Se añadió el manejador al pool del backend. La imagen del proxy también dejó de heredar el apagado de PostgreSQL. Ahora usa el proceso init de Docker, `SIGUSR1` y un máximo de 3 s para drenar sesiones.

Se inició una API temporal conectada a HAProxy por 15433 y se creó la venta `5001` con HTTP 201. Se esperó a que su LSN se aplicara en el secundario. En otra conexión del mismo pool se dejó sin confirmar el marcador `id_sucursal=-4103`, visible desde la transacción y ausente desde otra sesión. El comando `cluster.ps1 -Action Promote -Target pg2` cerró el proxy, detuvo `pg1` y promovió `pg2`.

| Comprobación | Resultado |
|---|---|
| Primera pérdida observada desde el inicio del comando | 6,56 s |
| Promoción y nueva conexión al escritor en el mismo puerto | 35,49 s |
| `COMMIT` en la conexión interrumpida | `Client has encountered a connection error and is not queryable`. Cero filas con el marcador en el nuevo primario. |
| Reintento de la venta `5001` | HTTP 200, mismo ID, `repetida: true`. El inventario pasó de 144 a 143. |
| Misma clave con un cuerpo distinto | HTTP 409, `IDEMPOTENCY_KEY_REUTILIZADA` |
| Outbox | Durante la interrupción registró `Connection terminated unexpectedly`. Conservó tres eventos pendientes y el siguiente ciclo publicó exactamente un documento por evento. |
| Escritura en el nuevo primario | HTTP 201 para la venta `5034`, seguida del procesamiento de sus tres eventos. |

El mismo proceso sobrevivió al error del cliente ocioso y recuperó conexiones por el pool existente. La prueba de la venta confirmada esperó la aplicación de su LSN antes de detener el primario. Ese resultado corresponde a una conmutación controlada.

### Reincorporación del antiguo primario

Tras la promoción, se intentó iniciar `pg1` sin prepararlo como secundario. Su contenedor rechazó el arranque y la configuración efectiva de HAProxy conservó el destino `pg1` deshabilitado.

`cluster.ps1 -Action Rewind` ejecutó `pg_rewind`. La herramienta detectó la bifurcación en el LSN `0/3D68ED8` de la línea temporal 1 y determinó que no necesitaba copiar bloques del antiguo primario. Se configuró `pg1` como secundario y volvió a `streaming` siguiendo a `pg2`. Coincidieron las cinco particiones, las restricciones, los índices, los conteos y las huellas. Se verificaron 5 002 ventas, 6 eventos de Outbox y la ausencia del marcador de la transacción interrumpida.

Se repitieron `Rewind`, `Initialize` y `Promote -Target pg2` sobre el grupo recuperado. Se conservaron el escritor y los conteos. `Stop` completó el apagado en 13,76 s con código 0 y `OOMKilled=false` en ambos PostgreSQL y HAProxy. PostgreSQL registró `database system is shut down` en ambos nodos. `Start` conservó los roles y verificó 70 175 registros en total, con los mismos índices, restricciones y huellas en los dos nodos. Al finalizar se detuvieron los servicios del laboratorio y se conservaron sus volúmenes.

### Recuperación con WAL insuficiente

Se usó el proyecto desechable `ventas-pg-repl-waltest`, con red y volúmenes propios y puertos 16431–16433. El seed cargó 70 163 registros. Tras verificar que la réplica había aplicado el WAL inicial, se detuvo `pg2` y se confirmó el marcador `id_sucursal=-4201` únicamente en `pg1`. Luego se detuvo `pg1` y se promovió manualmente `pg2`. La consulta al escritor promovido devolvió cero filas para el marcador, una pérdida deliberada de un commit que el secundario no había recibido en modalidad asíncrona.

Con el antiguo primario detenido y sin autorización de escritura, un contenedor auxiliar sin red movió cuatro segmentos WAL a cuarentena dentro de su volumen desechable. `Rewind` detectó una bifurcación en `0/3D06A78` y falló al abrir el segmento `000000010000000000000003` y leer el registro `0/3D4D930`. El procedimiento conservó `ventas-pg-repl-waltest_pg1` y ejecutó `Clone` con `PG1_VOLUME=ventas-pg-repl-waltest_pg1_replacement`. La copia base desde `pg2` completó 37 561 kB y el nuevo `pg1` volvió a recibir WAL.

- Un montaje de solo lectura confirmó que el volumen anterior conservaba `PG_VERSION` y los cuatro segmentos en cuarentena. Volver a ejecutar `Clone` rechazó el volumen de reemplazo ya poblado. Repetir `Initialize` y `Promote -Target pg2` conservó `pg2` como único escritor.
- Tras `Stop` y `Start`, `pg1` seguía en recuperación y rechazó una escritura con SQLSTATE `25006`. La dirección reportada por una conexión a HAProxy coincidió con la de `pg2`. La primera lectura que encontró una fila de prueba en la réplica se observó a los 216 ms desde el inicio del sondeo posterior al commit. Luego se retiró la fila.
- `Verify` volvió a confirmar 70 163 registros, las cinco particiones, las huellas, las restricciones, los índices y las secuencias. Las consultas explícitas de integridad devolvieron cero registros huérfanos en ventas, detalles, inventario y movimientos. Los tres contenedores quedaron detenidos con código 0.
- Mediante el pool del backend, una división por cero devolvió SQLSTATE `22012`. La siguiente consulta en esa transacción devolvió `25P02` hasta ejecutar `ROLLBACK` explícitamente. El manejador de conexiones ociosas se limita a registrar el error. Las consultas activas conservan el error y la decisión de reintentar queda en el llamador.

La replicación es asíncrona, la promoción es manual y HAProxy es un punto único de fallo. Se validó la interpolación de nombres DNS y puertos alternativos mediante `docker compose config` para ambos nodos y HAProxy. El procedimiento físico de aislamiento y promoción entre PC2 y PC3 queda por validar. Las plantillas conservaron los campos de contraseña vacíos.

## 24. Replica Set MongoDB 8.0 y preparación del sharding

El proyecto aislado `ventas-mongo-replica-test` usó los puertos 27411–27413 y tres volúmenes propios. Antes de arrancar se detuvo el laboratorio MySQL aislado de una prueba anterior y se conservaron sus volúmenes. Los servicios de los proyectos existentes quedaron fuera de la prueba. El keyFile aleatorio se guardó fuera del control de versiones y se copió con modo 0400 dentro del contenedor. El arranque inicializó un primario y dos secundarios. Preparó las cinco colecciones, `ux_id_evento` e `ix_venta_sucursal` antes del seed y creó cuentas separadas para administración, carga, publicación y diagnóstico.

El seed leyó 6 115 ventas y 15 368 detalles de PostgreSQL y cargó **64 288 documentos**. Quedaron 24 460 en `eventos_ventas`, 24 460 en `auditoria` y 15 368 en `cambios_inventario`. Se conservaron también `simulaciones` y `errores_sistema`. El seed confirmó los índices únicos, iguales cantidades totales respecto de PostgreSQL y cero eventos de venta sin detalle.

| Muestra | Memoria por nodo | CPU por nodo | Disco usado por volumen |
|---|---|---|---|
| Inicio del proceso | 18,9–20,0 MiB | 85,2–86,9 % | En creación |
| Creación de colecciones | 113,4–307,2 MiB | 2,84–5,11 % | 202 MiB |
| Tras el seed y su aplicación en los secundarios | 180,4–238,9 MiB | 1,43–3,43 % | 214–215 MiB |

Las muestras son instantáneas. En la última, los secundarios acumularon 17,7 y 17,8 MB de escritura de bloques. Cada nodo tuvo un límite de 448 MiB, caché WiredTiger de 0,256 GB y oplog configurado en 128 MB.

Durante la carga quedaron registrados 66 lotes de inserción con métricas de ejecución. El más lento registró 1 002 inserciones en 927 ms con 19,59 ms de CPU. Un lote de auditoría de 1 000 inserciones registró 922 ms y 28,96 ms de CPU.

### Elección y pérdida de mayoría

El índice rechazó una inserción con `id_evento` duplicado mediante `E11000`. Se detuvo `rs1` y se observó a `rs2` como primario a los 31,86 s desde la orden de parada, incluido el tiempo de muestreo y sondeo. Los dos contenedores activos usaron 182,1–182,7 MiB, 2,85–2,87 % de CPU y 219 MiB de disco por volumen. Se detuvo después `rs3`. Sin mayoría, `rs2` perdió el rol de primario y rechazó una escritura con `NotWritablePrimary`.

Al reincorporar los miembros, la primera ejecución de `Initialize` intentó abrir el cliente antes de que el puerto estuviera listo. Se movió esa conexión dentro de la espera de disponibilidad y se añadió una espera del primario autenticado.

La ejecución corregida confirmó un primario, dos secundarios y el mismo optime en los tres nodos. Se comprobó que el keyFile tenía propietario `mongodb` y modo `0400`. Tras las pruebas del Outbox, las cinco huellas SHA-256 coincidieron antes y después de la elección, la pérdida de mayoría y el reinicio completo. El total final fue **64 290 documentos**, incluidos dos marcadores del ensayo. El primer apagado coordinado tardó 27,98 s. Los tres miembros salieron con código 0 y `OOMKilled=false`. Al finalizar quedaron detenidos el Replica Set y el PostgreSQL auxiliar, con sus volúmenes conservados.

### Confirmación del Outbox y colisiones históricas

La prueba `node docker/mongodb-cluster/tests/outbox-boundary.js` usó el trabajador existente y un PostgreSQL desechable con su propio volumen, publicado en 27450. El monitor del driver observó el comando `update` con `writeConcern.w="majority"` y su respuesta satisfactoria. Se terminó el proceso hijo antes de ejecutar el marcado de PostgreSQL. El evento siguió pendiente y MongoDB tenía una copia. Una nueva ejecución del trabajador marcó el evento como procesado y conservó exactamente un documento.

La auditoría de solo lectura comparó los eventos registrados en PostgreSQL con los documentos del seed. En `eventos_ventas` coincidieron 1 115 IDs y en `auditoria` otros 1 115. Los 2 230 documentos tenían contenido diferente tras normalizar el orden de campos y la representación de fechas. En `cambios_inventario`, el seed usa un ID por producto y el Outbox usa un ID para el evento agrupado, por lo que no hubo IDs comunes. En la muestra consultada, todos los eventos estaban procesados.

La prueba con el publicador anterior devolvió éxito ante un contenido distinto para un ID existente, aunque conservó el primer documento. La sección 25 registra la corrección y su validación.

### Límite de recursos y validación pendiente

Docker Desktop informó 4 CPU y 4 875 MiB. El control de capacidad del perfil `sharded` calculó 4 224 MiB de límites configurados más 768 MiB de reserva. El requisito inicial exclusivo fue 4 992 MiB. Con los otros contenedores de la muestra, incluido el laboratorio de tres nodos, el total calculado fue 7 009 MiB. El control rechazó `Initialize` antes de crear contenedores del clúster completo. La capacidad de Docker y WSL se conservó.

El perfil `sharded` prepara nueve `mongod` y dos `mongos`. Su configuración mantiene cuentas con permisos separados, los tres índices únicos por `id_evento` y las dos colecciones sin fragmentar. Las pruebas de movimiento de rangos, documentos propios en ambos shards, equivalencia entre routers y fallas de shards, config servers y `mongos` quedan pendientes de un entorno con memoria suficiente.

## 25. Colisiones del Outbox

Se retomó `feature/replicacion-sharding-mongodb` en `eb6a64f`, con cambios previos sin preparar en README, bitácora, plantilla del backend e inicialización MongoDB. El laboratorio MongoDB y los archivos de distribución física ya estaban presentes como archivos sin seguimiento. El historial de MySQL conserva `19e2685`.

### Auditoría de solo lectura

Se comparó el PostgreSQL base con el Replica Set `ventas-mongo-replica-test`. El script `auditarOutbox.js` usa una transacción de solo lectura en PostgreSQL y lecturas MongoDB con mayoría. Los resultados fueron los siguientes.

| Colección | Tipo del Outbox | Colisiones | Hallazgo |
|---|---|---:|---|
| `eventos_ventas` | `VENTA_CREADA` | 1 115 | Solo difiere el instante de `fecha` |
| `auditoria` | `VENTA_REGISTRADA` | 1 115 | Solo difiere el instante de `fecha` |
| `cambios_inventario` | `INVENTARIO_DESCONTADO` | 0 | 1 115 IDs agrupados ausentes, con IDs históricos separados por producto |

En los 2 230 pares, el seed guardó BSON Date y MongoDB asignó `_id`. Tras normalizar el formato y omitir ese metadato, persiste una diferencia de instante. El seed reconstruía la fecha desde `ventas.fecha` y sumaba 20 ms para `VENTA_REGISTRADA`. El servicio de ventas genera la fecha al construir los eventos y la guarda como ISO en el Outbox dentro de la transacción. Los campos de negocio coincidieron. Los 2 230 registros del Outbox ya estaban en `procesado` y se conservaron en ese estado histórico.

El payload transaccional de PostgreSQL es la fuente autoritativa de los eventos emitidos por ventas. Cuando falta un evento transaccional y la fila corresponde al histórico reconstruido, el seed deriva sus proyecciones de ventas y detalles de PostgreSQL. El evento agrupado de inventario tiene identidad y contenido propios. Su ausencia requiere revisión antes de cualquier republicación.

### Publicación y pruebas

El publicador mantiene el upsert con `$setOnInsert`, usa `w: majority` de forma explícita y compara el contenido de un ID existente tras una lectura con mayoría. El índice único resuelve la competencia entre escritores. El worker continúa con el resto del lote y registra `conflicto` una sola vez para cada diferencia persistente. Las fallas transitorias conservan el estado `pendiente` y la espera progresiva existente.

En el Replica Set de tres miembros y PostgreSQL desechable se comprobó una inserción nueva, la confirmación con mayoría, la interrupción antes del marcado, el reintento con un único documento, seis publicaciones concurrentes equivalentes, una fecha equivalente BSON/ISO con distinto orden de campos y el rechazo de un instante distinto. Una colisión de negocio preservó el documento y quedó con un intento y `procesado_en=NULL`; el siguiente evento del lote se publicó. Una venta sintética y su reintento descontaron dos unidades una sola vez. Después del conflicto deliberado de uno de sus eventos, el saldo se mantuvo y los otros dos eventos se procesaron. MySQL solo se consultó como catálogo.

El seed corregido cargó 64 288 documentos en la base separada `ventas_eventos_seed_check` del laboratorio. La auditoría posterior encontró 2 230 pares equivalentes y cero colisiones. Se verificaron los tres índices únicos y la igualdad de conteos de ventas, detalles y unidades frente a PostgreSQL. La comprobación dejó esta base y las marcas sintéticas en el laboratorio para conservar la evidencia.

### Reconciliación histórica propuesta

1. Pausar las escrituras y guardar respaldos verificables de las colecciones afectadas y de las filas del Outbox. Registrar conteos y huellas por colección.
2. Generar un manifiesto de solo lectura por ID con huellas del documento existente y del payload transaccional, estado previo y campos distintos. Revisar por separado los 1 115 IDs agrupados ausentes y su relación con las proyecciones por producto.
3. Aprobar el manifiesto y ensayar los cambios en una copia. Para cada fecha aprobada, conservar el documento histórico en el respaldo y aplicar solo un cambio condicionado al valor previo del campo `fecha`, con confirmación de mayoría. Cualquier divergencia nueva debe detener esa actualización. Decidir por separado si se publicarán los eventos agrupados faltantes.
4. Volver a auditar los pares y comprobar conteos, índices, huellas y estados. Usar los valores previos del manifiesto para revertir únicamente las filas aprobadas si el ensayo falla.

La reconciliación permanece pendiente de aprobación. Los documentos históricos y sus filas de Outbox se consultaron en modo lectura.

### Recursos y cierre

Docker Desktop arrancó con WSL 2, 4 CPU y 4 875 MiB visibles. El Compose base y el laboratorio MySQL local se activaron al arrancar el motor. Se detuvo el laboratorio MySQL local para liberar memoria y se apagaron al terminar los tres miembros del Replica Set de prueba y su PostgreSQL auxiliar. Se conservaron sus redes y volúmenes.

La última muestra dejó activos solo los tres servicios del Compose base en `docker_ventas_network`, con sus volúmenes `docker_postgres_data`, `docker_mongo_data` y `docker_mysql_data`. Consumían 45,59 MiB, 297,2 MiB y 444,1 MiB respectivamente. Windows tenía 9,92 GiB utilizables, 2,23 GiB libres y 14,55 de 17,42 GiB de memoria confirmada.

El clúster completo exige 4 992 MiB con Docker dedicado y aproximadamente 5 779 MiB con los tres servicios base según esta muestra. Incluso dedicado, el mínimo supera la capacidad actual en 117 MiB. Antes de considerar 6 GiB, hay que repetir la medición de Windows con las cargas prescindibles cerradas. El README documenta el procedimiento manual. El perfil completo sigue pendiente de autorización y validación.

## 26. Ensayo de reconciliación histórica

El ensayo restauró una copia de PostgreSQL en el contenedor auxiliar y copió las cinco colecciones MongoDB a otra base del Replica Set de laboratorio. La copia MongoDB coincidió con las huellas SHA-256 y conteos del original antes de intervenirla. La primera preparación de la copia se detuvo por un índice no único cuya opción `unique` se omitió al clonarlo. Se repitió la preparación con una base nueva y la opción booleana explícita. El ensayo válido utilizó `recon_outbox_9b14a9b6` en ambos motores.

| Colección | Casos | Resultado del dry-run |
|---|---:|---|
| `eventos_ventas` | 1 115 | Diferencia Outbox menos seed de −21 599 989 a −21 599 634 ms |
| `auditoria` | 1 115 | Diferencia Outbox menos seed de −21 600 009 a −21 599 654 ms |
| `cambios_inventario` | 1 115 | Agrupados ausentes, equivalentes en cantidades a 2 789 documentos individuales y 5 677 unidades |

La prueba adicional comparó `ventas.fecha`, un `TIMESTAMP` sin zona, interpretado como UTC en la copia, con los valores BSON respaldados. En todos los casos el seed quedó exactamente 21 600 000 ms adelantado en ventas y 21 600 020 ms en auditoría. El resultado es coherente con interpretar el timestamp en UTC−06:00 y aplicar el desplazamiento de 20 ms de auditoría. El plan conserva BSON Date y toma el instante del payload transaccional. Los eventos de inventario coinciden por venta, sucursal, producto y cantidad con `detalle_venta`. Los precios unitarios de las proyecciones individuales también coinciden con los detalles SQL. El agrupado contiene una lista de cantidades y no lleva un precio unitario por producto.

El manifiesto conserva los documentos de fecha completos antes del cambio, el payload transaccional, los UUID del destino, las huellas de PostgreSQL y el vínculo de cada agrupado con los IDs y huellas de sus proyecciones. El dry-run dejó intacta la copia y encontró cero divergencias fuera del caso previsto. El reconciliador rechazó un SHA-256 incorrecto y una variación deliberada del contenido de un documento de la copia.

La aplicación corrigió 2 230 fechas con confirmación de mayoría. Una segunda ejecución del mismo respaldo y hash escribió cero cambios y reconoció los 2 230 documentos como equivalentes. Las cinco colecciones conservaron sus conteos y la huella de `cambios_inventario` permaneció idéntica. Las huellas de las cinco colecciones MongoDB originales y del dump original de PostgreSQL coincidieron antes y después. En la copia, la reconciliación conservó filas y SHA-256 de las cinco tablas comprobadas. La evidencia está en `.env.reconciliacion-9b14a9b6.ejson`, ignorada por Git y restringida a la cuenta local.

| Tabla PostgreSQL | Filas verificadas antes y después |
|---|---:|
| `ventas` | 6 115 |
| `detalle_venta` | 15 368 |
| `inventario` | 40 000 |
| `movimientos_inventario` | 15 368 |
| `eventos_pendientes` | 3 345 |

El esquema restaurado aceptó `estado='conflicto'` en el campo `VARCHAR(20)`. Con un conflicto sintético en la copia y cero filas pendientes, el worker dejó intactos estado, intentos y `procesado_en`. La métrica `eventos_pendientes` devolvió cero, de acuerdo con el filtro de la cola. Para revisar o recuperar conflictos, el README documenta la consulta, el respaldo de las versiones y la reactivación condicionada.

En una prueba separada tras la reconciliación, la reactivación condicionada de un caso sintético rechazó un diagnóstico obsoleto y aceptó exactamente la fila revisada. El worker confirmó el documento equivalente, marcó la fila como procesada, conservó un solo documento y limpió el último error. Esta prueba escribió solo en las copias del laboratorio.

## 27. Intento de validación del clúster MongoDB con sharding

El 1 de diciembre de 2026 se inició el proyecto aislado `ventas-mongo-sharding-val-20261201` desde `feature/replicacion-sharding-mongodb` en `eb6a64f`, con cambios previos en el árbol de trabajo. Docker Desktop tenía 4 CPU, 5 686 673 408 bytes de memoria (5 423 MiB) y cero contenedores activos. `docker-desktop` estaba activo en WSL 2. Había 15,95 GiB libres en C: y 678,49 GiB en D:. Windows reportó 9,92 GiB utilizables y 2 024 MiB disponibles en la verificación inicial, con 10,85 GiB confirmados de 17,42 GiB.

El Compose resolvió 4 224 MiB de límites y 768 MiB de reserva, para un mínimo de 4 992 MiB y un margen de 431 MiB en Docker. Se mantuvieron los límites definidos y la configuración de WSL. Se usaron una red, volúmenes y secretos exclusivos del proyecto.

| Componente | Resultado observado |
|---|---|
| `configLab` | MongoDB 8.0.38. La inicialización confirmó un primario y dos secundarios. `cfg1` comenzó a aceptar escrituras como primario a las 21:02:35 UTC, unos 94 s después de arrancar su contenedor. |
| `shardA` | Arrancaron los tres miembros. Los registros muestran `a1` como primario y `a3` como secundario. `a2` llegó a `STARTUP2` y la comprobación conjunta de salud se interrumpió durante el apagado. |
| `shardB`, `router1`, `router2` | Sin arrancar. Registro de shards, autenticación de usuarios restringidos y verificación de índices pendientes. |
| Autenticación interna | Los registros de `cfg1` y de los tres integrantes de `shardA` muestran el uso de `/tmp/mongo-key`. |

Al estabilizar `configLab`, Windows conservaba 1 455 MiB disponibles. Durante la inicialización de `shardA`, se registraron 973, 975 y 984 MiB disponibles en tres muestras separadas por 3 s. Se detuvo el avance y se solicitó el apagado. El error `InterruptedDueToReplStateChange` apareció en la comprobación que seguía en ejecución durante la parada. La memoria confirmada alcanzó 13 111 582 720 de 18 700 263 424 bytes (12,21 de 17,42 GiB, 70,1 %). La acción de parada se debió a la memoria física.

| Contenedor | Mayor consumo individual observado | Límite |
|---|---:|---:|
| `cfg1` | 336,4 MiB | 384 MiB |
| `cfg2` | 134,5 MiB | 384 MiB |
| `cfg3` | 135,1 MiB | 384 MiB |
| `a1` | 360,3 MiB | 448 MiB |
| `a2` | 108,2 MiB | 448 MiB |
| `a3` | 115,2 MiB | 448 MiB |

La mayor suma observada en una misma muestra de `docker stats` fue 1 010,4 MiB, durante la inicialización de `shardA`. Esta cifra mide los contenedores muestreados. Al final, Windows registró 1 363 MiB disponibles y 11,96 GiB confirmados. Los seis contenedores terminaron con código 0 y `OOMKilled=false`. El último terminó a las 21:06:23 UTC. Quedaron cero contenedores activos y los seis volúmenes del proyecto se conservaron.

| Prueba | Resultado |
|---|---|
| Seed corregido y consistencia con PostgreSQL | Pendientes por el umbral de memoria. PostgreSQL auxiliar quedó sin arrancar. |
| Conteos y SHA-256 de las cinco colecciones | Sin medición. |
| Documentos y chunks por shard, huérfanos, IDs y duplicados | Sin medición. Quedó pendiente demostrar almacenamiento en ambos shards para cada colección fragmentada. |
| Consultas equivalentes en los dos Mongos, dirigidas por ID y distribuidas por venta y sucursal | Pendientes. |
| Caída de un Mongos | Pendiente. |
| Caída del primario de `shardA` | Pendiente. |
| Caída del primario de `shardB` | Pendiente. |
| Caída del primario de `configLab` | Pendiente. |
| Pérdida controlada de mayoría | Pendiente. |
| Recuperación de miembros y consistencia tras cada fallo | Pendientes. |
| Apagado controlado | Completado para los seis contenedores iniciados. La topología completa quedó pendiente. |
| Reinicio y persistencia de la configuración y de los datos | Pendientes. No se midieron tiempos de recuperación. |
| URI con ambos Mongos, publicación con mayoría, backend, Outbox y simulador | Pendientes de ejecución. El README incluye la URI de prueba y la secuencia para el despliegue distribuido. |

Los cambios de esta sesión en archivos seguidos por Git son `README.md` y `docs/bitacora.md`. Se conservaron los cambios previos de la rama. Los archivos locales ignorados con el entorno, el keyFile y los scripts de arranque y seed auxiliar se conservaron junto al laboratorio. Los motores históricos permanecieron detenidos. Quedaron pendientes las pruebas entre equipos físicos.

## 28. Cierre de la implementación local de MongoDB

Se revisaron la topología y persistencia de los dos perfiles, el keyFile, las cuentas, los índices, la URI de MongoDB del backend, el seed, el Outbox y el procedimiento de reconciliación. La topología distribuida conserva tres Config Servers, dos shards con tres miembros y dos Mongos. Se añadió la superposición por host con publicación en la interfaz privada, alias dentro de Docker y dos opciones de resolución entre equipos. El mínimo calculado para Docker es 2 240 MiB en PC1 y PC2 y 2 048 MiB en PC3, con reserva local incluida y antes de agregar otros motores.

La inicialización comprueba la salud de los miembros y puede reconocer al administrador con un primario distinto del inicial. La auditoría exige presencia de las cinco colecciones, índices esperados, ambos shards con documentos propios en cada colección fragmentada, ausencia de huérfanos, chunks, huellas, permisos y enrutamiento. Se incorporaron observadores de elecciones, pérdida de mayoría y continuidad de Mongos; el monitor de la API registra la confirmación de escrituras del Outbox. El seed usa escrituras de mayoría, devuelve error sobre una carga parcial previa y permite comparar de solo lectura los datos de origen por ID y contenido. El trabajador del Outbox clasifica como conflicto una fila cuyo ID no coincide con el payload y deja de programar ciclos después de la orden de parada. Se conservó el procedimiento histórico de reconciliación.

Se ejecutaron comprobaciones de sintaxis JavaScript, PowerShell y Bash, renderizado de los perfiles Compose locales y de las tres configuraciones distribuidas con DNS y con mapa estático, validación de la URI combinada con el driver y pruebas con dobles en memoria para el seed y el worker. Se incluyeron casos de rechazo para una URI incompleta, una IP de enlace en el equipo incorrecto, una divergencia de contenido y un ID de Outbox incongruente. El inventario de Docker confirmó cero contenedores activos, seis contenedores del ensayo apagados con código 0 y sin OOM, y los seis volúmenes del ensayo conservados. No se arrancaron motores ni se repitió la reconciliación histórica en esta fase.

La [guía distribuida](mongodb-distribuido.md) incluye pasos, criterios de aprobación y recuperación. Quedan pendientes la conectividad física, la distribución con datos y las migraciones, las elecciones y recuperaciones, el reinicio con persistencia, y la integración con los tres motores, Outbox y simulador en los equipos previstos. La revisión estática y las pruebas aisladas permiten versionar la implementación y sus procedimientos. La aprobación operativa depende de la ejecución distribuida.

## 29. Monitoreo centralizado con Prometheus y Grafana

Se creó `feature/monitoreo-centralizado` desde `07f6d720012ba6e567a1f968277a13375b970497`. El PDF exige monitoreo centralizado con Prometheus y Grafana, tres computadoras físicas en LAN y pruebas de fallas durante la evaluación. Se conservó la instrumentación existente de ventas y se añadió HTTP, disponibilidad de motores, estados de Outbox y métricas de resúmenes del simulador. Se prepararon un agente SQL/MongoDB por equipo, el endpoint nativo de HAProxy, ocho dashboards, 26 alertas y targets para Windows Exporter. La [guía de monitoreo](monitoreo.md) incluye cuentas, puertos, diagnóstico, arranque por etapas y procedimientos de prueba.

Docker reportó 4 CPU y 5 686 673 408 bytes asignados. La primera medición de Windows fue de 2 358 MiB disponibles y 13 237 612 544 bytes de memoria confirmada de un límite de 18 700 263 424. No se encontraron escuchas en 9090 ni 3001 antes de arrancar. En verificaciones posteriores se observaron hasta 15 743 356 928 bytes confirmados. Se omitieron arranques cuando el margen caía por debajo del presupuesto de la etapa, incluida una muestra previa de 997 MiB. No se modificaron Windows, Docker Desktop ni WSL.

| Comprobación | Resultado |
|---|---|
| Prometheus 3.13.5 | Target propio UP y métricas reales. Ejecutó por API las 74 expresiones de los dashboards presentes en ese momento. Su historial persistió después de un apagado y reinicio. Consumo observado en `docker stats` de 31,12 MiB con límite de 256 MiB. Backend y agente estaban detenidos y aparecieron DOWN. |
| Configuración y alertas | `promtool` validó las 26 reglas y las pruebas unitarias de disparo y recuperación de caída y conflicto Outbox. El análisis estático de la configuración final cubrió 75 consultas PromQL de dashboards, las 26 expresiones de alerta, JSON y YAML. La consulta adicional corresponde al panel de memoria confirmada Windows. |
| Backend y agente | La prueba HTTP local obtuvo 200, 400 y 404. Confirmó la métrica previa de ventas, etiquetas de cardinalidad acotada, ausencia de última ejecución antes del primer resumen, conversión de latencia a segundos y que un motor inaccesible se presenta como 0 para disponibilidad sin inventar métricas del motor. El resumen del simulador se comprobó con una entrada unitaria, sin escribir en MongoDB. |
| HAProxy 3.0.11 | `/metrics` respondió desde el proxy aislado con ambos destinos apagados. `haproxy_server_status` indicó DOWN para los dos nodos de `postgres_writer`. Consumo observado de 70,63 MiB con un límite de prueba de 96 MiB. Salida 0, sin OOM. |
| Grafana 12.4.14 | Se inició de forma aislada con límite temporal de 192 MiB. Las migraciones SQLite avanzaron, el endpoint de salud aún no respondía cuando venció el sondeo y se solicitó la parada. Docker registró salida 2 y `OOMKilled=false`. Se mantuvo su volumen y se configuró SQLite WAL para el siguiente arranque. Se aplazó reanudar a 1 135 MiB disponibles. Los ocho dashboards y la configuración del datasource pasaron la revisión estática. |
| Motores activos e integración | PostgreSQL individual se aplazó con 1 259 MiB disponibles. Siguen pendientes el agente con MySQL, ProxySQL, PostgreSQL y MongoDB activos, la integración de HAProxy durante failover, Windows Exporter real, la activación y recuperación de alertas por fallas reales, y Grafana consultando a Prometheus. El Replica Set local completo y el clúster MongoDB distribuido permanecieron apagados. |

El binario Windows de `promtool` no se pudo ejecutar por la directiva de control de aplicaciones. Se utilizaron herramientas en contenedores temporales limitados y analizadores de sintaxis descargados fuera del proyecto. Los archivos de contraseñas y la configuración local temporal quedaron ignorados. El proyecto quedó con los volúmenes de Prometheus y Grafana conservados. El laboratorio MongoDB anterior mantuvo sus seis volúmenes. Los cinco archivos ajenos al monitoreo permanecieron sin seguimiento.

## 30. Configuración distribuida en tres computadoras

Se consolidaron perfiles LAN, comprobaciones por rol, recuperación por motor y monitoreo. Las pruebas aisladas permitieron corregir la autenticación por socket de MySQL, TLS del canal de recuperación y el mapa peer durante initdb de PostgreSQL. El [informe de validación](validacion-distribuida.md) registra los resultados de PC1 y las pruebas físicas pendientes. La [guía central](despliegue-distribuido.md) contiene la secuencia de despliegue y captura de evidencias.
