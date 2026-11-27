import { z } from 'zod';

import type { ClienteApi, Metodo } from '../api-client.ts';
import type { ScopeApi } from '../scopes.ts';
import { ErrorHerramienta } from './errores.ts';
import { fechaISO, limite } from './esquemas.ts';
import { cometerVenta, proyectarVenta } from './venta.ts';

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
  metodo: Metodo;
  /** Path del contrato, con sus parametros sin sustituir: `/productos/{id}`. */
  ruta: string;
  scope: ScopeApi;
  soloLectura: boolean;
  destructivo: boolean;
  idempotente: boolean;
  esquema: z.ZodRawShape;
  invocar: (args: Record<string, unknown>, ctx: ContextoTool) => Promise<unknown>;
};

/**
 * Una herramienta declarada con su schema a la vista.
 *
 * El schema y el tipo que recibe `invocar` son el mismo tipo: `z.infer` sobre el `esquema`
 * declarado en la misma llamada. Cambiar el schema y olvidarse del handler deja de compilar,
 * asi que no puede aparecer un `undefined` en runtime por un campo que el modelo ya no manda.
 */
type HerramientaDeclarada<E extends z.ZodRawShape> = Omit<
  DefinicionTool,
  'esquema' | 'invocar'
> & {
  esquema: E;
  invocar: (args: z.infer<z.ZodObject<E>>, ctx: ContextoTool) => Promise<unknown>;
};

function herramienta<E extends z.ZodRawShape>(declarada: HerramientaDeclarada<E>): DefinicionTool {
  const { invocar } = declarada;

  // Unico punto donde el tipo del schema se borra: el registro es una lista heterogenea y no
  // puede llevar un parametro de tipo por entrada. Los argumentos llegan ya validados contra
  // `esquema` (lo hace el SDK antes de llamar al manejador), asi que el cast no miente.
  return { ...declarada, invocar: (args, ctx) => invocar(args as z.infer<z.ZodObject<E>>, ctx) };
}

/**
 * Las tres banderas de lectura, en un solo lugar.
 *
 * Repetirlas siete veces no agrega informacion: esconde la unica linea que hay que mirar en una
 * herramienta de escritura, que es justamente cuando divergen.
 */
function lectura<E extends z.ZodRawShape>(
  declarada: Omit<HerramientaDeclarada<E>, 'soloLectura' | 'destructivo' | 'idempotente'>,
): DefinicionTool {
  return herramienta({ ...declarada, soloLectura: true, destructivo: false, idempotente: true });
}

const NOTA_ID = 'Es el `id` interno del registro. No es el SKU: el SKU no identifica aca.';
const NOTA_FECHAS = 'Día del calendario del negocio (Argentina), no un instante UTC.';

const idDeRegistro = z.string().min(1).describe(NOTA_ID);

