/**
 * Tests del transporte `streamable HTTP` (S2, S11).
 *
 * Abren un socket real: es el unico lugar donde el protocolo MCP viaja por la red. No es el
 * unico test del repo que escucha en un puerto — `api-client.test.ts` levanta un servidor
 * efimero para probar el cliente HTTP — pero si el unico que ejercita el transporte.
 *
 * Habla con el cliente oficial del SDK en vez de armar JSON-RPC a mano: lo que hay que probar
 * es la interop y el registro compartido, no el formato del frame. Si el cliente oficial no
 * puede conversar con este servidor, el transporte no sirve aunque los tests de tools pasen en
 * memoria.
 *
 * El puerto se pide efimero (0) para no chocar con nada de la maquina, y cada test cierra el
 * servidor y el cliente: un socket abierto deja el proceso de `node --test` colgado.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { ClienteApi } from './api-client.ts';
import type { Config } from './config.ts';
import { crearServidorHttp, RUTA_MCP, type OpcionesServidorHttp } from './http-servidor.ts';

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

const INICIALIZAR = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test-http', version: '0.0.0' },
  },
};

/**
 * Pedido crudo con `Host` a eleccion. `fetch` no deja pisar esa cabecera porque es «forbidden»
 * en la spec, y justamente lo que hay que probar es que un `Host` ajeno no abre la puerta.
 */
function pedidoConHost(
  puerto: number,
  host: string,
  extra: Record<string, string> = {},
): Promise<{ status: number; cuerpo: string }> {
  return new Promise((resolver, rechazar) => {
    const pedido = request(
      {
        host: '127.0.0.1',
        port: puerto,
        path: RUTA_MCP,
        method: 'POST',
        headers: {
          host,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...extra,
        },
      },
      (respuesta) => {
        let cuerpo = '';
        respuesta.setEncoding('utf8');
        respuesta.on('data', (trozo: string) => {
          cuerpo += trozo;
        });
        respuesta.on('end', () => resolver({ status: respuesta.statusCode ?? 0, cuerpo }));
      },
    );

    pedido.on('error', rechazar);
    pedido.end(JSON.stringify(INICIALIZAR));
  });
}

async function abrirSesion(url: string): Promise<string> {
  const respuesta = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(INICIALIZAR),
  });

  const idSesion = respuesta.headers.get('mcp-session-id');
  assert.equal(respuesta.status, 200);
  assert.ok(idSesion, 'el initialize tiene que devolver un id de sesion');
  return idSesion;
}

/**
 * Codigo del error de una conexion nueva al puerto, o `null` si acepto la conexion.
 *
 * Tiene que ser una conexion nueva y no un `fetch`: undici reusa el socket keep-alive que
 * `closeAllConnections()` ya destruyo, asi que un `fetch` rechaza aunque el listener siga
 * escuchando. Ese es el motivo por el que esta comprobacion existe.
 */
async function falloDeConexion(puerto: number): Promise<string | undefined> {
  return new Promise<string | undefined>((resolver) => {
    const conexion = connect({ host: '127.0.0.1', port: puerto });
    conexion.once('connect', () => {
      conexion.destroy();
      resolver(undefined);
    });
    conexion.once('error', (error: NodeJS.ErrnoException) => resolver(error.code));
  });
}

async function conCliente(
  config: Config,
  cuerpo: (cliente: Client, transporte: StreamableHTTPClientTransport) => Promise<void>,
  opciones: OpcionesServidorHttp = {},
): Promise<void> {
  const servidor = await crearServidorHttp(config, { puerto: 0, ...opciones });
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

test('con la escritura apagada, tools/call de una tool de escritura no llega a la API', async () => {
  const llamadas: string[] = [];
  const cliente = {
    async pedir(metodo: string, ruta: string): Promise<never> {
      llamadas.push(`${metodo} ${ruta}`);
      throw new Error('con la escritura apagada ninguna tool puede salir a la red');
    },
  } as unknown as ClienteApi;

  await conCliente(
    CONFIG,
    async (clienteMcp) => {
      for (const nombre of ['crear_producto', 'actualizar_producto', 'ajustar_stock', 'registrar_venta']) {
        const resultado = await clienteMcp.callTool({ name: nombre, arguments: {} });
        assert.equal(resultado.isError, true, `${nombre} no puede existir con la escritura apagada`);
      }
    },
    { cliente },
  );

  assert.deepEqual(llamadas, [], 'ninguna tool de escritura puede salir a la red');
});

test('un Host ajeno se rechaza con 403: DNS rebinding no alcanza las tools', async () => {
  const servidor = await crearServidorHttp(CONFIG, { puerto: 0 });
  try {
    const ajeno = await pedidoConHost(servidor.puerto, 'attacker.example:3001');
    assert.equal(ajeno.status, 403);

    const origenAjeno = await pedidoConHost(servidor.puerto, `127.0.0.1:${servidor.puerto}`, {
      origin: 'http://attacker.example',
    });
    assert.equal(origenAjeno.status, 403);

    const local = await pedidoConHost(servidor.puerto, `127.0.0.1:${servidor.puerto}`);
    assert.equal(local.status, 200, 'el cliente local de verdad tiene que pasar');
  } finally {
    await servidor.cerrar();
  }
});

test('un cuerpo JSON roto es 400 y uno que pasa el tope es 413: no se confunden', async () => {
  const servidor = await crearServidorHttp(CONFIG, { puerto: 0 });
  try {
    const roto = await fetch(servidor.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: '{ esto no es json',
    });
    assert.equal(roto.status, 400);

    const enorme = await fetch(servidor.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ ...INICIALIZAR, relleno: 'a'.repeat(1_100_000) }),
    });
    assert.equal(enorme.status, 413);
  } finally {
    await servidor.cerrar();
  }
});

