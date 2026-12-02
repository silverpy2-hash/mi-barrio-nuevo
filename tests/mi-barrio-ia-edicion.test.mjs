import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { prepararBorrador } from '../mi-barrio-tpv-celular/ia.js';

const source = readFileSync(new URL('../mi-barrio-tpv-celular/ia.js', import.meta.url), 'utf8');
const menu = { tamanos: { grande: { limite: 2, borde: 15000 } }, sabores: { clasico: ['Muzza', 'Jamón'] }, extras: [['coca', 'Coca', 12000]] };
const helpers = { waNumero: value => { const n = String(value || '').replace(/\D/g, '').replace(/^0/, ''); return n ? (n.startsWith('595') ? n : '595' + n) : ''; },
    linkMaps: value => /^https:\/\/maps\.google\.com/.test(value || '') ? value : '', coordsDeMaps: () => null,
    nuevoCat: () => 'clasico', nuevoPrecio: (_, sabores, borde) => 60000 + (borde ? 15000 : 0) };
const raw = () => ({ accion: 'pedido', tipo: 'retiro', cliente: { nombre: 'Ana', celular: null, referencia: 'Portón negro', notas: 'Sin cebolla' },
    pizzas: [{ tamano: 'grande', sabores: ['Muzza'], cantidad: 1, borde: false }], extras: [], descuento: { tipo: 'ninguno', valor: 0 }, entrada: 'nuevo', pago: null });
const preparar = value => prepararBorrador({ raw: value, menu, clientes: [{ id: '595981111111', nombre: 'Ana', celular: '595981111111' }], mesas: [], tramos: [], helpers });

test('direct customer edits preserve a changed phone/name and do not refill a deliberately cleared phone', async () => {
    const changed = raw();
    changed.clienteEditado = true;
    changed.cliente.nombre = 'Nombre corregido';
    changed.cliente.celular = '0982 222 222';
    const draft = await preparar(changed);
    assert.equal(draft.cliente.nombre, 'Nombre corregido');
    assert.equal(draft.cliente.celular, '595982222222');
    assert.equal(draft.cliente.referencia, 'Portón negro');
    assert.equal(draft.cliente.notas, 'Sin cebolla');
    assert.equal(draft.clienteEditado, true);
    const cleared = await preparar({ ...changed, cliente: { ...changed.cliente, nombre: 'Ana', celular: '' } });
    assert.equal(cleared.cliente.celular, '');
    const invalid = await preparar({ ...changed, cliente: { ...changed.cliente, celular: '123' } });
    assert.equal(invalid.listo, false);
    assert.ok(invalid.errores.some(text => /celular/i.test(text)));
});

test('Apply edits locally recalculates products, extras and discount, without model calls or writes', async () => {
    const initial = raw();
    const state = { draft: await preparar(initial), raw: initial, edicionPendiente: true };
    const values = { 'mbia-nombre': 'Ana corregida', 'mbia-celular': '0982 222 222', 'mbia-referencia': 'Referencia corregida', 'mbia-notas': 'Nota nueva',
        'mbia-descuento-tipo': 'porcentaje', 'mbia-descuento-valor': '10', 'mbia-descuento-motivo': 'Promo' };
    const fields = Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { value }]));
    const row = fields => ({ querySelector: selector => fields[selector.match(/="([^"]+)"/)[1]] });
    const pizza = row({ tamano: { value: 'grande' }, sabores: { value: 'Muzza / Jamón' }, cantidad: { value: '2' }, borde: { checked: true } });
    const extra = row({ id: { value: 'coca' }, cantidad: { value: '1' } });
    const context = vm.createContext({ state, revision: 1, $: id => fields[id], prepararBorrador,
        preview: { querySelectorAll: selector => selector.includes('pizza') ? [pizza] : [extra] },
        context: { menu: () => menu, clientes: () => [], helpers },
        defaultName: () => '', clearUnconfirmedReply() {}, renderReply() {}, updateBusy() {}, renderPreview() {}, updateReply() {}, setStatus() {} });
    vm.runInContext(source.slice(source.indexOf('function rawFromDraft('), source.indexOf('// Turns the model')), context);
    vm.runInContext(source.slice(source.indexOf('    function leerEdicion('), source.indexOf('    async function interpretar(')), context);
    await vm.runInContext('revalidar({})', context);
    assert.equal(state.draft.cliente.celular, '595982222222');
    assert.equal(state.draft.pizzas.length, 2);
    assert.deepEqual(Array.from(state.draft.pizzas[0].sabores), ['Muzza', 'Jamón']);
    assert.equal(state.draft.subPizzas, 150000);
    assert.equal(state.draft.subExtras, 12000);
    assert.equal(state.draft.descuento, 15000);
    assert.equal(state.draft.total, 147000);
    assert.equal(state.edicionPendiente, false);
    assert.equal(state.draft.listo, true);
});

test('edit UI exposes customer, products, extras, discount and shipping; confirmation blocks unapplied changes', () => {
    for (const field of ['mbia-nombre', 'mbia-celular', 'mbia-referencia', 'mbia-notas', 'mbia-mapa', 'mbia-envio-editar',
        'mbia-descuento-tipo', 'mbia-descuento-valor', 'mbia-descuento-motivo']) assert.ok(source.includes(`id="${field}"`), field);
    for (const control of ['data-mbia-agregar-pizza', 'data-mbia-quitar-pizza', 'data-mbia-agregar-extra', 'data-mbia-quitar-extra', 'data-mbia-aplicar-edicion']) assert.ok(source.includes(control), control);
    assert.match(source.slice(source.indexOf('async function confirmar()'), source.indexOf('function editar()')), /state\.edicionPendiente/);
    assert.match(source, /if \(state\.raw\?\.pizzas\) base\.pizzas = state\.raw\.pizzas/);
});
