/**
 * Test de socket del transporte `streamable HTTP` (S2, S11).
 *
 * Es el unico test del repo que abre un socket. Habla con el cliente oficial del SDK en vez
 * de armar JSON-RPC a mano: lo que hay que probar es la interop y el registro compartido, no
 * el formato del frame. Si el cliente oficial no puede conversar con este servidor, el
 * transporte no sirve aunque los tests de tools pasen en memoria.
 *
 * El puerto se pide efimero (0) para no chocar con nada de la maquina, y cada test cierra el
 * servidor y el cliente: un socket abierto deja el proceso de `node --test` colgado.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type { Config } from './config.ts';
import { crearServidorHttp } from './http-servidor.ts';

const CONFIG: Config = {
  apiUrl: 'http://127.0.0.1:9',
  apiToken: 'cji_de_prueba',
  writeEnabled: false,
  timeoutMs: 1_000,
};

/** Las siete de lectura, en el orden en que las devuelve `listTools` ordenado por nombre. */
const LECTURA = [
  'listar_productos',
  'listar_ventas',
  'obtener_producto',
  'obtener_venta',
  'reporte_caja',
  'reporte_top_productos',
  'reporte_ventas_por_dia',
];

async function conCliente(
  config: Config,
  cuerpo: (cliente: Client, transporte: StreamableHTTPClientTransport) => Promise<void>,
): Promise<void> {
  const servidor = await crearServidorHttp(config, { puerto: 0 });
  try {
    const transporte = new StreamableHTTPClientTransport(new URL(servidor.url));
    const cliente = new Client({ name: 'test-http', version: '0.0.0' });
    await cliente.connect(transporte);
    try {
      await cuerpo(cliente, transporte);
    } finally {
      await cliente.close();
    }
  } finally {
    await servidor.cerrar();
  }
}

test('el handshake abre una sesion y publica las siete tools de lectura', async () => {
  await conCliente(CONFIG, async (cliente, transporte) => {
    assert.ok(transporte.sessionId, 'el servidor tiene que asignar un id de sesion');

    const { tools } = await cliente.listTools();
    assert.deepEqual(tools.map((herramienta) => herramienta.name).sort(), LECTURA);
  });
});

test('con la escritura habilitada, el mismo registro publica las once', async () => {
  await conCliente({ ...CONFIG, writeEnabled: true }, async (cliente) => {
    const { tools } = await cliente.listTools();

    assert.equal(tools.length, 11);
    assert.ok(
      tools.some((herramienta) => herramienta.name === 'registrar_venta'),
      'con la escritura habilitada, registrar_venta tiene que estar en la lista',
    );
  });
});

test('una sesion desconocida se rechaza con 404, no se le crea una nueva', async () => {
  const servidor = await crearServidorHttp(CONFIG, { puerto: 0 });
  try {
    const respuesta = await fetch(servidor.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-session-id': '00000000-0000-4000-8000-000000000000',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

    assert.equal(respuesta.status, 404);
  } finally {
    await servidor.cerrar();
  }
});

test('un metodo que el protocolo no usa se rechaza con 405 y Allow explicito', async () => {
  const servidor = await crearServidorHttp(CONFIG, { puerto: 0 });
  try {
    const respuesta = await fetch(servidor.url, { method: 'PUT', body: '{}' });

    assert.equal(respuesta.status, 405);
    assert.equal(respuesta.headers.get('allow'), 'GET, POST, DELETE');
  } finally {
    await servidor.cerrar();
  }
});

test('fuera de /mcp no se expone nada', async () => {
  const servidor = await crearServidorHttp(CONFIG, { puerto: 0 });
  try {
    const respuesta = await fetch(servidor.url.replace('/mcp', '/otra-ruta'));

    assert.equal(respuesta.status, 404);
  } finally {
    await servidor.cerrar();
  }
});
