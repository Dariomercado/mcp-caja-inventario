# Servidor MCP sobre la API de caja-inventario

Segundo consumidor del contrato `/api/v1` de `caja-inventario`, expuesto como herramientas MCP
a cualquier cliente (Pi, Claude Desktop, Cursor). Repo propio en `proyecto-de-ia-portfolio`;
le habla por HTTP al deploy existente.

Delimitadores: `S#` = requisito, `T#` = tarea, `L#` = log. Los `S#` citan textual lo que pidió
el humano; lo derivado se marca como `[derivado]`.

## Specs

**S1** — "quiero hacer otro proyecto para portfolio con caracteristicas ia". El entregable es
un servidor MCP ejecutable y consumible por un cliente real, no un notebook ni un demo
descartable. Sin GPU ni inferencia local en ninguna parte.

**S2** — "stdio + streamable HTTP". Dos transportes, en dos slices: `stdio` primero (consumo
local desde Pi/Claude Desktop/Cursor) y `streamable HTTP` después (desplegable). Ambos
comparten el mismo registro de tools; ninguno reimplementa lógica de negocio.

**S3** — "Lectura + escritura con guardas". Se exponen las 11 operaciones del contrato,
incluidas las de escritura, pero toda escritura pasa por guardas: gate de habilitación
fail-closed, preview antes de commit, y ninguna herramienta acepta importes.

**S4** — "Primero leer las rutas de caja-inventario". Resuelto: la superficie es
`GET/POST /productos`, `GET/PATCH /productos/{id}`, `POST /productos/{id}/ajustes`,
`GET/POST /ventas`, `GET /ventas/{id}`, y los tres `GET /reportes/*`. Cinco scopes:
`productos:read`, `productos:write`, `ventas:read`, `ventas:write`, `reportes:read`.

**S5** — `[derivado]` Correspondencia 1:1 con el contrato: cada operación de `/api/v1` tiene
exactamente un tool, y ningún tool llama a un endpoint que no esté en el contrato. Un contract
test compara el registro de tools contra `src/server/api/openapi.ts` y falla ante drift.

**S6** — `[derivado]` El token de la API existe solo en el servidor MCP (`CAJA_API_TOKEN`). El
cliente MCP nunca lo ve, nunca lo recibe y no puede elegirlo por argumento. MCP es un límite
de confianza, no un pasamanos.

**S7** — `[derivado]` Escritura fail-closed: los tools con scope `*:write` no se registran si
`MCP_WRITE_ENABLED` no está en `1`. Por defecto el servidor es de solo lectura. Los tools se
declaran con `readOnlyHint` / `destructiveHint` correctos para que el cliente advierta.

**S8** — `[derivado]` `registrar_venta` es de dos fases. Sin `confirmar` (default `false`)
devuelve la venta proyectada —total y stock resultante— sin escribir nada. Con
`confirmar: true` la comete. El esquema no acepta importes: el cuerpo lleva `productoId` y
`cantidad`, y el servidor produce los precios, igual que el resto del sistema.

**S9** — `[derivado]` La `claveIdempotencia` la genera el servidor MCP por invocación y la
reusa en sus reintentos internos. Nunca la genera el modelo.

**S10** — `[derivado]` Bajo transporte `stdio`, stdout es el canal del protocolo: ningún log,
`console.log`, ni salida de librería puede ir a stdout. Todo diagnóstico va a stderr.

**S11** — `[derivado]` Los tests de tools no levantan un proceso: usan el par de transporte en
memoria del SDK. Dos archivos sí abren un socket, y cada uno porque lo que prueba es la red:
`http.test.ts` ejercita el transporte `streamable HTTP` real, y `api-client.test.ts` prueba el
cliente HTTP contra un servidor real en vez de contra un mock.

## Tasks

