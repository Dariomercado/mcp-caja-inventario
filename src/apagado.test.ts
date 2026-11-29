/**
 * Tests del codigo de salida ante un cierre sucio.
 *
 * No levantan un proceso: `apagarAlSalir` recibe la salida y el log, asi que el test observa
 * la decision —que codigo, con que motivo— sin matar al runner de `node --test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { apagarAlSalir } from './apagado.ts';

test('un cierre limpio sale con 0 y no reporta nada', async () => {
  const codigos: number[] = [];
  const diagnosticos: string[] = [];

  await apagarAlSalir(
    { cerrar: async () => {} },
    (codigo) => codigos.push(codigo),
    (mensaje) => diagnosticos.push(mensaje),
  );

  assert.deepEqual(codigos, [0]);
  assert.deepEqual(diagnosticos, []);
});

test('un cierre a medias sale con 1 y dice por que', async () => {
  const codigos: number[] = [];
  const diagnosticos: { mensaje: string; error?: unknown }[] = [];
  const fallo = new Error('el cierre no termino limpio (1): Error: close roto');

  await apagarAlSalir(
    {
      cerrar: async () => {
        throw fallo;
      },
    },
    (codigo) => codigos.push(codigo),
    (mensaje, error) => diagnosticos.push({ mensaje, error }),
  );

  assert.deepEqual(codigos, [1], 'un supervisor tiene que poder distinguirlo del cierre limpio');
  assert.equal(diagnosticos.length, 1);
  assert.match(diagnosticos[0]?.mensaje ?? '', /apagado/);
  assert.equal(diagnosticos[0]?.error, fallo, 'el motivo no se pierde: se pasa entero al log');
});
