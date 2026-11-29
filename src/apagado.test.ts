/**
 * Tests del codigo de salida ante un cierre sucio.
 *
 * No levantan un proceso: `apagarAlSalir` recibe la salida y el log, asi que el test observa
 * la decision —que codigo, con que motivo— sin matar al runner de `node --test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { apagarAlSalir, apagadoUnico, salidaTrasFlush } from './apagado.ts';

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

test('dos senales disparan un solo apagado', async () => {
  let apagados = 0;
  let resolver: (() => void) | undefined;

  const cerrar = apagadoUnico(async () => {
    apagados += 1;
    await new Promise<void>((listo) => {
      resolver = listo;
    });
  });

  const primera = cerrar();
  const segunda = cerrar();
  assert.equal(apagados, 1, 'SIGINT seguido de SIGTERM no puede cerrar dos veces el mismo servidor');

  resolver?.();
  await Promise.all([primera, segunda]);
});

test('el codigo de salida espera a que el diagnostico salga del buffer', () => {
  const orden: string[] = [];
  // El flush tiene que ser diferido: con uno sincronico el test pasa aunque la salida no espere,
  // que es justo el defecto que este contrato cubre.
  let drenado: (() => void) | undefined;
  const salir = salidaTrasFlush(
    (listo) => {
      orden.push('flush');
      drenado = listo;
    },
    (codigo) => orden.push(`salir:${codigo}`),
  );

  salir(1);
  assert.deepEqual(orden, ['flush'], 'todavia no puede salir: el buffer no drenó');

  drenado?.();
  assert.deepEqual(orden, ['flush', 'salir:1'], 'el motivo tiene que llegar antes que la salida');
});