| ID | Spec | Tarea | Ruta |
| --- | --- | --- | --- |
| T1 | S4, S6 | Scaffold: `package.json`, TypeScript, config por entorno validada, cliente HTTP tipado contra `/api/v1` con manejo de 401/429/500 | inline |
| T2 | S2, S7, S10 | Registro de tools y servidor `stdio`: 7 de lectura primero, logging a stderr | inline |
| T3 | S5 | Contract test contra el spec de `openapi.ts` (drift de rutas y scopes) | inline |
| T4 | S3, S7, S8, S9 | Tools de escritura con guardas: gate fail-closed, preview/commit, idempotencia server-side, sin importes. Incluye el refactor de `definiciones.ts` de L8 (a)-(f) | inline |
| T5 | S2 | Transporte `streamable HTTP` con sesiones, sobre el mismo registro | inline |
| T6 | S1 | README, guion de demo, evidencia contra el deploy real | inline |

## Log

**L1** — Pedido original, verbatim:

> hola querido gentle-shell pedazo de animal. cree este directorio o worktree no se como deberia llamarlo pero bueno cree /proyecto-de-ia-portfolio porque quiero hacer otro proyecto para portfolio con caracteristicas ia, asi como hicimos con caja-inventario si recordas. pero antes de comenzar queria conversar un poco, conversar sobre IA. sabemos que hoy en dia si buscamos aplicar a alguna empresa chica, mediana o grande en todas estan haciendo proyectos con caracteristicas de ia, no solamente usar ia para desarrollar sino incorporar ia a los proyectos que lo necesitan. sabemos que tengo una pc un poco limitada como para ponerme a trabajar con ia localmente ya que no cuento con uan buena gpu y vram ni tampoco tengo tanta memoria ram. pero queria saber que tipo de proyecto con caracteristicas ia  podemos hacer para sumar al portfolio de acuerdo con el equipo que tengo? incorporar ia a los proyectos hoy en dia es una skill muy demandada, he visto que se desarrollan proyectos con langgraph, langchain, archivos notebook.yml o algo asi, estos se usan cuando queremos desarrollar un agente autonomo que realice cosas dentro de un proyecto sea un sitio web, una app, un sistema, como esta hecho gentle-shell? con alguno de estos? no necesariamente quiero hacer un proyecto si o si con algunas de estas tecnologias que te nombre pero si mi pc esta en condiciones podriamos verlo

**L2** — Hardware medido en esta sesión (2026-11-27): i3-10100F 4c/8t; WSL con **3.8 GB** de
RAM visibles (el fix acordado de +8 GB y `.wslconfig memory=10GB` **no está aplicado**); GT 710
2 GB DDR3 (Kepler, compute 3.5) = inservible para inferencia; 947 GB libres. Conclusión: el
proyecto no usa inferencia local. Ninguna decisión depende de la GPU.

**L3** — Decisión de dirección: el humano eligió "Servidor MCP sobre una API tuya" entre
cuatro direcciones ofrecidas (MCP / RAG con citas / agente con LangGraph / harness de evals).

**L4** — Respuestas del humano al cuestionario de alcance, verbatim: dominio = "Primero leer las
rutas de caja-inventario"; transporte = "stdio + streamable HTTP"; tools = "Lectura +
escritura con guardas".

**L5** — Inventario leído en `caja-inventario` (commit `2bb01e7`): 11 operaciones bajo
`/api/v1`, 5 scopes, y `/api/v1/openapi.json` publica el spec generado desde
`src/server/api/openapi.ts`. Precedente in-repo: `src/server/asistente/api.ts` ya consume esta
API como tool calls, así que el servidor MCP es el segundo consumidor del mismo contrato.
Decisión: repo aparte en `proyecto-de-ia-portfolio`, comunicación HTTP con el deploy existente.

**L6** — El harness de esta sesión rechazó una mutación en `caja-inventario`: el proyecto MCP
vive acá y no modifica el repo de origen. Si hiciera falta un cambio en `caja-inventario` para
exponer algo, es otro proyecto y otra sesión.

**L7** — Sobre el token de la demo: el humano no eligió entre producción, local o diferir. No
bloquea: T4 y T5 usan un cliente falso en los tests, `scripts/demo.ts` ya existe y lee
`CAJA_API_TOKEN` del entorno sin imprimirlo, y el token se emite recién al llegar a T6.

