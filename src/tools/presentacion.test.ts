import { test } from 'node:test';
import assert from 'node:assert/strict';

import { enriquecerCentavos, formatearCentavos } from './presentacion.ts';

test('formatea centavos a pesos argentinos', () => {
  const texto = formatearCentavos(360_000);
  assert.match(texto, /3\.600/);
  assert.match(texto, /\$/);
});

test('agrega el formateado al lado del centavo y no borra el original', () => {
  const salida = enriquecerCentavos({ precioCentavos: 180_000 }) as Record<string, unknown>;
  assert.equal(salida.precioCentavos, 180_000);
  assert.equal(salida.precioFormateado, formatearCentavos(180_000));
});

test('recorre objetos anidados y arrays', () => {
  const salida = enriquecerCentavos({
    items: [{ totalCentavos: 100_000 }, { totalCentavos: 0 }],
  }) as { items: Record<string, unknown>[] };

  assert.equal(salida.items[0]?.totalFormateado, formatearCentavos(100_000));
  assert.equal(salida.items[1]?.totalFormateado, formatearCentavos(0));
});

test('no toca claves que no son dinero', () => {
  const salida = enriquecerCentavos({ nombre: 'Azucar', stock: 60 }) as Record<string, unknown>;
  assert.deepEqual(salida, { nombre: 'Azucar', stock: 60 });
});

test('un Centavos que no es entero (un porcentaje suelto) no se formatea como dinero', () => {
  const salida = enriquecerCentavos({ ratioCentavos: 1.5 }) as Record<string, unknown>;
  assert.equal(salida.ratioFormateado, undefined);
});
