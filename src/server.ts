import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { crearClienteApi, type ClienteApi } from './api-client.ts';
import type { Config } from './config.ts';
import { herramientasDeEscritura, herramientasDeLectura, type DefinicionTool } from './tools/definiciones.ts';
import { registrarHerramientas } from './tools/registrar.ts';

export const NOMBRE_SERVIDOR = 'caja-inventario';
export const VERSION_SERVIDOR = '0.1.0';

/**
 * El unico punto donde se decide que herramientas existen. Es la costura que usa el gate de
 * escritura (S7) y tambien los tests, que pasan un cliente falso.
 *
 * Fail-closed: el registro conoce las once, pero se publican las de escritura solo con
 * `MCP_WRITE_ENABLED=1`. Con la escritura apagada, un cliente no ve ni puede invocar una tool
 * que escribe: no hay caso en que aparezca y falle recien al llamarla.
 */
export function definicionesDisponibles(config: Pick<Config, 'writeEnabled'>): DefinicionTool[] {
  if (!config.writeEnabled) return herramientasDeLectura();
  return [...herramientasDeLectura(), ...herramientasDeEscritura()];
}

export function crearServidor(config: Config, cliente: ClienteApi = crearClienteApi(config)): McpServer {
  const server = new McpServer({ name: NOMBRE_SERVIDOR, version: VERSION_SERVIDOR });
  registrarHerramientas(server, definicionesDisponibles(config), { cliente });
  return server;
}