**L8** — Revisión de `src/tools/definiciones.ts` y decisiones tomadas antes de agregar las cuatro
tools de escritura: (a) el cast manual de `args` duplica la forma del schema Zod y puede driftear
sin que TypeScript lo note → helper `herramienta()` que ata `esquema` a `invocar` vía `z.infer`;
(b) `soloLectura`/`destructivo`/`idempotente` repetidos siete veces → helper `lectura()`;
(c) `metodo` duplica el tipo `Metodo` de `api-client.ts` → importarlo;
(d) faltan acentos en las descripciones, que las ve el modelo y cualquier cliente MCP;
(e) `reporte_top_productos` no declara la unidad que devuelve;
(f) falta la guía de "cuándo usar esta herramienta y no aquella" entre `listar_ventas` y
`reporte_caja`.

**L9** — Entorno medido: host Windows **8.106 MB** con un solo módulo de 8 GB DDR4-2666 (3 slots
libres); WSL entrega 3,8 GB por default y **no existe `.wslconfig`**; Windows 11 Pro 26300, WSL
2.5.7.0. `memory=10GB` queda descartado mientras el host tenga 8 GB: la RAM de WSL es un reparto,
no una suma. Paso gratis y seguro: `autoMemoryReclaim=gradual`. Después de agregar el módulo de
8 GB: `memory=8GB`, no 10. Este proyecto no necesita más RAM: el servidor MCP es un cliente HTTP
de ~60 MB.

**L10** — `caja-inventario` ya tiene `origin` en `github.com/Dariomercado/caja-inventario`; este
repo se creó con `git init` y no tenía remoto. Creado como **público**:
`github.com/Dariomercado/mcp-caja-inventario`, rama `main` (se renombró `feat/mcp-server`: `main`
no tenía commits porque se ramificó antes del primero), topics `mcp`, `model-context-protocol`,
typescript, nodejs, llm, ai-agents, rest-api, json-schema. Push verificado: último commit `37bc9a7`.

**L11** — T4 cerrado: commits `52eed08` (las cuatro tools + gate) y `37bc9a7` (regresiones).
**51/51 tests**, `tsc --noEmit` en 0. Verificación independiente (`gentle-ai-verify`): **PASS en S3,
S7, S8 y S9, 16 mutaciones todas cazadas**. Hallazgos que cerró: L8(f) (guía cruzada
`listar_ventas`/`reporte_caja`) y dos huecos reales de la suite — nada fallaba si el reintento de
venta disparaba en un 409/500 (duplicaría la venta) ni si la proyección cacheaba el precio entre
productos.

**L12** — Observación de la verificación, anotada y no "corregida": S3 dice "ninguna herramienta
acepta importes", pero `crear_producto`/`actualizar_producto` sí aceptan `precioCentavos` porque el
contrato lo exige (`required`). La interpretación correcta: el importe prohibido es el que se
*calcula* en una venta; el precio de catálogo lo fija un humano. No se rompe la creación de
productos para satisfacer una lectura literal.

**L13** — Demo ejecutada por el humano contra **producción** (2026-11-27) con un token de solo
lectura (`productos:read,ventas:read,reportes:read`, cupo 60/min). Evidencia: 7 herramientas
publicadas (el gate apagado se lee en el arranque por stderr), tres lecturas reales con
`precioFormateado` al lado del entero, `granTotalCentavos: 0` coherente con `$ 0,00`, y dos fechas
inválidas (`2026-02-30`, `2026-11`) rechazadas **sin salir a la red**. T6 parcialmente cubierto.

**L14** — Incidente: el token de la demo se pegó en el chat, así que quedó expuesto. **Revocado el
2026-11-27 desde el SQL Editor del panel de Supabase** (confirmado por el humano). La lección vale
para T6: el token se emite con `npm run token:emitir` y se pasa por variable de entorno leída de un
archivo (`CAJA_API_TOKEN="$(cat ~/.secrets/caja-token)" npm run demo`), nunca por el chat. Un token
en la conversación está comprometido aunque el riesgo sea bajo.

**L15** — Borde a pulir en T6: los errores de validación de argumentos llegan al modelo envueltos
en `MCP error -32602: Input validation error: ...`. El contenido es correcto y accionable; la
envoltura es ruido de protocolo que el modelo tiene que atravesar.