export function herramientasDeLectura(): DefinicionTool[] {
  return [
    lectura({
      nombre: 'listar_productos',
      metodo: 'GET',
      ruta: '/productos',
      titulo: 'Listar productos',
      descripcion:
        'Primera opción para saber qué hay en el catálogo. Devuelve una página de productos con stock y precio. Pagina por cursor: si la respuesta trae un cursor, pasalo de nuevo para ver la siguiente página. Los precios vienen en centavos enteros junto a su equivalente formateado; usá el formateado para mostrar, nunca dividas a mano.',
      scope: 'productos:read',
      esquema: {
        cursor: z.string().min(1).optional().describe('Cursor de la página anterior. Omitilo para empezar.'),
        limite: limite(100),
        soloActivos: z.boolean().optional().describe('Si es true, deja afuera los productos inactivos.'),
      },
      invocar: async (args, ctx) =>
        ctx.cliente.pedir('GET', '/productos', {
          query: { cursor: args.cursor, limite: args.limite, soloActivos: args.soloActivos },
        }),
    }),
    lectura({
      nombre: 'obtener_producto',
      metodo: 'GET',
      ruta: '/productos/{id}',
      titulo: 'Obtener un producto',
      descripcion: `Devuelve un producto por su id, con stock y precio. ${NOTA_ID} Si solo tenés el SKU, buscá primero con listar_productos y tomá el id de ahí.`,
      scope: 'productos:read',
      esquema: { id: idDeRegistro },
      invocar: async (args, ctx) => ctx.cliente.pedir('GET', `/productos/${encodeURIComponent(args.id)}`),
    }),
    lectura({
      nombre: 'listar_ventas',
      metodo: 'GET',
      ruta: '/ventas',
      titulo: 'Listar ventas',
      descripcion:
        'Devuelve una página de ventas, de la más nueva a la más vieja. El cursor es el número de la última venta recibida. Los totales vienen en centavos enteros con su equivalente formateado. ' +
        'Lista los movimientos uno por uno: si lo que hace falta es el cierre o el total de un día, usá reporte_caja, que los agrupa y no hay que paginar.',
      scope: 'ventas:read',
      esquema: {
        cursor: z.coerce
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Número de la última venta de la página anterior. Omitilo para empezar.'),
        limite: limite(100),
      },
      invocar: async (args, ctx) =>
        ctx.cliente.pedir('GET', '/ventas', { query: { cursor: args.cursor, limite: args.limite } }),
    }),
    lectura({
      nombre: 'obtener_venta',
      metodo: 'GET',
      ruta: '/ventas/{id}',
      titulo: 'Obtener una venta',
      descripcion: `Devuelve una venta con sus líneas y sus pagos. ${NOTA_ID}`,
      scope: 'ventas:read',
      esquema: { id: idDeRegistro },
      invocar: async (args, ctx) => ctx.cliente.pedir('GET', `/ventas/${encodeURIComponent(args.id)}`),
    }),
    lectura({
      nombre: 'reporte_ventas_por_dia',
      metodo: 'GET',
      ruta: '/reportes/ventas-por-dia',
      titulo: 'Ventas por día',
      descripcion: `Total facturado y cantidad de ventas por día, incluidos los días sin ventas. ${NOTA_FECHAS}`,
      scope: 'reportes:read',
      esquema: {
        desde: fechaISO.describe(`Primer día del rango, YYYY-MM-DD. ${NOTA_FECHAS}`),
        hasta: fechaISO.describe(`Último día del rango, YYYY-MM-DD, incluido. ${NOTA_FECHAS}`),
      },
      invocar: async (args, ctx) =>
        ctx.cliente.pedir('GET', '/reportes/ventas-por-dia', {
          query: { desde: args.desde, hasta: args.hasta },
        }),
    }),
    lectura({
      nombre: 'reporte_top_productos',
      metodo: 'GET',
      ruta: '/reportes/top-productos',
      titulo: 'Productos más vendidos',
      descripcion: `Productos ordenados por cantidad vendida dentro de un rango de fechas. La cantidad (\`cantidadVendida\`) son unidades vendidas, no pesos: el monto de cada producto viene aparte, en \`totalCentavos\`, y no es el criterio de orden. ${NOTA_FECHAS}`,
      scope: 'reportes:read',
      esquema: {
        desde: fechaISO.describe(`Primer día del rango, YYYY-MM-DD. ${NOTA_FECHAS}`),
        hasta: fechaISO.describe(`Último día del rango, YYYY-MM-DD, incluido. ${NOTA_FECHAS}`),
        limite: limite(100),
      },
      invocar: async (args, ctx) =>
        ctx.cliente.pedir('GET', '/reportes/top-productos', {
          query: { desde: args.desde, hasta: args.hasta, limite: args.limite },
        }),
    }),
    lectura({
      nombre: 'reporte_caja',
      metodo: 'GET',
      ruta: '/reportes/caja',
      titulo: 'Caja de un día',
      descripcion: `Cierre de caja de un día: totales agrupados por medio de pago y gran total. Si además hace falta el detalle de cada venta de ese día, usá listar_ventas. ${NOTA_FECHAS}`,
      scope: 'reportes:read',
      esquema: { fecha: fechaISO.describe(`Día a consultar, YYYY-MM-DD. ${NOTA_FECHAS}`) },
      invocar: async (args, ctx) =>
        ctx.cliente.pedir('GET', '/reportes/caja', { query: { fecha: args.fecha } }),
    }),
  ];
}

