/**
 * Demo del servidor MCP contra la API real de caja-inventario.
 *
 * Uso:
 *   CAJA_API_TOKEN='cji_...' npm run demo
 *   CAJA_API_TOKEN='cji_...' CAJA_API_URL='http://localhost:3000/api/v1' npm run demo
 *
 * El token se lee del entorno y nunca se imprime: este script lo reenvia al servidor que
 * levanta como proceso hijo. Por eso no hace falta compartir el token con nadie para tener la
 * evidencia: la evidencia es la transcripcion.
 *
 * Levanta el servidor por `stdio` de verdad, con `StdioClientTransport`, que es el mismo camino
 * que usan Claude Desktop o Cursor. No usa el atajo en memoria de los tests, porque el atajo no
 * prueba el transporte que va a usar un cliente real.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const API_URL_POR_DEFECTO = 'https://caja-inventario-sage.vercel.app/api/v1';
const ANCHO = 68;

function titulo(texto: string): void {
  console.log(`\n${'─'.repeat(ANCHO)}\n${texto}\n${'─'.repeat(ANCHO)}`);
}

/** `process.env` tiene valores `string | undefined`; el transporte exige `string`. */
function entornoDelHijo(): Record<string, string> {
  const salida: Record<string, string> = {};
  for (const [clave, valor] of Object.entries(process.env)) {
    if (valor !== undefined) salida[clave] = valor;
  }
  return salida;
}

/** El dia del negocio es el de Argentina, no el de UTC: entre las 21 y las 24 ya es mañana. */
function hoyEnArgentina(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
}

const token = (process.env.CAJA_API_TOKEN ?? '').trim();
if (token === '') {
  console.error("Falta CAJA_API_TOKEN.\n\n  CAJA_API_TOKEN='cji_...' npm run demo\n");
  process.exit(1);
}

const cliente = new Client({ name: 'demo-mcp-caja-inventario', version: '0.1.0' });

const transporte = new StdioClientTransport({
  command: process.execPath,
  args: ['src/stdio.ts'],
  env: {
    ...entornoDelHijo(),
    CAJA_API_TOKEN: token,
    CAJA_API_URL: process.env.CAJA_API_URL ?? API_URL_POR_DEFECTO,
  },
  stderr: 'inherit',
});

async function llamar(nombre: string, argumentos: Record<string, unknown> = {}): Promise<void> {
  const resultado = (await cliente.callTool({ name: nombre, arguments: argumentos })) as {
    isError?: boolean;
    content?: { type: string; text?: string }[];
  };

  const texto = (resultado.content ?? []).map((parte) => parte.text ?? '').join('\n');
  const etiqueta = resultado.isError === true ? 'ERROR' : 'ok';

  console.log(`\n▶ ${nombre}(${JSON.stringify(argumentos)})  →  ${etiqueta}`);
  console.log(texto.length > 1_400 ? `${texto.slice(0, 1_400)}\n… (recortado en la demo)` : texto);
}

async function principal(): Promise<void> {
  await cliente.connect(transporte);

  const { tools } = await cliente.listTools();
  titulo(`Servidor conectado — ${tools.length} herramientas publicadas`);
  for (const tool of tools) {
    console.log(`  · ${tool.name.padEnd(26)} ${tool.title ?? ''}`);
  }

  const hoy = hoyEnArgentina();

  titulo(`Lectura real contra la API (hoy = ${hoy})`);
  await llamar('listar_productos', { limite: 3 });
  await llamar('reporte_caja', { fecha: hoy });
  await llamar('reporte_ventas_por_dia', { desde: hoy, hasta: hoy });

  titulo('Lo que el servidor se niega a hacer (sin salir a la red)');
  await llamar('reporte_caja', { fecha: '2026-02-30' });
  await llamar('reporte_caja', { fecha: hoy.slice(0, 7) });

  await cliente.close();
}

principal().then(
  () => {
    titulo('Demo terminada');
    process.exit(0);
  },
  (error: unknown) => {
    const detalle = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.error(`\nLa demo fallo: ${detalle}\n`);
    process.exit(1);
  },
);
