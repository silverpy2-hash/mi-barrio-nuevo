/* ==========================================================================
   MI BARRIO — Cart Store
   Carrito de compras en memoria (sin persistencia entre visitas)
   ========================================================================== */

import { suscribir as suscribirMenu, getPrecioPizza, getPrecioExtra, getNombreExtra, getNombreTamano, getNombreCortoTamano, getPrecioBorde, calcularCategoriaSabores } from './menu-store.js';
import { getDeliveryCosto } from './delivery.js';
import { getPorcentajeDescuento } from './config-listener.js';

const STORAGE_KEY = 'mb_carrito_v1';

// Estado del carrito
let pizzas = [];        // Array de { tamano, sabores[], borde, precio }
let extrasCantidades = {}; // { extraId: cantidad }
let mesaActual = null;  // número de mesa si es pedido en local (QR)
let tipoPedido = 'delivery'; // 'delivery' | 'retiro' | 'local'
let descuento = 0;

// Suscriptores
const suscriptores = new Set();
function notificar() {
  const state = getState();
  suscriptores.forEach(fn => fn(state));
}

export function suscribir(fn) {
  suscriptores.add(fn);
  fn(getState()); // Emitir estado actual inmediatamente
  return () => suscriptores.delete(fn);
}

// Sin persistencia: el carrito arranca en 0 en cada visita o recarga.

// Getters
function getState() {
  const subtotalPizzas = pizzas.reduce((a, p) => a + (p.precio || 0), 0);
  const subtotalExtras = Object.entries(extrasCantidades).reduce((a, [id, cant]) => a + (getPrecioExtra(id) * (cant || 0)), 0);
  const subtotal = subtotalPizzas + subtotalExtras;
  const porcentajeDescuento = getPorcentajeDescuento(tipoPedido);
  const descuentoActual = porcentajeDescuento ? Math.round(subtotalPizzas * porcentajeDescuento / 100) : descuento;
  const total = Math.max(0, subtotal - descuentoActual);

  return {
    pizzas: [...pizzas],
    extrasCantidades: { ...extrasCantidades },
    mesaActual,
    tipoPedido,
    descuento: descuentoActual,
    porcentajeDescuento,
    subtotalPizzas,
    subtotalExtras,
    subtotal,
    total,
    tieneItems: pizzas.length > 0 || Object.values(extrasCantidades).some(c => c > 0),
    cantidadPizzas: pizzas.length,
    cantidadExtras: Object.values(extrasCantidades).reduce((a, c) => a + c, 0)
  };
}

export function getPizzas() { return [...pizzas]; }
export function getExtrasCantidades() { return { ...extrasCantidades }; }
export function getMesaActual() { return mesaActual; }
export function getTipoPedido() { return tipoPedido; }
export function getDescuento() { return getState().descuento; }
export function getTotales() {
  const s = getState();
  return { subtotal: s.subtotal, descuento: s.descuento, total: s.total };
}

export function getTotalesConDelivery() {
  const s = getState();
  const envio = tipoPedido === 'delivery' ? (getDeliveryCosto() || 0) : 0;
  return { subtotal: s.subtotal, subtotalPizzas: s.subtotalPizzas, descuento: s.descuento, porcentajeDescuento: s.porcentajeDescuento, envio, total: s.total + envio };
}

// --- ACCIONES ---

// Tipo de pedido (delivery/retiro/local)
export function setTipoPedido(tipo) {
  if (!['delivery', 'retiro', 'local'].includes(tipo)) return;
  tipoPedido = tipo;
  if (tipo !== 'local') mesaActual = null;
  notificar();
}

export function setMesaActual(numero) {
  if (tipoPedido !== 'local') return;
  mesaActual = Number(numero) || null;
  notificar();
}

// Descuento
export function setDescuento(monto) {
  descuento = Math.max(0, Number(monto) || 0);
  notificar();
}

// Pizzas
export function agregarPizza(tamano, sabores, borde) {
  if (!tamano || !sabores?.length) return false;
  if (tamano === 'personal' && sabores.length !== 1) return false;
  const precio = getPrecioPizza(tamano, sabores, !!borde);
  pizzas.push({ tamano, sabores: [...sabores], borde: !!borde, precio });
  notificar();
  return true;
}

export function quitarPizza(index) {
  if (index >= 0 && index < pizzas.length) {
    pizzas.splice(index, 1);
    notificar();
    return true;
  }
  return false;
}

export function limpiarPizzas() {
  pizzas = [];
  notificar();
}

// Extras
export function setExtraCantidad(extraId, cantidad) {
  const c = Math.max(0, Math.floor(Number(cantidad) || 0));
  if (c === 0) delete extrasCantidades[extraId];
  else extrasCantidades[extraId] = c;
  notificar();
}

export function cambiarExtraCantidad(extraId, delta) {
  const actual = extrasCantidades[extraId] || 0;
  setExtraCantidad(extraId, actual + delta);
}

export function limpiarExtras() {
  extrasCantidades = {};
  notificar();
}

// Limpiar todo
export function limpiar() {
  pizzas = [];
  extrasCantidades = {};
  mesaActual = null;
  tipoPedido = 'delivery';
  descuento = 0;
  notificar();
}

