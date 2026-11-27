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

const CONFIG_ESCRITURA: Config = { ...CONFIG, writeEnabled: true };

const NOMBRES_DE_LECTURA = [
  'listar_productos',
  'obtener_producto',
  'listar_ventas',
  'obtener_venta',
  'reporte_caja',
  'reporte_top_productos',
  'reporte_ventas_por_dia',
];

const NOMBRES_DE_ESCRITURA = ['crear_producto', 'actualizar_producto', 'ajustar_stock', 'registrar_venta'];

type Pedido = {
  metodo: string;
  ruta: string;
  query?: Record<string, unknown> | undefined;
  cuerpo?: unknown;
  headers?: Record<string, string> | undefined;
};

function clienteFalso(responder: (pedido: Pedido) => unknown) {
  const pedidos: Pedido[] = [];
  const cliente = {
    async pedir(
      metodo: string,
      ruta: string,
      opciones?: { query?: Record<string, unknown>; cuerpo?: unknown; headers?: Record<string, string> },
    ) {
      const pedido = { metodo, ruta, query: opciones?.query, cuerpo: opciones?.cuerpo, headers: opciones?.headers };
      pedidos.push(pedido);
      return responder(pedido);
    },
  } as unknown as ClienteApi;
  return { cliente, pedidos };
}

function headerDe(pedido: Pedido, nombre: string): string | undefined {
  for (const [clave, valor] of Object.entries(pedido.headers ?? {})) {
    if (clave.toLowerCase() === nombre.toLowerCase()) return valor;
  }
  return undefined;
}

async function conectar(cliente: ClienteApi, config: Config = CONFIG) {
  const server = crearServidor(config, cliente);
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

test('con la escritura apagada no se publica ninguna herramienta de escritura, aunque el registro las conozca', async () => {
  const { cliente } = clienteFalso(() => ({}));
  const { client, cerrar } = await conectar(cliente, CONFIG);

  try {
    const { tools } = await client.listTools();
    const nombres = tools.map((tool) => tool.name);
    assert.equal(nombres.length, 7);
    for (const nombre of NOMBRES_DE_ESCRITURA) {
      assert.equal(nombres.includes(nombre), false, `${nombre} no deberia publicarse con MCP_WRITE_ENABLED apagado`);
    }
  } finally {
    await cerrar();
  }
});

test('con la escritura habilitada publica las once herramientas del contrato', async () => {
  const { cliente } = clienteFalso(() => ({}));
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      [...NOMBRES_DE_LECTURA, ...NOMBRES_DE_ESCRITURA].sort(),
    );
    assert.equal(tools.length, 11);
  } finally {
    await cerrar();
  }
});

test('las cuatro herramientas de escritura se anuncian como destructivas y no de solo lectura', async () => {
  const { cliente } = clienteFalso(() => ({}));
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const { tools } = await client.listTools();
    for (const nombre of NOMBRES_DE_ESCRITURA) {
      const tool = tools.find((candidata) => candidata.name === nombre);
      assert.ok(tool, `falta la herramienta ${nombre}`);
      assert.equal(tool.annotations?.readOnlyHint, false, `${nombre} no deberia ser readOnlyHint`);
      assert.equal(tool.annotations?.destructiveHint, true, `${nombre} deberia ser destructiva`);
      assert.ok((tool.description ?? '').length > 80, `${nombre} necesita una descripcion que explique sus guardas`);
    }
  } finally {
    await cerrar();
  }
});

test('registrar_venta sin confirmar devuelve la venta proyectada sin escribir nada', async () => {
  const { cliente, pedidos } = clienteFalso((pedido) => {
    if (pedido.metodo === 'GET' && pedido.ruta === '/productos/p1') {
      return { id: 'p1', sku: 'AZU-001', nombre: 'Azucar', precioCentavos: 150_000, stock: 10, activo: true };
    }
    throw new Error(`pedido inesperado: ${pedido.metodo} ${pedido.ruta}`);
  });
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const resultado = await client.callTool({
      name: 'registrar_venta',
      arguments: { items: [{ productoId: 'p1', cantidad: 3 }] },
    });

    assert.equal((resultado as { isError?: boolean }).isError ?? false, false, textoDe(resultado));
    assert.equal(pedidos.filter((pedido) => pedido.metodo === 'POST').length, 0, 'el preview no puede escribir');
    assert.equal(pedidos.filter((pedido) => pedido.metodo === 'GET').length, 1, 'deberia leer el producto para proyectar');

    const cuerpo = JSON.parse(textoDe(resultado)) as {
      confirmado: boolean;
      totalCentavos: number;
      totalFormateado: string;
      items: { productoId: string; cantidad: number; stockResultante: number }[];
    };
    assert.equal(cuerpo.confirmado, false);
    assert.equal(cuerpo.totalCentavos, 450_000);
    assert.equal(cuerpo.totalFormateado, formatearCentavos(450_000));
    assert.equal(cuerpo.items[0]?.productoId, 'p1');
    assert.equal(cuerpo.items[0]?.cantidad, 3);
    assert.equal(cuerpo.items[0]?.stockResultante, 7);
  } finally {
    await cerrar();
  }
});