const NOTA_ESCRITURA =
  'Esta herramienta escribe: cada llamada modifica datos reales. No la uses para consultar ni para probar.';
const NOTA_PRECIO = 'Precio de venta en centavos enteros (ARS): 250000 son $ 2.500,00.';

/**
 * Las cuatro operaciones de escritura (S3). Ninguna acepta importes: lo que se manda son ids,
 * cantidades y, para el catalogo, el precio que fija el operador. Los totales de una venta los
 * produce la API.
 */
export function herramientasDeEscritura(): DefinicionTool[] {
  return [
    herramienta({
      nombre: 'crear_producto',
      metodo: 'POST',
      ruta: '/productos',
      titulo: 'Crear un producto',
      descripcion: `Da de alta un producto nuevo en el catálogo. Si el producto ya existe, usá actualizar_producto en vez de crear un duplicado. ${NOTA_ESCRITURA} Antes de llamarla, mostrale al humano el SKU, el nombre y el precio, y confirmá que quiere crearlo.`,
      scope: 'productos:write',
      soloLectura: false,
      destructivo: true,
      idempotente: false,
      esquema: {
        sku: z
          .string()
          .min(1)
          .max(40)
          .regex(/^[A-Za-z0-9._-]+$/, 'solo letras, números, punto, guión y guión bajo')
          .describe('Código único del producto. No se puede repetir y después no se edita.'),
        nombre: z.string().min(1).max(120).describe('Nombre visible del producto (1 a 120 caracteres).'),
        precioCentavos: z.coerce.number().int().positive().describe(NOTA_PRECIO),
        stock: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Stock inicial en unidades. Omitilo y la API arranca en 0.'),
      },
      invocar: async (args, ctx) => {
        const cuerpo: Record<string, unknown> = {
          sku: args.sku,
          nombre: args.nombre,
          precioCentavos: args.precioCentavos,
        };
        if (args.stock !== undefined) cuerpo['stock'] = args.stock;
        return ctx.cliente.pedir('POST', '/productos', { cuerpo });
      },
    }),
    herramienta({
      nombre: 'actualizar_producto',
      metodo: 'PATCH',
      ruta: '/productos/{id}',
      titulo: 'Actualizar un producto',
      descripcion: `Cambia el nombre, el precio o el estado activo de un producto. Es parcial: mandá solo los campos que cambian, y al menos uno. No sirve para mover stock: para eso está ajustar_stock. ${NOTA_ESCRITURA}`,
      scope: 'productos:write',
      soloLectura: false,
      destructivo: true,
      idempotente: false,
      esquema: {
        id: idDeRegistro,
        nombre: z.string().min(1).max(120).optional().describe('Nombre nuevo. Omitilo si no cambia.'),
        precioCentavos: z.coerce.number().int().positive().optional().describe(NOTA_PRECIO),
        activo: z.boolean().optional().describe('false lo da de baja del catálogo activo, sin borrarlo.'),
      },
      invocar: async (args, ctx) => {
        const cuerpo: Record<string, unknown> = {};
        if (args.nombre !== undefined) cuerpo['nombre'] = args.nombre;
        if (args.precioCentavos !== undefined) cuerpo['precioCentavos'] = args.precioCentavos;
        if (args.activo !== undefined) cuerpo['activo'] = args.activo;

        if (Object.keys(cuerpo).length === 0) {
          throw new ErrorHerramienta(
            'actualizar_producto necesita al menos un campo para cambiar (nombre, precioCentavos o activo): ' +
              'la API rechaza un cuerpo vacío. No se envió nada.',
          );
        }

        return ctx.cliente.pedir('PATCH', `/productos/${encodeURIComponent(args.id)}`, { cuerpo });
      },
    }),
    herramienta({
      nombre: 'ajustar_stock',
      metodo: 'POST',
      ruta: '/productos/{id}/ajustes',
      titulo: 'Ajustar stock',
      descripcion: `Mueve el stock de un producto y devuelve el stock anterior y el nuevo. ENTRADA suma la cantidad, SALIDA la resta sin permitir dejar el stock negativo, y AJUSTE fija el valor absoluto: con AJUSTE, la cantidad es el stock final, no la diferencia. ${NOTA_ESCRITURA}`,
      scope: 'productos:write',
      soloLectura: false,
      destructivo: true,
      idempotente: false,
      esquema: {
        id: idDeRegistro,
        tipo: z
          .enum(['ENTRADA', 'SALIDA', 'AJUSTE'])
          .describe('ENTRADA suma, SALIDA resta, AJUSTE fija el stock en la cantidad indicada.'),
        cantidad: z.coerce
          .number()
          .int()
          .min(0)
          .describe('Unidades del movimiento, siempre en positivo. Con AJUSTE es el stock final.'),
        motivo: z.string().min(1).max(200).optional().describe('Por qué se ajusta (merma, reposición, conteo).'),
      },
      invocar: async (args, ctx) => {
        if (args.tipo !== 'AJUSTE' && args.cantidad === 0) {
          throw new ErrorHerramienta(
            `ajustar_stock con tipo ${args.tipo} necesita una cantidad mayor que 0: ${args.tipo} de 0 no mueve el stock ` +
              'y la API lo rechaza. Para fijar el stock en un valor exacto (incluido 0) usá tipo AJUSTE. No se envió nada.',
          );
        }

        const cuerpo: Record<string, unknown> = { tipo: args.tipo, cantidad: args.cantidad };
        if (args.motivo !== undefined) cuerpo['motivo'] = args.motivo;
        return ctx.cliente.pedir('POST', `/productos/${encodeURIComponent(args.id)}/ajustes`, { cuerpo });
      },
    }),
    herramienta({
      nombre: 'registrar_venta',
      metodo: 'POST',
      ruta: '/ventas',
      titulo: 'Registrar una venta',
      descripcion:
        'Registra una venta en dos fases. Sin `confirmar` (o con false) NO escribe: devuelve la venta proyectada, con el total en centavos (y su formateado) y el stock que quedaría por producto, así el humano la revisa antes. Con `confirmar: true` la registra de verdad y descuenta el stock. ' +
        'El modo preview lee cada producto con obtener_producto, así que además de `ventas:write` necesita el scope `productos:read`; si esa lectura falla, la proyección falla en vez de inventar un total. ' +
        'No acepta importes ni precios: mandá solo `items` (productoId y cantidad) y, si querés, `medioPago`. Los precios, los totales y los pagos los calcula el servidor. ' +
        NOTA_ESCRITURA,
      scope: 'ventas:write',
      soloLectura: false,
      destructivo: true,
      idempotente: false,
      esquema: {
        items: z
          .array(
            z.object({
              productoId: idDeRegistro,
              cantidad: z.coerce.number().int().min(1).describe('Unidades vendidas de este producto, en positivo.'),
            }),
          )
          .min(1)
          .describe('Líneas de la venta: qué producto y cuántas unidades. Sin precios: los pone la API.'),
        medioPago: z
          .enum(['EFECTIVO', 'TRANSFERENCIA', 'TARJETA'])
          .optional()
          .describe('Medio de pago de la venta. Si hay varios, omitilo: la API arma los pagos.'),
        confirmar: z
          .boolean()
          .default(false)
          .describe('false (default) proyecta sin escribir. true registra la venta y descuenta stock.'),
      },
      invocar: async (args, ctx) => {
        if (!args.confirmar) return proyectarVenta(ctx.cliente, args.items);

        return cometerVenta(ctx.cliente, {
          items: args.items,
          ...(args.medioPago === undefined ? {} : { medioPago: args.medioPago }),
        });
      },
    }),
  ];
}
