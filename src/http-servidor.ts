/**
 * Transporte `streamable HTTP` con sesiones (S2, S11).
 *
 * Tres decisiones que no son de estilo:
 *
 *  - **El registro es el mismo.** Cada sesion monta un `McpServer` con `crearServidor()`, la
 *    misma costura que usa `stdio.ts`. Este archivo decide transporte, no herramientas: si
 *    aca se registrara una tool, el gate fail-closed de S7 tendria dos puertas que mantener.
 *  - **Loopback por defecto.** El servidor guarda el token de la API (S6) y no tiene
 *    autenticacion propia, asi que escuchar en todas las interfaces repartiria la escritura a
 *    cualquiera que llegue a la red. `0.0.0.0` hay que pedirlo explicitamente.
 *  - **El cuerpo se lee aca, con tope.** El transporte acepta el cuerpo ya parseado; leerlo
 *    nosotros permite rechazar un cuerpo gigante con 413 antes de gastar memoria y detectar
 *    `initialize` antes de decidir si la sesion existe.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';

import type { ClienteApi } from './api-client.ts';
import { HOST_HTTP_DEFAULT, PUERTO_HTTP_DEFAULT, type Config } from './config.ts';
import { logError, logInfo } from './log.ts';
import { crearServidor } from './server.ts';

export const RUTA_MCP = '/mcp';

const LIMITE_CUERPO_BYTES = 1_048_576;

/**
 * Tope de sesiones vivas. Cada sesion monta un `McpServer` y no hay expiracion por inactividad,
 * asi que sin tope un cliente que reintenta `initialize` en bucle crece la memoria sin final.
 */
const LIMITE_SESIONES = 32;

export type OpcionesServidorHttp = {
  host?: string;
  /** 0 pide un puerto efimero al sistema: lo usan los tests. */
  puerto?: number;
  cliente?: ClienteApi;
};

export type ServidorHttp = {
  /** URL completa del endpoint MCP, lista para pasarle a un cliente. */
  url: string;
  puerto: number;
  cerrar(): Promise<void>;
};

type Sesion = { transporte: StreamableHTTPServerTransport; servidor: McpServer };

class CuerpoDemasiadoGrande extends Error {}
class CuerpoNoEsJson extends Error {}

/**
 * Defensa contra DNS rebinding: el navegador resuelve `attacker.example` a 127.0.0.1, el
 * pedido llega a este servidor y viaja con `Host: attacker.example`. Comparar el `Host` (y el
 * `Origin` cuando viene) contra las direcciones locales corta ese camino sin autenticacion
 * propia. Las herramientas siguen siendo alcanzables solo desde un cliente local de verdad.
 */
function anfitrionesLocales(): Set<string> {
  const nombres = new Set(['localhost', '127.0.0.1', '::1']);
  for (const entradas of Object.values(networkInterfaces())) {
    for (const entrada of entradas ?? []) {
      nombres.add(entrada.address.toLowerCase());
    }
  }
  return nombres;
}

/** `[::1]:3001`, `127.0.0.1:3001` y `127.0.0.1` tienen que quedar como el mismo host. */
function hostSinPuerto(valor: string): string | undefined {
  const limpio = valor.trim().toLowerCase();
  if (limpio === '') return undefined;

  if (limpio.startsWith('[')) {
    const cierre = limpio.indexOf(']');
    return cierre === -1 ? undefined : limpio.slice(1, cierre);
  }

  const corte = limpio.indexOf(':');
  return corte === -1 ? limpio : limpio.slice(0, corte);
}

function hostDeOrigen(origen: string): string | undefined {
  try {
    const host = new URL(origen).hostname.toLowerCase();
    return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  } catch {
    return undefined;
  }
}

function responderJson(res: ServerResponse, status: number, cuerpo: unknown, headers: Record<string, string> = {}): void {
  const texto = JSON.stringify(cuerpo);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(texto),
    ...headers,
  });
  res.end(texto);
}