test('por defecto escucha solo en loopback: la IP de la red no llega', async (t) => {
  const interfaces = Object.values(networkInterfaces()).flat();
  const ipDeRed = interfaces.find(
    (entrada) => entrada !== undefined && entrada.family === 'IPv4' && !entrada.internal,
  )?.address;

  if (ipDeRed === undefined) {
    t.skip('la maquina no tiene una interfaz IPv4 de red para probar');
    return;
  }

  const servidor = await crearServidorHttp(CONFIG, { puerto: 0 });
  try {
    assert.ok(servidor.url.startsWith('http://127.0.0.1:'), `la URL reportada es ${servidor.url}`);
    await assert.rejects(
      fetch(`http://${ipDeRed}:${servidor.puerto}${RUTA_MCP}`, { signal: AbortSignal.timeout(3_000) }),
      'escuchar en loopback por defecto significa que la IP de la red no puede conectarse',
    );
  } finally {
    await servidor.cerrar();
  }
});

test('las sesiones tienen tope: la que sobra recibe 503 en vez de crecer sin final', async () => {
  const servidor = await crearServidorHttp(CONFIG, { puerto: 0 });
  try {
    const abrir = async (): Promise<number> => {
      const respuesta = await fetch(servidor.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify(INICIALIZAR),
      });
      return respuesta.status;
    };

    for (let indice = 0; indice < 32; indice += 1) {
      assert.equal(await abrir(), 200, `la sesion ${indice + 1} tiene que abrirse`);
    }

    assert.equal(await abrir(), 503, 'la sesion 33 tiene que rebotar con 503');
  } finally {
    await servidor.cerrar();
  }
});

test('si una sesion no cierra, las demas y el puerto se cierran igual', async () => {
  const servidor = await crearServidorHttp(CONFIG, { puerto: 0 });
  const cierreOriginal = McpServer.prototype.close;
  let intentos = 0;

  try {
    await abrirSesion(servidor.url);
    await abrirSesion(servidor.url);

    McpServer.prototype.close = (async (): Promise<void> => {
      intentos += 1;
      throw new Error('close roto a proposito');
    }) as typeof cierreOriginal;

    // El error se informa, no se traga: quien apaga tiene que saber que quedo algo abierto.
    await assert.rejects(servidor.cerrar(), /no termino limpio \(2\)/);
  } finally {
    McpServer.prototype.close = cierreOriginal;
  }

  assert.equal(intentos, 2, 'una sesion que falla no puede impedir el intento de la otra');
  assert.equal(
    await falloDeConexion(servidor.puerto),
    'ECONNREFUSED',
    'aunque una sesion falle, el listener tiene que quedar cerrado',
  );
});

test('una sesion que falla no impide el cierre real de la otra', async () => {
  const servidor = await crearServidorHttp(CONFIG, { puerto: 0 });
  const cierreOriginal = McpServer.prototype.close;
  let llamadas = 0;
  let segundaCerro = false;

  try {
    await abrirSesion(servidor.url);
    await abrirSesion(servidor.url);

    McpServer.prototype.close = (async function (this: unknown): Promise<void> {
      llamadas += 1;
      if (llamadas === 1) throw new Error('close roto a proposito');
      await cierreOriginal.call(this);
      segundaCerro = true;
    }) as typeof cierreOriginal;

    await assert.rejects(servidor.cerrar(), /no termino limpio \(1\)/);
  } finally {
    McpServer.prototype.close = cierreOriginal;
  }

  assert.equal(llamadas, 2);
  assert.equal(segundaCerro, true, 'la sesion que no fallo tiene que cerrarse de verdad, no solo intentarse');
});
