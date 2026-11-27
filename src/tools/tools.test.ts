import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { ErrorApi, type ClienteApi } from '../api-client.ts';
import type { Config } from '../config.ts';
import { crearServidor } from '../server.ts';
import { formatearCentavos } from './presentacion.ts';

const CONFIG: Config = {
  apiUrl: 'http://127.0.0.1:1/api/v1',
  apiToken: 'cji_de_prueba',
  writeEnabled: false,
  timeoutMs: 1_000,
};

const NOMBRES_DE_LECTURA = [
  'listar_productos',
  'obtener_producto',
  'listar_ventas',
  'obtener_venta',
  'reporte_caja',
  'reporte_top_productos',
  'reporte_ventas_por_dia',
];

type Pedido = { metodo: string; ruta: string; query?: Record<string, unknown> | undefined };

function clienteFalso(responder: (pedido: Pedido) => unknown) {
  const pedidos: Pedido[] = [];
  const cliente = {
    async pedir(metodo: string, ruta: string, opciones?: { query?: Record<string, unknown> }) {
      const pedido = { metodo, ruta, query: opciones?.query };
      pedidos.push(pedido);
      return responder(pedido);
    },
  } as unknown as ClienteApi;
  return { cliente, pedidos };
}

async function conectar(cliente: ClienteApi) {
  const server = crearServidor(CONFIG, cliente);
  const [transporteCliente, transporteServidor] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-mcp-caja-inventario', version: '0.0.0' });
  await Promise.all([server.connect(transporteServidor), client.connect(transporteCliente)]);
  return {
    client,
    cerrar: async () => {
      await client.close();
      await server.close();
    },
  };
}

function textoDe(resultado: unknown): string {
  const contenido = (resultado as { content?: { type: string; text?: string }[] }).content ?? [];
  return contenido.map((parte) => parte.text ?? '').join('\n');
}

test('publica exactamente las siete herramientas de lectura y ninguna de escritura', async () => {
  const { cliente } = clienteFalso(() => ({}));
  const { client, cerrar } = await conectar(cliente);

  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [...NOMBRES_DE_LECTURA].sort());
  } finally {
    await cerrar();
  }
});

test('toda herramienta de lectura se anuncia como no destructiva para que el cliente no pida confirmacion', async () => {
  const { cliente } = clienteFalso(() => ({}));
  const { client, cerrar } = await conectar(cliente);

  try {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} deberia ser readOnlyHint`);
      assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} no deberia ser destructiva`);
      assert.ok((tool.description ?? '').length > 40, `${tool.name} necesita una descripcion util para el modelo`);
    }
  } finally {
    await cerrar();
  }
});

test('listar_productos traduce los argumentos a la query de la API y formatea los centavos', async () => {
  const { cliente, pedidos } = clienteFalso(() => ({
    items: [{ id: 'p1', sku: 'AZU-001', nombre: 'Azucar', precioCentavos: 180_000, stock: 60 }],
  }));
  const { client, cerrar } = await conectar(cliente);

  try {
    const resultado = await client.callTool({
      name: 'listar_productos',
      arguments: { limite: 2, soloActivos: true },
    });

    assert.equal(pedidos.length, 1);
    assert.equal(pedidos[0]?.metodo, 'GET');
    assert.equal(pedidos[0]?.ruta, '/productos');
    assert.equal(pedidos[0]?.query?.['limite'], 2);
    assert.equal(pedidos[0]?.query?.['soloActivos'], true);
    assert.equal(pedidos[0]?.query?.['cursor'], undefined);

    const cuerpo = JSON.parse(textoDe(resultado)) as { items: { precioCentavos: number; precioFormateado: string }[] };
    assert.equal(cuerpo.items[0]?.precioCentavos, 180_000);
    assert.equal(cuerpo.items[0]?.precioFormateado, formatearCentavos(180_000));
  } finally {
    await cerrar();
  }
});

test('obtener_producto usa el id del registro, no el SKU', async () => {
  const { cliente, pedidos } = clienteFalso(() => ({ id: 'p1' }));
  const { client, cerrar } = await conectar(cliente);

  try {
    await client.callTool({ name: 'obtener_producto', arguments: { id: 'p1' } });
    assert.equal(pedidos[0]?.ruta, '/productos/p1');
  } finally {
    await cerrar();
  }
});

test('un id con caracteres que no van en una URL se escapa en vez de romper la ruta', async () => {
  const { cliente, pedidos } = clienteFalso(() => ({}));
  const { client, cerrar } = await conectar(cliente);

  try {
    await client.callTool({ name: 'obtener_venta', arguments: { id: 'a/b c' } });
    assert.equal(pedidos[0]?.ruta, '/ventas/a%2Fb%20c');
  } finally {
    await cerrar();
  }
});

test('una fecha que no existe se rechaza antes de salir a la red', async () => {
  const { cliente, pedidos } = clienteFalso(() => ({}));
  const { client, cerrar } = await conectar(cliente);

  try {
    const resultado = await client.callTool({ name: 'reporte_caja', arguments: { fecha: '2026-02-30' } });
    assert.equal((resultado as { isError?: boolean }).isError, true);
    assert.equal(pedidos.length, 0, 'no deberia haber llamado a la API');
  } finally {
    await cerrar();
  }
});

test('un 403 se explica con el scope que falta y aclara que reintentar no cambia nada', async () => {
  const { cliente } = clienteFalso(() => {
    throw new ErrorApi('http', 'La API respondio 403: prohibido', { status: 403, codigo: 'FORBIDDEN' });
  });
  const { client, cerrar } = await conectar(cliente);

  try {
    const resultado = await client.callTool({ name: 'listar_ventas', arguments: {} });
    const texto = textoDe(resultado);

    assert.equal((resultado as { isError?: boolean }).isError, true);
    assert.match(texto, /ventas:read/);
    assert.match(texto, /Reintentar no cambia nada/);
  } finally {
    await cerrar();
  }
});

test('un 429 le dice al modelo cuantos segundos esperar', async () => {
  const { cliente } = clienteFalso(() => {
    throw new ErrorApi('http', 'La API respondio 429: cupo agotado', { status: 429, retryAfterSegundos: 37 });
  });
  const { client, cerrar } = await conectar(cliente);

  try {
    const resultado = await client.callTool({ name: 'obtener_producto', arguments: { id: 'p1' } });
    assert.match(textoDe(resultado), /37 segundos/);
  } finally {
    await cerrar();
  }
});

test('ningun modulo del servidor escribe en stdout: ahi viaja el protocolo', () => {
  const prohibidos = ['console' + '.log(', 'console' + '.info(', 'process' + '.stdout.write('];
  const raiz = join(import.meta.dirname, '..');

  const archivos = readdirSync(raiz, { recursive: true, encoding: 'utf8' })
    .filter((archivo) => archivo.endsWith('.ts') && !archivo.endsWith('.test.ts'))
    .map((archivo) => join(raiz, archivo));

  assert.ok(archivos.length >= 8, `esperaba mas archivos que revisar, encontre ${archivos.length}`);

  for (const archivo of archivos) {
    const fuente = readFileSync(archivo, 'utf8');
    for (const prohibido of prohibidos) {
      assert.equal(fuente.includes(prohibido), false, `${archivo} usa ${prohibido}: bajo stdio rompe el protocolo`);
    }
  }
});