test('registrar_venta con confirmar manda solo items y medio de pago, con la clave de idempotencia del servidor', async () => {
  const { cliente, pedidos } = clienteFalso((pedido) => {
    if (pedido.metodo === 'POST' && pedido.ruta === '/ventas') {
      return { id: 'v1', numero: 1, totalCentavos: 450_000 };
    }
    throw new Error(`pedido inesperado: ${pedido.metodo} ${pedido.ruta}`);
  });
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const resultado = await client.callTool({
      name: 'registrar_venta',
      arguments: { items: [{ productoId: 'p1', cantidad: 3 }], medioPago: 'EFECTIVO', confirmar: true },
    });

    assert.equal((resultado as { isError?: boolean }).isError ?? false, false, textoDe(resultado));
    const posts = pedidos.filter((pedido) => pedido.metodo === 'POST');
    assert.equal(posts.length, 1);

    const cuerpoDelPost = posts[0]?.cuerpo as Record<string, unknown>;
    assert.deepEqual(Object.keys(cuerpoDelPost).sort(), ['items', 'medioPago']);
    assert.deepEqual(cuerpoDelPost['items'], [{ productoId: 'p1', cantidad: 3 }]);
    assert.equal(cuerpoDelPost['medioPago'], 'EFECTIVO');

    const serializado = JSON.stringify(cuerpoDelPost);
    for (const prohibido of ['Total', 'total', 'monto', 'importe', 'precio', 'pagos']) {
      assert.equal(serializado.includes(prohibido), false, `el cuerpo no puede llevar ${prohibido}: el total lo calcula la API`);
    }

    const clave = headerDe(posts[0] ?? { metodo: '', ruta: '' }, 'Idempotency-Key');
    assert.ok(clave !== undefined && clave !== '', 'todo POST /ventas necesita Idempotency-Key');
  } finally {
    await cerrar();
  }
});

test('cada invocacion de registrar_venta usa una clave de idempotencia distinta', async () => {
  const { cliente, pedidos } = clienteFalso((pedido) => {
    if (pedido.metodo === 'POST' && pedido.ruta === '/ventas') return { id: 'v1', numero: 1, totalCentavos: 1_000 };
    throw new Error(`pedido inesperado: ${pedido.metodo} ${pedido.ruta}`);
  });
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const argumentos = { items: [{ productoId: 'p1', cantidad: 1 }], confirmar: true };
    await client.callTool({ name: 'registrar_venta', arguments: argumentos });
    await client.callTool({ name: 'registrar_venta', arguments: argumentos });

    const claves = pedidos.map((pedido) => headerDe(pedido, 'Idempotency-Key'));
    assert.equal(claves.length, 2);
    assert.ok(claves[0] !== undefined && claves[0] !== '');
    assert.notEqual(claves[0], claves[1], 'una clave reusada entre invocaciones distintas deduplicaria ventas distintas');
  } finally {
    await cerrar();
  }
});

test('un fallo de red al registrar la venta se reintenta una vez con exactamente la misma clave', async () => {
  let posts = 0;
  const { cliente, pedidos } = clienteFalso((pedido) => {
    if (pedido.metodo !== 'POST' || pedido.ruta !== '/ventas') {
      throw new Error(`pedido inesperado: ${pedido.metodo} ${pedido.ruta}`);
    }
    posts += 1;
    if (posts === 1) throw new ErrorApi('red', 'No se pudo conectar con la API (POST /ventas)');
    return { id: 'v1', numero: 1, totalCentavos: 450_000 };
  });
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const resultado = await client.callTool({
      name: 'registrar_venta',
      arguments: { items: [{ productoId: 'p1', cantidad: 3 }], confirmar: true },
    });

    assert.equal((resultado as { isError?: boolean }).isError ?? false, false, textoDe(resultado));
    const intentos = pedidos.filter((pedido) => pedido.metodo === 'POST');
    assert.equal(intentos.length, 2, 'un fallo de red se reintenta una sola vez');

    const primera = headerDe(intentos[0] ?? { metodo: '', ruta: '' }, 'Idempotency-Key');
    const segunda = headerDe(intentos[1] ?? { metodo: '', ruta: '' }, 'Idempotency-Key');
    assert.ok(primera !== undefined && primera !== '');
    assert.equal(primera, segunda, 'el reintento tiene que reusar la misma clave o la API cobra dos veces');
  } finally {
    await cerrar();
  }
});

