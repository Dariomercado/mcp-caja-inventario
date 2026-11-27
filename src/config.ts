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

const TIMEOUT_DEFAULT_MS = 10_000;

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
