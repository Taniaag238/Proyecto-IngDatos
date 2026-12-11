# Informe de preparación distribuida

La revisión partió de 6bcbd86 en feature/despliegue-distribuido. Los cuatro directorios preliminares y el PDF estaban fuera del índice. Se extrajeron las tres páginas del PDF y se cotejaron sus requisitos con el código y los procedimientos de la [guía de despliegue](despliegue-distribuido.md#requisitos-oficiales-y-validación).

## Resultados por tipo de validación

| Tipo | Trabajo | Resultado |
|---|---|---|
| Análisis estático | JavaScript, PowerShell, Bash y JSON | JavaScript validado por Node, scripts PowerShell analizados con el parser de Windows PowerShell, Bash con Git Bash, JSON con Node. Los scripts Bash montados usan LF. |
| Análisis estático | Compose por rol y montajes | MySQL, PostgreSQL, MongoDB y monitoreo renderizaron en los tres roles con variables de prueba. Se revisaron los montajes declarados y las fuentes de archivos versionados. Los montajes privados se completan en cada equipo. MySQL y HAProxy rindieron config en PC1 con los env privados ya existentes, sin mostrar sus valores. |
| Análisis estático | Colisiones y alcance previsto | PC1 3000, 3001, 3307, 6032, 6033, 9090, 9182, 9404, 9469, 15433, 27019, 27118, 27218, 27431, 33061. PC2 3307, 5433, 9182, 9469, 27019, 27118, 27218, 27432, 33061. PC3 3307, 5433, 9182, 9469, 27019, 27118, 27218, 33061. Sin duplicados en ningún rol. |
| Análisis estático | Credenciales y permisos | Los destinos de .env privados, archivos de autoridad y keyfile corresponden a reglas de Git ignore. La plantilla histórica de PostgreSQL se limpió. Su historial puede contener los valores previos. Se revisaron scopes de cuentas y ACL esperadas. |
| Ejecución local | Windows / Docker | Windows muestra 192.168.3.101 en Ethernet. Docker Desktop informó 4 CPU y 5 686 669 312 bytes de memoria. Compose v5.1.0. La inspección local de los puertos previstos no mostró listeners ni servicio windows_exporter durante la consulta. |
| Ejecución local | MySQL 8.4.11 | Una instancia temporal con bridge aislado de los servicios del proyecto resolvió su FQDN a 172.17.0.2, usó root por socket, preparó el canal y anunció 192.168.3.101:3307 como ONLINE/PRIMARY en una vista de un solo miembro. El bridge temporal usó la allowlist automática para su propia subred. |
| Ejecución local | ProxySQL 3.0.2 | En una instancia temporal sin red, el esquema de administración devolvió tres backends previstos y los hostgroups 10/20/30/40 activos. La detección y el enrutamiento al primario requieren la LAN. |
| Ejecución local | PostgreSQL 17.11 | Una instancia temporal sin red inicializó el esquema. Resultado f/6/0/1 para recuperación, árbol de particiones con raíz y cinco hojas, errores HBA y rol de replicación sin superusuario. HAProxy validó su archivo con los hosts y puertos previstos. Se verificó el reemplazo del token writer con un archivo temporal de Windows. |
| Ejecución local | Backend / MongoDB | El mismo proceso Node falló al conectar inicialmente y después recuperó un ping exitoso frente a un MongoDB 8.0.38 standalone efímero. No se ejecutó una carga comercial. La prueba HTTP de monitoreo validó 200/400/404, cardinalidad de etiquetas, simulador y motor no disponible. |
| Ejecución local | Prometheus y agente | Promtool aprobó la configuración con el discovery distribuido montado y 26 reglas. Las pruebas unitarias de reglas pasaron. Prometheus ejecutó las 75 consultas PromQL de los dashboards en un contenedor efímero y se scrapeó a sí mismo. La construcción de ventas-monitor-agent:local terminó con npm ci en el contenedor. El TAR ignorado por Git ocupa 65 172 480 bytes. SHA-256 7E46454592A4AECF452C45E3E903822F6FFCE997D967D07F3B6872A69DC02070. |
| Ejecución local | Preparación PC1 | Prepare creó cuatro plantillas privadas y conservó los env existentes. Firewall -WhatIf mostró las reglas sin aplicarlas. |
| Ejecución local | Dependencias | npm ls --depth=0 comprobó las dependencias instaladas de backend y simulador. monitoring/verify.js --static verificó ocho JSON, datasource e inventario de motores. Un Grafana efímero cargó los ocho dashboards y su datasource con el provisionamiento real. |
| Pendiente física | Acceso real y resiliencia | Repetir preflight desde los contenedores de cada equipo, comprobar IP de origen y firewall efectivos. Verificar elección XCom y ruta de ProxySQL, WAL/basebackup/promoción/rewind, elecciones y pérdida de mayoría MongoDB, acceso al backend, agentes y Windows Exporter. |
| Pendiente física | Datos y rendimiento | Medir semillas, integridad y coherencia por motor y entre motores, huérfanos, sharding y recuperación de Outbox. Capturar cargas, latencias, errores, CPU, memoria y disco. |
| Bloqueado antes de arrancar | Secretos y preparación operativa | PC1 tiene sus archivos preexistentes de MySQL y PostgreSQL. Se generaron plantillas privadas para los demás servicios. Falta completar sus valores, distribuir el keyfile, configurar Windows Exporter y aplicar/revisar reglas de firewall físicas. |

## Qué detectaron las pruebas

- MySQL rechazó root por TCP con el usuario restringido a localhost. El administrador opera por socket. MySQL 8.4 rechazó SOURCE_SSL en el canal de Group Replication; la opción de TLS se dejó en el plugin y el canal conserva solo las credenciales de recuperación. El primer endpoint explícito de recuperación se sustituyó por DEFAULT y report_host/report_port porque el plugin exige que un endpoint explícito sea una IP del servidor.
- El PostgreSQL efímero rechazó la primera sesión durante initdb cuando el HBA externo exigía un mapa de usuarios que todavía no se había generado. Se prepara pg_ident junto con el HBA y la segunda prueba inició correctamente.
- La prueba HTTP encontró que la etiqueta de MongoDB podía no existir durante el primer scrape bajo fallo. La métrica se inicializa a cero y pasa a uno tras un ping exitoso.
- El verificador de puertos no sustituye la comprobación física de NAT y firewall. Windows mostró la IP esperada de PC1. No se usaron bases originales ni el clúster físico en estas pruebas.

## Estado final para revisión

La guía incluye inventario de archivos privados, versiones, matriz de puertos, presupuesto de recursos, preparación por equipo y orden de arranque. A continuación queda el estado de Git de la revisión.

```text
 M .gitignore
 M README.md
 M backend/server.js
 M backend/src/app.js
 M backend/src/database/mongodb.js
 M backend/src/database/mysql.js
 M backend/src/database/postgresql.js
 M backend/src/metrics/connections.js
 M backend/src/routes/databaseRoutes.js
 M backend/src/seeds/auditarOutbox.js
 M backend/src/seeds/reconciliarOutbox.js
 M backend/src/seeds/seedMongo.js
 M backend/src/seeds/seedMysql.js
 M backend/src/seeds/seedPostgres.js
 M backend/src/services/erroresService.js
 M backend/src/services/simulacionesService.js
 M backend/src/services/ventasService.js
 M docker/mongodb-cluster/config/cluster.js
 M docker/mongodb-cluster/distributed.env.example
 M docker/mongodb-cluster/distributed.ps1
 M docker/mongodb-cluster/docker-compose.yml
 M docker/mysql-distributed/cluster.ps1
 M docker/mysql-distributed/compose.proxy.yml
 M docker/mysql-distributed/compose.yml
 M docker/mysql-distributed/proxysql.cnf
 M docker/postgresql-cluster/config/node.sh
 M docker/postgresql-distributed/.env.example
 M docker/postgresql-distributed/compose.proxy.yml
 M docker/postgresql-distributed/compose.yml
 M docs/bitacora.md
 M docs/mongodb-distribuido.md
 M docs/monitoreo.md
 M monitoring/lab.ps1
 M monitoring/targets/distributed/lan.agent.json
 M monitoring/targets/distributed/lan.backend.json
 M monitoring/targets/distributed/lan.haproxy.json
 M monitoring/targets/distributed/lan.windows.json
 M monitoring/targets/distributed/pc1.agent.example.json
 M monitoring/targets/distributed/pc2.agent.example.json
 M monitoring/targets/distributed/pc3.agent.example.json
 M simulator/simulador.js
?? "PROYECTO FINAL-ING DATOS 2026.pdf"
?? backend/.env.distributed.example
?? docker/mysql/
?? docker/pc1/
?? docker/pc2/
?? docker/pc3/
?? docker/postgresql-distributed/.gitattributes
?? docker/postgresql-distributed/cluster.ps1
?? docker/postgresql-distributed/start.sh
?? docs/despliegue-distribuido.md
?? docs/validacion-distribuida.md
?? monitoring/.env.distributed.example
?? monitoring/compose.distributed.pc1.yml
?? monitoring/compose.distributed.yml
?? scripts/
```
