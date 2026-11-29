# mcp-caja-inventario

[![CI](https://github.com/Dariomercado/mcp-caja-inventario/actions/workflows/ci.yml/badge.svg)](https://github.com/Dariomercado/mcp-caja-inventario/actions/workflows/ci.yml)

Servidor [MCP](https://modelcontextprotocol.io) que expone la API pública de
`caja-inventario` como herramientas para cualquier cliente MCP (Pi, Claude Desktop, Cursor).
No es un notebook ni un demo descartable: es un proceso Node que un cliente real lanza y
consume, y no usa inferencia local en ninguna parte. El servidor es un cliente HTTP tipado
sobre `/api/v1`; el modelo que conversa con él vive del otro lado del protocolo.

Contrato de origen: `https://caja-inventario-sage.vercel.app/api/v1` (11 operaciones, 5
scopes). Este repo es el segundo consumidor de ese contrato.

## Qué expone

Once herramientas, una por operación del contrato, sin excepciones (S5). Siete de lectura y
cuatro de escritura.

| Herramienta | Qué hace | Scope | Tipo |
| --- | --- | --- | --- |
| `listar_productos` | Página de productos con stock y precio; pagina por cursor. | `productos:read` | lectura |
| `obtener_producto` | Un producto por su id interno (no por SKU). | `productos:read` | lectura |
| `listar_ventas` | Página de ventas, de la más nueva a la más vieja. | `ventas:read` | lectura |
| `obtener_venta` | Una venta con sus líneas y sus pagos. | `ventas:read` | lectura |
| `reporte_ventas_por_dia` | Total facturado y cantidad de ventas por día, incluidos los días sin ventas. | `reportes:read` | lectura |
| `reporte_top_productos` | Productos ordenados por unidades vendidas (`cantidadVendida`), no por monto. | `reportes:read` | lectura |
| `reporte_caja` | Cierre de un día: totales por medio de pago y gran total. | `reportes:read` | lectura |
| `crear_producto` | Alta de producto en el catálogo. | `productos:write` | escritura |
| `actualizar_producto` | PATCH parcial de nombre, precio o estado activo. | `productos:write` | escritura |
| `ajustar_stock` | Movimiento `ENTRADA` / `SALIDA` / `AJUSTE` sobre un producto. | `productos:write` | escritura |
| `registrar_venta` | Venta en dos fases: proyección y commit. | `ventas:write` | escritura |

Cada tool declara `readOnlyHint`, `destructiveHint` e `idempotentHint` para que el cliente
advierta antes de llamar a una herramienta que escribe.

Los importes viajan en centavos enteros. Además del entero, el servidor agrega al lado una
clave `<campo>Formateado` con el valor en pesos (`es-AR`, ARS), para que el modelo muestre un
precio en vez de calcularlo (`src/tools/presentacion.ts`).

## Guardas de escritura

Cuatro reglas que el servidor hace cumplir, no que documenta y espera:

1. **El gate es fail-closed.** Las cuatro tools de escritura se publican solo con
   `MCP_WRITE_ENABLED=1`. Con la escritura apagada no aparecen en `tools/list` y no se pueden
   invocar: no existe el caso en que se vean y fallen recién al llamarlas. El registro conoce
   las once herramientas y publica las que corresponden (`src/server.ts`).
2. **`registrar_venta` es de dos fases.** Sin `confirmar` (default `false`) devuelve la venta
   proyectada —total, subtotal por línea y stock resultante por producto— y no escribe nada.
   Con `confirmar: true` la registra y descuenta stock. La proyección lee cada producto con
   `obtener_producto`, así que necesita además el scope `productos:read`; si esa lectura falla,
   la proyección falla en vez de inventar un total (`src/tools/venta.ts`).
3. **Nadie manda el importe de una venta.** Los argumentos de `registrar_venta` son
   `productoId`, `cantidad`, `medioPago` y `confirmar`: precios, totales y pagos los calcula el
   servidor. `crear_producto` y `actualizar_producto` sí reciben `precioCentavos`, porque el
   contrato lo exige y el precio de catálogo lo fija un humano; el importe prohibido es el que
   se calcula en una venta.
4. **La clave de idempotencia la genera el servidor.** `cometerVenta` crea un `randomUUID()`
   por invocación, lo manda como `Idempotency-Key` y lo reusa en su único reintento ante error
   de red o timeout. El modelo no puede elegirla: si pudiera, un reintento suyo con otra clave
   cobraría dos veces (`src/tools/venta.ts`).

Los errores de la API se traducen a una instrucción accionable: 401 pide reemitir el token,
403 nombra el scope que falta, 404 manda a verificar el id, 429 informa el `Retry-After`, y un
timeout aclara que no es un problema de los argumentos (`src/tools/registrar.ts`).

## Dos transportes, un solo registro

Ambos transportes montan el mismo `McpServer` que produce `crearServidor()`; ninguno registra
herramientas por su cuenta. Si el gate de escritura tuviera dos puertas, habría dos verdades
que mantener sincronizadas.

- **stdio** — `src/stdio.ts`, el camino de Pi, Claude Desktop y Cursor. Bajo este transporte
  stdout es el canal del protocolo: todos los diagnósticos van a stderr (`src/log.ts`), porque
  un `console.log` suelto corrompe el JSON-RPC y el cliente se desconecta sin explicar nada.
- **Streamable HTTP con sesiones** — `src/http.ts` sobre `src/http-servidor.ts`, para
  desplegarlo. Endpoint: `/mcp`. El `sessionId` lo genera el servidor ante un `initialize`
  válido y se guarda recién cuando la sesión quedó inicializada, así que un handshake fallido
  no deja una sesión fantasma.

Loopback no es toda la frontera de confianza. El servidor guarda el token de la API y no tiene
autenticación propia, así que además del default en `127.0.0.1`:

| Situación | Respuesta |
| --- | --- |
| `Host` u `Origin` que no es loopback ni una IP propia (DNS rebinding) | `403` |
| Ruta distinta de `/mcp` | `404` |
| `POST` sin sesión y sin `initialize` | `400` |
| Sesión desconocida en `POST`, `GET` o `DELETE` | `404`, no se crea una nueva |
| Cuerpo mayor a 1 MiB | `413` |
| Cuerpo que no es JSON | `400` |
| Verbo que el protocolo no usa | `405` con `Allow: GET, POST, DELETE` |
| Sesión 33 con 32 abiertas | `503` |

La comparación del `Host` corta el DNS rebinding: el navegador resuelve el dominio del atacante
a `127.0.0.1` y el pedido entra como si fuera local. Las IP de las interfaces propias están en
la lista, así que usarlo en LAN sigue funcionando.

## Entorno

| Variable | Requerida | Default | Qué hace |
| --- | --- | --- | --- |
| `CAJA_API_URL` | sí | — | Base de `/api/v1`; tiene que ser `http` o `https`. Se normaliza la barra final. |
| `CAJA_API_TOKEN` | sí | — | Token de la API. Vive solo en el servidor: el cliente MCP nunca lo ve ni puede elegirlo por argumento. |
| `MCP_WRITE_ENABLED` | no | apagada | Solo el valor `1` habilita las tools de escritura; cualquier otro valor deja el servidor en solo lectura. |
| `CAJA_API_TIMEOUT_MS` | no | `10000` | Timeout por pedido a la API, entero positivo en milisegundos. |
| `MCP_HTTP_PORT` | no | `3001` | Puerto del transporte HTTP, entero entre 1 y 65535 (`0` se rechaza en la config de operación). |
| `MCP_HTTP_HOST` | no | `127.0.0.1` | Host de bind, no una URL: cualquier valor con `:` o `/` (`http://...`, `host:puerto`) se rechaza. Fuera de loopback imprime un aviso por stderr. |

La config se valida al arrancar (`src/config.ts`) y un valor inválido aborta con un mensaje que
nombra la variable; no hay defaults silenciosos para la URL ni para el token.

## Cómo correrlo

Requiere Node >= 24 (el código TypeScript se ejecuta directo, sin paso de build).

```bash
npm install

export CAJA_API_URL='https://caja-inventario-sage.vercel.app/api/v1'
export CAJA_API_TOKEN="$(cat ~/.secrets/caja-token)"   # nunca pegarlo en el chat ni en un repo

npm start          # stdio
npm run start:http # HTTP en http://127.0.0.1:3001/mcp
```

Para habilitar escritura, agregar `MCP_WRITE_ENABLED=1` al entorno del servidor. Un cliente
stdio lanza `node src/stdio.ts` con esas variables; uno HTTP hace `initialize` contra `/mcp` y
reusa el `mcp-session-id` que devuelve el servidor.

| Script | Qué hace |
| --- | --- |
| `npm start` | `node src/stdio.ts`: servidor por stdio. |
| `npm run start:http` | `node src/http.ts`: servidor HTTP en `/mcp`. |
| `npm run demo` | `node scripts/demo.ts`: levanta el stdio real y imprime una transcripción. |
| `npm run contrato:actualizar` | Refresca `contrato/openapi.json` desde el spec público. |
| `npm test` | `node --test "src/**/*.test.ts"`. |
| `npm run typecheck` | `tsc --noEmit`. |

## Cómo conectarlo a un cliente

El servidor se registra como cualquier MCP local: el cliente lo lanza por stdio y le pasa el
entorno. `command` + `args` apuntan al entry point del checkout, así que la ruta va **absoluta**;
las credenciales van en `env`, nunca en `args`, porque los argumentos se ven en `ps`.

Pi lee `~/.pi/agent/mcp.json` (usuario) o `.pi/mcp.json` (proyecto, después de confiar en el
proyecto); Claude Desktop usa `claude_desktop_config.json` y Cursor `.cursor/mcp.json`. Los tres
comparten la misma forma:

```json
{
  "mcpServers": {
    "caja-inventario": {
      "command": "node",
      "args": ["/ruta/absoluta/a/mcp-caja-inventario/src/stdio.ts"],
      "env": {
        "CAJA_API_URL": "https://caja-inventario-sage.vercel.app/api/v1",
        "CAJA_API_TOKEN": "cji_..."
      }
    }
  }
}
```

En Pi las herramientas aparecen como `mcp__caja-inventario__listar_productos`. Sin
`MCP_WRITE_ENABLED` se publican 7; con `MCP_WRITE_ENABLED=1`, 11.

Si el cliente habla HTTP en vez de lanzar un proceso, levantá `npm run start:http` y apuntalo a la
URL del transporte:

```json
{ "mcpServers": { "caja-inventario": { "url": "http://127.0.0.1:3001/mcp" } } }
```

El transporte HTTP no tiene autenticación propia (ver [Qué no está hecho](#qué-no-está-hecho)):
escucha en loopback y lo que lo expone es una decisión explícita de quien lo corre.

## Demo

`npm run demo` necesita `CAJA_API_TOKEN` en el entorno y arranca el servidor por stdio de
verdad, con `StdioClientTransport`, que es el mismo camino que usa un cliente real. Imprime qué
herramientas se publicaron, tres lecturas contra la API, y lo que el servidor se niega a hacer
(dos fechas inválidas, rechazadas sin salir a la red). El token se lee del entorno y nunca se
imprime.

Contra el deploy de producción alcanza un token de solo lectura: el preview de
`registrar_venta` necesita `productos:read` y el `confirmar: true` devuelve 403, que es
justamente la guarda que hay que mostrar, sin mover stock real. Una escritura completa se
demuestra contra el `caja-inventario` local.

## Contrato y tests

`contrato/openapi.json` es una copia del spec publicado por `GET /api/v1/openapi.json`, que es
público (los datos no): eso permite verificar la correspondencia sin guardar un secreto en CI.
`npm run contrato:actualizar` lo refresca; el diff del fixture en el PR es la señal de que el
contrato cambió.

`src/contrato.test.ts` compara el registro de herramientas contra ese fixture y falla ante
drift: que una operación no tenga tool, que una tool apunte a una ruta que el contrato no
publica, o que el scope declarado no sea el que el contrato pide. Los tests de tools usan el par
de transporte en memoria del SDK; los del transporte HTTP hablan con el cliente oficial.

Evidencia actual: **69/69 tests** y `tsc --noEmit` en 0.

## Qué no está hecho

- **Dos tests abren sockets.** `src/http.test.ts` porque lo que prueba es el transporte real, y
  `src/api-client.test.ts` porque prueba el cliente HTTP contra un servidor real y no contra un
  mock. La spec (S11) declara los dos y el motivo de cada uno; la versión anterior decía «el único
  test que abre un socket», falso desde antes de que existiera el transporte.
- **No hay autenticación propia.** El token de la API es la única barrera, y el default en
  loopback más la validación de `Host`/`Origin` son la defensa de red. Exponerlo en todas las
  interfaces es una decisión explícita de quien lo corre, no un default.
- **Las sesiones no expiran por inactividad.** Tienen tope (32) y la que sobra recibe 503, que
  alcanza para un servidor local; no hay barrido de sesiones viejas.
- **Un cliente no-navegador sin `Origin` se acepta a propósito**: la validación de `Origin` solo
  aplica cuando el header viene.
- **No hay paquete publicado.** `package.json` es `private`, no hay build ni imagen: se corre
  desde el checkout.
- **Los errores de argumentos llegan envueltos.** Un schema inválido vuelve al modelo como
  `MCP error -32602: Input validation error: ...`. El contenido es correcto y accionable, pero la
  envoltura es ruido de protocolo que queda por pulir.
- **No hay inferencia local ni GPU** en ninguna parte, ni la necesita: el proceso es un cliente
  HTTP de pocos MB.

## Estructura

| Ruta | Responsabilidad |
| --- | --- |
| `src/config.ts` | Config validada al arrancar; `Config` y `ConfigHttp` separadas. |
| `src/server.ts` | `crearServidor()` y el gate de escritura: el único punto que decide qué tools existen. |
| `src/tools/definiciones.ts` | Las once herramientas como datos: schema Zod, ruta, método, scope y handler. |
| `src/tools/registrar.ts` | Registro en el `McpServer` y traducción de fallos a mensajes accionables. |
| `src/tools/venta.ts` | Proyección/commit de `registrar_venta` e idempotencia. |
| `src/tools/presentacion.ts` | Formateo de centavos junto al entero. |
| `src/api-client.ts` | Cliente HTTP tipado sobre `/api/v1`; no loguea nada. |
| `src/stdio.ts` / `src/http.ts` | Entry points de cada transporte. |
| `src/http-servidor.ts` | Sesiones, tope de cuerpo, validación de `Host`/`Origin`, códigos de estado. |
| `scripts/demo.ts` | Transcripción contra la API real sin imprimir el token. |
| `scripts/actualizar-contrato.ts` | Refresco del fixture del contrato. |
