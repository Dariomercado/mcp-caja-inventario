/**
 * Formatea las claves de dinero que la API devuelve en centavos enteros.
 *
 * La regla que salio de caja-inventario y que vale para todo proyecto con LLM: **al modelo no
 * se le pide ninguna cuenta**. Si la API dice `precioCentavos: 360000` y el modelo tiene que
 * responder "son 3.600 pesos", va a dividir mal tarde o temprano. El servidor produce el dato
 * ya resuelto y le agrega el formateado al lado, sin reemplazar el original: quien necesite el
 * entero sigue teniendo el entero.
 */

const PESOS = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });

export function formatearCentavos(centavos: number): string {
  return PESOS.format(centavos / 100);
}

function esRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

export function enriquecerCentavos(datos: unknown): unknown {
  if (Array.isArray(datos)) return datos.map(enriquecerCentavos);
  if (!esRegistro(datos)) return datos;

  const salida: Record<string, unknown> = {};
  for (const [clave, valor] of Object.entries(datos)) {
    salida[clave] = enriquecerCentavos(valor);

    if (clave.endsWith('Centavos') && typeof valor === 'number' && Number.isInteger(valor)) {
      salida[clave.replace(/Centavos$/, 'Formateado')] = formatearCentavos(valor);
    }
  }
  return salida;
}
