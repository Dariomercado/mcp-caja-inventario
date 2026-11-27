/**
 * Las dos fases de `registrar_venta` (S8) y la clave de idempotencia (S9).
 *
 * Por que la proyeccion lee los productos en vez de calcularse "de memoria": el precio lo
 * publica la API, y una venta proyectada con un precio que el modelo recordo es peor que no
 * tener proyeccion, porque se ve igual de confiable. Si la lectura falla, no hay total: se
 * dice que no se pudo y se corta.
 */
import { randomUUID } from 'node:crypto';

import { ErrorApi, type ClienteApi } from '../api-client.ts';
import { ErrorHerramienta } from './errores.ts';

export type ItemDeVenta = { productoId: string; cantidad: number };

export type CuerpoDeVenta = {
  items: ItemDeVenta[];
  medioPago?: string;
};

type ProductoParaProyectar = {
  id: string;
  nombre: string;
  precioCentavos: number;
  stock: number;
};

const AVISO_PREVIEW =
  'Proyeccion: no se escribio nada. Para registrar la venta, volve a llamar con confirmar: true.';

function mensajeDeLecturaFallida(productoId: string, error: unknown): string {
  const detalle = error instanceof Error ? error.message : String(error);
  const faltaScope = error instanceof ErrorApi && error.status === 403;

  if (faltaScope) {
    return (
      `No se pudo proyectar la venta: la lectura del producto ${productoId} respondio 403, ` +
      'asi que al token le falta el scope "productos:read". El modo preview necesita ese scope ' +
      'ademas de "ventas:write", porque el total y el stock los produce el servidor y no el modelo. ' +
      'Sin el precio no hay total: no se inventa ninguno. No se escribio nada. ' +
      'Si queres registrar la venta igual, llamá con confirmar: true y la API calcula el total.'
    );
  }

  return (
    `No se pudo proyectar la venta: la lectura del producto ${productoId} fallo (${detalle}). ` +
    'Sin el precio de ese producto no hay total, y no se inventa ninguno. No se escribio nada. ' +
    'Reintentar el preview no cambia nada si el producto no existe o el token no puede leerlo.'
  );
}

/**
 * Lee cada producto y devuelve la venta que se registraria, sin escribir.
 *
 * El subtotal se multiplica aca, con enteros: centavos por cantidad no tiene redondeo, que es
 * justamente la razon por la que la API publica centavos.
 */
export async function proyectarVenta(cliente: ClienteApi, items: ItemDeVenta[]): Promise<unknown> {
  const productos = new Map<string, ProductoParaProyectar>();

  for (const item of items) {
    if (productos.has(item.productoId)) continue;

    try {
      const producto = await cliente.pedir<ProductoParaProyectar>(
        'GET',
        `/productos/${encodeURIComponent(item.productoId)}`,
      );
      productos.set(item.productoId, producto);
    } catch (error) {
      throw new ErrorHerramienta(mensajeDeLecturaFallida(item.productoId, error));
    }
  }

  let totalCentavos = 0;
  const lineas = items.map((item) => {
    const producto = productos.get(item.productoId);
    if (producto === undefined) throw new ErrorHerramienta(`No se pudo proyectar el producto ${item.productoId}.`);

    const subtotalCentavos = producto.precioCentavos * item.cantidad;
    totalCentavos += subtotalCentavos;

    return {
      productoId: item.productoId,
      nombre: producto.nombre,
      cantidad: item.cantidad,
      precioCentavos: producto.precioCentavos,
      subtotalCentavos,
      stockActual: producto.stock,
      stockResultante: producto.stock - item.cantidad,
    };
  });

  return { confirmado: false, aviso: AVISO_PREVIEW, items: lineas, totalCentavos };
}

/**
 * Comete la venta con una clave de idempotencia generada aca (S9).
 *
 * La clave se genera por invocacion y nunca llega como argumento: si el modelo pudiera
 * elegirla, un reintento suyo con otra clave cobraria dos veces. Un unico reintento, con el
 * mismo cuerpo y la misma clave: si la primera llego a registrarse, la API devuelve esa misma
 * venta (200) en vez de una nueva (201).
 */
export async function cometerVenta(cliente: ClienteApi, cuerpo: CuerpoDeVenta): Promise<unknown> {
  const opciones = { cuerpo, headers: { 'Idempotency-Key': randomUUID() } };

  try {
    return await cliente.pedir('POST', '/ventas', opciones);
  } catch (error) {
    const esTransitorio = error instanceof ErrorApi && (error.motivo === 'red' || error.motivo === 'timeout');
    if (!esTransitorio) throw error;
    return await cliente.pedir('POST', '/ventas', opciones);
  }
}
