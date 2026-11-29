import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPaymentPlan } from '../mi-barrio-tpv-celular/push-helpers.js';
import {
    normalizar, resolverIds, parseOperacionesLocal, candidatosParaIA, validarOperacionesIA,
} from '../mi-barrio-tpv-celular/ia-operaciones.js';

const ROOT = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, ROOT), 'utf8');

const pedidos = [
    { id: 'a1', numero: 25, cliente: { nombre: 'Luján' }, mesa: null, tipo: 'delivery', estado: 'nuevo', pagado: false, total: 86000 },
    { id: 'b2', numero: 26, cliente: { nombre: 'Paola' }, mesa: 1, tipo: 'local', estado: 'preparacion', pagado: false, total: 50000 },
    { id: 'c3', numero: 27, cliente: { nombre: 'Mesa 2' }, mesa: 2, tipo: 'local', estado: 'en_camino', pagado: false, total: 72000 },
];

test('dictado y errores de escritura se normalizan', () => {
    assert.equal(normalizar('Cobrá en efectivo, porfa'), 'cobrar en efectivo, porfa');
    assert.equal(normalizar('Canselar pedido 25'), 'cancelar pedido 25');
    assert.equal(normalizar('Es un tiquet de Luján'), 'es un ticket de lujan');
    assert.equal(normalizar('Preparasion, entregue'), 'preparacion, entregado');
    assert.equal(normalizar('Cobrar con traferencia y efetivo'), 'cobrar con transferencia y efectivo');
    assert.equal(normalizar('Mesa 2 entregar'), 'mesa 2 entregado');
});

test('identificación por pedido, mesa, nombre y grupo', () => {
    assert.deepEqual(resolverIds('Cancelar pedido 25', pedidos), ['a1']);
    assert.deepEqual(resolverIds('Mesa 1 cobrar en efectivo', pedidos), ['b2']);
    assert.deepEqual(resolverIds('Luján en camino', pedidos), ['a1']);
    assert.deepEqual(resolverIds('Todos los delivery en camino', pedidos), ['a1']);
    assert.deepEqual(resolverIds('Luján y Paola', pedidos), []);
});

