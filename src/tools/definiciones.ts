import { z } from 'zod';

import type { ClienteApi } from '../api-client.ts';
import type { ScopeApi } from '../scopes.ts';
import { fechaISO, limite } from './esquemas.ts';

export type ContextoTool = {
  cliente: ClienteApi;
};

/**
 * Una herramienta es un dato, no una funcion con `server.registerTool` adentro: asi el
 * contract test (S5) puede recorrer el registro y compararlo contra el spec de la API sin
 * levantar nada.
 *
 * `scope` no se valida aca. El scope lo hace cumplir la API: duplicar esa regla del lado del
 * cliente daria dos verdades sobre el mismo permiso. Aca el scope es metadata, y sirve para
 * que el mensaje de error de un 403 le diga al operador exactamente que token emitir.
 */
export type DefinicionTool = {
  nombre: string;
  titulo: string;
  descripcion: string;
  /** Metodo HTTP de la operacion del contrato que esta herramienta envuelve. */
  metodo: 'GET' | 'POST' | 'PATCH';
  /** Path del contrato, con sus parametros sin sustituir: `/productos/{id}`. */
  ruta: string;
  scope: ScopeApi;
  soloLectura: boolean;
  destructivo: boolean;
  idempotente: boolean;
  esquema: Record<string, z.ZodType>;
  invocar: (args: Record<string, unknown>, ctx: ContextoTool) => Promise<unknown>;
};

const NOTA_ID = 'Es el `id` interno del registro. No es el SKU: el SKU no identifica aca.';
const NOTA_FECHAS = 'Dia del calendario del negocio (Argentina), no un instante UTC.';

const idDeRegistro = z.string().min(1).describe(NOTA_ID);

export function herramientasDeLectura(): DefinicionTool[] {
  return [
    {
      nombre: 'listar_productos',
      metodo: 'GET',
      ruta: '/productos',
      titulo: 'Listar productos',
      descripcion:
        'Primera opcion para saber que hay en el catalogo. Devuelve una pagina de productos con stock y precio. Pagina por cursor: si la respuesta trae un cursor, pasalo de nuevo para ver la siguiente pagina. Los precios vienen en centavos enteros junto a su equivalente formateado; usa el formateado para mostrar, nunca dividas a mano.',
      scope: 'productos:read',
      soloLectura: true,
      destructivo: false,
      idempotente: true,
      esquema: {
        cursor: z.string().min(1).optional().describe('Cursor de la pagina anterior. Omitilo para empezar.'),
        limite: limite(100),
        soloActivos: z.boolean().optional().describe('Si es true, deja afuera los productos inactivos.'),
      },
      invocar: async (args, ctx) => {
        const a = args as { cursor?: string; limite?: number; soloActivos?: boolean };
        return ctx.cliente.pedir('GET', '/productos', {
          query: { cursor: a.cursor, limite: a.limite, soloActivos: a.soloActivos },
        });
      },
    },
    {
      nombre: 'obtener_producto',
      metodo: 'GET',
      ruta: '/productos/{id}',
      titulo: 'Obtener un producto',
      descripcion: `Devuelve un producto por su id, con stock y precio. ${NOTA_ID} Si solo tenes el SKU, busca primero con listar_productos y toma el id de ahi.`,
      scope: 'productos:read',
      soloLectura: true,
      destructivo: false,
      idempotente: true,
      esquema: { id: idDeRegistro },
      invocar: async (args, ctx) => {
        const a = args as { id: string };
        return ctx.cliente.pedir('GET', `/productos/${encodeURIComponent(a.id)}`);
      },
    },
    {
      nombre: 'listar_ventas',
      metodo: 'GET',
      ruta: '/ventas',
      titulo: 'Listar ventas',
      descripcion:
        'Devuelve una pagina de ventas, de la mas nueva a la mas vieja. El cursor es el numero de la ultima venta recibida. Los totales vienen en centavos enteros con su equivalente formateado.',
      scope: 'ventas:read',
      soloLectura: true,
      destructivo: false,
      idempotente: true,
      esquema: {
        cursor: z.coerce
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Numero de la ultima venta de la pagina anterior. Omitilo para empezar.'),
        limite: limite(100),
      },
      invocar: async (args, ctx) => {
        const a = args as { cursor?: number; limite?: number };
        return ctx.cliente.pedir('GET', '/ventas', { query: { cursor: a.cursor, limite: a.limite } });
      },
    },
    {
      nombre: 'obtener_venta',
      metodo: 'GET',
      ruta: '/ventas/{id}',
      titulo: 'Obtener una venta',
      descripcion: `Devuelve una venta con sus lineas y sus pagos. ${NOTA_ID}`,
      scope: 'ventas:read',
      soloLectura: true,
      destructivo: false,
      idempotente: true,
      esquema: { id: idDeRegistro },
      invocar: async (args, ctx) => {
        const a = args as { id: string };
        return ctx.cliente.pedir('GET', `/ventas/${encodeURIComponent(a.id)}`);
      },
    },
    {
      nombre: 'reporte_ventas_por_dia',
      metodo: 'GET',
      ruta: '/reportes/ventas-por-dia',
      titulo: 'Ventas por dia',
      descripcion: `Total facturado y cantidad de ventas por dia, incluidos los dias sin ventas. ${NOTA_FECHAS}`,
      scope: 'reportes:read',
      soloLectura: true,
      destructivo: false,
      idempotente: true,
      esquema: {
        desde: fechaISO.describe(`Primer dia del rango, YYYY-MM-DD. ${NOTA_FECHAS}`),
        hasta: fechaISO.describe(`Ultimo dia del rango, YYYY-MM-DD, incluido. ${NOTA_FECHAS}`),
      },
      invocar: async (args, ctx) => {
        const a = args as { desde: string; hasta: string };
        return ctx.cliente.pedir('GET', '/reportes/ventas-por-dia', { query: { desde: a.desde, hasta: a.hasta } });
      },
    },
    {
      nombre: 'reporte_top_productos',
      metodo: 'GET',
      ruta: '/reportes/top-productos',
      titulo: 'Productos mas vendidos',
      descripcion: `Productos ordenados por cantidad vendida dentro de un rango de fechas. ${NOTA_FECHAS}`,
      scope: 'reportes:read',
      soloLectura: true,
      destructivo: false,
      idempotente: true,
      esquema: {
        desde: fechaISO.describe(`Primer dia del rango, YYYY-MM-DD. ${NOTA_FECHAS}`),
        hasta: fechaISO.describe(`Ultimo dia del rango, YYYY-MM-DD, incluido. ${NOTA_FECHAS}`),
        limite: limite(100),
      },
      invocar: async (args, ctx) => {
        const a = args as { desde: string; hasta: string; limite?: number };
        return ctx.cliente.pedir('GET', '/reportes/top-productos', {
          query: { desde: a.desde, hasta: a.hasta, limite: a.limite },
        });
      },
    },
    {
      nombre: 'reporte_caja',
      metodo: 'GET',
      ruta: '/reportes/caja',
      titulo: 'Caja de un dia',
      descripcion: `Cierre de caja de un dia: totales agrupados por medio de pago y gran total. ${NOTA_FECHAS}`,
      scope: 'reportes:read',
      soloLectura: true,
      destructivo: false,
      idempotente: true,
      esquema: { fecha: fechaISO.describe(`Dia a consultar, YYYY-MM-DD. ${NOTA_FECHAS}`) },
      invocar: async (args, ctx) => {
        const a = args as { fecha: string };
        return ctx.cliente.pedir('GET', '/reportes/caja', { query: { fecha: a.fecha } });
      },
    },
  ];
}
