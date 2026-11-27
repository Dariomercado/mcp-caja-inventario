import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { cargarConfig } from './config.ts';
import { logError, logInfo } from './log.ts';
import { crearServidor } from './server.ts';

async function principal(): Promise<void> {
  const config = cargarConfig();
  const server = crearServidor(config);

  await server.connect(new StdioServerTransport());

  // A stderr, nunca a stdout: stdout es el canal del protocolo (S10).
  logInfo(
    `listo. API ${config.apiUrl} · escritura ${config.writeEnabled ? 'HABILITADA' : 'deshabilitada (solo lectura)'}`,
  );

  const cerrar = async (): Promise<void> => {
    await server.close();
    process.exit(0);
  };
  process.once('SIGINT', cerrar);
  process.once('SIGTERM', cerrar);
}

principal().catch((error: unknown) => {
  logError('no se pudo arrancar el servidor', error);
  process.exit(1);
});
