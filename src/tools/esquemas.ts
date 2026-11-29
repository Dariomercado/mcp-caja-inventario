import { z } from 'zod';

/**
 * Mismo formato y misma validacion de calendario que la API: `YYYY-MM-DD`, y `2026-02-30` no
 * es una fecha. Validar del lado del cliente no es redundant: convierte un 400 opaco en un
 * error de argumento que el modelo puede corregir solo.
 */
export const fechaISO = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'formato YYYY-MM-DD, por ejemplo 2026-11-28')
  .refine((valor) => {
    const fecha = new Date(`${valor}T00:00:00Z`);
    return !Number.isNaN(fecha.getTime()) && fecha.toISOString().slice(0, 10) === valor;
  }, 'no es una fecha del calendario real (2026-02-30 no existe)');

export const limite = (maximo: number) =>
  z.coerce
    .number()
    .int()
    .min(1)
    .max(maximo)
    .optional()
    .describe(`Cuantos elementos devolver (1 a ${maximo}). Omitilo para usar el default de la API.`);

export const id = z.string().min(1).describe('El id interno del registro. No es el SKU.');
