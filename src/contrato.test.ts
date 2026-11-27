/**
 * Contract test (S5): compara el registro de herramientas contra el spec que publica la API.
 *
 * Por que contra un fixture y no contra el endpoint en vivo: un test que depende de la red
 * falla por razones que no son del codigo (Vercel dormido, DNS, un deploy a mitad de camino) y
 * ensena a ignorar el rojo. El fixture es una copia exacta del spec publicado, se refresca con
 * `npm run contrato:actualizar`, y el diff del fixture en el PR es justamente la senal: si el
 * contrato cambio, se ve en la revision.
 *
 * La duplicacion de paths y scopes en este repo es a proposito. Importarlos desde
 * caja-inventario ataria el build al checkout ajeno; duplicarlos y verificarlos hace que el
 * drift explote en CI, que es donde tiene que explotar.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { SCOPES_API } from './scopes.ts';
import { herramientasDeLectura } from './tools/definiciones.ts';

type Contrato = {
  paths: Record<string, Record<string, { description?: string }>>;
};

type OperacionDelContrato = { clave: string; metodo: string; ruta: string; scope: string };

const CONTRATO = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'contrato', 'openapi.json'), 'utf8'),
) as Contrato;

function operacionesDelContrato(): OperacionDelContrato[] {
  const salida: OperacionDelContrato[] = [];

  for (const [ruta, metodos] of Object.entries(CONTRATO.paths)) {
    for (const [metodo, operacion] of Object.entries(metodos)) {
      const coincidencia = /Requiere el scope `([^`]+)`/.exec(operacion.description ?? '');
      assert.ok(coincidencia, `la operacion ${metodo.toUpperCase()} ${ruta} no declara su scope en la descripcion`);

      const metodoMayusculas = metodo.toUpperCase();
      salida.push({
        clave: `${metodoMayusculas} ${ruta}`,
        metodo: metodoMayusculas,
        ruta,
        scope: coincidencia[1] ?? '',
      });
    }
  }

  return salida;
}

/**
 * Operaciones del contrato que todavia no tienen herramienta. La lista solo puede achicarse:
 * T4 la deja vacia, porque S5 pide correspondencia 1:1 sobre las once.
 */
const SIN_HERRAMIENTA_AUN = [
  'POST /productos',
  'PATCH /productos/{id}',
  'POST /productos/{id}/ajustes',
  'POST /ventas',
];

test('el fixture describe las once operaciones que conocemos', () => {
  assert.equal(operacionesDelContrato().length, 11);
});

test('cada operacion documentada tiene exactamente una herramienta, salvo las pendientes declaradas', () => {
  const implementadas = herramientasDeLectura().map((tool) => `${tool.metodo} ${tool.ruta}`);

  for (const operacion of operacionesDelContrato()) {
    if (SIN_HERRAMIENTA_AUN.includes(operacion.clave)) continue;

    const cuantas = implementadas.filter((clave) => clave === operacion.clave).length;
    assert.equal(cuantas, 1, `${operacion.clave} deberia tener exactamente una herramienta, tiene ${cuantas}`);
  }
});

test('cada herramienta envuelve una operacion que el contrato si publica', () => {
  const delContrato = new Set(operacionesDelContrato().map((operacion) => operacion.clave));

  for (const tool of herramientasDeLectura()) {
    assert.ok(delContrato.has(`${tool.metodo} ${tool.ruta}`), `${tool.nombre} apunta a ${tool.metodo} ${tool.ruta}, que el contrato no publica`);
  }
});

test('el scope de cada herramienta es el que declara el contrato, no el que nos gustaria', () => {
  const porClave = new Map(operacionesDelContrato().map((operacion) => [operacion.clave, operacion]));

  for (const tool of herramientasDeLectura()) {
    const operacion = porClave.get(`${tool.metodo} ${tool.ruta}`);
    assert.ok(operacion, `falta la operacion ${tool.metodo} ${tool.ruta}`);
    assert.equal(tool.scope, operacion.scope, `${tool.nombre} declara ${tool.scope} y el contrato pide ${operacion.scope}`);
  }
});

test('los scopes de src/scopes.ts son exactamente los que publica el contrato', () => {
  const delContrato = [...new Set(operacionesDelContrato().map((operacion) => operacion.scope))].sort();
  assert.deepEqual([...SCOPES_API].sort(), delContrato);
});

test('las herramientas de lectura no envuelven operaciones de escritura', () => {
  for (const tool of herramientasDeLectura()) {
    assert.equal(tool.metodo, 'GET', `${tool.nombre} es de lectura pero usa ${tool.metodo}`);
    assert.equal(tool.soloLectura, true);
    assert.ok(!tool.scope.endsWith(':write'), `${tool.nombre} declara el scope de escritura ${tool.scope}`);
  }
});
