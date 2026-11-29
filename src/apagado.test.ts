/**
 * Tests del codigo de salida ante un cierre sucio.
 *
 * No levantan un proceso: `apagarAlSalir` recibe la salida y el log, asi que el test observa
 * la decision —que codigo, con que motivo— sin matar al runner de `node --test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { apagarAlSalir, apagadoUnico, engancharSenales, salidaTrasFlush } from './apagado.ts';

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

test('si el stderr nunca drena, la salida igual ocurre', () => {
  const orden: string[] = [];
  let respaldo: (() => void) | undefined;

  const salir = salidaTrasFlush(
    () => {
      // El callback nunca llega: es el caso de un pipe que no completa la escritura.
    },
    (codigo) => orden.push(`salir:${codigo}`),
    { ms: 250, programar: (fn) => ((respaldo = fn), { unref: () => {} }) },
  );

  salir(1);
  assert.deepEqual(orden, [], 'todavia espera al flush');

  respaldo?.();
  assert.deepEqual(orden, ['salir:1'], 'el respaldo no puede dejar el proceso colgado');
});

test('flush y respaldo no salen dos veces', () => {
  const codigos: number[] = [];
  let drenado: (() => void) | undefined;
  let respaldo: (() => void) | undefined;

  const salir = salidaTrasFlush(
    (listo) => {
      drenado = listo;
    },
    (codigo) => codigos.push(codigo),
    { ms: 250, programar: (fn) => ((respaldo = fn), { unref: () => {} }) },
  );

  salir(1);
  drenado?.();
  respaldo?.();
  drenado?.();

  assert.deepEqual(codigos, [1], 'el codigo de salida se aplica una sola vez');
});

test('las dos senales apagan una sola vez y la senal llega al cierre', async () => {
  const escuchas = new Map<string, () => void>();
  const senales = {
    once(evento: string, escucha: () => void) {
      escuchas.set(evento, escucha);
    },
  };
  const codigos: number[] = [];
  let cierres = 0;

  engancharSenales(
    {
      cerrar: async () => {
        cierres += 1;
      },
    },
    { salir: (codigo) => codigos.push(codigo), diagnostico: () => {}, senales },
  );

  assert.deepEqual([...escuchas.keys()].sort(), ['SIGINT', 'SIGTERM'], 'las dos senales tienen que estar enganchadas');

  escuchas.get('SIGINT')?.();
  escuchas.get('SIGTERM')?.();
  await new Promise((listo) => setImmediate(listo));

  assert.equal(cierres, 1, 'SIGINT y SIGTERM no pueden cerrar dos veces');
  assert.deepEqual(codigos, [0], 'un cierre limpio sale con 0 una sola vez');
});

test('el enganche informa un cierre sucio con su motivo', async () => {
  const escuchas = new Map<string, () => void>();
  const codigos: number[] = [];
  const diagnosticos: string[] = [];

  engancharSenales(
    {
      cerrar: async () => {
        throw new Error('close roto');
      },
    },
    {
      salir: (codigo) => codigos.push(codigo),
      diagnostico: (mensaje) => diagnosticos.push(mensaje),
      senales: { once: (evento: string, escucha: () => void) => void escuchas.set(evento, escucha) },
    },
  );

  escuchas.get('SIGINT')?.();
  await new Promise((listo) => setImmediate(listo));

  assert.deepEqual(codigos, [1]);
  assert.equal(diagnosticos.length, 1);
});
