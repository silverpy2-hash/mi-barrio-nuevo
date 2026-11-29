/* ==========================================================================
   MI BARRIO — Order Module
   Armar payload, guardar en Firebase, enviar WhatsApp + Email
   ========================================================================== */

import { db, getPedidosCollection, serverTimestamp, normalizarCelularPY, formatearCelularPY, escaparHtml } from './firebase.js';
import { doc, setDoc } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { getTipoPedido, getMesaActual, formatearParaPedido, generarMensajeWhatsApp, getPizzas } from './cart.js';
import { getNombreTamano } from './menu-store.js';
import { getDeliveryState } from './delivery.js';
import { getEstadoLocal, getConfigLocalLista } from './config-listener.js';

// Número de WhatsApp del local (desde index.html)
const WHATSAPP_DESTINO = '595986368904';
const EMAIL_DESTINO = 'silverpy2@gmail.com';

// A timeout does NOT cancel a Firestore write. Keep the same id and snapshot;
// never send a second order through WhatsApp while the result is uncertain.
const TIMEOUT_GUARDADO = 8000;
export const PEDIDO_PENDIENTE_KEY = 'mb_pedido_pendiente_v1';
let pendiente = null;

function leerPendiente() {
  if (pendiente) return pendiente;
  let raw;
  try { raw = window.sessionStorage.getItem(PEDIDO_PENDIENTE_KEY); }
  catch (e) { throw new Error('Este navegador no permite conservar el intento. Habilitá el almacenamiento antes de enviar; no se creó otro pedido.'); }
  if (!raw) return null;
  let value;
  try { value = JSON.parse(raw); } catch (e) { /* rejected below, never replaced */ }
  const p = value?.pedido;
  if (value?.version !== 1 || !/^[A-Za-z0-9_-]{10,80}$/.test(value.id || '') ||
      typeof value.guardado !== 'boolean' || typeof value.correoSolicitado !== 'boolean' ||
      !p || !Number.isSafeInteger(p.total) || p.total < 0 || p.total >= 5000000 ||
      !p.cliente || typeof p.cliente !== 'object' || typeof p.mensaje !== 'string' ||
      !['efectivo', 'transferencia'].includes(p.pago) ||
      !Array.isArray(p.pizzas) || !p.pizzas.length || p.pizzas.length > 30 ||
      p.pizzas.some(z => !z || !Array.isArray(z.sabores) || !Number.isFinite(z.precio)) ||
      !Array.isArray(p.extras) || p.extras.length > 10 || p.extras.some(x => !x || typeof x.item !== 'string' || !Number.isFinite(x.cantidad))) {
    throw new Error('Hay un intento pendiente inválido. No se creó otro pedido; contactá al local para revisarlo.');
  }
  pendiente = value;
  return pendiente;
}
function guardarPendiente(intento) {
  try { window.sessionStorage.setItem(PEDIDO_PENDIENTE_KEY, JSON.stringify(intento)); }
  catch (e) { throw new Error('No se pudo conservar el intento en este navegador. No cierres la pestaña y revisá su almacenamiento antes de reintentar.'); }
}
export function getPedidoPendiente() {
  try { const value = leerPendiente(); return value ? JSON.parse(JSON.stringify(value)) : null; }
  catch (e) { return null; } // Storage cannot prevent the public UI from booting.
}

function conTimeout(promesa, ms, etiqueta) {
  let timer;
  const limite = new Promise((_, rechazar) => {
    timer = setTimeout(() => rechazar(new Error(`Tiempo de espera agotado (${etiqueta})`)), ms);
  });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(timer));
}

let guardando = false;