// Formatear para envío a Firebase / WhatsApp
export function formatearParaPedido(deliveryCosto = 0, distanciaKm = null) {
  const state = getState();
  const pizzasFormateadas = pizzas.map(p => ({
    tamano: p.tamano,
    nombre: getNombreTamano(p.tamano),
    sabores: [...p.sabores],
    categoria: calcularCategoriaSabores(p.sabores),
    borde: !!p.borde,
    precio: p.precio
  }));

  const extrasFormateados = Object.entries(extrasCantidades)
    .filter(([, cant]) => cant > 0)
    .map(([id, cantidad]) => ({ item: getNombreExtra(id), cantidad, precioUnitario: getPrecioExtra(id) }));

  const clienteBase = {
    nombre: '', // Se llena en checkout
    direccion: '',
    celular: '',
    notas: '',
    lat: null,
    lng: null,
    mapa: ''
  };

  const envio = tipoPedido === 'delivery' ? deliveryCosto : 0;
  const totalConDelivery = state.total + envio;

  return {
    local: 'mi-barrio',
    estado: 'nuevo',
    // Same public contract as index.html. A QR keeps its table/origin;
    // tipo:local and pagado are administrator-only fields in current rules.
    ...(tipoPedido === 'local' ? { mesa: mesaActual, origen: 'qr' } : { tipo: tipoPedido, origen: 'web' }),
    ...(state.descuento > 0 ? { descuento: state.descuento, porcentajeDescuento: state.porcentajeDescuento } : {}),
    costoDelivery: envio,
    distanciaKm: tipoPedido === 'delivery' && distanciaKm != null ? Number(distanciaKm.toFixed(2)) : null,
    cliente: clienteBase,
    pizzas: pizzasFormateadas,
    extras: extrasFormateados,
    total: totalConDelivery,
    mensaje: '' // Se genera en order.js
  };
}

// Generar mensaje WhatsApp (igual que index.html)
export function generarMensajeWhatsApp(datosCliente, deliveryCosto = 0, distanciaKm = null) {
  const { nombre, direccion, celular, notas, lat, lng } = datosCliente;
  const state = getState();
  const envio = tipoPedido === 'delivery' ? deliveryCosto : 0;
  const totalConDelivery = state.total + envio;
  const enlaceMaps = (lat && lng) ? `https://maps.google.com/?q=${lat},${lng}` : '';

  let msg = `*🍕 NUEVO PEDIDO - MI BARRIO 🍕*\n\n`;
  if (tipoPedido === 'local' && mesaActual) {
    msg += `*👤 Cliente:* Mesa ${mesaActual}\n`;
  } else {
    msg += `*👤 Cliente:* ${nombre}\n`;
  }
  if (celular) msg += `*📞 Celular:* ${celular}\n`;
  if (direccion) msg += `*📍 Dirección:* ${direccion}\n`;
  if (enlaceMaps) msg += `*🗺️ Ubicación GPS:* ${enlaceMaps}\n`;
  if (notas) msg += `*📝 Notas:* ${notas}\n`;
  msg += `\n---------------------------------\n\n`;

  if (tipoPedido === 'local' && mesaActual) msg += `*🪑 Mesa: ${mesaActual}*\n`;
  if (tipoPedido === 'retiro') msg += `*🛍️ Retiro en local*\n`;
  msg += `*📦 DETALLE DE LA ORDEN:*\n`;

  pizzas.forEach((p, i) => {
    msg += `🍕 *Pizza ${i + 1}* – ${getNombreTamano(p.tamano)}\n`;
    msg += `• *Sabores:* ${p.sabores.join(', ')}\n`;
    if (p.borde) msg += `• Con Borde Relleno (+${getPrecioBorde(p.tamano).toLocaleString('es-PY')} Gs)\n`;
    msg += `• Precio: ${p.precio.toLocaleString('es-PY')} Gs\n\n`;
  });

  Object.entries(extrasCantidades).forEach(([id, cant]) => {
    if (cant > 0) msg += `• ${getNombreExtra(id)} x${cant}\n`;
  });

  if (tipoPedido === 'delivery' && envio > 0) {
    msg += `\n*🛵 Delivery:* ${envio.toLocaleString('es-PY')} Gs${distanciaKm ? ` (${distanciaKm.toFixed(1)} km)` : ''}\n`;
  }
  if (state.descuento > 0) {
    msg += `*🎁 Descuento${state.porcentajeDescuento ? ' ' + state.porcentajeDescuento + '%' : ''}:* ${state.descuento.toLocaleString('es-PY')} Gs\n`;
  }
  msg += `*💰 TOTAL A PAGAR:* ${totalConDelivery.toLocaleString('es-PY')} Gs\n`;
  // Pago se agrega en checkout
  msg += `\n¡Muchas gracias! Quedo a la espera de la confirmación de mi pedido.`;

  return msg;
}

// Inicializar al cargar: se descarta cualquier carrito guardado previamente
try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* sin persistencia */ }

// Escuchar cambios de menú para recalcular precios de pizzas existentes
suscribirMenu(() => {
  // Recalcular precios de pizzas en carrito
  pizzas = pizzas.map(p => ({
    ...p,
    precio: getPrecioPizza(p.tamano, p.sabores, p.borde)
  }));
  notificar();
});
window.addEventListener('config:local', notificar);

// Helper para getPrecioBorde (importado de menu-store al inicio del módulo)

console.log('[Cart] Inicializado');
