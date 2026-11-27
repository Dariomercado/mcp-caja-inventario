/**
 * Refresca `contrato/openapi.json` desde el endpoint publico del spec.
 *
 * No pide token a proposito: `GET /api/v1/openapi.json` es publico (200 sin credenciales) y
 * los datos no (401). Que el contrato sea publico es lo que permite que este repo verifique la
 * correspondencia sin guardar un secreto en CI.
 *
 * Uso: npm run contrato:actualizar
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { logError, logInfo } from '../src/log.ts';

const DESTINO = join(import.meta.dirname, '..', 'contrato', 'openapi.json');
const API_URL = (process.env.CAJA_API_URL ?? 'https://caja-inventario-sage.vercel.app/api/v1').replace(/\/+$/, '');

const res = await fetch(`${API_URL}/openapi.json`, {
  headers: { accept: 'application/json' },
  signal: AbortSignal.timeout(20_000),
}).catch((error: unknown) => {
  logError(`no se pudo leer el contrato de ${API_URL}`, error);
  process.exit(1);
});

if (!res.ok) {
  logError(`el contrato respondio ${res.status} en ${API_URL}/openapi.json`);
  process.exit(1);
}

const crudo = await res.text();

// Se reindenta para que el diff del PR muestre que cambio una operacion y no una sola linea
// de 42 KB.
const documento: unknown = JSON.parse(crudo);
mkdirSync(dirname(DESTINO), { recursive: true });
writeFileSync(DESTINO, `${JSON.stringify(documento, null, 2)}\n`, 'utf8');

logInfo(`contrato actualizado desde ${API_URL} -> contrato/openapi.json`);