test('órdenes claras se ejecutan sin confirmación', () => {
    assert.deepEqual(parseOperacionesLocal('Mesa 1 cobrar en efectivo', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['b2'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('Mesa 2 cobrar por transferencia', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['c3'], metodo: 'transferencia' }] });
    assert.deepEqual(parseOperacionesLocal('Cancelar pedido 25', pedidos),
        { operaciones: [{ tipo: 'cancelar', ids: ['a1'] }] });
    assert.deepEqual(parseOperacionesLocal('Luján en camino', pedidos),
        { operaciones: [{ tipo: 'en_camino', ids: ['a1'] }] });
    assert.deepEqual(parseOperacionesLocal('Paola entregado', pedidos),
        { operaciones: [{ tipo: 'entregado', ids: ['b2'] }] });
    assert.deepEqual(parseOperacionesLocal('Cobrá todas las mesas en efectivo', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['b2', 'c3'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('Todos los delivery en camino', pedidos),
        { operaciones: [{ tipo: 'en_camino', ids: ['a1'] }] });
});

test('no se pregunta el medio de pago; solo si falta el objetivo', () => {
    assert.deepEqual(parseOperacionesLocal('Mesa 1 entregado y cobrado', pedidos),
        { operaciones: [{ tipo: 'entregado_cobrado', ids: ['b2'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('Mesa 1 cobrar', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['b2'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('Cobrar pedido 25 traferencia', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'transferencia' }] });
    assert.deepEqual(parseOperacionesLocal('Luján cobrar', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('Mesa 2 entregar', pedidos),
        { operaciones: [{ tipo: 'entregado', ids: ['c3'] }] });
    assert.deepEqual(parseOperacionesLocal('Cobrar', pedidos),
        { pregunta: '¿De qué pedido, mesa o cliente?' });
    assert.deepEqual(parseOperacionesLocal('Imprimime el ticket de mesa 2', pedidos),
        { operaciones: [{ tipo: 'ticket', ids: ['c3'] }] });
    assert.deepEqual(parseOperacionesLocal('Cuánto debe la mesa 1', pedidos),
        { operaciones: [{ tipo: 'consultar_deuda', ids: ['b2'] }] });
    assert.deepEqual(parseOperacionesLocal('Qué pedidos tengo pendientes', pedidos),
        { operaciones: [{ tipo: 'consultar_pendientes', ids: [] }] });
});

test('a Claude solo van candidatos compactos y sin PII', () => {
    const candidatos = candidatosParaIA('mesa 1 cobrar POS', pedidos);
    assert.equal(candidatos.length, 3);
    assert.deepEqual(Object.keys(candidatos[0]).sort(),
        ['cliente', 'estado', 'id', 'mesa', 'numero', 'pagado', 'tipo', 'total']);
    assert.ok(candidatos.every(c => !('celular' in c) && !('direccion' in c)));
    assert.equal(candidatos[0].id, 'b2');
});

test('operaciones devueltas por IA se validan antes de ejecutarse', () => {
    assert.equal(validarOperacionesIA([{ tipo: 'cobrar', ids: ['b2'], metodo: 'efectivo' }], pedidos).length, 1);
    assert.deepEqual(validarOperacionesIA([{ tipo: 'cancelar', ids: ['numero:25'], metodo: null }], pedidos)[0]?.ids, ['25']);
    assert.deepEqual(validarOperacionesIA([{ tipo: 'cobrar', ids: ['b2'], metodo: 'cheque' }], pedidos), []);
    assert.deepEqual(validarOperacionesIA([{ tipo: 'cobrar', ids: ['inexistente'], metodo: 'pos' }], pedidos), []);
    assert.deepEqual(validarOperacionesIA([{ tipo: 'borrar', ids: ['b2'] }], pedidos), []);
    assert.equal(validarOperacionesIA([{ tipo: 'cobrar', ids: ['b2'] }], pedidos)[0].metodo, 'efectivo');
});

test('cobro respeta la entrega y rechaza cobros duplicados o cancelados', () => {
    const fresco = { estado: 'preparacion', pagado: false, total: 50000, tipo: 'delivery' };
    const plan = buildPaymentPlan({ cur: fresco, metodo: 'transferencia', isAdmin: true });
    assert.equal(plan.ok, true);
    assert.equal(plan.update.estado, 'en_camino');
    assert.equal(plan.update.pagado, true);
    assert.equal(buildPaymentPlan({ cur: { ...fresco, estado: 'entregado' }, metodo: 'efectivo', isAdmin: true }).update.estado, 'entregado');
    assert.equal(buildPaymentPlan({ cur: { ...fresco, tipo: 'local' }, metodo: 'efectivo', isAdmin: true }).update.estado, 'preparacion');
    assert.equal(buildPaymentPlan({ cur: { ...fresco, pagado: true }, metodo: 'efectivo', isAdmin: true }).reason, 'already-paid');
    assert.equal(buildPaymentPlan({ cur: { ...fresco, estado: 'cancelado' }, metodo: 'efectivo', isAdmin: true }).reason, 'not-chargeable');
});

test('adaptador usa transacciones, transiciones e impresión remota', () => {
    const html = read('mi-barrio-tpv-celular/index.html');
    const adapter = html.slice(html.indexOf('// ===== Mi Barrio IA: adaptador'), html.indexOf('async function cambiarPago'));
    assert.ok(adapter.includes('runTransaction'));
    assert.ok(adapter.includes('buildPaymentPlan'));
    assert.ok(adapter.includes('TRANSICIONES'));
    assert.ok(adapter.includes('ticketImpreso: false'));
    assert.ok(adapter.includes('comandaImpresa: false'));
    assert.ok(!adapter.includes('imprimirTicketAuto('));
    assert.ok(!adapter.includes('imprimirTicket('));
    assert.ok(adapter.includes('pagoTextoIA'));
    assert.ok(adapter.includes("'✅ '"));
    assert.ok(adapter.includes('reglas-rechazaron'));
    assert.ok(!adapter.includes('ticket en cola de impresión'));
});

test('ejecutar operaciones deja una sola línea y sin avisos duplicados', () => {
    const js = read('mi-barrio-tpv-celular/ia.js');
    const start = js.indexOf('async function ejecutarOperaciones(');
    const end = js.indexOf('async function confirmar()', start);
    assert.ok(start > 0 && end > start);
    const body = js.slice(start, end);
    assert.ok(body.includes("preview.innerHTML = ''"));
    assert.ok(!body.includes('renderPreview()'));
    assert.ok(!body.includes('mostrarToast'));
    assert.ok(!body.includes("accion: 'no_entendido'"));
    assert.ok(body.includes("input.value = ''"));
});

test('endpoint limita candidatos y valida la respuesta de operaciones', async () => {
    const { _test } = await import('../api/mi-barrio-ia.js');
    const candidatos = _test.sanitizePedidosForPrompt([...pedidos, ...pedidos, ...pedidos, ...pedidos, ...pedidos]);
    assert.equal(candidatos.length, 12);
    assert.ok(candidatos.every(c => Object.keys(c).length === 8 && !('celular' in c) && !('direccion' in c)));
    assert.equal(_test.validarRespuestaIA({ accion: 'operacion', operaciones: [{ tipo: 'cobrar', ids: ['b2'], metodo: 'efectivo' }] }), true);
    assert.equal(_test.validarRespuestaIA({ accion: 'operacion', operaciones: [{ tipo: 'cobrar', ids: ['b2'], metodo: 'cheque' }] }), false);
    assert.equal(_test.validarRespuestaIA({ accion: 'operacion', operaciones: 'cobrar' }), false);
});
