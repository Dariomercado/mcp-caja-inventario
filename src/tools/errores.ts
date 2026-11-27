/**
 * Fallo de una herramienta que no viene de la API sino de su propia logica.
 *
 * `mensajeDeFallo` traduce los `ErrorApi` a partir del status y del scope de la definicion. Hay
 * casos en que ese scope no es el que fallo: `registrar_venta` es de `ventas:write` pero, para
 * proyectar la venta, lee productos y ahi el que falta es `productos:read`. Un mensaje que
 * dijera "al token le falta ventas:write" mandaria al operador a buscar el problema en el
 * lugar equivocado, asi que la herramienta explica su propio fallo y no lo delega.
 */
export class ErrorHerramienta extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'ErrorHerramienta';
  }
}
