/**
 * Cliente HTTP tipado sobre `/api/v1` de caja-inventario.
 *
 * No loguea nada: bajo transporte stdio, stdout es el canal del protocolo (S10). Quien
 * necesite diagnostico lo escribe en stderr desde afuera.
 *
 * Todo fallo sale como ErrorApi con un `motivo` explicito, para que la capa de tools pueda
 * traducirlo a un mensaje util en vez de devolverle al modelo un "fetch failed".
 */

export type MotivoError = 'http' | 'red' | 'timeout' | 'json';

export class ErrorApi extends Error {
  readonly motivo: MotivoError;
  readonly status: number | null;
  readonly retryAfterSegundos: number | null;

  constructor(
    motivo: MotivoError,
    mensaje: string,
    status: number | null = null,
    retryAfterSegundos: number | null = null,
    cause?: unknown,
  ) {
    super(mensaje, cause === undefined ? undefined : { cause });
    this.name = 'ErrorApi';
    this.motivo = motivo;
    this.status = status;
    this.retryAfterSegundos = retryAfterSegundos;
  }
}

export type Metodo = 'GET' | 'POST' | 'PATCH';

export type ParametrosQuery = Record<string, string | number | boolean | undefined>;

export type OpcionesPedido = {
  query?: ParametrosQuery;
  cuerpo?: unknown;
};

export type ClienteApi = {
  pedir<T>(metodo: Metodo, ruta: string, opciones?: OpcionesPedido): Promise<T>;
};

type ConfigCliente = {
  apiUrl: string;
  apiToken: string;
  timeoutMs: number;
};

function construirUrl(apiUrl: string, ruta: string, query?: ParametrosQuery): string {
  const params = new URLSearchParams();
  for (const [clave, valor] of Object.entries(query ?? {})) {
    if (valor === undefined) continue;
    params.append(clave, String(valor));
  }
  const sufijo = params.size > 0 ? `?${params.toString()}` : '';
  return `${apiUrl}${ruta}${sufijo}`;
}

function segundosDeRetryAfter(res: Response): number | null {
  const crudo = res.headers.get('retry-after');
  if (crudo === null) return null;
  const valor = Number(crudo);
  return Number.isFinite(valor) ? valor : null;
}

async function mensajeDeError(res: Response): Promise<string> {
  const crudo = await res.text().catch(() => '');
  if (crudo !== '') {
    try {
      const cuerpo: unknown = JSON.parse(crudo);
      if (typeof cuerpo === 'object' && cuerpo !== null) {
        const posible = cuerpo as Record<string, unknown>;
        if (typeof posible.error === 'string' && posible.error !== '') return posible.error;
        if (typeof posible.message === 'string' && posible.message !== '') return posible.message;
      }
    } catch {
      // Cuerpo no JSON (un 502 de proxy en HTML, por ejemplo): cae al texto crudo.
    }
    return crudo.slice(0, 300);
  }
  return res.statusText === '' ? `HTTP ${res.status}` : res.statusText;
}

function esTimeout(error: unknown): boolean {
  const nombre = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  if (nombre === 'TimeoutError' || nombre === 'AbortError') return true;
  const causa = typeof error === 'object' && error !== null ? (error as { cause?: unknown }).cause : undefined;
  const nombreCausa =
    typeof causa === 'object' && causa !== null ? (causa as { name?: unknown }).name : undefined;
  return nombreCausa === 'TimeoutError' || nombreCausa === 'AbortError';
}

export function crearClienteApi(config: ConfigCliente): ClienteApi {
  return {
    async pedir<T>(metodo: Metodo, ruta: string, opciones: OpcionesPedido = {}): Promise<T> {
      const headers: Record<string, string> = {
        authorization: `Bearer ${config.apiToken}`,
        accept: 'application/json',
      };
      if (opciones.cuerpo !== undefined) headers['content-type'] = 'application/json';

      const init: RequestInit = {
        method: metodo,
        headers,
        signal: AbortSignal.timeout(config.timeoutMs),
      };
      if (opciones.cuerpo !== undefined) init.body = JSON.stringify(opciones.cuerpo);

      let res: Response;
      try {
        res = await fetch(construirUrl(config.apiUrl, ruta, opciones.query), init);
      } catch (error) {
        if (esTimeout(error)) {
          throw new ErrorApi('timeout', `La API no respondio en ${config.timeoutMs} ms (${metodo} ${ruta})`, null, null, error);
        }
        throw new ErrorApi('red', `No se pudo conectar con la API (${metodo} ${ruta})`, null, null, error);
      }

      if (!res.ok) {
        throw new ErrorApi(
          'http',
          `La API respondio ${res.status}: ${await mensajeDeError(res)}`,
          res.status,
          segundosDeRetryAfter(res),
        );
      }

      if (res.status === 204) return undefined as T;

      const crudo = await res.text();
      try {
        return JSON.parse(crudo) as T;
      } catch (error) {
        throw new ErrorApi('json', `La API respondio algo que no es JSON (${metodo} ${ruta})`, res.status, null, error);
      }
    },
  };
}