**L16** — Cuándo se necesita token: **T5 no lo necesita** (los tests usan el cliente falso). Se
emite recién para T6. Para la demo de escritura alcanza un token de solo lectura: el preview de
`registrar_venta` necesita `productos:read`, y el `confirmar: true` con ese token devuelve 403 —que
es justamente la guarda que hay que mostrar— sin mover stock de producción. Una escritura real se
demuestra contra el Docker local, no contra el deploy.

**L17** — T5 cerrado: transporte `streamable HTTP` con sesiones, sobre el mismo registro (S2).
Commits: `58f4863` (transporte) y `e0f3e62` (endurecimiento que salió de la verificación de L18).

1. **El registro no se duplica.** Cada sesión monta un `McpServer` con `crearServidor()`, la misma
   costura de T1/T2/T4. `http-servidor.ts` decide transporte; si registrara tools, el gate de S7
   tendría dos puertas que mantener sincronizadas. El test lo pina por comportamiento: con la
   escritura apagada `tools/list` devuelve 7 herramientas, con `MCP_WRITE_ENABLED=1` devuelve 11 —
   el mismo registro en dos configuraciones, no dos listas.
2. **Sesiones de verdad, y fallan cerrado.** El `sessionId` lo genera el servidor (`randomUUID`) y
   se guarda recién en `onsessioninitialized`, así que un `initialize` que falla a mitad de camino
   no deja una sesión fantasma en el mapa. Un `POST` sin `initialize` y sin sesión es **400**; una
   sesión desconocida es **404**, no se le crea una nueva: crearla convertiría a un cliente
   desincronizado en un cliente autorizado. `GET` (SSE) y `DELETE` (cierre) exigen sesión viva, y
   el `onclose` del transporte limpia la entrada.
3. **Loopback por defecto, exponerlo es una decisión.** El servidor guarda el token de la API (S6)
   y no tiene autenticación propia, así que escuchar en todas las interfaces repartiría las tools de
   escritura a cualquiera que llegue a la red. `MCP_HTTP_HOST` es un host, no una URL (rechaza
   `://` y `host:puerto`, que harían fallar `listen` con un error del sistema que no nombra la
   variable), y arrancar fuera de loopback imprime un aviso por stderr.
4. **El cuerpo se lee en casa, con tope de 1 MiB.** Leerlo nosotros permite responder 413 antes de
   gastar memoria y decidir si el pedido es `initialize` antes de buscar la sesión. Fuera de `/mcp`
   es 404; un verbo que el protocolo no usa es 405 con `Allow: GET, POST, DELETE` explícito.
5. **La config del transporte vive aparte de `Config`.** `cargarConfigHttp()` valida
   `MCP_HTTP_PORT` (entero 1-65535: `0` se rechaza aunque internamente signifique «efímero») y
   `MCP_HTTP_HOST`. Un error de tipeo en el puerto no puede impedir que arranque `stdio`, que no usa
   puertos.
6. **El test del transporte usa el cliente oficial del SDK**, no JSON-RPC armado a mano: lo que
   hay que probar es la interop. Si el cliente oficial no conversa con este servidor, el
   transporte no sirve aunque los tests de tools pasen en memoria. Ojo: la cláusula de S11 «el
   único test que abre un socket es el de streamable HTTP» **no se cumple** y no se cumplía antes
   de este trabajo — `api-client.test.ts` ya levanta un servidor efímero desde `c28a18e`. Queda
   registrado en L18.1 como discrepancia de spec, no como logro.
7. **Evidencia:** suite **59/59** (8 nuevos: 5 de socket, 3 de config HTTP), `tsc --noEmit` en 0, y
   ensayo real del entry point (`npm run start:http` + `curl`): `initialize` devuelve `200` con
   `mcp-session-id` y el `serverInfo` de `caja-inventario`, **stdout en 0 bytes** y los diagnósticos
   por stderr.

**L18** — Verificación independiente de T5 (`gentle-ai-verify`): tres hallazgos, dos del trabajo y
uno preexistente que la documentación daba por bueno.