export async function crearYEnviarPedido(datosCliente, formaPago) {
  if (guardando) return { ok: false, error: 'Ya se está procesando un pedido' };
  guardando = true;

  try {
    let intento = leerPendiente();
    if (!intento) {
      if (!getConfigLocalLista()) throw new Error('Esperá a que se carguen los precios y promociones del local.');
      // Igual que index.html: con el local cerrado no se toman pedidos
      if (!getEstadoLocal().abierto) {
        return { ok: false, error: 'El local está cerrado en este momento. No podemos tomar pedidos ahora.' };
      }

      const tipo = getTipoPedido();
      const mesa = getMesaActual();
      const delivery = getDeliveryState();
      const { km: distanciaKm, costo: deliveryCosto, fuera: deliveryFuera } = delivery;

      if (!getPizzas().length) throw new Error('Agregá al menos una pizza al pedido');
      if (tipo === 'delivery') {
        if (!datosCliente.direccion) throw new Error('Falta dirección');
        if (!datosCliente.celular) throw new Error('Falta celular');
        if (!datosCliente.lat || !datosCliente.lng) throw new Error('Falta ubicación en mapa');
        if (delivery.calculando || delivery.lat !== Number(datosCliente.lat) || delivery.lng !== Number(datosCliente.lng)) throw new Error('Esperá el cálculo del delivery para la ubicación elegida.');
        if (deliveryFuera) throw new Error('Zona no cubierta por delivery');
        if (distanciaKm == null) throw new Error('No se pudo calcular el costo del delivery');
      }
      if (tipo === 'local' && !mesa) throw new Error('Falta número de mesa');
      if (!['efectivo', 'transferencia'].includes(formaPago)) throw new Error('Elegí efectivo o transferencia.');

      const celularNorm = normalizarCelularPY(datosCliente.celular);
      if (datosCliente.celular && !celularNorm) throw new Error('Celular inválido');
      const pedidoData = formatearParaPedido(deliveryCosto, distanciaKm);
      pedidoData.pago = formaPago;
      pedidoData.cliente = {
        nombre: datosCliente.nombre || (tipo === 'retiro' ? 'Mostrador' : (tipo === 'local' ? `Mesa ${mesa}` : 'Cliente')),
        direccion: tipo === 'delivery' ? datosCliente.direccion || '' : '',
        celular: tipo === 'local' ? '' : celularNorm || '',
        notas: datosCliente.notas || '',
        lat: tipo === 'delivery' ? Number(datosCliente.lat) : null,
        lng: tipo === 'delivery' ? Number(datosCliente.lng) : null,
        mapa: tipo === 'delivery' ? `https://maps.google.com/?q=${datosCliente.lat},${datosCliente.lng}` : ''
      };

      const celularMsg = pedidoData.cliente.celular ? formatearCelularPY(pedidoData.cliente.celular) : '';
      const pagoTexto = formaPago === 'transferencia' ? 'Transferencia' : 'Efectivo';
      const mensaje = generarMensajeWhatsApp({ ...pedidoData.cliente, celular: celularMsg }, deliveryCosto, distanciaKm);
      pedidoData.mensaje = mensaje.replace('*💰 TOTAL A PAGAR:*', `*💳 Forma de pago:* ${pagoTexto}\n*💰 TOTAL A PAGAR:*`);
      if (!Number.isSafeInteger(pedidoData.total) || pedidoData.total < 0 || pedidoData.total >= 5000000 || pedidoData.pizzas.length > 30 || pedidoData.extras.length > 10) throw new Error('Revisá los importes y la cantidad de productos antes de enviar.');
      if (pedidoData.descuento > 0 && (![10, 15, 20, 25].includes(pedidoData.porcentajeDescuento) || pedidoData.total + pedidoData.descuento >= 5000000)) throw new Error('El descuento no corresponde a una promoción válida.');
      intento = { version: 1, id: doc(getPedidosCollection()).id, pedido: JSON.parse(JSON.stringify(pedidoData)), guardado: false, correoSolicitado: false };
      // Persist before writing. If storage is blocked/full, fail before creating an order.
      guardarPendiente(intento);
      pendiente = intento;
    }

    const pedidoData = intento.pedido;
    if (!intento.guardado) {
      const escritura = setDoc(doc(db, 'pedidos', intento.id), { ...pedidoData, creado: serverTimestamp() }).then(() => {
        intento.guardado = true;
        // A late acknowledgement may unlock retry, but must never auto-send messages.
        if (pendiente === intento) guardarPendiente(intento);
      });
      await conTimeout(escritura, TIMEOUT_GUARDADO, 'guardar pedido');
    }
    // Guardar datos del cliente en localStorage para autocompletado futuro
    try {
      if (pedidoData.origen !== 'qr') localStorage.setItem('mb_cliente_v1', JSON.stringify(pedidoData.cliente));
    } catch(e) {}

    // 2. Enviar por WhatsApp
    const urlWhatsApp = `https://wa.me/${WHATSAPP_DESTINO}?text=${encodeURIComponent(pedidoData.mensaje)}`;
    // 3. Enviar copia por email (FormSubmit) - no bloqueante
    if (!intento.correoSolicitado) {
      intento.correoSolicitado = true;
      try { guardarPendiente(intento); } catch (e) { intento.correoSolicitado = false; throw e; }
      enviarEmail(pedidoData, pedidoData.mensaje).catch(() => console.warn('[Order] No se confirmó la copia por email.'));
    }
    // Same-tab handoff is not blocked as an asynchronous popup after Firestore.
    window.location.assign(urlWhatsApp);
    try { window.sessionStorage.removeItem(PEDIDO_PENDIENTE_KEY); } catch (e) { /* confirmed id stays safe for recovery */ }
    pendiente = null;

    return { ok: true, pedidoId: intento.id, guardadoEnPanel: true, mensaje: pedidoData.mensaje };
  } catch (err) {
    const error = pendiente
      ? (pendiente.guardado ? 'El pedido ya está registrado. Reintentá para abrir su WhatsApp, sin volver a crearlo.' : 'No se confirmó el guardado. No se abrió WhatsApp ni se envió email. Reintentá el mismo pedido; si sigue rechazado, contactá al local antes de crear otro.')
      : err.message || 'No se pudo reservar el intento de pedido en este navegador.';
    return { ok: false, error, pendiente: !!pendiente, guardadoEnPanel: pendiente?.guardado === true };
  } finally {
    guardando = false;
  }
}

