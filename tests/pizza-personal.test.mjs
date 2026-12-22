import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { page } from './helpers/pagina-cliente.mjs';
import { buildCatalog, prepararBorrador } from '../mi-barrio-tpv-celular/ia.js';
import api from '../api/mi-barrio-ia.js';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
function between(source, start, end) {
    const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
    assert.ok(a >= 0 && b > a, start + ' → ' + end);
    return source.slice(a, b);
}
function panel(file) {
    const source = read(file), c = vm.createContext({});
    vm.runInContext(between(source, 'const PERSONAL =', '        comercialDB ='), c);
    vm.runInContext(between(source, 'function nuevoCat(', 'function nuevoTotales('), c);
    return { source, c, run: code => vm.runInContext(code, c), menu: vm.runInContext('MENU', c) };
}
const expected = { clasico: 20000, especial: 25000, gourmet: 30000 };
const oldPrices = { grande: [60000, 75000, 90000], mediano: [30000, 40000, 50000], chico: [55000, 65000, 75000], 'tren-grande': [75000, 90000, 110000] };

for (const file of ['panel_nuevo.html', 'mi-barrio-tpv-celular/index.html']) {
    test(`${file}: Personal prices every available flavor and preserves other sizes`, () => {
        const p = panel(file);
        assert.equal(p.menu.tamanos.personal.limite, 1);
        assert.match(p.menu.tamanos.personal.nombre, /18 cm.*4 porciones/);
        for (const [cat, price] of Object.entries(expected)) {
            for (const flavor of p.menu.sabores[cat]) {
                assert.equal(p.c.nuevoPrecio('personal', [flavor], false), price);
                assert.equal(p.c.nuevoPrecio('personal', [flavor], true), price + 5000);
            }
        }
        for (const [size, prices] of Object.entries(oldPrices)) {
            assert.deepEqual(Object.values(plain(p.menu.tamanos[size].precios)), prices);
        }
        const legacy = { grande: { ...plain(p.menu.tamanos.grande), borde: 16000, precios: { clasico: 61000 } } };
        p.c.legacy = legacy;
        const merged = p.run('tamanosConPersonal(legacy)');
        assert.deepEqual(plain(merged.grande), legacy.grande);
        assert.deepEqual(plain(merged.personal.precios), expected);
        assert.equal(legacy.personal, undefined, 'does not mutate Firestore snapshot');
        p.c.saved = { personal: { limite: 3, borde: 6000, precios: { clasico: 21000 } } };
        const saved = p.run('tamanosConPersonal(saved).personal');
        assert.equal(saved.limite, 1);
        assert.equal(saved.borde, 6000);
        assert.deepEqual(plain(saved.precios), { ...expected, clasico: 21000 });
    });

    test(`${file}: menu editor loads legacy config, saves Personal and fixes its flavor limit`, async () => {
        const p = panel(file), writes = [], messages = [];
        Object.assign(p.c, { clone: plain, toast: x => messages.push(x), vistaMenu() {},
            setDoc: async (_, data) => writes.push(plain(data)), doc: () => ({}), db: {}, serverTimestamp: () => 123 });
        vm.runInContext(between(p.source, 'const DEF =', "let tab = 'menu'"), p.c);
        vm.runInContext(between(p.source, 'async function guardarMenu()', '// ===== 2. Clientes'), p.c);
        p.run('var draft = norm({ tamanos: { grande: MENU.tamanos.grande } });');
        await p.c.guardarMenu();
        assert.deepEqual(writes[0].tamanos.personal.precios, expected);
        p.run('draft.tamanos.personal.precios.especial = 27000; draft.tamanos.personal.borde = 7000;');
        await p.c.guardarMenu();
        assert.equal(writes[1].tamanos.personal.precios.especial, 27000);
        assert.equal(writes[1].tamanos.personal.borde, 7000);
        p.run('draft.tamanos.personal.limite = 2');
        await p.c.guardarMenu();
        assert.equal(writes.length, 2);
        assert.match(messages.at(-1), /únicamente una variedad/);
    });

    test(`${file}: shared IA catalog/schema accepts Personal, rejects mixtures and uses TPV amounts`, async () => {
        const p = panel(file), catalog = buildCatalog(p.menu);
        assert.equal(api._test.validateCatalog(catalog), null);
        assert.ok(api._test.buildSchema(catalog).properties.pizzas.items.properties.tamano.enum.includes('personal'));
        assert.equal(catalog.tamanos.find(t => t.id === 'personal').limite, 1);
        const raw = { accion: 'pedido', tipo: 'retiro', cliente: { nombre: 'Prueba' },
            pizzas: [{ tamano: 'personal', sabores: ['Suprema'], borde: true, cantidad: 2 }],
            extras: [], entrada: 'nuevo', descuento: { tipo: 'ninguno' }, faltantes: [], bloqueantes: [] };
        const prepare = () => prepararBorrador({ raw, menu: p.menu, mesas: [], clientes: [], tramos: [],
            helpers: { nuevoCat: p.c.nuevoCat, nuevoPrecio: p.c.nuevoPrecio, waNumero: () => '',
                linkMaps: () => '', coordsDeMaps: () => null, linkDeCoords: () => '' } });
        const good = await prepare();
        assert.equal(good.listo, true);
        assert.equal(good.pizzas.length, 2);
        assert.equal(good.total, 70000);
        raw.pizzas[0].sabores = ['Muzza', 'Suprema'];
        const bad = await prepare();
        assert.equal(bad.listo, false);
        assert.match(bad.errores.join(' '), /admite hasta 1 sabores/);
    });

    test(`${file}: ticket and kitchen comanda preserve Personal, flavor and border`, () => {
        const p = panel(file);
        Object.assign(p.c, { esc: String, gs: n => n.toLocaleString('es-PY') + ' Gs',
            creadoMs: () => 0, fechaCorta: () => 'fecha', numeroCorto: () => '#1',
            NOMBRE_LOCAL: 'MI BARRIO', TIPOS: { retiro: { label: 'Retiro' } }, PAGOS: {} });
        vm.runInContext(between(p.source, 'function htmlTicket(', 'function imprimirTicket('), p.c);
        vm.runInContext(between(p.source, 'function htmlComanda(', 'function imprimirComanda('), p.c);
        const order = { tipo: 'retiro', cliente: {}, pizzas: [{ tamano: 'personal', nombre: p.menu.tamanos.personal.nombre,
            sabores: ['Suprema'], borde: true, precio: 35000 }], extras: [], total: 28000, descuento: 7000, porcentajeDescuento: 20 };
        for (const html of [p.c.htmlTicket(order, false), p.c.htmlComanda(order, 'COCINA', false)]) {
            assert.match(html, /Personal.*18 cm.*4 porciones/);
            assert.match(html, /Suprema/); assert.match(html, /BORDE RELLENO/);
            assert.doesNotMatch(html, /mediana.*gratis|2[x×]1/i);
        }
        assert.match(p.c.htmlTicket(order, false), /DESCUENTO WEB 20%/);
        assert.doesNotMatch(p.c.htmlComanda(order, 'COCINA', false), /35[.,]000|28[.,]000/);
    });
}

