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
export function salidaTrasFlush(esperarFlush: (listo: () => void) => void, salir: Salida): Salida {
  return (codigo) => esperarFlush(() => salir(codigo));
}
