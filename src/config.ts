/**
 * Configuracion del servidor MCP, validada al arrancar.
 *
 * Dos decisiones que no son de estilo:
 *  - El token de la API vive solo aca. El cliente MCP nunca lo ve ni puede elegirlo por
 *    argumento: MCP es un limite de confianza, no un pasamanos (S6).
 *  - La escritura es fail-closed: sin `MCP_WRITE_ENABLED=1` el servidor es de solo lectura (S7).
 */

export type Config = {
  apiUrl: string;
  apiToken: string;
  writeEnabled: boolean;
  timeoutMs: number;
};

/**
 * Configuracion del transporte HTTP, separada de `Config` a proposito: `stdio` no necesita
 * puerto ni host, y un error de tipeo en `MCP_HTTP_PORT` no tiene por que impedir que arranque
 * el transporte que no usa puertos.
 */
export type ConfigHttp = {
  host: string;
  puerto: number;
};

const TIMEOUT_DEFAULT_MS = 10_000;
export const HOST_HTTP_DEFAULT = '127.0.0.1';
export const PUERTO_HTTP_DEFAULT = 3001;

function textoRequerido(env: NodeJS.ProcessEnv, nombre: string): string {
  const valor = (env[nombre] ?? '').trim();
  if (valor === '') {
    throw new Error(`Falta ${nombre}. Definilo en el entorno; el servidor no arranca sin ese valor.`);
  }
  return valor;
}

function urlBase(valor: string): string {
  let parsed: URL;
  try {
    parsed = new URL(valor);
  } catch {
    throw new Error(`CAJA_API_URL no es una URL valida: ${valor}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`CAJA_API_URL tiene que ser http o https, no ${parsed.protocol}`);
  }
  return valor.replace(/\/+$/, '');
}

function timeoutMs(env: NodeJS.ProcessEnv): number {
  const crudo = (env.CAJA_API_TIMEOUT_MS ?? '').trim();
  if (crudo === '') return TIMEOUT_DEFAULT_MS;

  const valor = Number(crudo);
  if (!Number.isInteger(valor) || valor <= 0) {
    throw new Error(`CAJA_API_TIMEOUT_MS tiene que ser un entero positivo en milisegundos, no "${crudo}"`);
  }
  return valor;
}

export function cargarConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    apiUrl: urlBase(textoRequerido(env, 'CAJA_API_URL')),
    apiToken: textoRequerido(env, 'CAJA_API_TOKEN'),
    writeEnabled: (env.MCP_WRITE_ENABLED ?? '').trim() === '1',
    timeoutMs: timeoutMs(env),
  };
}

function hostHttp(env: NodeJS.ProcessEnv): string {
  const crudo = (env.MCP_HTTP_HOST ?? '').trim();
  if (crudo === '') return HOST_HTTP_DEFAULT;

  // Un host, no una URL: con `://` o `:` el `listen` falla con un error del sistema que no
  // explica cual era la variable.
  if (crudo.includes(':') || crudo.includes('/')) {
    throw new Error(`MCP_HTTP_HOST es un host, no una URL ni host:puerto: "${crudo}"`);
  }
  return crudo;
}

function puertoHttp(env: NodeJS.ProcessEnv): number {
  const crudo = (env.MCP_HTTP_PORT ?? '').trim();
  if (crudo === '') return PUERTO_HTTP_DEFAULT;

  const valor = Number(crudo);
  if (!Number.isInteger(valor) || valor <= 0 || valor > 65_535) {
    throw new Error(`MCP_HTTP_PORT tiene que ser un entero entre 1 y 65535, no "${crudo}"`);
  }
  return valor;
}

/**
 * Host y puerto del transporte HTTP. El default es loopback: el servidor guarda el token de la
 * API (S6) y no tiene autenticacion propia, asi que exponerlo a la red tiene que ser una
 * decision explicita de quien lo corre, no un default comodo.
 */
export function cargarConfigHttp(env: NodeJS.ProcessEnv = process.env): ConfigHttp {
  return { host: hostHttp(env), puerto: puertoHttp(env) };
}
