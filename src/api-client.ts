/**
 * Cliente HTTP tipado sobre `/api/v1` de caja-inventario.
 *
 * No loguea nada: bajo transporte stdio, stdout es el canal del protocolo (S10). Quien
 * necesite diagnostico lo escribe en stderr desde afuera.
 *
 * Todo fallo sale como ErrorApi con un `motivo` explicito, para que la capa de tools pueda
 * traducirlo a un mensaje util en vez de devolverle al modelo un "fetch failed". El cuerpo de
 * error de la API es `{ error: { code, message } }`; `code` se preserva aparte porque es lo
 * que un cliente debe ramificar.
 */

export type MotivoError = 'http' | 'red' | 'timeout' | 'json';

export type DetalleError = {
  status?: number | null;
  retryAfterSegundos?: number | null;
  codigo?: string | null;
  cause?: unknown;
};

export class ErrorApi extends Error {
  readonly motivo: MotivoError;
  readonly status: number | null;
  readonly retryAfterSegundos: number | null;
  readonly codigo: string | null;

  constructor(motivo: MotivoError, mensaje: string, detalle: DetalleError = {}) {
    super(mensaje, detalle.cause === undefined ? undefined : { cause: detalle.cause });
    this.name = 'ErrorApi';
    this.motivo = motivo;
    this.status = detalle.status ?? null;
    this.retryAfterSegundos = detalle.retryAfterSegundos ?? null;
    this.codigo = detalle.codigo ?? null;
  }
}

export type Metodo = 'GET' | 'POST' | 'PATCH';

export type ParametrosQuery = Record<string, string | number | boolean | undefined>;

export type OpcionesPedido = {
  query?: ParametrosQuery;
  cuerpo?: unknown;
  headers?: Record<string, string>;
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

type ErrorDeRespuesta = { mensaje: string; codigo: string | null };

async function errorDeRespuesta(res: Response): Promise<ErrorDeRespuesta> {
  const crudo = await res.text().catch(() => '');
  if (crudo === '') {
    return { mensaje: res.statusText === '' ? `HTTP ${res.status}` : res.statusText, codigo: null };
  }

  try {
    const cuerpo: unknown = JSON.parse(crudo);
    if (typeof cuerpo === 'object' && cuerpo !== null) {
      const raiz = cuerpo as Record<string, unknown>;

      if (typeof raiz.error === 'object' && raiz.error !== null) {
        const anidado = raiz.error as Record<string, unknown>;
        const mensaje = typeof anidado.message === 'string' ? anidado.message : '';
        if (mensaje !== '') {
          return { mensaje, codigo: typeof anidado.code === 'string' && anidado.code !== '' ? anidado.code : null };
        }
      }
      if (typeof raiz.error === 'string' && raiz.error !== '') {
        return { mensaje: raiz.error, codigo: null };
      }
      if (typeof raiz.message === 'string' && raiz.message !== '') {
        return { mensaje: raiz.message, codigo: null };
      }
    }
  } catch {
    // Cuerpo no JSON (un 502 de proxy en HTML, por ejemplo): cae al texto crudo.
  }

  return { mensaje: crudo.slice(0, 300), codigo: null };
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
        ...opciones.headers,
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
          throw new ErrorApi('timeout', `La API no respondio en ${config.timeoutMs} ms (${metodo} ${ruta})`, {
            cause: error,
          });
        }
        throw new ErrorApi('red', `No se pudo conectar con la API (${metodo} ${ruta})`, { cause: error });
      }

      if (!res.ok) {
        const { mensaje, codigo } = await errorDeRespuesta(res);
        throw new ErrorApi('http', `La API respondio ${res.status}: ${mensaje}`, {
          status: res.status,
          retryAfterSegundos: segundosDeRetryAfter(res),
          codigo,
        });
      }

      if (res.status === 204) return undefined as T;

      const crudo = await res.text();
      try {
        return JSON.parse(crudo) as T;
      } catch (error) {
        throw new ErrorApi('json', `La API respondio algo que no es JSON (${metodo} ${ruta})`, {
          status: res.status,
          cause: error,
        });
      }
    },
  };
}