function web() {
    const p = page(), source = read('index.html');
    vm.runInContext(between(source, 'function escaparHtml(', 'const COLOR_SABOR'), p.context);
    Object.assign(p.context, { renderSaboresMenu() {}, renderExtrasMenu() {} });
    p.context.document.querySelector = () => ({ value: 'personal' });
    vm.runInContext(between(source, 'window.aplicarMenuCliente =', 'function anadirPizza('), p.context);
    return p;
}
test('web: legacy/live menu retains Personal, edited prices and other sizes; selection blocks second flavor and exhausted flavors', () => {
    const p = web(), source = read('index.html');
    p.context.window.aplicarMenuCliente({ tamanos: { grande: { precios: { clasico: 61000 } } } });
    assert.equal(p.run('matrizPrecios.personal.clasico'), 20000);
    assert.equal(p.run('matrizPrecios.grande.clasico'), 61000);
    p.context.window.aplicarMenuCliente({ tamanos: { personal: { limite: 3, precios: { clasico: 22000 } } } });
    assert.equal(p.run('matrizPrecios.personal.clasico'), 22000);
    assert.equal(p.run('matrizPrecios.personal.limiteSabores'), 1);
    assert.match(p.get('grupo-tamaño').innerHTML, /Sin promoción 2×1/);
    const flavors = ['Muzza', 'Suprema'].map((value, i) => ({ value, checked: i === 0, disabled: false, getAttribute: () => i ? 'gourmet' : 'clasico' }));
    p.context.document.querySelectorAll = q => q.includes(':checked') ? flavors.filter(f => f.checked) : flavors;
    p.context.obtenerTamanoSeleccionado = () => 'personal';
    vm.runInContext(between(source, 'function validarSabores()', 'window.DESCUENTO_WEB ='), p.context);
    p.context.validarSabores(); assert.equal(flavors[1].disabled, true);
    flavors[0].checked = false; p.context.window.AGOTADOS = new Set(['Suprema']);
    p.context.validarSabores(); assert.equal(flavors[0].disabled, false); assert.equal(flavors[1].disabled, true);
});
test('web: Personal checkout keeps discount, border and order snapshot without gift pizza', async () => {
    const p = web();
    p.context.obtenerTamanoSeleccionado = () => 'personal';
    p.context.window.MODALIDAD_PEDIDO = 'retiro';
    p.run("adicionales['borde-piz'] = 1; window.DESCUENTO_WEB_RETIRO = 20");
    await p.context.enviarPedido('efectivo');
    assert.equal(p.sent.length, 1);
    const order = p.sent[0];
    assert.equal(order.pizzas.length, 1); assert.equal(order.pizzas[0].tamano, 'personal');
    assert.equal(order.pizzas[0].precio, 25000); assert.equal(order.descuento, 5000); assert.equal(order.total, 20000);
});