function responderErrorJsonRpc(res: ServerResponse, status: number, codigo: number, mensaje: string): void {
  responderJson(res, status, { jsonrpc: '2.0', error: { code: codigo, message: mensaje }, id: null });
}

function idSesionDe(req: IncomingMessage): string | undefined {
  const crudo = req.headers['mcp-session-id'];
  const valor = Array.isArray(crudo) ? crudo[0] : crudo;
  return valor === undefined || valor.trim() === '' ? undefined : valor.trim();
}

async function leerCuerpo(req: IncomingMessage): Promise<unknown> {
  const partes: Buffer[] = [];
  let total = 0;

  for await (const parte of req) {
    const trozo = Buffer.isBuffer(parte) ? parte : Buffer.from(parte as string);
    total += trozo.length;
    if (total > LIMITE_CUERPO_BYTES) {
      throw new CuerpoDemasiadoGrande(`el cuerpo pasa el tope de ${LIMITE_CUERPO_BYTES} bytes`);
    }
    partes.push(trozo);
  }

  const texto = Buffer.concat(partes).toString('utf8');
  try {
    return JSON.parse(texto) as unknown;
  } catch {
    throw new CuerpoNoEsJson('el cuerpo no es JSON valido');
  }
}

export async function crearServidorHttp(
  config: Config,
  opciones: OpcionesServidorHttp = {},
): Promise<ServidorHttp> {
  const sesiones = new Map<string, Sesion>();
  const host = opciones.host ?? HOST_HTTP_DEFAULT;
  const puertoPedido = opciones.puerto ?? PUERTO_HTTP_DEFAULT;
  const permitidos = anfitrionesLocales();

  /**
   * Sesion nueva: se crea solo ante un `initialize` valido. El transporte se guarda recien en
   * `onsessioninitialized`, para que un initialize que falla a mitad de camino no deje una
   * sesion fantasma en el mapa.
   */
  const abrirSesion = async (req: IncomingMessage, res: ServerResponse, cuerpo: unknown): Promise<void> => {
    if (sesiones.size >= LIMITE_SESIONES) {
      logInfo(`pedido rechazado: ${LIMITE_SESIONES} sesiones abiertas, el tope del servidor`);
      responderErrorJsonRpc(res, 503, -32000, 'Demasiadas sesiones abiertas: cerra alguna con DELETE.');
      return;
    }

    const transporte = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (idSesion) => {
        sesiones.set(idSesion, { transporte, servidor });
      },
    });

    transporte.onclose = () => {
      const idSesion = transporte.sessionId;
      if (idSesion !== undefined) sesiones.delete(idSesion);
    };

    const servidor = crearServidor(config, opciones.cliente);
    await servidor.connect(transporte);
    await transporte.handleRequest(req, res, cuerpo);
  };

  const manejarPost = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let cuerpo: unknown;
    try {
      cuerpo = await leerCuerpo(req);
    } catch (error) {
      const grande = error instanceof CuerpoDemasiadoGrande;
      const detalle = error instanceof Error ? error.message : String(error);
      logInfo(`pedido rechazado: ${detalle}`);
      responderErrorJsonRpc(res, grande ? 413 : 400, -32000, `Cuerpo invalido: ${detalle}`);
      return;
    }

    const idSesion = idSesionDe(req);
    const sesion = idSesion === undefined ? undefined : sesiones.get(idSesion);

    if (sesion !== undefined) {
      await sesion.transporte.handleRequest(req, res, cuerpo);
      return;
    }

    if (idSesion !== undefined) {
      responderErrorJsonRpc(res, 404, -32001, 'Sesion desconocida: el cliente tiene que inicializar una nueva.');
      return;
    }

    if (isInitializeRequest(cuerpo)) {
      await abrirSesion(req, res, cuerpo);
      return;
    }

    responderErrorJsonRpc(res, 400, -32000, 'Falta el id de sesion: el primer pedido tiene que ser initialize.');
  };

  /** GET (stream SSE) y DELETE (cierre de sesion) solo tienen sentido sobre una sesion viva. */
  const manejarConSesion = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const idSesion = idSesionDe(req);
    const sesion = idSesion === undefined ? undefined : sesiones.get(idSesion);

    if (sesion === undefined) {
      responderErrorJsonRpc(res, 404, -32001, 'Sesion desconocida: el cliente tiene que inicializar una nueva.');
      return;
    }

    await sesion.transporte.handleRequest(req, res);
  };

  const servidorHttp = createServer((req, res) => {
    void (async () => {
      try {
        const ruta = new URL(req.url ?? '/', 'http://localhost').pathname;

        const hostPedido = req.headers.host === undefined ? undefined : hostSinPuerto(req.headers.host);
        const origen = req.headers.origin;
        const origenHost = origen === undefined ? undefined : hostDeOrigen(origen);

        if (hostPedido === undefined || !permitidos.has(hostPedido) || (origen !== undefined && (origenHost === undefined || !permitidos.has(origenHost)))) {
          logInfo(`pedido rechazado: Host "${req.headers.host ?? 'ausente'}" u Origin "${origen ?? 'ausente'}" no es una direccion local`);
          responderJson(res, 403, { error: 'Host u Origin no permitido' });
          return;
        }

        if (ruta !== RUTA_MCP) {
          responderJson(res, 404, { error: 'No encontrado' });
          return;
        }

        if (req.method === 'POST') {
          await manejarPost(req, res);
          return;
        }

        if (req.method === 'GET' || req.method === 'DELETE') {
          await manejarConSesion(req, res);
          return;
        }

        responderJson(
          res,
          405,
          { error: `Metodo ${req.method ?? 'desconocido'} no soportado en ${RUTA_MCP}` },
          { allow: 'GET, POST, DELETE' },
        );
      } catch (error) {
        logError('fallo el pedido HTTP', error);
        if (!res.headersSent) {
          responderJson(res, 500, { error: 'Fallo interno del servidor MCP' });
          return;
        }
        res.end();
      }
    })();
  });

  await new Promise<void>((resolver, rechazar) => {
    const alFallar = (error: Error): void => rechazar(error);
    servidorHttp.once('error', alFallar);
    servidorHttp.listen(puertoPedido, host, () => {
      servidorHttp.off('error', alFallar);
      resolver();
    });
  });

  const direccion = servidorHttp.address();
  const puerto = typeof direccion === 'object' && direccion !== null ? direccion.port : puertoPedido;
  const hostVisible = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;

  return {
    url: `http://${hostVisible}:${puerto}${RUTA_MCP}`,
    puerto,
    cerrar: async (): Promise<void> => {
      // Un cierre que falla no puede dejar al resto de las sesiones abiertas ni saltarse el
      // cierre del listener: se intentan todas, se juntan los errores y recien despues se
      // informa. Con un `for ... await` el primer rechazo abandonaba el apagado a la mitad.
      const fallos: unknown[] = [];
      const cierres = await Promise.allSettled(
        [...sesiones.values()].map((sesion) => sesion.servidor.close()),
      );
      for (const cierre of cierres) {
        if (cierre.status === 'rejected') {
          logError('una sesion no se cerro limpio', cierre.reason);
          fallos.push(cierre.reason);
        }
      }
      sesiones.clear();

      // Un SSE abierto mantiene la conexion viva y `close()` esperaria para siempre.
      servidorHttp.closeAllConnections();
      try {
        await new Promise<void>((resolver, rechazar) => {
          servidorHttp.close((error) => (error ? rechazar(error) : resolver()));
        });
      } catch (error) {
        fallos.push(error);
      }

      if (fallos.length > 0) {
        const detalle = fallos
          .map((fallo) => (fallo instanceof Error ? `${fallo.name}: ${fallo.message}` : String(fallo)))
          .join('; ');
        throw new Error(`el cierre no termino limpio (${fallos.length}): ${detalle}`);
      }
    },
  };
}
