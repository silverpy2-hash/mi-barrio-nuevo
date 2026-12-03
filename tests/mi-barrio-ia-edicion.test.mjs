import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { prepararBorrador } from '../mi-barrio-tpv-celular/ia.js';
import { crearRespuestaPedido } from '../mi-barrio-tpv-celular/ia-respuesta.js';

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

async function iaFixture() {
    const state = { draft: await preparar(raw()), replyText: 'Respuesta anterior', replyAvailable: true, editandoFormulario: true };
    const context = vm.createContext({ state, revision: 1, prepararBorrador,
        context: { menu: () => menu, clientes: () => [], helpers }, updateBusy() {}, setStatus() {},
        updateReply(draft) { state.replyText = crearRespuestaPedido(draft, menu, 25); } });
    vm.runInContext(source.slice(source.indexOf('    async function aplicarFormulario('), source.indexOf('    async function interpretar(')), context);
    return { state, apply: value => { context.raw = value; return vm.runInContext('aplicarFormulario(raw, 1)', context); } };
}

test('TPV form round-trip recalculates products, extras and discount and regenerates customer response', async () => {
    const f = await iaFixture();
    const changed = { ...raw(), clienteEditado: true, cliente: { nombre: 'Ana corregida', celular: '0982 222 222' },
        pizzas: [{ tamano: 'grande', sabores: ['Muzza', 'Jamón'], cantidad: 2, borde: true }],
        extras: [{ id: 'coca', cantidad: 1 }], descuento: { tipo: 'monto', valor: 15000, motivo: 'Promo' } };
    assert.equal((await f.apply(changed)).ok, true);
    assert.equal(f.state.draft.total, 147000);
    assert.equal(f.state.draft.cliente.celular, '595982222222');
    assert.match(f.state.replyText, /147\.000 Gs/);
    assert.match(f.state.replyText, /Muzza \/ Jamón/);
    assert.equal(f.state.replyAvailable, true);
});

test('invalid form changes never erase the previous draft or customer response', async () => {
    const f = await iaFixture(), before = f.state.draft;
    const result = await f.apply({ ...raw(), pizzas: [{ tamano: 'grande', sabores: ['No existe'] }] });
    assert.equal(result.ok, false);
    assert.equal(f.state.draft, before);
    assert.equal(f.state.replyText, 'Respuesta anterior');
    assert.equal(f.state.replyAvailable, true);
});

const html = readFileSync(new URL('../mi-barrio-tpv-celular/index.html', import.meta.url), 'utf8');
function nativeFixture() {
    const f = { returned: 0, hidden: false, cleaned: 0, fields: {} };
    for (const [id, value] of Object.entries({ 'nuevo-nombre': 'Ana', 'nuevo-celular': '0982 222 222', 'nuevo-direccion': '', 'nuevo-referencia': 'Portón',
        'nuevo-notas': 'Nota', 'nuevo-descuento': '5000', 'nuevo-motivo': 'Promo', 'nuevo-titulo': '' })) f.fields[id] = { value };
    f.fields['modal-nuevo'] = { querySelectorAll: () => [], classList: { add() { f.hidden = true; } } };
    const nuevo = { tipo: 'retiro', mesa: null, tamano: 'grande', sabores: ['Jamón'], borde: true, pizzaEditandoIA: 0,
        pizzas: [{ tamano: 'grande', sabores: ['Muzza'], precio: 60000 }], extras: { coca: 1 }, pago: '', entrada: 'nuevo', envio: 0 };
    f.context = vm.createContext({ nuevo, edicionFormularioIA: { aplicar: async value => { f.raw = value; return { ok: true }; }, volver() { f.returned++; } },
        $: id => f.fields[id], nuevoCat: helpers.nuevoCat, nuevoPrecio: helpers.nuevoPrecio,
        nuevoLimpiar() { f.cleaned++; }, renderNuevo() {}, nuevoMsg(_, message) { f.error = message; } });
    vm.runInContext(html.slice(html.indexOf('        function actualizarPizzaEdicionIA('), html.indexOf('        // Copia un borrador YA validado')), f.context);
    f.nuevo = nuevo;
    return f;
}

test('native flavor buttons update an existing pizza instead of silently adding or leaving the old flavor', () => {
    const f = nativeFixture();
    vm.runInContext('actualizarPizzaEdicionIA()', f.context);
    assert.equal(f.nuevo.pizzas.length, 1);
    assert.deepEqual(Array.from(f.nuevo.pizzas[0].sabores), ['Jamón']);
    assert.equal(f.nuevo.pizzas[0].precio, 75000);
});

test('Apply in IA form passes edited data back without saving an order; cancel just returns', async () => {
    const f = nativeFixture();
    await vm.runInContext('aplicarEdicionFormularioIA()', f.context);
    assert.equal(f.raw.cliente.celular, '0982 222 222');
    assert.deepEqual(Array.from(f.raw.pizzas[0].sabores), ['Jamón']);
    assert.equal(f.raw.descuento.valor, 5000);
    assert.equal(f.returned, 1);
    assert.equal(f.hidden, true);
    const cancelled = nativeFixture();
    vm.runInContext('cancelarEdicionFormularioIA()', cancelled.context);
    assert.equal(cancelled.raw, undefined);
    assert.equal(cancelled.returned, 1);
    assert.match(html, /async function guardarNuevo\(\) \{\s*if \(edicionFormularioIA\) return aplicarEdicionFormularioIA\(\);/);
});

test('one native-form editor replaces Editar datos at the same position in the IA preview', () => {
    const render = source.slice(source.indexOf('    function renderPreview('), source.indexOf('    async function aplicarFormulario('));
    assert.equal((render.match(/data-mbia-editar/g) || []).length, 1);
    assert.doesNotMatch(render, /<details|Sabores \(separados por/);
    assert.ok(render.indexOf('data-mbia-editar') < render.indexOf('<ul class="mbia-items">'));
    assert.match(source, /editarBorrador\(state\.draft, \{/);
    assert.match(html, /editarBorrador: editarBorradorEnFormularioIA/);
});
