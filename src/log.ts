/**
 * Bajo transporte `stdio`, stdout ES el canal del protocolo MCP: un `console.log`, el banner
 * de una libreria o un `--trace-warnings` mal puesto corrompen el JSON-RPC y el cliente
 * desconecta sin explicar nada (S10). Todo diagnostico va a stderr, sin excepciones.
 */
export function logInfo(mensaje: string): void {
  process.stderr.write(`[mcp-caja-inventario] ${mensaje}\n`);
}

export function logError(mensaje: string, error?: unknown): void {
  const detalle =
    error === undefined ? '' : error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  process.stderr.write(`[mcp-caja-inventario] ERROR ${mensaje}${detalle === '' ? '' : ` — ${detalle}`}\n`);
}
