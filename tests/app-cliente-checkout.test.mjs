import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const load = (path, c) => vm.runInContext(read(path).replace(/^import .*?;\r?$/gm, '').replace(/^export /gm, ''), c);
const customer = { nombre: 'Prueba', celular: '0981111111', direccion: 'Dirección de prueba', lat: -25.46, lng: -56.01 };
function client({ storage = new Map(), put, route } = {}) {
    const events = new Map(), snapshots = new Map(), timers = new Map(), writes = [], urls = [], emails = [];
    let id = 0, timer = 0;
    const c = vm.createContext({ console: { log() {}, warn() {}, error() {} }, URLSearchParams, AbortController,
        CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
        window: { location: { search: '', assign: url => urls.push(url) },
            sessionStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
            addEventListener: (name, fn) => { if (!events.has(name)) events.set(name, []); events.get(name).push(fn); },
            dispatchEvent: event => (events.get(event.type) || []).forEach(fn => fn(event)) },
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { search: '' },
        setInterval: fn => ++timer, clearInterval() {},
        setTimeout: (fn, delay) => { timers.set(++timer, { fn, delay }); return timer; }, clearTimeout: key => timers.delete(key),
        db: {}, doc: (db, ...parts) => { const path = parts.length ? parts.join('/') : db.path + '/pwa-attempt-' + ++id; return { path, id: path.split('/').at(-1) }; },
        getPedidosCollection: () => ({ path: 'pedidos' }), serverTimestamp: () => 'server-time',
        onSnapshot: (ref, ...args) => {
            const withOptions = typeof args[0] !== 'function';
            snapshots.set(ref.path, { next: args[withOptions ? 1 : 0], fail: args[withOptions ? 2 : 1], options: withOptions ? args[0] : null });
            return () => {};
        },
        normalizarCelularPY: v => v ? '595' + String(v).replace(/\D/g, '').replace(/^0/, '') : '',
        formatearCelularPY: v => String(v || ''), escaparHtml: v => String(v || '').replace(/</g, '&lt;'),
        suscribirMenu() {}, getPrecioPizza: (_, sabores, borde) => 60000 + (borde ? 15000 : 0), getPrecioExtra: () => 8000, calcularCategoriaSabores: () => 'clasico',
        getNombreExtra: () => 'Bebida', getNombreTamano: () => 'Grande', getPrecioBorde: () => 15000,
        setDoc: async (ref, data) => { writes.push({ id: ref.id, data: JSON.parse(JSON.stringify(data)) }); if (put) await put(ref, data); },
        fetch: async (url, opts) => {
            if (url.includes('project-osrm')) return route ? route(url) : { ok: true, json: async () => ({ routes: [{ distance: 2000 }] }) };
            emails.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({}) };
        } });
    for (const file of ['config-listener', 'delivery', 'cart', 'order']) load('app-cliente/js/' + file + '.js', c);
    c.iniciarConfigListeners();
    const seed = (cfg, fromCache = false) => snapshots.get('config/local').next({ exists: () => true, data: () => cfg, metadata: { fromCache } });
    return { c, seed, writes, urls, emails, timers, storage, snapshots,
        tick: delay => { const found = [...timers].find(([, t]) => t.delay === delay); assert.ok(found, 'missing timer ' + delay); timers.delete(found[0]); found[1].fn(); } };
}

