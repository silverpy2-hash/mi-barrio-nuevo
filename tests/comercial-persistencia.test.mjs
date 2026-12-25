import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const M = createRequire(import.meta.url)('../comercial/motor.js');
globalThis.window = { MBComercial: M };
const source = readFileSync(new URL('../comercial/firebase.js', import.meta.url), 'utf8');
const { commercialStore } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const now = Date.now();
const order = (id = 'p1', extra = {}) => ({ id, creado: now, estado: 'entregado', pagado: true, pago: 'efectivo', tipo: 'retiro', origen: 'panel', total: 30000,
    pizzas: [{ tamano: 'mediano', nombre: 'Mediana', precio: 30000, sabores: ['Muzza'] }], extras: [], ...extra });
function store(initial = {}, authorized = true) {
    const docs = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)])), versions = new Map(); let counter = 0;
    const api = { db: {}, collection: (_, path) => ({ path }),
        doc: (db, ...parts) => { const path = parts.length ? parts.join('/') : db.path + '/auto-' + ++counter; return { path, id: path.split('/').at(-1) }; },
        serverTimestamp: () => now, query: (ref, ...constraints) => ({ ...ref, constraints }),
        where: (field, op, value) => ({ field, op, value }),
        async getDocsFromServer(q) {
            return { docs: [...docs].filter(([path, value]) => path.startsWith(q.path + '/') && q.constraints.every(c =>
                c.op === 'in' ? c.value.includes(value[c.field]) : Object.hasOwn(value, c.field) && value[c.field] === c.value
            )).map(([path, value]) => ({ id: path.split('/').at(-1), data: () => structuredClone(value) })) };
        },
        orderBy() {}, documentId() {}, startAfter() {}, limit() {}, getDocs() {}, onSnapshot() {},
        runTransaction: async (_, callback) => {
            for (let attempt = 0; attempt < 5; attempt++) {
                const reads = new Map(), writes = []; let writing = false;
                const tx = {
                    async get(ref) {
                        assert.equal(writing, false, 'all reads must precede all writes'); reads.set(ref.path, versions.get(ref.path) || 0);
                        const value = docs.has(ref.path) ? structuredClone(docs.get(ref.path)) : null;
                        return { exists: () => value !== null, data: () => structuredClone(value), ref, id: ref.id };
                    },
                    set(ref, data, opts) { writing = true; writes.push([ref.path, structuredClone(data), opts?.merge]); },
                    update(ref, data) { writing = true; assert.ok(docs.has(ref.path)); writes.push([ref.path, structuredClone(data), true]); }
                };
                const result = await callback(tx);
                if ([...reads].some(([path, v]) => v !== (versions.get(path) || 0))) continue;
                for (const [path, value, merge] of writes) { docs.set(path, merge ? { ...docs.get(path), ...value } : value); versions.set(path, (versions.get(path) || 0) + 1); }
                return result;
            }
            throw Error('Too much contention');
        }
    };
    const adapter = commercialStore(api, { admin: () => authorized, uid: () => 'admin', email: () => 'admin@example.test', menu: () => ({ sabores: { clasico: ['Muzza'] } }) });
    return { adapter, api, docs };
}
function initial() { return { 'pedidos/p1': order(), 'config/contador': { ultimo: 42, cierres: 0, fondo: 10000 } }; }
const closeArgs = () => ({ ids: ['p1'], expenseIds: [], counted: 40000, opening: 10000, expectedOrders: [order()] });
test('close regression: identical pizza maps in a different key order must not produce the old changed-order error', async () => {
    const shown = order(), actual = order();
    actual.pizzas = actual.pizzas.map(z => Object.fromEntries(Object.entries(z).reverse()));
    assert.deepEqual(actual, shown); // Same business data; only object key ordering differs.
    assert.notEqual(M.signature(actual), M.signature(shown));
    // Published 1de9eda rejected this valid pair through this exact signature condition.
    assert.throws(() => {
        if (M.signature(shown) !== M.signature(actual)) throw Error('Un pedido cambió mientras cerrabas. Revisá los nuevos importes.');
    }, /Un pedido cambió mientras cerrabas/);
    const data = initial(); data['pedidos/p1'] = actual;
    const { adapter, docs } = store(data);
    const result = await adapter.close({ ...closeArgs(), expectedOrders: [shown] });
    assert.equal(result.close.total, 30000);
    assert.equal(docs.get('pedidos/p1').cierreId, result.id);
});
test('close regression: missing versus explicit unpaid optional fields do not block cancelled orders', async () => {
    const actual = order('p1', { estado: 'cancelado' }); delete actual.pagado; delete actual.pago;
    const shown = { ...actual, pagado: false, pago: null };
    const data = initial(); data['pedidos/p1'] = actual;
    const { adapter } = store(data);
    const result = await adapter.close({ ...closeArgs(), expectedOrders: [shown] });
    assert.equal(result.close.total, 0); assert.equal(result.close.cantidadCancelados, 1);
});
test('close regression: pending recipes, costs and expense class permit closing when the payment method is known', async () => {
    const data = initial(); data['gastos/g1'] = { monto: 5000, concepto: 'Gasto antiguo', medio: 'efectivo', cierreId: null, creado: now };
    const { adapter, docs } = store(data);
    const result = await adapter.close({ ...closeArgs(), expenseIds: ['g1'] });
    assert.equal(result.close.finanzas.gananciaNeta, null);
    assert.equal(result.close.finanzas.gastosCompletos, false);
    assert.equal(result.close.gastos[0].clase, 'sin-clasificar');
    assert.equal(result.close.gastos[0].medio, 'efectivo');
    assert.equal(docs.get('gastos/g1').cierreId, result.id);
});
test('close regression: the certification checkbox and mandatory certification argument are absent in both TPVs', () => {
    for (const path of ['panel_nuevo.html', 'mi-barrio-tpv-celular/index.html']) {
        const html = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
        assert.doesNotMatch(html, /caja-gastos-completos|Confirmo que registré todos los gastos operativos/);
        const call = html.match(/comercialDB\.close\(\{[^]*?\}\)/)?.[0];
        assert.ok(call); assert.doesNotMatch(call, /certified/);
    }
});
test('atomic close stores immutable economics, links orders and restarts numbering at 15', async () => {
    const { adapter, docs } = store(initial());
    const result = await adapter.close(closeArgs());
    assert.equal(docs.get('pedidos/p1').estado, 'archivado'); assert.equal(docs.get('pedidos/p1').cierreId, result.id);
    assert.equal(docs.get('comercial_pedidos/p1').cierreId, result.id); assert.equal(result.close.total, 30000);
    assert.equal(result.close.efectivoEsperado, 40000); assert.equal(result.close.diferencia, 0);
    assert.equal(docs.get('config/contador').ultimo + 1, 15); assert.equal(docs.get('config/contador').fondo, 0);
    const before = JSON.stringify(docs.get('comercial_pedidos/p1'));
    await assert.rejects(adapter.meta('p1', { costoReparto: 1 }), /no se puede reescribir/);
    assert.equal(JSON.stringify(docs.get('comercial_pedidos/p1')), before);
});
test('two concurrent terminals cannot account for one order in two closes', async () => {
    const { adapter, docs } = store(initial());
    const outcomes = await Promise.allSettled([adapter.close(closeArgs()), adapter.close(closeArgs())]);
    assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal([...docs.keys()].filter(k => k.startsWith('cierres/')).length, 1);
    assert.equal(docs.get('config/contador').cierres, 1);
});
test('stale total, payment, fund, duplicate close or unpaid delivery fails before any write', async () => {
    for (const mutate of [
        x => x['pedidos/p1'].total = 50000, x => x['pedidos/p1'].pagado = false,
        x => x['pedidos/p1'].cierreId = 'other', x => x['config/contador'].fondo = 15000,
        x => x['pedidos/p1'].estado = 'en_camino', x => x['pedidos/p1'].pago = null
    ]) {
        const data = initial(); mutate(data); const { adapter, docs } = store(data); const before = JSON.stringify([...docs]);
        await assert.rejects(adapter.close(closeArgs())); assert.equal(JSON.stringify([...docs]), before);
    }
});
test('expenses close exactly once and transfers leave drawer intact', async () => {
    const data = initial(); data['gastos/g1'] = { monto: 5000, concepto: 'Luz', clase: 'fijo', medio: 'transferencia', cierreId: null, creado: now };
    const { adapter, docs } = store(data); const result = await adapter.close({ ...closeArgs(), expenseIds: ['g1'] });
    assert.equal(result.close.totalGastos, 5000); assert.equal(result.close.efectivoEsperado, 40000);
    assert.equal(docs.get('gastos/g1').cierreId, result.id);
});
test('cancellation and actual refund are atomic; cash reflects full, partial, absent and non-cash refunds', async () => {
    for (const [paid, payment, refund, method, expected] of [
        [true, 'efectivo', 30000, 'efectivo', 10000],
        [true, 'efectivo', 10000, 'efectivo', 30000],
        [true, 'efectivo', 0, null, 40000],
        [true, 'efectivo', 30000, 'transferencia', 40000],
        [true, 'transferencia', 30000, 'efectivo', -20000],
        [false, 'efectivo', 0, null, 10000]
    ]) {
        const data = initial(); data['pedidos/p1'] = order('p1', { pagado: paid, pago: payment });
        const { adapter, docs } = store(data);
        const record = await adapter.cancelOrder('p1', { expectedOrder: data['pedidos/p1'], refund, refundMethod: method });
        assert.equal(docs.get('pedidos/p1').estado, 'cancelado');
        assert.equal(docs.get('pedidos/p1').pagado, paid, 'keep the collection trail');
        assert.equal(docs.get('comercial_pedidos/p1').meta.reembolso, refund);
        assert.equal(record.meta.devolucionConfirmada, true);
        const result = await adapter.close({ ...closeArgs(), expectedOrders: [docs.get('pedidos/p1')], expectedCash: expected });
        assert.equal(result.close.total, 0);
        assert.equal(result.close.efectivoEsperado, expected);
        assert.equal(result.close.finanzas.reembolsos, refund);
    }
});
test('an old paid cancellation must be reviewed before closing; confirming zero retains the cash', async () => {
    const data = initial(); data['pedidos/p1'].estado = 'cancelado';
    const { adapter, docs } = store(data), args = { ...closeArgs(), expectedOrders: [data['pedidos/p1']] };
    const before = JSON.stringify([...docs]);
    await assert.rejects(adapter.close(args), /Revisá la devolución/);
    assert.equal(JSON.stringify([...docs]), before);
    await adapter.cancelOrder('p1', { expectedOrder: data['pedidos/p1'], refund: 0 });
    const result = await adapter.close(args);
    assert.equal(result.close.efectivoEsperado, 40000);
});
test('revising a cancellation uses the total refund, never adds the same refund twice', async () => {
    const { adapter, docs } = store(initial());
    await adapter.cancelOrder('p1', { expectedOrder: order(), refund: 10000, refundMethod: 'efectivo' });
    const cancelled = docs.get('pedidos/p1');
    for (let i = 0; i < 2; i++) {
        const saved = await adapter.cancelOrder('p1', { expectedOrder: cancelled, refund: 10000, refundMethod: 'efectivo', expectedRefund: 10000, expectedRefundMethod: 'efectivo' });
        assert.equal(saved.meta.reembolso, 10000);
    }
    const result = await adapter.close({ ...closeArgs(), expectedOrders: [cancelled], expectedCash: 30000 });
    assert.equal(result.close.efectivoEsperado, 30000);
});
test('invalid or stale cancellations never change either the order or economic record', async () => {
    for (const change of [
        { refund: -1 }, { refund: 30001 }, { refund: 1.5 }, { refund: NaN },
        { refundMethod: 'otro' }, { expectedOrder: order('p1', { total: 1 }) },
        { expectedOrder: order('p1', { pagado: false }) }, { expectedRefund: 1000 }
    ]) {
        const { adapter, docs } = store(initial()), before = JSON.stringify([...docs]);
        await assert.rejects(adapter.cancelOrder('p1', { expectedOrder: order(), refund: 30000, refundMethod: 'efectivo', ...change }));
        assert.equal(JSON.stringify([...docs]), before);
    }
    const { adapter, docs } = store(initial());
    await adapter.cancelOrder('p1', { expectedOrder: order(), refund: 10000, refundMethod: 'efectivo' });
    const before = JSON.stringify([...docs]);
    await assert.rejects(adapter.cancelOrder('p1', { expectedOrder: docs.get('pedidos/p1'), refund: 0 }), /otra terminal/);
    assert.equal(JSON.stringify([...docs]), before);
    const unpaid = store({ 'pedidos/p1': order('p1', { pagado: false }) });
    await assert.rejects(unpaid.adapter.cancelOrder('p1', { expectedOrder: order('p1', { pagado: false }), refund: 1, refundMethod: 'efectivo' }), /Devolución inválida/);
    const closed = store({ 'pedidos/p1': order('p1', { estado: 'archivado', cierreId: 'old' }) });
    await assert.rejects(closed.adapter.cancelOrder('p1', { expectedOrder: order() }), /ya no está abierto/);
    await assert.rejects(store(initial(), false).adapter.cancelOrder('p1', { expectedOrder: order() }), /administrativo/);
});
test('unknown expense methods block closing without archiving the expense or losing the fund', async () => {
    for (const medio of [undefined, 'sin-definir', 'no-monetario', 'otro']) {
        const data = initial(); data['gastos/g1'] = { monto: 5000, concepto: 'Gasto', cierreId: null, creado: now, ...(medio ? { medio } : {}) };
        const { adapter, docs } = store(data), before = JSON.stringify([...docs]);
        await assert.rejects(adapter.close({ ...closeArgs(), expenseIds: ['g1'] }), /medio de pago/);
        assert.equal(JSON.stringify([...docs]), before);
    }
});
test('server preflight rejects orders or expenses missing from the visible till', async () => {
    for (const extra of [
        { 'pedidos/p2': order('p2') },
        { 'pedidos/p2': order('p2', { estado: 'cancelado', pagado: false }) },
        { 'gastos/g2': { monto: 5000, medio: 'efectivo', cierreId: null, creado: now } }
    ]) {
        const { adapter, docs } = store({ ...initial(), ...extra }), before = JSON.stringify([...docs]);
        await assert.rejects(adapter.close(closeArgs()), /sincronizar/);
        assert.equal(JSON.stringify([...docs]), before);
    }
});
test('unpaid orders stay open; an advance or a collection between preflight and transaction prevents closing', async () => {
    const data = { ...initial(), 'pedidos/p2': order('p2', { estado: 'en_camino', pagado: false }) };
    const first = store(data);
    await first.adapter.close(closeArgs());
    assert.equal(first.docs.get('pedidos/p2').estado, 'en_camino');
    assert.equal(first.docs.get('pedidos/p2').cierreId, undefined);
    for (const mutate of [p => p.pagado = true, p => p.estado = 'cancelado']) {
        const { adapter, api, docs } = store(data), transaction = api.runTransaction;
        api.runTransaction = async (...args) => { mutate(docs.get('pedidos/p2')); return transaction(...args); };
        const injected = commercialStore(api, { admin: () => true, uid: () => 'admin', email: () => 'admin@example.test', menu: () => ({}) });
        await assert.rejects(injected.close(closeArgs()), /fuera de este cierre/);
        assert.equal(docs.get('config/contador').fondo, 10000);
        assert.equal(docs.get('pedidos/p1').estado, 'entregado');
    }
});
test('fresh expense and refund amounts must match the expected cash reviewed on screen', async () => {
    const data = initial(); data['gastos/g1'] = { monto: 6000, medio: 'efectivo', cierreId: null, creado: now };
    const { adapter, docs } = store(data), before = JSON.stringify([...docs]);
    await assert.rejects(adapter.close({ ...closeArgs(), expenseIds: ['g1'], expectedCash: 35000 }), /efectivo esperado cambió/);
    assert.equal(JSON.stringify([...docs]), before);
    const env = store(initial());
    await env.adapter.cancelOrder('p1', { expectedOrder: order(), refund: 30000, refundMethod: 'efectivo' });
    await assert.rejects(env.adapter.close({ ...closeArgs(), expectedOrders: [env.docs.get('pedidos/p1')], expectedCash: 40000 }), /efectivo esperado cambió/);
});
test('configuration version CAS prevents overwriting changes from another terminal', async () => {
    const { adapter, docs } = store(); const c = M.defaults(); const saved = await adapter.saveConfig(c, '');
    assert.equal(docs.get('comercial_config/' + saved.revision).revision, saved.revision);
    await assert.rejects(adapter.saveConfig(c, ''), /Otra terminal/);
    const changedUnit = structuredClone(saved); changedUnit.insumos[0].unidad = 'unidad';
    await assert.rejects(adapter.saveConfig(changedUnit, saved.revision), /cambiar unidad/);
});
test('purchase and inventory entry are committed together, not double-counted as consumption', async () => {
    const { adapter, docs } = store(); const c = await adapter.saveConfig(M.defaults(), '');
    const movement = await adapter.movement({ insumo: 'muzzarella', cantidad: 1000, tipo: 'compra', monto: 38000, medio: 'transferencia', motivo: 'Factura' }, c);
    assert.ok(movement.gasto); assert.equal(docs.get('gastos/' + movement.gasto.id).clase, 'compra');
    assert.equal(docs.get('comercial_stock/' + movement.id).gastoId, movement.gasto.id);
});
test('all private storage operations require admin access', async () => {
    const { adapter } = store({}, false);
    await assert.rejects(adapter.capture('p1'), /administrativo/);
    await assert.rejects(adapter.close(closeArgs()), /administrativo/);
    await assert.rejects(adapter.saveConfig(M.defaults(), ''), /administrativo/);
});
test('waste freezes a non-cash cost, affects results but not drawer or paid purchases', async () => {
    const { adapter, docs } = store(initial()); const c = await adapter.saveConfig(M.defaults(), '');
    const movement = await adapter.movement({ insumo: 'muzzarella', cantidad: 20, tipo: 'merma', monto: 0, motivo: 'Desperdicio' }, c);
    const loss = docs.get('gastos/' + movement.gasto.id);
    assert.equal(loss.monto, 760); assert.equal(loss.medio, 'no-monetario'); assert.equal(loss.clase, 'merma');
    const result = await adapter.close({ ...closeArgs(), expenseIds: [movement.gasto.id] });
    assert.equal(result.close.totalGastos, 0); assert.equal(result.close.efectivoEsperado, 40000);
    assert.equal(result.close.finanzas.gastosOperativos, 760);
});
test('capture is idempotent, preserves old costs, and tracks economic source revisions', async () => {
    const { adapter, docs } = store(initial());
    const first = await adapter.capture('p1'), again = await adapter.capture('p1');
    assert.deepEqual(first, again);
    const p = docs.get('pedidos/p1'); p.total = 29000; p.descuento = 1000;
    const revision = await adapter.capture('p1'); assert.equal(revision.historial.length, 1); assert.equal(revision.historial[0].total, 30000);
    assert.deepEqual(revision.lineas[0].costos, first.lineas[0].costos);
});
test('append uses server state and refuses already paid/closed orders', async () => {
    const data = initial(); data['pedidos/p1'].pagado = false; data['pedidos/p1'].estado = 'preparacion';
    const { adapter, docs } = store(data); const line = order().pizzas[0];
    await Promise.all([adapter.append('p1', [line], [], 30000), adapter.append('p1', [line], [], 30000)]);
    assert.equal(docs.get('pedidos/p1').total, 90000); assert.equal(docs.get('pedidos/p1').pizzas.length, 3);
    docs.get('pedidos/p1').pagado = true; await assert.rejects(adapter.append('p1', [line], [], 30000), /no está abierto/);
});
test('one waiter append is applied once even when two terminals process it concurrently', async () => {
    const request = { estado: 'pendiente', operacion: 'agregar', pedidoId: 'p1', mesa: 2 };
    const { adapter, api, docs } = store({ 'pedidos/p1': order('p1', { pagado: false, estado: 'preparacion', tipo: 'local', mesa: 2 }), 'solicitudes_mesa/s1': request });
    const ref = api.doc(api.db, 'solicitudes_mesa', 's1');
    const add = () => adapter.append('p1', order().pizzas, [], 30000, ref);
    const results = await Promise.all([add(), add()]);
    assert.deepEqual(results.sort(), [60000, null].sort());
    assert.equal(docs.get('pedidos/p1').total, 60000);
    assert.equal(docs.get('pedidos/p1').pizzas.length, 2);
    assert.equal(docs.get(ref.path).total, 60000);
    assert.equal(docs.get(ref.path).estado, 'confirmada');
    assert.equal(await add(), null);
});
test('a waiter append cannot target a different table or a paid order', async () => {
    for (const change of [{ mesa: 3, pagado: false }, { mesa: 2, pagado: true }]) {
        const { adapter, api, docs } = store({ 'pedidos/p1': order('p1', { estado: 'preparacion', tipo: 'local', ...change }), 'solicitudes_mesa/s1': { estado: 'pendiente', operacion: 'agregar', pedidoId: 'p1', mesa: 2 } });
        const before = JSON.stringify([...docs]);
        await assert.rejects(adapter.append('p1', order().pizzas, [], 30000, api.doc(api.db, 'solicitudes_mesa', 's1')));
        assert.equal(JSON.stringify([...docs]), before);
    }
});
for (const path of ['panel_nuevo.html', 'mi-barrio-tpv-celular/index.html']) {
    test(path + ': payment selection reads live state and cannot alter a paid, cancelled or closed order', async () => {
        const html = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
        const start = html.indexOf('async function cambiarPago(');
        const code = html.slice(start, html.indexOf("$('filtros').addEventListener", start));
        for (const change of [{ pagado: true }, { pagado: false, estado: 'cancelado' }, { pagado: false, cierreId: 'old' }, { pagado: false }]) {
            const { api, docs } = store({ 'pedidos/p1': order('p1', change) }), errors = [];
            const context = vm.createContext({ ...api, esDelivery: false, esCamarero: false, mostrarError: e => errors.push(e) });
            vm.runInContext(code, context);
            await context.cambiarPago('p1', 'transferencia');
            assert.equal(docs.get('pedidos/p1').pago, errors.length ? 'efectivo' : 'transferencia');
            assert.equal(errors.length, change.pagado || change.estado || change.cierreId ? 1 : 0);
        }
        for (const [change, errorsExpected] of [[{ pago: null }, 0], [{ pago: null, estado: 'cancelado' }, 0], [{ pago: 'efectivo' }, 1], [{ pago: null, cierreId: 'old' }, 1], [{ pago: null, pagado: false }, 1]]) {
            const { api, docs } = store({ 'pedidos/p1': order('p1', change) }), errors = [];
            const context = vm.createContext({ ...api, esDelivery: false, esCamarero: false, PAGOS: { efectivo: {}, transferencia: {}, pos: {} }, mostrarError: e => errors.push(e) });
            vm.runInContext(code, context);
            await context.cambiarPago('p1', 'transferencia', true);
            assert.equal(errors.length, errorsExpected);
            assert.equal(docs.get('pedidos/p1').pago, errorsExpected ? change.pago : 'transferencia');
            assert.equal(docs.get('pedidos/p1').pagado, change.pagado !== false);
        }
    });
    test(path + ': cancellation UI saves the confirmed actual refund and aborts on invalid or dismissed prompts', async () => {
        const html = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
        const start = html.indexOf('let cancelacionGuardando = false;');
        const code = html.slice(start, html.indexOf('async function cambiarPago', start));
        for (const [answers, confirmed, expectedRefund] of [
            [['30000', 'efectivo'], true, 30000], [['0'], true, 0], [['10000', 'transferencia'], true, 10000],
            [[null], true, null], [[''], true, null], [['30001'], true, null], [['-1'], true, null],
            [['1.5'], true, null], [['30000', null], true, null], [['30000', 'otro'], true, null], [['0'], false, null]
        ]) {
            const { adapter, docs } = store(initial()), cached = [];
            const queue = [...answers];
            const context = vm.createContext({ esDelivery: false, esCamarero: false, comercialDB: adapter,
                comercial: { saved: () => null, cacheSaved: s => cached.push(s) },
                prompt: () => queue.shift(), confirm: () => confirmed, gs: n => String(n),
                refrescarCaja() {}, mostrarToast() {}, mostrarError() {} });
            vm.runInContext(code, context);
            await context.gestionarCancelacion(order());
            assert.equal(docs.get('pedidos/p1').estado, expectedRefund === null ? 'entregado' : 'cancelado');
            assert.equal(cached.length, expectedRefund === null ? 0 : 1);
            if (cached.length) assert.equal(cached[0].meta.reembolso, expectedRefund);
        }
        assert.match(html, /data-accion="devolucion"/);
        assert.match(html, /expectedCash: r\.caja\.esperado/);
        assert.doesNotMatch(html, /deja de sumar en la caja/);
        const listener = html.slice(html.indexOf('function escucharPedidos()'), html.indexOf('cancelarEscucha = onSnapshot', html.indexOf('function escucharPedidos()')));
        assert.doesNotMatch(listener.split(': query(')[1], /limit\(300\)/);
    });
    test(path + ': till marks legacy paid cancellations provisional, then reconciles the recorded refund without including closed orders', () => {
        const html = readFileSync(new URL('../' + path, import.meta.url), 'utf8'), saved = new Map();
        const p = order('p1', { estado: 'cancelado' });
        const context = vm.createContext({ window: { MBComercial: M }, MENU: {}, fondo: 10000, gastos: [],
            pedidos: [p, order('closed', { cierreId: 'old' }), order('unpaid', { estado: 'cancelado', pagado: false })],
            estadoDe: p => p.estado, creadoMs: p => p.creado, ACTIVOS: ['nuevo', 'preparacion', 'en_camino'],
            PAGOS: { efectivo: {}, transferencia: {}, pos: {} }, comercial: { saved: id => saved.get(id), config: () => M.defaults() },
            esc: String, gs: String, contadoTmp: '10000', efectivoEsperado: r => r.caja.esperado });
        let start = html.indexOf('function resumenActual()');
        vm.runInContext(html.slice(start, html.indexOf('function bloqueResumen', start)), context);
        start = html.indexOf('function textoDif(');
        vm.runInContext(html.slice(start, html.indexOf("$('modal-caja').addEventListener('input'", start)), context);
        let r = context.resumenActual();
        assert.equal(r.caja.esperado, 40000);
        assert.equal(r.cancelados.length, 2);
        assert.equal(r.caja.devolucionesPendientes.length, 1);
        assert.match(context.bloqueArqueo(r), /Arqueo pendiente: revisá las devoluciones/);
        const s = M.freeze(p, M.defaults(), {});
        s.meta = { reembolso: 30000, medioReembolso: 'efectivo', devolucionConfirmada: true };
        saved.set('p1', s);
        r = context.resumenActual();
        assert.equal(r.caja.esperado, 10000);
        assert.equal(r.caja.devolucionesPendientes.length, 0);
        assert.match(context.bloqueArqueo(r), /La caja cuadra/);
    });
    test(path + ': concurrent waiter creation commits the request and order exactly once', async () => {
        const { adapter, api, docs } = store({ 'solicitudes_mesa/s1': { estado: 'pendiente', operacion: 'crear', mesa: 2 }, 'config/contador': { ultimo: 8 } });
        const html = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
        const start = html.indexOf('async function validarSolicitudMesa(ds)');
        const end = html.indexOf('// ===== TPV 2:', start);
        const context = vm.createContext({ ...api, comercialDB: adapter, mesas: [2], propios: new Set(), console,
            refContador: () => api.doc(api.db, 'config', 'contador'), recordarCliente: async () => {},
            itemsValidados: () => ({ pizzas: order().pizzas, extras: [], total: 30000 }), gs: n => String(n) });
        vm.runInContext(html.slice(start, end), context);
        const request = { ref: api.doc(api.db, 'solicitudes_mesa', 's1'), data: () => ({ estado: 'pendiente', operacion: 'crear', mesa: 2, pizzas: [], extras: [] }), id: 's1' };
        await Promise.all([context.validarSolicitudMesa(request), context.validarSolicitudMesa(request)]);
        assert.equal([...docs.keys()].filter(k => k.startsWith('pedidos/')).length, 1);
        assert.equal(docs.get('config/contador').ultimo, 9);
        const confirmed = docs.get('solicitudes_mesa/s1');
        assert.equal(confirmed.estado, 'confirmada');
        assert.ok(docs.has('pedidos/' + confirmed.pedidoId));
        // A stale invalid snapshot must never turn a confirmed request into rejected.
        await context.validarSolicitudMesa({ ...request, data: () => ({ mesa: 999 }) });
        assert.equal(docs.get('solicitudes_mesa/s1').estado, 'confirmada');
    });
    test(path + ': a failed append never prints a kitchen order', async () => {
        const html = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
        const start = html.indexOf('async function guardarAgregado()');
        const end = html.indexOf('// ===== Cola sencilla', start);
        let prints = 0;
        const nodes = new Map();
        const context = vm.createContext({ nuevo: { agregarA: 'p1', sabores: [], pizzas: [], extras: { drink: 1 } }, pedidos: [order('p1', { pagado: false, estado: 'preparacion' })],
            MENU: { extras: [['drink', 'Bebida', 5000]] }, esCamarero: false, nuevoMsg() {}, renderNuevoTotal() {},
            $: id => { if (!nodes.has(id)) nodes.set(id, {}); return nodes.get(id); },
            imprimirComanda: () => prints++, comercialDB: { append: async () => { throw Error('Rejected'); } } });
        vm.runInContext(html.slice(start, end), context);
        await context.guardarAgregado();
        assert.equal(prints, 0);
    });
    test(path + ': caja shows sales minus monetary expenses and keeps cash-only expected balance', () => {
        const html = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
        const start = html.indexOf('function bloquePagos(');
        const end = html.indexOf('function bloqueGastos(', start);
        assert.ok(start > 0 && end > start);
        const context = vm.createContext({ gs: n => String(n),
            PAGOS: { efectivo: { icono: '💵', label: 'Efectivo' }, transferencia: { icono: '🏦', label: 'Transferencia' }, pos: { icono: '💳', label: 'POS' } } });
        vm.runInContext(html.slice(start, end), context);
        const out = context.bloquePagos({ efectivo: 100000, transferencia: 50000, pos: 0, sinDefinir: 0 }, 25000, 200000, 10000, 40000);
        assert.ok(out.includes('Gastos y devoluciones en efectivo'));
        assert.ok(out.includes('Efectivo esperado en caja') && out.includes('>85000<'));
        assert.ok(out.includes('Ventas − egresos (no ganancia neta)') && out.includes('>160000<'));
        assert.ok(!out.includes('175000'));
        assert.ok(html.includes('bloquePagos(r.porPago, r.caja.gastosEfectivo + r.caja.reembolsosEfectivo, r.total, fondo, r.totalGastos)'));
        assert.ok(html.includes('bloquePagos(c.porPago, c.finanzas ? c.finanzas.gastosEfectivo + c.finanzas.reembolsosEfectivo : c.totalGastos || 0, c.total, c.fondo || 0, c.totalGastos || 0)'));
        assert.ok(html.includes('Los pedidos en curso ya cobrados suman en forma de pago y efectivo esperado y bloquean el cierre hasta entregarlos o cancelarlos.'));
    });
}
test('private economics and immutable records have narrow rules in both proposals', () => {
    for (const path of ['reglas_firestore (2).txt', 'tpv-push-backend/firestore.rules.proposed.txt']) {
        const rules = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
        for (const name of ['comercial_pedidos', 'comercial_config', 'comercial_stock']) {
            const block = rules.slice(rules.indexOf(`match /${name}/`), rules.indexOf('}', rules.indexOf(`match /${name}/`) + name.length + 10) + 200);
            assert.match(block, /esAdmin\(\)/); assert.doesNotMatch(block, /esDelivery\(\)|esCamarero\(\)|if true/);
        }
        assert.match(rules, /match \/cierres\/\{id\}[^]*?allow update: if false;[^]*?allow delete: if puedeBorrarDatos\('cierres'\) \|\| puedeBorrarDatos\('ventas'\)/);
        assert.match(rules, /resource.data.get\('cierreId', null\) == null/);
    }
});