1. **S11: la spec no se cumple, y ya no se cumplía.** `src/api-client.test.ts` levanta un servidor
   real (`createServer` + `listen(0)`) desde `c28a18e`, mucho antes de este transporte. El
   verificador marcó S11 **FAIL** con razón, y L17.6 afirmaba lo contrario. La cláusula literal
   («el único test que abre un socket es el de streamable HTTP») es falsa desde T1. No se reescribe
   la spec ni se borra ese test: se prueba el cliente HTTP de verdad, que es otra cosa que el
   protocolo MCP. Queda como decisión pendiente — corregir la spec o mover el test — sin impacto
   en el código.
2. **DNS rebinding: hueco real, corregido.** El verificador reprodujo un `initialize` con
   `Host: attacker.example` y `Origin: http://attacker.example`, obtuvo sesión válida y llegó a
   `crear_producto` con la escritura habilitada. Loopback solo no alcanza: el navegador resuelve el
   dominio del atacante a `127.0.0.1` y el pedido entra como si fuera local. Ahora el `Host` (y el
   `Origin` cuando viene) se compara contra loopback y las direcciones de las interfaces propias;
   lo que no está en la lista recibe **403** con log por stderr. Cero dependencias nuevas y el uso
   en LAN sigue funcionando, porque las IP propias están en la lista.
3. **Tres endurecimientos del mismo paso, más uno de honestidad en el log.** (a) Un cuerpo JSON
   roto devolvía **413** por confundirse con el tope de tamaño: ahora es **400**, y 413 queda solo
   para el tope. (b) Las sesiones no tenían tope ni expiración por inactividad: **32** y la que
   sobra recibe **503**, porque sin tope un cliente que reintenta `initialize` en bucle crece la
   memoria sin final. (c) `HOST_HTTP_DEFAULT` / `PUERTO_HTTP_DEFAULT` estaban duplicados entre
   `config.ts` y `http-servidor.ts`: ahora hay una sola definición. (d) La línea «listo» nombra la
   dirección real de bind además de la URL, porque con `0.0.0.0` la URL usable es loopback y
   decir solo eso escondía que el servidor escuchaba en toda la red.
4. **Dos mutaciones sobrevivían a la suite; ahora no.** Poner el host por defecto en `0.0.0.0` y
   sacar el tope de 1 MiB pasaban los 59 tests. Los tests nuevos de loopback efectivo (la IP de red
   no conecta) y de 413 las cazan. También se probaron M3 (sesión desconocida que se crea sola) y M7
   (`Host` ajeno permitido): las dos cazadas. Las pruebas se corrieron en una copia en `/tmp`, no en
   el worktree.
5. **Evidencia:** suite **64/64** (5 tests nuevos), `tsc --noEmit` en 0, y las cuatro mutaciones
   probadas con su rojo correspondiente. Todo eso vive en `e0f3e62`.
6. **Advisories que no se tocan ahora:** sin expiración por inactividad de sesiones (el tope alcanza
   para un servidor local); un cliente no-navegador sin `Origin` se acepta a propósito; y el puerto
   0 interno sigue siendo válido para tests aunque `MCP_HTTP_PORT=0` se rechace en la config de
   operación.

**L19** — T6 a medias: README escrito y verificado; falta la corrida de evidencia con token.

1. **`README.md` (200 líneas, commit `883829d`).** No existía. Lo redactó un worker con una ficha
   de hechos cerrada y lo verifiqué contra el código, afirmación por afirmación: los once tools y
   sus scopes, los tres hints (los siete de lectura salen de `lectura()` en
   `definiciones.ts:71`, los cuatro de escritura los declaran a mano), `cursor`,
   `cantidadVendida`, `ENTRADA`/`SALIDA`/`AJUSTE`, los argumentos de `registrar_venta`, la clave
   `<campo>Formateado`, el `randomUUID()` de `Idempotency-Key` y los códigos 401/403/404/429.
2. **El README declara lo que falta, no lo esconde.** Sección «Qué no está hecho»: S11
   incumplido, sin auth propia, sesiones sin expiración por inactividad, `Origin` ausente
   aceptado, sin paquete publicado y la envoltura `-32602` de L15.
