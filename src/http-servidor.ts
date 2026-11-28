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

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';

import type { ClienteApi } from './api-client.ts';
import type { Config } from './config.ts';
import { logError, logInfo } from './log.ts';
import { crearServidor } from './server.ts';

export const RUTA_MCP = '/mcp';

const LIMITE_CUERPO_BYTES = 1_048_576;
const HOST_DEFAULT = '127.0.0.1';
const PUERTO_DEFAULT = 3001;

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

class CuerpoInvalido extends Error {}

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
      throw new CuerpoInvalido(`el cuerpo pasa el tope de ${LIMITE_CUERPO_BYTES} bytes`);
    }
    partes.push(trozo);
  }

  const texto = Buffer.concat(partes).toString('utf8');
  try {
    return JSON.parse(texto) as unknown;
  } catch {
    throw new CuerpoInvalido('el cuerpo no es JSON');
  }
}

export async function crearServidorHttp(
  config: Config,
  opciones: OpcionesServidorHttp = {},
): Promise<ServidorHttp> {
  const sesiones = new Map<string, Sesion>();
  const host = opciones.host ?? HOST_DEFAULT;
  const puertoPedido = opciones.puerto ?? PUERTO_DEFAULT;

  /**
   * Sesion nueva: se crea solo ante un `initialize` valido. El transporte se guarda recien en
   * `onsessioninitialized`, para que un initialize que falla a mitad de camino no deje una
   * sesion fantasma en el mapa.
   */
  const abrirSesion = async (req: IncomingMessage, res: ServerResponse, cuerpo: unknown): Promise<void> => {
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
      const detalle = error instanceof Error ? error.message : String(error);
      logInfo(`pedido rechazado: ${detalle}`);
      responderErrorJsonRpc(res, 413, -32000, `Cuerpo invalido: ${detalle}`);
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
      for (const sesion of sesiones.values()) {
        await sesion.servidor.close();
      }
      sesiones.clear();

      // Un SSE abierto mantiene la conexion viva y `close()` esperaria para siempre.
      servidorHttp.closeAllConnections();
      await new Promise<void>((resolver, rechazar) => {
        servidorHttp.close((error) => (error ? rechazar(error) : resolver()));
      });
    },
  };
}
