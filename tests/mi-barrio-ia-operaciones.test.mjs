import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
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
test('explicit missing or ambiguous order numbers never fall back to another customer', () => {
    assert.deepEqual(resolverIds('Cobrar pedido 999 de Luján', pedidos), []);
    assert.deepEqual(resolverIds('Cobrar pedido 25 y pedido 999', pedidos), []);
    assert.deepEqual(resolverIds('Cobrar pedido 25', [...pedidos, { ...pedidos[0], id: 'duplicate' }]), []);
    assert.deepEqual(resolverIds('Cobrar Mariana', [{ ...pedidos[0], cliente: { nombre: 'Ana' } }]), []);
});
test('negated, conflicting and new-product instructions cannot mutate existing orders locally', () => {
    for (const text of ['No cobrar mesa 1', 'Nunca cancelar pedido 25', 'Cobrar y cancelar mesa 1']) {
        assert.ok(parseOperacionesLocal(text, pedidos)?.pregunta, text);
    }
    // Dos operaciones distintas en una frase ahora sí funcionan
    const multi = parseOperacionesLocal('Cobrar mesa 1 y entregar mesa 2', pedidos);
    assert.ok(Array.isArray(multi?.operaciones) && multi.operaciones.length === 2, multi);
    assert.deepEqual(multi.operaciones[0], { tipo: 'cobrar', ids: ['b2'], metodo: 'efectivo' });
    assert.deepEqual(multi.operaciones[1], { tipo: 'entregado', ids: ['c3'] });
    assert.equal(parseOperacionesLocal('Una pizza para mesa 1 ya cobrado', pedidos), null);
    assert.equal(parseOperacionesLocal('Crear pedido para mesa 1 entregado', pedidos), null);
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

test('el número solo del pedido cobra directo en efectivo o transferencia', () => {
    assert.deepEqual(parseOperacionesLocal('25', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('#25', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('pedido nr 25', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('nro. 25', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('25 transferencia', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'transferencia' }] });
    assert.deepEqual(parseOperacionesLocal('nro 26 traferencia', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['b2'], metodo: 'transferencia' }] });
    assert.deepEqual(parseOperacionesLocal('27 en efectivo', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['c3'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('25, transferencia', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'transferencia' }] });
    assert.deepEqual(parseOperacionesLocal('pedido nº 26.', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['b2'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('54', pedidos),
        { pregunta: 'No encontré un pedido activo con el número 54.' });
    assert.deepEqual(resolverIds('cobrar pedid nr 27', pedidos), ['c3']);
    assert.equal(parseOperacionesLocal('2 pizzas', pedidos), null);
});

// Verbs that sound like mostrador dictation: "cobrales", "cobralo", "pagales", "pagalo",
// "entregues", "entregalo", "cancelalo", "pasalo", "mandalo".
test('verbos coloquiales y con objeto se normalizan', () => {
    assert.deepEqual(parseOperacionesLocal('cobrales a lujan', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('pagalo a paola', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['b2'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('entregalo a mesa 2', pedidos),
        { operaciones: [{ tipo: 'entregado', ids: ['c3'] }] });
    assert.deepEqual(parseOperacionesLocal('pasalo a cocina mesa 1', pedidos),
        { operaciones: [{ tipo: 'preparacion', ids: ['b2'] }] });
    assert.deepEqual(parseOperacionesLocal('mandalo a la calle el 27', pedidos),
        { operaciones: [{ tipo: 'en_camino', ids: ['c3'] }] });
    assert.deepEqual(parseOperacionesLocal('cancelalo', pedidos),
        { pregunta: '¿De qué pedido, mesa o cliente?' });
    assert.deepEqual(parseOperacionesLocal('cobralos a todos', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['b2', 'c3'], metodo: 'efectivo' }] });
});

// Números dictados en palabras: "cincuenta y cuatro" → 54
test('números dictados en palabras', () => {
    // Se apoya en el fixture: no hay pedido 54 → pregunta
    assert.deepEqual(parseOperacionesLocal('cincuenta y cuatro', pedidos),
        { pregunta: 'No encontré un pedido activo con el número 54.' });
    assert.deepEqual(parseOperacionesLocal('cincuenta y cuatro transferencia', pedidos),
        { pregunta: 'No encontré un pedido activo con el número 54.' });
    // "veinticinco" → 25
    assert.deepEqual(parseOperacionesLocal('veinticinco', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('veinticinco transferencia', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'transferencia' }] });
    assert.deepEqual(parseOperacionesLocal('pedido veintisiete en efectivo', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['c3'], metodo: 'efectivo' }] });
});

// Número suelto con verbo: "cobrar el 25", "comanda 54", "entregá el 26"
test('número suelto con verbo resuelve el pedido', () => {
    assert.deepEqual(parseOperacionesLocal('cobrar el 25', pedidos),
        { operaciones: [{ tipo: 'cobrar', ids: ['a1'], metodo: 'efectivo' }] });
    assert.deepEqual(parseOperacionesLocal('comanda 25', pedidos),
        { operaciones: [{ tipo: 'comanda', ids: ['a1'] }] });
    assert.deepEqual(parseOperacionesLocal('entregá el 26', pedidos),
        { operaciones: [{ tipo: 'entregado', ids: ['b2'] }] });
    assert.deepEqual(parseOperacionesLocal('ticket 27', pedidos),
        { operaciones: [{ tipo: 'ticket', ids: ['c3'] }] });
});

// Dos acciones en una frase: "cobra el 25 y manda el 26 a cocina"
test('dos acciones explícitas en una frase se ejecutan si cada una resuelve sola', () => {
    const r = parseOperacionesLocal('cobra el 25 y manda el 26 a cocina', pedidos);
    assert.ok(Array.isArray(r?.operaciones) && r.operaciones.length === 2, r);
    assert.deepEqual(r.operaciones[0], { tipo: 'cobrar', ids: ['a1'], metodo: 'efectivo' });
    assert.deepEqual(r.operaciones[1], { tipo: 'preparacion', ids: ['b2'] });
    // "cobrar 25 y entregar 25" → no, eso es una sola orden (entregado_cobrado)
    const r2 = parseOperacionesLocal('cobrar 25 y entregar 25', pedidos);
    assert.ok(r2?.operaciones?.some(o => o.tipo === 'entregado_cobrado'), r2);
    // Ambigüedad no resuelta → pregunta
    assert.deepEqual(parseOperacionesLocal('cobrar el 99 y entregar el 25', pedidos)?.pregunta,
        '¿De qué pedido, mesa o cliente?');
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

test('cobro mueve el pedido a entregado y rechaza cobros duplicados o cancelados', () => {
    const fresco = { estado: 'preparacion', pagado: false, total: 50000, tipo: 'delivery' };
    const plan = buildPaymentPlan({ cur: fresco, metodo: 'transferencia', isAdmin: true });
    assert.equal(plan.ok, true);
    assert.equal(plan.update.estado, 'entregado');
    assert.equal(plan.update.pagado, true);
    for (const tipo of ['delivery', 'retiro', 'local']) {
        for (const estado of ['nuevo', 'preparacion', 'en_camino', 'entregado']) {
            assert.equal(buildPaymentPlan({ cur: { ...fresco, tipo, estado }, metodo: 'efectivo', isAdmin: true }).update.estado, 'entregado', `${tipo}/${estado}`);
        }
    }
    assert.equal(buildPaymentPlan({ cur: { ...fresco, pagado: true }, metodo: 'efectivo', isAdmin: true }).reason, 'already-paid');
    assert.equal(buildPaymentPlan({ cur: { ...fresco, estado: 'cancelado' }, metodo: 'efectivo', isAdmin: true }).reason, 'not-chargeable');
    assert.equal(buildPaymentPlan({ cur: { ...fresco, cierreId: 'c1' }, metodo: 'efectivo', isAdmin: true }).reason, 'not-chargeable');
});

function operations(initial) {
    const docs = new Map(initial.map(p => [p.id, structuredClone(p)])), writes = [], tickets = [];
    const html = read('mi-barrio-tpv-celular/index.html');
    const start = html.indexOf('function etiquetaPedido(p)');
    const end = html.indexOf('async function cambiarPago', start);
    const context = vm.createContext({ pedidos: initial, buildPaymentPlan, db: {},
        auth: { currentUser: { uid: 'admin' } }, isAdminUid: () => true, esDelivery: false, esCamarero: false,
        PAGOS: { transferencia: { label: 'Transferencia' } }, ACTIVOS: ['nuevo', 'preparacion', 'en_camino'],
        TRANSICIONES: { nuevo: ['preparacion', 'entregado', 'cancelado'], preparacion: ['en_camino', 'entregado', 'cancelado'], en_camino: ['entregado', 'cancelado'] },
        estadoDe: p => p.estado || 'nuevo', numeroCorto: p => '#' + p.numero, gs: n => n + ' Gs',
        doc: (_, collection, id) => ({ id }), serverTimestamp: () => 123,
        runTransaction: async (_, cb) => cb({ get: async ref => ({ id: ref.id, exists: () => docs.has(ref.id), data: () => structuredClone(docs.get(ref.id)) }),
            update: (ref, update) => { writes.push(update); docs.set(ref.id, { ...docs.get(ref.id), ...update }); } }),
        updateDoc: async (ref, update) => { tickets.push(update); docs.set(ref.id, { ...docs.get(ref.id), ...update }); },
        getDocFromServer: async ref => ({ id: ref.id, exists: () => docs.has(ref.id), data: () => structuredClone(docs.get(ref.id)) }),
        resumenParaRepartidor: p => JSON.stringify(p), htmlTicket: () => 'existing ticket' });
    vm.runInContext(html.slice(start, end), context);
    return { docs, writes, tickets, run: (tipo, ids) => context.ejecutarOperacionesIA([{ tipo, ids, metodo: 'efectivo' }]),
        runAll: ops => context.ejecutarOperacionesIA(ops) };
}

test('summary reads fresh payment/state only after successful operations, including already-paid orders', async () => {
    for (const pagado of [false, true]) {
        const o = operations([{ ...pedidos[0], pagado, pago: pagado ? 'transferencia' : null }]);
        const result = await o.runAll([{ tipo: 'cobrar', ids: ['a1'], metodo: 'efectivo' }, { tipo: 'resumen', ids: ['a1'] }]);
        assert.equal(result.ok, true);
        const summary = JSON.parse(result.resumenes[0]);
        assert.equal(summary.pagado, true);
        assert.equal(summary.pago, pagado ? 'transferencia' : 'efectivo');
        assert.equal(o.writes.length, pagado ? 0 : 1);
        assert.equal(o.tickets.length, pagado ? 0 : 1);
    }
    for (const [desde, hasta] of [['preparacion', 'en_camino'], ['en_camino', 'entregado']]) {
        const o = operations([{ ...pedidos[0], estado: desde }]);
        const result = await o.runAll([{ tipo: hasta, ids: ['a1'] }, { tipo: 'resumen', ids: ['a1'] }]);
        const summary = JSON.parse(result.resumenes[0]);
        assert.equal(summary.estado, hasta);
        assert.equal(summary.pagado, false, 'changing state does not silently collect payment');
    }
});

test('failed payment or transition never produces a success summary', async () => {
    const o = operations([{ ...pedidos[0], estado: 'cancelado' }]);
    for (const tipo of ['cobrar', 'entregado']) {
        const result = await o.runAll([{ tipo, ids: ['a1'], metodo: 'efectivo' }, { tipo: 'resumen', ids: ['a1'] }]);
        assert.equal(result.ok, false);
        assert.equal(result.resumenes, undefined);
    }
});
test('IA rejects a cancelled payment instead of claiming that it was already paid', async () => {
    const o = operations([{ ...pedidos[0], estado: 'cancelado' }]);
    const result = await o.run('cobrar', ['a1']);
    assert.equal(result.ok, false); assert.match(result.mensaje, /cancelado/); assert.equal(o.writes.length, 0);
});
test('IA delivered-and-paid finishes an already-paid order without charging or printing twice', async () => {
    const o = operations([{ ...pedidos[0], estado: 'en_camino', pagado: true }]);
    const result = await o.run('entregado_cobrado', ['a1']);
    assert.equal(result.ok, true); assert.equal(o.docs.get('a1').estado, 'entregado');
    assert.equal(o.writes.length, 1); assert.equal('pagado' in o.writes[0], false);
});
test('IA cobra en una transacción y deja la marca de ticket aparte', async () => {
    const o = operations([{ ...pedidos[0] }, { ...pedidos[1], estado: 'cancelado' }]);
    const result = await o.run('cobrar', ['a1', 'b2']);
    assert.equal(result.ok, false); assert.match(result.mensaje, /cobrado.*No se pudo/);
    assert.equal(o.writes.length, 1); assert.equal(o.writes[0].pagado, true);
    assert.equal(o.writes[0].estado, 'entregado');
    assert.equal(o.docs.get('a1').estado, 'entregado');
    assert.equal('ticketImpreso' in o.writes[0], false);
    assert.equal(o.tickets.length, 1); assert.equal(o.tickets[0].ticketImpreso, false);
});
test('IA pending payments include delivered-unpaid orders and exclude cancelled debts', async () => {
    const o = operations([{ ...pedidos[0], estado: 'entregado' }, { ...pedidos[1], estado: 'cancelado' }]);
    assert.match((await o.run('consultar_pendientes', [])).mensaje, /#25/);
    assert.doesNotMatch((await o.run('consultar_pendientes', [])).mensaje, /#26/);
    assert.match((await o.run('consultar_deuda', ['b2'])).mensaje, /No hay deuda/);
});
test('main PC recovers explicit pending tickets at startup without replaying legacy receipts', () => {
    const html = read('panel_nuevo.html');
    const start = html.indexOf('function encolarTicketsPendientes()');
    const end = html.indexOf('async function procesarColaComandas()', start);
    const colaTickets = new Map();
    const context = vm.createContext({ colaTickets, esDelivery: false, esCamarero: false, ticketsVistos: null,
        pedidos: [
            { id: 'pending', pagado: true, ticketImpreso: false },
            { id: 'legacy', pagado: true },
            { id: 'printed', pagado: true, ticketImpreso: true },
            { id: 'closed', pagado: true, ticketImpreso: false, estado: 'archivado' },
        ] });
    vm.runInContext(html.slice(start, end), context);
    context.encolarTicketsPendientes(); context.encolarTicketsPendientes();
    assert.deepEqual([...colaTickets.keys()], ['pending']);
    // A reprint request is valid even though this payment was already seen.
    colaTickets.clear(); context.ticketsVistos = new Set(['pending']);
    context.encolarTicketsPendientes();
    assert.deepEqual([...colaTickets.keys()], ['pending']);
    colaTickets.clear(); context.esCamarero = true;
    context.encolarTicketsPendientes(); assert.equal(colaTickets.size, 0);
    const auto = html.slice(html.indexOf("$('btn-autoprint').addEventListener"), start);
    assert.match(auto, /encolarTicketsPendientes\(\); procesarColaTickets\(\)/);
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
