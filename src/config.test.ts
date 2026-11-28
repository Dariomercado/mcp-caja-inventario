import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cargarConfig, cargarConfigHttp } from './config.ts';

const base = { CAJA_API_URL: 'https://caja.example/api/v1', CAJA_API_TOKEN: 'cji_de_prueba' };

test('rechaza la configuracion cuando falta el token', () => {
  assert.throws(() => cargarConfig({ CAJA_API_URL: base.CAJA_API_URL }), /CAJA_API_TOKEN/);
});

test('rechaza un token que solo tiene espacios: no es un token', () => {
  assert.throws(() => cargarConfig({ ...base, CAJA_API_TOKEN: '   ' }), /CAJA_API_TOKEN/);
});

test('la escritura esta apagada por defecto y solo "1" la habilita', () => {
  assert.equal(cargarConfig(base).writeEnabled, false);
  assert.equal(cargarConfig({ ...base, MCP_WRITE_ENABLED: 'true' }).writeEnabled, false);
  assert.equal(cargarConfig({ ...base, MCP_WRITE_ENABLED: '0' }).writeEnabled, false);
  assert.equal(cargarConfig({ ...base, MCP_WRITE_ENABLED: '1' }).writeEnabled, true);
});

test('normaliza la barra final de la URL base', () => {
  assert.equal(cargarConfig({ ...base, CAJA_API_URL: 'https://caja.example/api/v1/' }).apiUrl, 'https://caja.example/api/v1');
});

test('rechaza una URL base que no sea http o https', () => {
  assert.throws(() => cargarConfig({ ...base, CAJA_API_URL: 'caja.example/api/v1' }), /CAJA_API_URL/);
  assert.throws(() => cargarConfig({ ...base, CAJA_API_URL: 'file:///tmp/api' }), /CAJA_API_URL/);
});

test('el timeout tiene default y acepta un valor explicito', () => {
  assert.equal(cargarConfig(base).timeoutMs, 10_000);
  assert.equal(cargarConfig({ ...base, CAJA_API_TIMEOUT_MS: '2500' }).timeoutMs, 2_500);
});

test('el transporte HTTP escucha en loopback por defecto, no en todas las interfaces', () => {
  const http = cargarConfigHttp({});

  assert.equal(http.host, '127.0.0.1');
  assert.equal(http.puerto, 3001);
});

test('un puerto HTTP invalido aborta en vez de escuchar donde sea', () => {
  assert.throws(() => cargarConfigHttp({ MCP_HTTP_PORT: '0' }), /MCP_HTTP_PORT/);
  assert.throws(() => cargarConfigHttp({ MCP_HTTP_PORT: 'abc' }), /MCP_HTTP_PORT/);
  assert.throws(() => cargarConfigHttp({ MCP_HTTP_PORT: '70000' }), /MCP_HTTP_PORT/);
});

test('el host HTTP no acepta esquema, puerto ni ruta: es un host, no una URL', () => {
  assert.throws(() => cargarConfigHttp({ MCP_HTTP_HOST: 'http://0.0.0.0' }), /MCP_HTTP_HOST/);
  assert.throws(() => cargarConfigHttp({ MCP_HTTP_HOST: '0.0.0.0:3001' }), /MCP_HTTP_HOST/);
  assert.equal(cargarConfigHttp({ MCP_HTTP_HOST: '0.0.0.0' }).host, '0.0.0.0');
});

test('rechaza un timeout que no sea un entero positivo', () => {
  assert.throws(() => cargarConfig({ ...base, CAJA_API_TIMEOUT_MS: '0' }), /CAJA_API_TIMEOUT_MS/);
  assert.throws(() => cargarConfig({ ...base, CAJA_API_TIMEOUT_MS: 'medio' }), /CAJA_API_TIMEOUT_MS/);
});