// Email via FormSubmit (igual que index.html)
async function enviarEmail(pedidoData, mensaje) {
  const { total, cliente, mesa } = pedidoData;
  const tipo = pedidoData.tipo || (pedidoData.origen === 'qr' ? 'local' : 'delivery');
  const envio = tipo === 'delivery' ? pedidoData.costoDelivery : 0;

  const datosCorreo = {
    nombre: cliente.nombre,
    direccion: cliente.direccion,
    ubicacion_gps: cliente.mapa,
    celular: formatearCelularPY(cliente.celular),
    pedido: mensaje,
    total: total.toLocaleString('es-PY') + ' Gs',
    _subject: `🍕 NUEVO PEDIDO - MI BARRIO (${tipo}${mesa ? ' Mesa ' + mesa : ''})`,
    _template: 'table'
  };

  const resp = await fetch(`https://formsubmit.co/ajax/${EMAIL_DESTINO}`, {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify(datosCorreo)
  });
  if (!resp.ok) throw new Error('Email HTTP ' + resp.status);
  return resp.json();
}

// Generar resumen HTML para modal de confirmación
export function generarResumenHTML(datosCliente, formaPago) {
  const intento = getPedidoPendiente();
  const delivery = getDeliveryState();
  const pedido = intento?.pedido || formatearParaPedido(delivery.costo, delivery.km);
  const tipo = pedido.tipo || (pedido.origen === 'qr' ? 'local' : getTipoPedido());
  const mesa = pedido.mesa;
  if (intento) { datosCliente = pedido.cliente; formaPago = pedido.pago; }
  const pizzas = pedido.pizzas;
  const extras = pedido.extras;
  const descuento = pedido.descuento || 0;
  const envio = pedido.costoDelivery || 0;
  const totalFinal = pedido.total;
  const subtotal = totalFinal + descuento - envio;

  let html = '<div class="space-y-3">' + (intento ? `<div class="status-banner status-info">${intento.guardado ? 'Pedido registrado: falta abrir WhatsApp.' : 'Intento pendiente: se reintentará este mismo pedido, no el carrito actual.'}</div>` : '');

  // Tipo y mesa
  if (tipo === 'local') {
    html += `<div class="status-banner status-info"><strong>🍽️ Pedido en el local</strong> · Mesa ${mesa}</div>`;
  } else if (tipo === 'retiro') {
    html += `<div class="status-banner status-info"><strong>🛍️ Retiro en local</strong></div>`;
  } else {
    html += `<div class="status-banner status-info"><strong>🛵 Delivery</strong></div>`;
  }

  // Cliente
  html += '<div class="space-y-1 text-sm">';
  if (tipo === 'local') {
    html += `<div><strong>Cliente:</strong> Mesa ${mesa}</div>`;
  } else {
    html += `<div><strong>Cliente:</strong> ${escaparHtml(datosCliente.nombre)}</div>`;
    if (datosCliente.celular) html += `<div><strong>Celular:</strong> ${escaparHtml(normalizarCelularPY(datosCliente.celular) ? formatearCelularPY(normalizarCelularPY(datosCliente.celular)) : datosCliente.celular)}</div>`;
    if (datosCliente.direccion) html += `<div><strong>Dirección:</strong> ${escaparHtml(datosCliente.direccion)}</div>`;
    if (datosCliente.notas) html += `<div><strong>Notas:</strong> ${escaparHtml(datosCliente.notas)}</div>`;
  }
  html += '</div>';

  // Pizzas
  if (pizzas.length) {
    html += '<div class="space-y-2"><strong>Pizzas:</strong>';
    pizzas.forEach((p, i) => {
      html += `<div class="bg-card-hover p-3 rounded-lg text-sm"><div class="font-bold">Pizza ${i+1} – ${escaparHtml(getNombreTamano(p.tamano))}</div><div class="text-muted">${escaparHtml(p.sabores.join(', '))}${p.borde ? ' · Borde relleno' : ''}</div><div class="font-bold text-accent">${p.precio.toLocaleString('es-PY')} Gs</div></div>`;
    });
    html += '</div>';
  }

  // Extras
  if (extras.length) {
    html += '<div class="space-y-1"><strong>Extras:</strong>';
    extras.forEach(extra => {
      html += `<div class="text-sm">• ${escaparHtml(extra.item)} x${Number(extra.cantidad)}</div>`;
    });
    html += '</div>';
  }

  // Totales
  html += '<div class="border-t border-line pt-3 space-y-1 text-sm">';
  html += `<div class="flex justify-between"><span>Subtotal productos</span><span class="font-bold">${subtotal.toLocaleString('es-PY')} Gs</span></div>`;
  if (envio > 0) html += `<div class="flex justify-between text-gold"><span>🛵 Delivery</span><span class="font-bold">+ ${envio.toLocaleString('es-PY')} Gs</span></div>`;
  if (descuento > 0) html += `<div class="flex justify-between text-accent"><span>Descuento ${pedido.porcentajeDescuento}% (pizzas y bordes)</span><span class="font-bold">− ${descuento.toLocaleString('es-PY')} Gs</span></div>`;
  html += `<div class="divider-dashed"></div>`;
  html += `<div class="flex justify-between text-lg font-black"><span>TOTAL</span><span class="text-accent font-display">${totalFinal.toLocaleString('es-PY')} Gs</span></div>`;
  html += `<div class="text-sm text-muted"><strong>Pago:</strong> ${formaPago === 'efectivo' ? '💵 Efectivo' : '🏦 Transferencia'}</div>`;
  html += '</div></div>';

  return html;
}

console.log('[Order] Inicializado');
