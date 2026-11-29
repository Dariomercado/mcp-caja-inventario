/**
 * Entrada del transporte `streamable HTTP` (S2).
 *
 * Es el gemelo de `stdio.ts`: carga config, levanta el servidor y se queda escuchando. La
 * logica vive en `http-servidor.ts` para que los tests la levanten sin arrancar un proceso.
 */
import { cargarConfig, cargarConfigHttp } from './config.ts';
import { apagarAlSalir, apagadoUnico, salidaTrasFlush } from './apagado.ts';
import { crearServidorHttp } from './http-servidor.ts';
import { logError, logInfo } from './log.ts';

async function principal(): Promise<void> {
  const config = cargarConfig();
  const http = cargarConfigHttp();
  const servidor = await crearServidorHttp(config, http);

  // A stderr, igual que bajo stdio: el canal del protocolo nunca es el de los logs (S10).
  // Se nombra la direccion real de bind, no solo la URL: con `0.0.0.0` la URL usable es
  // loopback y decir solo eso escondería que el servidor escucha en toda la red.
  logInfo(
    `listo (HTTP). ${servidor.url} · escucha en ${http.host}:${servidor.puerto} · API ${
      config.apiUrl
    } · escritura ${config.writeEnabled ? 'HABILITADA' : 'deshabilitada (solo lectura)'}`,
  );

  if (http.host !== '127.0.0.1' && http.host !== 'localhost') {
    logInfo(
      `aviso: escucha en ${http.host}, fuera de loopback, y no tiene autenticacion propia. El token de la API (S6) es lo unico que separa a la red de las tools de escritura.`,
    );
  }

  // La decision de codigo de salida vive en `apagado.ts`: aca solo se engancha la senal.
  // `apagadoUnico` cubre SIGINT y SIGTERM pidiendo lo mismo, y `salidaTrasFlush` deja que el
  // motivo salga por stderr antes de terminar.
  const cerrar = apagadoUnico(() =>
    apagarAlSalir(servidor, salidaTrasFlush((listo) => process.stderr.write('', listo), process.exit), logError),
  );
  process.once('SIGINT', cerrar);
  process.once('SIGTERM', cerrar);
}

principal().catch((error: unknown) => {
  logError('no se pudo arrancar el servidor HTTP', error);
  process.exit(1);
});