test('PWA uses the panel promotion per modality, only on pizzas and borders', () => {
    const { c, seed } = client();
    seed({ descuentoWeb: { activo: true, porcentaje: 20 }, descuentoWebRetiro: { activo: true, porcentaje: 10 } });
    c.agregarPizza('grande', ['Muzza'], true); c.setExtraCantidad('bebida', 2);
    const delivery = c.formatearParaPedido(7000, 2);
    assert.equal(delivery.descuento, 15000); assert.equal(delivery.porcentajeDescuento, 20); assert.equal(delivery.total, 83000);
    assert.equal(delivery.pizzas[0].precio, 75000); assert.equal(delivery.extras[0].precioUnitario, 8000);
    assert.match(c.generarMensajeWhatsApp(customer, 7000, 2), /83[.,]000 Gs/);
    c.setTipoPedido('retiro'); assert.equal(c.formatearParaPedido(7000, 2).total, 83500);
    c.setTipoPedido('local'); c.setMesaActual(2); assert.equal(c.formatearParaPedido().descuento, 7500);
    seed({ descuentoWebRetiro: { activo: false, porcentaje: 10 } });
    assert.equal(c.getDescuento(), 0); assert.equal('descuento' in c.formatearParaPedido(), false);
});
test('promotion rounds once over all pizzas, never separately per item or over extras', () => {
    const app = client(); app.seed({ descuentoWeb: { activo: true, porcentaje: 25 } });
    app.c.getPrecioPizza = () => 60001;
    app.c.agregarPizza('grande', ['Muzza'], false); app.c.agregarPizza('grande', ['Muzza'], false); app.c.setExtraCantidad('bebida', 2);
    const p = app.c.formatearParaPedido(7000, 2);
    assert.equal(p.descuento, 30001); assert.equal(p.total, 113001);
});
test('PWA does not trust promotion values outside the existing configured choices', () => {
    const { c, seed } = client(); c.agregarPizza('grande', ['Muzza'], false);
    for (const promo of [{ activo: true, porcentaje: 99 }, { activo: true, porcentaje: '20' }, { activo: false, porcentaje: 20 }]) {
        seed({ descuentoWeb: promo }); assert.equal(c.getDescuento(), 0);
    }
});
test('free delivery keeps the coverage limit and updates an already calculated destination', async () => {
    const { c, seed } = client();
    seed({ delivery: { cobrar: true, tramos: [{ max: 3, costo: 9000 }] } });
    await c.calcularDelivery(customer.lat, customer.lng); assert.equal(c.getDeliveryCosto(), 9000);
    seed({ delivery: { cobrar: false, tramos: [{ max: 3, costo: 9000 }] } });
    assert.equal(c.getDeliveryCosto(), 0); assert.equal(c.getDeliveryFuera(), false); assert.equal(c.costoDeliveryPorKm(4), null);
});
test('moving the destination invalidates the previous quote immediately, before debounce', async () => {
    let resolve;
    const app = client({ route: () => new Promise(r => resolve = r) });
    app.seed({});
    const previous = app.c.calcularDelivery(customer.lat, customer.lng);
    app.c.programarCalculo(-25.48, -56.03);
    resolve({ ok: true, json: async () => ({ routes: [{ distance: 1000 }] }) });
    await previous;
    assert.equal(app.c.getDeliveryState().calculando, true);
    assert.equal(app.c.getDeliveryState().lat, -25.48);
    assert.equal(app.c.getDeliveryKm(), null);
});
test('checkout never submits a quote from another destination or a pending route', async () => {
    const app = client(); app.seed({}); app.c.agregarPizza('grande', ['Muzza'], false);
    await app.c.calcularDelivery(customer.lat, customer.lng);
    app.c.programarCalculo(-25.48, -56.03);
    const result = await app.c.crearYEnviarPedido({ ...customer, lat: -25.48, lng: -56.03 }, 'efectivo');
    assert.equal(result.ok, false); assert.equal(app.writes.length, 0); assert.equal(app.urls.length, 0);
});
test('a new checkout waits for server configuration; a cache-only promotion is not enough', async () => {
    const app = client(); app.c.setTipoPedido('retiro'); app.c.agregarPizza('grande', ['Muzza'], false);
    app.seed({ descuentoWebRetiro: { activo: true, porcentaje: 20 } }, true);
    const result = await app.c.crearYEnviarPedido(customer, 'efectivo');
    assert.equal(result.ok, false); assert.equal(app.writes.length, 0);
});
test('a rejected checkout retains a frozen attempt, without WhatsApp or email', async () => {
    const app = client({ put: async () => { throw { code: 'permission-denied' }; } });
    app.seed({}); app.c.setTipoPedido('retiro'); app.c.agregarPizza('grande', ['Muzza'], false);
    const result = await app.c.crearYEnviarPedido(customer, 'efectivo');
    assert.equal(result.ok, false); assert.equal(result.pendiente, true);
    assert.equal(app.writes.length, 1); assert.equal(app.urls.length, 0); assert.equal(app.emails.length, 0);
    assert.ok(app.c.getPedidoPendiente());
});
test('a retry after reload keeps the original id, customer, prices, discount and payment', async () => {
    const first = client({ put: async () => { throw Error('Lost acknowledgement'); } });
    first.seed({ descuentoWebRetiro: { activo: true, porcentaje: 20 } });
    first.c.setTipoPedido('retiro'); first.c.agregarPizza('grande', ['Muzza'], false);
    await first.c.crearYEnviarPedido(customer, 'efectivo');
    const next = client({ storage: first.storage }); next.seed({});
    next.c.agregarPizza('grande', ['Otro sabor'], true);
    const result = await next.c.crearYEnviarPedido({ nombre: 'Otra persona' }, 'transferencia');
    assert.equal(result.ok, true); assert.deepEqual(next.writes[0], first.writes[0]);
    assert.equal(next.c.getPedidoPendiente(), null); assert.equal(next.urls.length, 1); assert.equal(next.emails.length, 1);
    assert.match(next.urls[0], /wa\.me/); assert.equal(next.emails[0].total, '48.000 Gs');
});
test('timeout never auto-sends; a late confirmed save lets retry open WhatsApp without another write', async () => {
    let resolve;
    const app = client({ put: () => new Promise(r => resolve = r) });
    app.seed({}); app.c.setTipoPedido('retiro'); app.c.agregarPizza('grande', ['Muzza'], false);
    const pending = app.c.crearYEnviarPedido(customer, 'efectivo');
    app.tick(8000); const result = await pending;
    assert.equal(result.ok, false); assert.equal(app.urls.length, 0);
    resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    assert.equal(app.c.getPedidoPendiente().guardado, true);
    const retry = await app.c.crearYEnviarPedido(customer, 'efectivo');
    assert.equal(retry.ok, true); assert.equal(app.writes.length, 1); assert.equal(app.urls.length, 1);
});
test('blocked or malformed session storage prevents a new write rather than silently risking duplicates', async () => {
    for (const corrupt of [false, true]) {
        const app = client(); app.seed({}); app.c.setTipoPedido('retiro'); app.c.agregarPizza('grande', ['Muzza'], false);
        if (corrupt) app.storage.set('mb_pedido_pendiente_v1', '{"version":1,"id":"bad"}');
        else app.c.window.sessionStorage.setItem = () => { throw Error('Quota exceeded'); };
        const result = await app.c.crearYEnviarPedido(customer, 'efectivo');
        assert.equal(result.ok, false); assert.equal(app.writes.length, 0); assert.equal(app.urls.length, 0);
    }
});
test('WhatsApp navigation failure preserves the registered order and does not repeat payment or email on retry', async () => {
    const app = client(); app.seed({}); app.c.setTipoPedido('retiro'); app.c.agregarPizza('grande', ['Muzza'], false);
    app.c.window.location.assign = () => { throw Error('Navigation failed'); };
    const result = await app.c.crearYEnviarPedido(customer, 'efectivo');
    assert.equal(result.ok, false); assert.equal(result.guardadoEnPanel, true);
    app.c.window.location.assign = url => app.urls.push(url);
    const retry = await app.c.crearYEnviarPedido({}, 'transferencia');
    assert.equal(retry.ok, true); assert.equal(app.writes.length, 1); assert.equal(app.emails.length, 1); assert.equal(app.urls.length, 1);
});
test('checkout summary, stored order, WhatsApp and email share one promotion snapshot', async () => {
    const app = client(); app.seed({ descuentoWebRetiro: { activo: true, porcentaje: 25 } });
    app.c.setTipoPedido('retiro'); app.c.agregarPizza('grande', ['Muzza'], false); app.c.setExtraCantidad('bebida', 2);
    const summary = app.c.generarResumenHTML(customer, 'transferencia');
    assert.match(summary, /61[.,]000 Gs/); assert.match(summary, /25%/);
    assert.equal((await app.c.crearYEnviarPedido(customer, 'transferencia')).ok, true);
    assert.equal(app.writes[0].data.total, 61000); assert.equal(app.writes[0].data.descuento, 15000);
    assert.match(decodeURIComponent(app.urls[0]), /61[.,]000 Gs/); assert.equal(app.emails[0].total, '61.000 Gs');
    assert.equal(app.writes[0].data.cliente.lat, null); assert.equal(app.writes[0].data.cliente.mapa, '');
});
test('route failure falls back safely, clears its timeout, and free delivery never admits an outside destination', async () => {
    const app = client({ route: async () => { throw Error('Network down'); } });
    app.seed({ delivery: { cobrar: false, tramos: [{ max: 3, costo: 5000 }] } });
    await app.c.calcularDelivery(customer.lat, customer.lng);
    assert.equal(app.c.getDeliveryState().calculando, false); assert.ok(app.c.getDeliveryKm() > 0);
    assert.equal([...app.timers.values()].some(t => t.delay === 6000), false);
    app.c.estimarDelivery(20, 30); app.c.agregarPizza('grande', ['Muzza'], false);
    const outside = await app.c.crearYEnviarPedido({ ...customer, lat: 20, lng: 30 }, 'efectivo');
    assert.equal(outside.ok, false); assert.equal(app.writes.length, 0); assert.equal(app.c.getDeliveryFuera(), true);
});
test('configuration metadata opts in to cache/server transitions and blocks a stale quote', () => {
    const app = client();
    assert.equal(app.snapshots.get('config/local').options.includeMetadataChanges, true);
    app.seed({}, true); assert.equal(app.c.getConfigLocalLista(), false);
    app.seed({}, false); assert.equal(app.c.getConfigLocalLista(), true);
    app.seed({}, true); assert.equal(app.c.getConfigLocalLista(), false);
});