test('App Cliente: all categories, single flavor, exhausted status, editable prices and web delivery/pickup discounts', () => {
    const local = { agotados: ['Muzza'] }, c = vm.createContext({ console: { log() {} },
        window: { addEventListener() {} }, getMenuConfig: () => null, getLocalConfig: () => local,
        getPorcentajeDescuento: tipo => tipo === 'delivery' ? 20 : 10, getDeliveryCosto: () => 7000 });
    const load = file => vm.runInContext(read(file).replace(/^import .*?;\r?$/gm, '').replace(/^export /gm, ''), c);
    load('app-cliente/js/menu-store.js');
    const menu = plain(panel('panel_nuevo.html').menu);
    delete menu.tamanos.personal;
    c.procesarMenuConfig(menu);
    assert.equal(c.getLimiteSabores('personal'), 1);
    for (const [cat, price] of Object.entries(expected)) {
        for (const flavor of menu.sabores[cat]) assert.equal(c.calcularPrecioPizza('personal', [flavor], true), price + 5000);
    }
    assert.equal(c.estaAgotado('Muzza'), true); assert.equal(c.estaAgotado('Suprema'), false);
    const cart = vm.createContext({ window: { addEventListener() {} }, console: { log() {} }, suscribirMenu() {},
        getPrecioPizza: c.calcularPrecioPizza, getPrecioExtra: c.getPrecioExtra, getNombreExtra: c.getNombreExtra,
        getNombreTamano: c.getNombreTamano, getNombreCortoTamano: c.getNombreCortoTamano, getPrecioBorde: c.getPrecioBorde,
        calcularCategoriaSabores: c.calcularCategoriaSabores, getPorcentajeDescuento: c.getPorcentajeDescuento, getDeliveryCosto: c.getDeliveryCosto });
    vm.runInContext(read('app-cliente/js/cart.js').replace(/^import .*?;\r?$/gm, '').replace(/^export /gm, ''), cart);
    assert.equal(cart.agregarPizza('personal', ['Muzza', 'Suprema'], false), false);
    assert.equal(cart.agregarPizza('personal', ['Suprema'], true), true);
    const delivery = cart.formatearParaPedido(7000, 2);
    assert.equal(delivery.pizzas[0].precio, 35000); assert.equal(delivery.descuento, 7000); assert.equal(delivery.total, 35000);
    cart.setTipoPedido('retiro'); assert.equal(cart.formatearParaPedido(7000, 2).total, 31500);
    menu.tamanos.personal = { limite: 2, borde: 6000, precios: { gourmet: 32000 } };
    c.procesarMenuConfig(menu);
    assert.equal(c.getLimiteSabores('personal'), 1); assert.equal(c.calcularPrecioPizza('personal', ['Suprema'], true), 38000);
});

test('waiter catalog also supports Personal and legacy menu snapshots', () => {
    const c = vm.createContext({});
    vm.runInContext(between(read('mi-barrio-camarero/app.js'), 'const PERSONAL =', 'const GRUPOS_SABOR'), c);
    assert.deepEqual(plain(vm.runInContext('MENU.tamanos.personal.precios', c)), expected);
    assert.equal(vm.runInContext('tamanosConPersonal({}).personal.limite', c), 1);
});

test('sales reports count Personal as one pizza, without 2×1, and reconcile category/discount/delivery', () => {
    const M = createRequire(import.meta.url)('../comercial/motor.js'), p = panel('panel_nuevo.html');
    const order = { id: 'personal-sale', creado: Date.now(), estado: 'entregado', pagado: true, pago: 'efectivo',
        tipo: 'delivery', origen: 'web', total: 35000, descuento: 7000, porcentajeDescuento: 20, costoDelivery: 7000,
        pizzas: [{ tamano: 'personal', nombre: p.menu.tamanos.personal.nombre, sabores: ['Suprema'], categoria: 'gourmet', borde: true, precio: 35000 }], extras: [] };
    const frozen = M.freeze(order, M.defaults(), p.menu), report = M.report([frozen]);
    assert.equal(frozen.lineas[0].clave, 'personal'); assert.equal(frozen.lineas[0].categoria, 'gourmet');
    assert.equal(frozen.lineas[0].promocion, null); assert.equal(report.pizzas, 1); assert.equal(report.regalos, 0);
    assert.equal(report.netas, 35000); assert.equal(frozen.netoProductos + frozen.delivery, frozen.total);
    assert.equal(frozen.costosCompletos, false, 'does not invent a cost recipe for the new size');
});
