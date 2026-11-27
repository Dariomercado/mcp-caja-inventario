import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { crearClienteApi, ErrorApi } from './api-client.ts';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function servidorDePrueba(handler: Handler) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    apiUrl: `http://127.0.0.1:${port}/api/v1`,
    cerrar: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function responderJson(res: ServerResponse, status: number, cuerpo: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(cuerpo));
}

test('manda el token en Authorization y nunca la cookie de sesion', async () => {
  let visto: IncomingMessage | undefined;
  const srv = await servidorDePrueba((req, res) => {
    visto = req;
    responderJson(res, 200, { items: [] });
  });

  try {
    const cliente = crearClienteApi({ apiUrl: srv.apiUrl, apiToken: 'cji_abc', timeoutMs: 2_000 });
    await cliente.pedir('GET', '/productos');
  } finally {
    await srv.cerrar();
  }

  assert.equal(visto?.headers.authorization, 'Bearer cji_abc');
  assert.equal(visto?.headers.cookie, undefined);
});

test('un 401 se convierte en ErrorApi con el status y el mensaje de la API', async () => {
  const srv = await servidorDePrueba((_req, res) => responderJson(res, 401, { error: 'token invalido' }));

  try {
    const cliente = crearClienteApi({ apiUrl: srv.apiUrl, apiToken: 'cji_x', timeoutMs: 2_000 });
    const error = await cliente.pedir('GET', '/productos').then(
      () => assert.fail('deberia haber lanzado'),
      (e: unknown) => e,
    );

    assert.ok(error instanceof ErrorApi);
    assert.equal(error.motivo, 'http');
    assert.equal(error.status, 401);
    assert.match(error.message, /token invalido/);
  } finally {
    await srv.cerrar();
  }
});

test('un 429 expone los segundos de Retry-After para que el cliente pueda esperar', async () => {
  const srv = await servidorDePrueba((_req, res) =>
    responderJson(res, 429, { error: 'demasiados pedidos' }, { 'retry-after': '37' }),
  );

  try {
    const cliente = crearClienteApi({ apiUrl: srv.apiUrl, apiToken: 'cji_x', timeoutMs: 2_000 });
    const error = await cliente.pedir('GET', '/productos').then(
      () => assert.fail('deberia haber lanzado'),
      (e: unknown) => e,
    );

    assert.ok(error instanceof ErrorApi);
    assert.equal(error.status, 429);
    assert.equal(error.retryAfterSegundos, 37);
  } finally {
    await srv.cerrar();
  }
});

test('lee el mensaje y el codigo de la forma real de error de la API: { error: { code, message } }', async () => {
  const srv = await servidorDePrueba((_req, res) =>
    responderJson(res, 403, { error: { code: 'FORBIDDEN', message: 'el token no tiene el scope ventas:write' } }),
  );

  try {
    const cliente = crearClienteApi({ apiUrl: srv.apiUrl, apiToken: 'cji_x', timeoutMs: 2_000 });
    const error = await cliente.pedir('GET', '/productos').then(
      () => assert.fail('deberia haber lanzado'),
      (e: unknown) => e,
    );

    assert.ok(error instanceof ErrorApi);
    assert.equal(error.status, 403);
    assert.equal(error.codigo, 'FORBIDDEN');
    assert.equal(error.message, 'La API respondio 403: el token no tiene el scope ventas:write');
  } finally {
    await srv.cerrar();
  }
});

test('un 500 con cuerpo que no es JSON no rompe el parseo', async () => {
  const srv = await servidorDePrueba((_req, res) => {
    res.writeHead(500, { 'content-type': 'text/html' });
    res.end('<html>boom</html>');
  });

  try {
    const cliente = crearClienteApi({ apiUrl: srv.apiUrl, apiToken: 'cji_x', timeoutMs: 2_000 });
    const error = await cliente.pedir('GET', '/productos').then(
      () => assert.fail('deberia haber lanzado'),
      (e: unknown) => e,
    );

    assert.ok(error instanceof ErrorApi);
    assert.equal(error.status, 500);
  } finally {
    await srv.cerrar();
  }
});

test('arma la query string omitiendo los parametros indefinidos', async () => {
  let url = '';
  const srv = await servidorDePrueba((req, res) => {
    url = req.url ?? '';
    responderJson(res, 200, { items: [] });
  });

  try {
    const cliente = crearClienteApi({ apiUrl: srv.apiUrl, apiToken: 'cji_x', timeoutMs: 2_000 });
    await cliente.pedir('GET', '/productos', { query: { page: 2, q: 'azucar', cursor: undefined } });
  } finally {
    await srv.cerrar();
  }

  assert.equal(url, '/api/v1/productos?page=2&q=azucar');
});

test('un pedido que no responde se corta por timeout, no cuelga el servidor MCP', async () => {
  const srv = await servidorDePrueba(() => {
    /* nunca responde */
  });

  try {
    const cliente = crearClienteApi({ apiUrl: srv.apiUrl, apiToken: 'cji_x', timeoutMs: 60 });
    const error = await cliente.pedir('GET', '/productos').then(
      () => assert.fail('deberia haber lanzado'),
      (e: unknown) => e,
    );

    assert.ok(error instanceof ErrorApi);
    assert.equal(error.motivo, 'timeout');
  } finally {
    await srv.cerrar();
  }
});