3. **La verificación de los números es mía, no del worker.** Él no corrió la suite; yo sí:
   64/64 y `tsc --noEmit` en 0 después de escribir el README (el README no toca código, pero el
   número que publica tiene que estar medido).
4. **Falta la evidencia con corrida nueva.** `scripts/demo.ts` ya existía y no cambió. La
   evidencia de L13 es válida para el camino stdio, pero el token con el que se corrió fue
   revocado en L14 y desde entonces cambió el transporte HTTP. Para cerrar T6 hace falta emitir
   un token de solo lectura y correr `npm run demo`; el transcript va al log. **No se emite desde
   acá**: emitir escribe en la base de producción y la acción es del humano.

**L20** — T6 cerrado: evidencia real contra el deploy (2026-11-28).

1. **Token de la corrida.** `demo-mcp`, prefijo `cji_ZZBeUu5H`, scopes `productos:read`,
   `ventas:read`, `reportes:read`, cupo 5/min, vence `2026-11-29T05:15:35Z`. Se emitió con
   `--si-produccion` porque el `.env` de `caja-inventario` apunta a la base de producción
   (`emitir-token.ts:82` lo exige). El valor **nunca pasó por el chat**: un script lo extrajo a
   `~/.secrets/caja-token` con permisos `600` y redactó el token de la salida impresa. `--dias=1`
   en vez de `0`, para que venza solo si nos olvidamos de revocarlo.
2. **Lo que se vio.** Siete herramientas publicadas (el gate apagado se lee en el stderr del
   servidor), tres lecturas reales contra `https://caja-inventario-sage.vercel.app/api/v1`, y las
   dos fechas inválidas rechazadas **sin salir a la red**.
3. **La aritmética cierra sola.** `reporte_caja` del 2026-11-28 devolvió `granTotalCentavos:
   620000` con `granTotalFormateado: "$ 6.200,00"` y un pago en `EFECTIVO` — que es exactamente el
   precio de «Café molido 500g» de la misma corrida. El modelo no sumó nada: el servidor devolvió
   el entero y su formato (`presentacion.ts`).
4. **El transcript muestra la deuda de L15 sin adornos.** Las dos fechas inválidas vuelven como
   `MCP error -32602: Input validation error: Invalid arguments for tool reporte_caja: ...`. El
   contenido es correcto y accionable; la envoltura sigue siendo ruido de protocolo.
5. **La paginación por cursor del README es verificable.** `listar_productos` devolvió
   `siguienteCursor`, no una promesa: el README documenta lo que la respuesta trae.
6. **T6 cerrado:** README (`883829d`), guion de demo (ya existía, `scripts/demo.ts`) y evidencia de
   hoy. Con esto quedan T1-T6 completos. El token de la corrida vence solo mañana; revocarlo es lo
   correcto pero no urgente.

**L21** — Endurecimiento posterior a T6, sin `T#` en el plan: salió de leer el código propio después
de cerrar, no de una review. Dos cambios, dos commits.

1. **`cerrar()` abandonaba el apagado a la mitad (`4fbe370`).** El bucle `for … await` cortaba en el
   primer rechazo: las sesiones siguientes quedaban abiertas y `servidorHttp.close()` no llegaba a
   ejecutarse, así que el puerto quedaba tomado por un proceso que ya había decidido morir. Ahora
   `Promise.allSettled` intenta **todas**, el listener se cierra igual y los fallos se informan
   juntos. El entry point (`http.ts`) sale con `1` y el motivo por stderr en vez de morir callado.
   El test abre dos sesiones, rompe `McpServer.prototype.close` a propósito y verifica tres cosas:
   el conteo del error, que se intentaron **dos** cierres y que el puerto quedó libre. **(corregido en
   L22.2)**: la primera versión comprobaba el puerto con un `fetch`, que reusa el socket keep-alive
   que `closeAllConnections()` ya destruyó y por eso rechaza aunque el listener siga escuchando; esa
   aserción era vacía.