test('si no puede leer un producto para proyectar, registrar_venta falla en vez de inventar el total', async () => {
  const { cliente, pedidos } = clienteFalso((pedido) => {
    if (pedido.metodo === 'GET') {
      throw new ErrorApi('http', 'La API respondio 403: prohibido', { status: 403, codigo: 'FORBIDDEN' });
    }
    throw new Error(`pedido inesperado: ${pedido.metodo} ${pedido.ruta}`);
  });
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const resultado = await client.callTool({
      name: 'registrar_venta',
      arguments: { items: [{ productoId: 'p1', cantidad: 3 }] },
    });
    const texto = textoDe(resultado);

    assert.equal((resultado as { isError?: boolean }).isError, true);
    assert.match(texto, /productos:read/);
    assert.doesNotMatch(texto, /totalCentavos/);
    assert.equal(pedidos.filter((pedido) => pedido.metodo === 'POST').length, 0);
  } finally {
    await cerrar();
  }
});

test('crear_producto manda el cuerpo del contrato y nada mas', async () => {
  const { cliente, pedidos } = clienteFalso((pedido) => {
    if (pedido.metodo === 'POST' && pedido.ruta === '/productos') {
      return { id: 'p9', sku: 'YER-002', nombre: 'Yerba', precioCentavos: 250_000, stock: 0, activo: true };
    }
    throw new Error(`pedido inesperado: ${pedido.metodo} ${pedido.ruta}`);
  });
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const resultado = await client.callTool({
      name: 'crear_producto',
      arguments: { sku: 'YER-002', nombre: 'Yerba', precioCentavos: 250_000 },
    });

    assert.equal((resultado as { isError?: boolean }).isError ?? false, false, textoDe(resultado));
    assert.equal(pedidos.length, 1);
    assert.deepEqual(pedidos[0]?.cuerpo, { sku: 'YER-002', nombre: 'Yerba', precioCentavos: 250_000 });
  } finally {
    await cerrar();
  }
});

test('actualizar_producto sin ningun campo se rechaza antes de salir a la red', async () => {
  const { cliente, pedidos } = clienteFalso(() => ({}));
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const resultado = await client.callTool({ name: 'actualizar_producto', arguments: { id: 'p1' } });

    assert.equal((resultado as { isError?: boolean }).isError, true);
    assert.match(textoDe(resultado), /al menos un campo/i);
    assert.equal(pedidos.length, 0, 'no deberia haber llamado a la API');
  } finally {
    await cerrar();
  }
});

test('actualizar_producto solo manda los campos presentes', async () => {
  const { cliente, pedidos } = clienteFalso((pedido) => {
    if (pedido.metodo === 'PATCH' && pedido.ruta === '/productos/p1') {
      return { id: 'p1', sku: 'AZU-001', nombre: 'Azucar', precioCentavos: 180_000, stock: 5, activo: false };
    }
    throw new Error(`pedido inesperado: ${pedido.metodo} ${pedido.ruta}`);
  });
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const resultado = await client.callTool({ name: 'actualizar_producto', arguments: { id: 'p1', activo: false } });

    assert.equal((resultado as { isError?: boolean }).isError ?? false, false, textoDe(resultado));
    assert.equal(pedidos[0]?.metodo, 'PATCH');
    assert.deepEqual(pedidos[0]?.cuerpo, { activo: false });
  } finally {
    await cerrar();
  }
});

test('ajustar_stock con SALIDA de cantidad cero se rechaza antes de salir a la red', async () => {
  const { cliente, pedidos } = clienteFalso(() => ({}));
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const resultado = await client.callTool({
      name: 'ajustar_stock',
      arguments: { id: 'p1', tipo: 'SALIDA', cantidad: 0 },
    });

    assert.equal((resultado as { isError?: boolean }).isError, true);
    assert.equal(pedidos.length, 0, 'no deberia haber llamado a la API');
  } finally {
    await cerrar();
  }
});

test('ajustar_stock manda el tipo y la cantidad al endpoint de ajustes', async () => {
  const { cliente, pedidos } = clienteFalso((pedido) => {
    if (pedido.metodo === 'POST' && pedido.ruta === '/productos/p1/ajustes') {
      return { productoId: 'p1', stockAnterior: 10, stock: 12 };
    }
    throw new Error(`pedido inesperado: ${pedido.metodo} ${pedido.ruta}`);
  });
  const { client, cerrar } = await conectar(cliente, CONFIG_ESCRITURA);

  try {
    const resultado = await client.callTool({
      name: 'ajustar_stock',
      arguments: { id: 'p1', tipo: 'ENTRADA', cantidad: 2, motivo: 'reposicion' },
    });

    assert.equal((resultado as { isError?: boolean }).isError ?? false, false, textoDe(resultado));
    assert.equal(pedidos[0]?.ruta, '/productos/p1/ajustes');
    assert.deepEqual(pedidos[0]?.cuerpo, { tipo: 'ENTRADA', cantidad: 2, motivo: 'reposicion' });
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
