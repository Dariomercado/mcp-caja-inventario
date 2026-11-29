/**
 * Entrada del transporte `streamable HTTP` (S2).
 *
 * Es el gemelo de `stdio.ts`: carga config, levanta el servidor y se queda escuchando. La
 * logica vive en `http-servidor.ts` para que los tests la levanten sin arrancar un proceso.
 */
import { cargarConfig, cargarConfigHttp } from './config.ts';
import { engancharSenales, salidaTrasFlush } from './apagado.ts';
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

  // El enganche de senales y la decision del codigo de salida viven en `apagado.ts`, donde se
  // pueden probar: aca solo se le pasan el proceso y las funciones reales.
  engancharSenales(servidor, {
    salir: salidaTrasFlush((listo) => process.stderr.write('', listo), process.exit),
    diagnostico: logError,
    senales: process,
  });
}

principal().catch((error: unknown) => {
  logError('no se pudo arrancar el servidor HTTP', error);
  process.exit(1);
});