2. **Los mensajes de fecha no explicaban el rechazo (`b7bb018`, deuda de L15).** `formato YYYY-MM-DD`
   no dice cómo se ve una fecha válida y `no es una fecha del calendario` no dice qué tiene de malo
   `2026-02-30`. Ahora nombran un ejemplo y el fallo concreto. El test que ya rechazaba `2026-02-30`
   sin salir a la red pina además el mensaje: el texto es lo único que el modelo ve.
3. **Evidencia:** suite **65/65** y `tsc --noEmit` en 0, medidos después de los dos commits.
4. **Lo que NO se tocó, para no confundir cobertura con deuda saldada:** la envoltura
   `MCP error -32602: Input validation error: …` sigue ahí (se mejoró el contenido, no el sobre), y
   S11 sigue incumplido por `api-client.test.ts`. El README ya declara ambas.
5. **Riesgo: item 3.** El apagado fallido es contrato para quien supervise el proceso: qué sale
   por stderr y si el puerto queda libre. **(corregido en L22.3)**: el «de `0` a `1`» era falso —el
   baseline ya salía `1`, por un unhandled rejection—; lo que cambia es que el motivo se nombra y el
   puerto se libera.

**L22** — Verificación independiente de L21 (`gentle-ai-verify`, sobre `4fbe370..b7bb018`): el código
estaba bien y **dos afirmaciones mías eran falsas**, más tres huecos de suite. La review nativa de ese
mismo rango había aprobado con cuatro hallazgos no bloqueantes; el verificador encontró que dos de
esos avisos eran defectos de verdad.

1. **El cierre funciona, medido contra el baseline.** Sonda con dos sesiones y la primera `close()`
   rota: baseline `32f0d1c` → `close() llamados = 1`, segunda sesión **no** cerrada, puerto **abierto**;
   candidato → `close() llamados = 2`, segunda cerrada de verdad, puerto `ECONNREFUSED`. El bug que
   motivó L21.1 es real y está arreglado.
2. **L21.1b era falso: la aserción del puerto era vacía.** Mutación que borra `servidorHttp.close()`
   (puerto queda escuchando): la suite daba **65/65 verde**. El `fetch` final reusa el socket
   keep-alive que `closeAllConnections()` mató, así que rechaza igual, y `assert.rejects(p, 'texto')`
   toma el string como *mensaje*, no como matcher: cualquier rechazo pasa. Corregido con dos tests en
   `src/http.test.ts` — una conexión **nueva** con `node:net` que exige `ECONNREFUSED`, y una prueba de
   que la sesión que no falló **se cierra de verdad** y no solo se intenta. Con la mutación de
   `servidorHttp.close()` el test nuevo falla (`actual: undefined`).
3. **L21.5 era falso: el código de salida no cambió.** El baseline también salía `1`, por un unhandled
   rejection sin nombre; lo que cambia es el diagnóstico (`ERROR el apagado no termino limpio — …`) y
   que el puerto queda libre en vez de tomado. Además el camino del exit code **no tenía cobertura**:
   ningún test importaba ni lanzaba `src/http.ts`. Corregido moviendo la decisión a `src/apagado.ts`
   (`apagarAlSalir(servidor, salir, diagnostico)`), que `http.ts` engancha a `process.exit` y `logError`,
   con `src/apagado.test.ts` propio: cierre limpio → `0` sin diagnósticos; cierre sucio → `1` y el error
   entero. Revertir `salir(1)` a `salir(0)` lo pone en rojo.
4. **L21.2 estaba pinneado a medias.** Sacar `, por ejemplo 2026-11-28` dejaba la suite verde. Test
   nuevo con `fecha: "2026-11"` (formato roto) que exige el ejemplo.
5. **Deuda declarada y no tocada:** la envoltura `-32602` (L15) sigue; S11 sigue incumplido; y el
   mensaje de calendario nombra `2026-02-30` como ejemplo aunque la entrada haya sido otra fecha —
   cosmético, el modelo igual entiende el rechazo.
6. **Estado:** suite **69/69** (4 nuevos), `tsc --noEmit` en 0. Riesgo: **ninguno**. Las tres
   mutaciones que antes pasaban ahora fallan, y el único cambio observable de contrato —qué dice el
   stderr y que el puerto quede libre— quedó pinneado.

