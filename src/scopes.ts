/**
 * Los cinco scopes que publica el contrato de `/api/v1`.
 *
 * Duplicados a proposito y a proposito verificados: el contract test (S5) compara esta lista
 * contra `caja-inventario/src/server/api/openapi.ts` y falla si el contrato agrega o renombra
 * uno. La duplicacion es lo que hace visible el drift; importarlos por path relativo del otro
 * repo seria peor, porque ataria este despliegue al checkout ajeno.
 */
export const SCOPES_API = [
  'productos:read',
  'productos:write',
  'ventas:read',
  'ventas:write',
  'reportes:read',
] as const;

export type ScopeApi = (typeof SCOPES_API)[number];