function ui(app) {
    const nodes = new Map();
    const node = id => {
        if (!nodes.has(id)) {
            const classes = new Set(['hidden']);
            const n = { id, value: '', textContent: '', innerHTML: '', disabled: false, style: {}, dataset: {}, handlers: {},
                classList: { contains: k => classes.has(k), add: k => classes.add(k), remove: k => classes.delete(k),
                    toggle: (k, yes) => { (yes ?? !classes.has(k)) ? classes.add(k) : classes.delete(k); } },
                addEventListener: (name, fn) => n.handlers[name] = fn, setAttribute: (k, v) => n[k] = v,
                querySelectorAll: query => id === 'pedido-modalidad' && query === '[data-modalidad]' ? [node('mode-delivery'), node('mode-retiro')] : [],
                querySelector: () => node(id + '-title'), closest: () => node(id + '-group') };
            nodes.set(id, n);
        }
        return nodes.get(id);
    };
    node('mode-delivery').dataset.modalidad = 'delivery'; node('mode-retiro').dataset.modalidad = 'retiro';
    Object.assign(app.c, { URL, document: { getElementById: node, querySelectorAll: () => [], querySelector: () => node('bottom-bar-total'), body: { style: {} } },
        history: { pushState() {} }, suscribirCart: app.c.suscribir,
        getTamanos: () => ({}), getSaboresPlanos: () => [], getExtras: () => [], getLimiteSabores: () => 2, estaAgotado: () => false,
        formatearGs: n => n.toLocaleString('es-PY') + ' Gs' });
    app.c.window.location.href = 'https://example.test/app-cliente/'; app.c.window.scrollTo = () => {};
    load('app-cliente/js/ui.js', app.c); app.c.initUI();
    node('input-nombre').value = 'Prueba';
    return node;
}
test('pickup UI hides map/direction, requires no GPS and shows the configured discount', () => {
    const app = client(); app.seed({ descuentoWebRetiro: { activo: true, porcentaje: 10 } });
    app.c.agregarPizza('grande', ['Muzza'], false);
    const node = ui(app); node('mode-retiro').handlers.click();
    assert.equal(app.c.getTipoPedido(), 'retiro'); assert.equal(node('input-direccion-group').classList.contains('hidden'), true);
    assert.equal(node('mapa-cliente-group').classList.contains('hidden'), true);
    assert.equal(node('input-nombre-group').classList.contains('hidden'), false);
    assert.equal(app.c.validarPaso4(), true); assert.match(node('aviso-promocion').textContent, /10%/);
    app.c.abrirModalConfirmar(); assert.match(node('modal-confirmar-body').innerHTML, /54[.,]000 Gs/);
});
test('a recovered pending attempt is displayed even with an empty cart and no fresh configuration', () => {
    const original = client({ put: async () => { throw Error('Network'); } });
    original.seed({}); original.c.setTipoPedido('retiro'); original.c.agregarPizza('grande', ['Muzza'], false);
    return original.c.crearYEnviarPedido(customer, 'efectivo').then(() => {
        const next = client({ storage: original.storage }); const node = ui(next);
        assert.equal(node('modal-confirmar').classList.contains('hidden'), false);
        assert.equal(node('modal-confirmar-enviar').textContent, 'Reintentar el mismo pedido');
        assert.match(node('modal-confirmar-body').innerHTML, /Intento pendiente/); assert.match(node('modal-confirmar-body').innerHTML, /60[.,]000 Gs/);
        assert.equal(next.writes.length, 0);
    });
});
test('UI cannot double-submit or close the confirmation while its write is pending', async () => {
    let resolve;
    const app = client({ put: () => new Promise(r => resolve = r) }); app.seed({}); app.c.agregarPizza('grande', ['Muzza'], false);
    const node = ui(app); node('mode-retiro').handlers.click(); app.c.abrirModalConfirmar();
    const first = app.c.confirmarYEnviar(); await app.c.confirmarYEnviar();
    app.c.cerrarModalConfirmar(); assert.equal(node('modal-confirmar').classList.contains('hidden'), false);
    assert.equal(app.writes.length, 1); resolve(); await first;
    assert.equal(app.urls.length, 1); assert.equal(node('modal-confirmar').classList.contains('hidden'), true);
});
test('a live promotion change updates an open confirmation before any new order is submitted', () => {
    const app = client(); app.seed({ descuentoWebRetiro: { activo: true, porcentaje: 10 } }); app.c.agregarPizza('grande', ['Muzza'], false);
    const node = ui(app); node('mode-retiro').handlers.click(); app.c.abrirModalConfirmar();
    app.seed({ descuentoWebRetiro: { activo: true, porcentaje: 20 } });
    assert.match(node('modal-confirmar-body').innerHTML, /48[.,]000 Gs/);
    assert.equal(app.writes.length, 0);
});