**L23** — Cierre de la deuda declarada, sin cambios de código: la spec, el README y la entrega.

1. **S11 corregida, porque era una spec derivada y no una cita.** La cláusula «el único test que
   abre un socket es el de `streamable HTTP`» era falsa desde `c28a18e` —mucho antes de que existiera
   el transporte— y hasta ahora se leía como un FAIL permanente, como si el código estuviera mal
   cuando el que estaba mal era el texto. Las specs `[derivado]` son decisiones nuestras y se
   corrigen cuando la realidad las desmiente; las citadas (S1-S4) no se tocan. S11 ahora dice lo que
   el código hace: los tests de tools no levantan procesos, y los dos que abren socket lo hacen
   porque lo que prueban es la red.
2. **El README deja de declarar un incumplimiento que ya no existe** (misma sección «Qué no está
   hecho», que sigue siendo honesta) y suma la sección que faltaba: cómo se registra el servidor en
   un cliente, con la forma `mcpServers` que Pi, Claude Desktop y Cursor comparten, ruta absoluta del
   entry point, credenciales en `env` y no en `args` —los argumentos se ven en `ps`—, el nombre
   `mcp__caja-inventario__<tool>` en Pi, 7 vs 11 herramientas según el gate, y la variante `url` para
   el transporte HTTP.
3. **CI (`.github/workflows/ci.yml`).** `npm ci` + `npm run typecheck` + `npm test` sobre Node 24 en
   push a `main` y en pull requests, con concurrencia que cancela la corrida vieja. Los 69 tests no
   corrían en ningún lado que no fuera esta máquina; el workflow es también la prueba de que el repo
   se instala y corre desde un checkout limpio (con `cache: npm`, la instalación es en frío la primera
   corrida y con caché las siguientes — `R3-003` de la review). No necesita secretos: la suite usa el cliente falso y puertos efímeros, no
   toca el deploy.

**L24** — Cierre de los dos hallazgos abiertos de la review de L23 (`R4-001` y `R3-001`).

1. **`R4-001`: el flush tenía techo cero.** Al esperar el drenaje de stderr sin límite, un pipe que
   nunca completa el callback convertía un apagado fallido y acotado en un proceso colgado —
   cambiaba un diagnóstico truncado por un cuelgue. `salidaTrasFlush` ahora arma un respaldo de
   **250 ms con `unref()`** y aplica el código de salida **una sola vez**: si el flush llega primero,
   el respaldo no hace nada; si no llega, se sale igual.
2. **`R3-001`: el enganche no lo probaba nadie.** `http.ts` no se puede importar sin levantar un
   servidor, así que dos señales apuntando a un mismo cierre era invisible para la suite. El enganche
   se mudó a `engancharSenales(servidor, { salir, diagnostico, senales })` en `apagado.ts`, con la
   fuente de señales inyectable. Los tests prueban que SIGINT y SIGTERM llegan al mismo cierre, que
   la segunda señal no cierra dos veces, y que un cierre sucio informa su motivo y sale con `1`.
3. **Evidencia:** suite **75/75** (4 nuevos), `tsc --noEmit` en 0, y cuatro mutaciones cazadas:
   sin respaldo, sin la guarda de una sola salida, sin enganchar SIGTERM y sin idempotencia. Las
   cuatro ponen la suite en rojo, que es lo que faltaba antes.
4. **Lo que sigue sin cubrirse:** nadie ejecuta el proceso real con una señal. La lógica del enganche
   está probada con un doble, no con el `process.once` real de Node; el único camino que probaría eso
   es un test que lance el entry point y mate el proceso, fuera del estilo actual de la suite.
   **Mitigado el 2026-11-29:** `FuenteSenales.once` ya no acepta `string` sino `Senal`, o sea
   `'SIGINT' | 'SIGTERM'`. Un nombre mal escrito pasa de manejador que nunca se dispara a error de
   compilación (`TS2345`, comprobado cambiando `'SIGTERM'` por `'SIGTERM '`). Sigue sin probarse el
   `process.once` real; lo que se cierra es el modo de falla silencioso.
