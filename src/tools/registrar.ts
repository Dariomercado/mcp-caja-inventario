import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { ErrorApi } from '../api-client.ts';
import type { ContextoTool, DefinicionTool } from './definiciones.ts';
import { ErrorHerramienta } from './errores.ts';
import { enriquecerCentavos } from './presentacion.ts';

/**
 * Traduce un fallo a algo que un modelo pueda usar.
 *
 * La diferencia entre "fetch failed" y "al token le falta el scope ventas:read, reintentar no
 * cambia nada" es la diferencia entre un agente que entra en loop y uno que para y pide lo que
 * le falta. Cada rama dice que hacer, no solo que paso.
 *
 * Un `ErrorHerramienta` trae su propio mensaje y pasa tal cual: lo levanto la herramienta, que
 * sabe cual de sus varias dependencias fallo mejor que el status y el scope de la definicion.
 */
export function mensajeDeFallo(def: DefinicionTool, error: unknown): string {
  if (error instanceof ErrorHerramienta) return error.message;

  if (!(error instanceof ErrorApi)) {
    const detalle = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return `La herramienta ${def.nombre} fallo con un error inesperado: ${detalle}`;
  }

  switch (error.motivo) {
    case 'timeout':
    case 'red':
      return `${error.message}. La API de caja-inventario no esta disponible en este momento: reintentar mas tarde, no es un problema de los argumentos.`;
    case 'json':
      return `${error.message}. No reintentes con los mismos argumentos.`;
    case 'http':
      if (error.status === 401)
        return `${error.message}. El token del servidor MCP no es valido o vencio. El cliente MCP no puede resolverlo: hay que reemitir el token en caja-inventario.`;
      if (error.status === 403)
        return `${error.message}. Al token le falta el scope "${def.scope}" para esta operacion. Reintentar no cambia nada: hace falta un token con ese scope.`;
      if (error.status === 404)
        return `${error.message}. El registro no existe. Verifica el id antes de reintentar.`;
      if (error.status === 429)
        return `${error.message}. Cupo de pedidos agotado: espera ${error.retryAfterSegundos ?? 'unos'} segundos antes de reintentar.`;
      if (error.status === 400 || error.status === 409)
        return `${error.message}. Corrige los argumentos antes de reintentar.`;
      return error.message;
  }
}

/**
 * Registro dinamico.
 *
 * El `as never` de `inputSchema` y del manejador es el precio de registrar en un bucle: el
 * SDK infiere los tipos de los argumentos a partir del shape literal, y eso se pierde cuando
 * la definicion llega como dato. La atadura entre schema y handler se verifica en el punto
 * donde se declara la herramienta (`herramienta()` en `definiciones.ts`), no acá.
 */
export function registrarHerramientas(
  server: McpServer,
  definiciones: DefinicionTool[],
  ctx: ContextoTool,
): void {
  for (const def of definiciones) {
    const manejador = async (args: unknown) => {
      try {
        const datos = await def.invocar((args ?? {}) as Record<string, unknown>, ctx);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(enriquecerCentavos(datos), null, 2) }],
        };
      } catch (error) {
        return {
          isError: true as const,
          content: [{ type: 'text' as const, text: mensajeDeFallo(def, error) }],
        };
      }
    };

    server.registerTool(
      def.nombre,
      {
        title: def.titulo,
        description: def.descripcion,
        inputSchema: def.esquema as never,
        annotations: {
          readOnlyHint: def.soloLectura,
          destructiveHint: def.destructivo,
          idempotentHint: def.idempotente,
          openWorldHint: false,
        },
      },
      manejador as never,
    );
  }
}
