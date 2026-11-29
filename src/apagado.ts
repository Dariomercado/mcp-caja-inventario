/**
 * Apagado del proceso, aparte de `http.ts` para que se pueda probar.
 *
 * `http.ts` es el entry point: importarlo arranca un servidor y engancha las senales, asi que
 * un test no puede ejercitarlo sin levantar un proceso entero. La decision que importa —que
 * codigo de salida le corresponde a un cierre sucio— es logica, no arranque, y vive aca.
 *
 * El contrato hacia afuera: un cierre limpio sale `0`; uno que dejo algo abierto sale `1` y
 * deja el motivo por stderr. Un supervisor que solo mira el codigo de salida tiene que poder
 * distinguirlos, y un operador tiene que poder leer que quedo abierto.
 */

/** Salida del proceso. Inyectable para que el test no se lleve el runner puesto. */
export type Salida = (codigo: number) => void;

/** Escritura del diagnostico. En el servidor real es `logError` (stderr, S10). */
export type Diagnostico = (mensaje: string, error?: unknown) => void;

/** Apaga el servidor y termina: `0` si cerro limpio, `1` si algo quedo abierto. */
export async function apagarAlSalir(
  servidor: { cerrar: () => Promise<void> },
  salir: Salida,
  diagnostico: Diagnostico,
): Promise<void> {
  try {
    await servidor.cerrar();
    salir(0);
  } catch (error) {
    diagnostico('el apagado no termino limpio', error);
    salir(1);
  }
}

/**
 * Envuelve el apagado para que dos senales no lo disparen dos veces.
 *
 * `process.once` protege de la señal repetida, no de dos señales distintas: un Ctrl+C seguido
 * del SIGTERM del supervisor dispara dos apagados concurrentes sobre el mismo servidor, y el
 * segundo puede clasificar como sucio un apagado que iba limpio. Aca el segundo llamado espera
 * al primero y devuelve la misma promesa.
 */
export function apagadoUnico(apagar: () => Promise<void>): () => Promise<void> {
  let enCurso: Promise<void> | undefined;
  return () => (enCurso ??= apagar());
}

/**
 * Retrasa la salida hasta que el diagnostico salio del buffer.
 *
 * `process.exit` no espera a que stderr drene: con stderr conectado a un pipe (supervisor,
 * systemd, contenedor) el codigo de salida llega y el motivo se pierde, justo en el caso para
 * el que existe. `esperarFlush` entrega el callback de una escritura que se completa despues de
 * las anteriores; en el servidor real es una escritura vacia en stderr.
 */
export function salidaTrasFlush(
  esperarFlush: (listo: () => void) => void,
  salir: Salida,
  respaldo: Respaldo = RESPALDO_POR_DEFECTO,
): Salida {
  return (codigo) => {
    let salio = false;
    // `unref` para que un temporizador pendiente no mantenga vivo al proceso por si mismo:
    // el respaldo existe para descolgar, no para sostener.
    const temporizador = respaldo.programar(() => salirUnaVez(), respaldo.ms) as {
      unref?: () => void;
    };
    temporizador.unref?.();

    const salirUnaVez = (): void => {
      if (salio) return;
      salio = true;
      salir(codigo);
    };

    esperarFlush(salirUnaVez);
  };
}

/** Espera maxima por el drenaje de stderr antes de salir igual. */
export type Respaldo = {
  ms: number;
  programar: (accion: () => void, ms: number) => unknown;
};

const RESPALDO_POR_DEFECTO: Respaldo = {
  ms: 250,
  programar: (accion, ms) => setTimeout(accion, ms),
};

/** Las dos senales que se atienden. Cualquier otro nombre es error de compilacion. */
export type Senal = 'SIGINT' | 'SIGTERM';

/** Lo minimo de un emisor de senales: el proceso real y un doble en los tests. */
export type FuenteSenales = {
  once(evento: Senal, escucha: () => void): unknown;
};

/**
 * Engancha SIGINT y SIGTERM a un unico apagado y devuelve ese cierre.
 *
 * Vive aca y no en `http.ts` porque el enganche es lo que hay que probar: que las dos senales
 * lleguen al mismo cierre, que un cierre sucio informe su motivo y que el codigo de salida salga
 * una sola vez. `http.ts` solo le pasa el proceso y las funciones reales.
 */
export function engancharSenales(
  servidor: { cerrar: () => Promise<void> },
  opciones: { salir: Salida; diagnostico: Diagnostico; senales: FuenteSenales },
): () => Promise<void> {
  const cerrar = apagadoUnico(() =>
    apagarAlSalir(servidor, opciones.salir, opciones.diagnostico),
  );
  opciones.senales.once('SIGINT', () => void cerrar());
  opciones.senales.once('SIGTERM', () => void cerrar());
  return cerrar;
}
