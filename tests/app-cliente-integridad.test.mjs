import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const load = (path, context) => vm.runInContext(read(path)
    .replace(/^import .*?;\r?$/gm, '')
    .replace(/^export /gm, ''), context);
function cart() {
    const context = vm.createContext({ console, localStorage: { removeItem() {} },
        window: { addEventListener() {} }, getPorcentajeDescuento: () => 0,
        suscribirMenu() {}, getPrecioPizza: () => 60000, getPrecioExtra: () => 8000,
        getNombreExtra: () => 'Bebida', getNombreTamano: () => 'Grande', getPrecioBorde: () => 15000,
        calcularCategoriaSabores: () => 'clasico', getDeliveryCosto: () => 7000 });
    load('app-cliente/js/cart.js', context);
    context.agregarPizza('grande', ['Muzza'], false);
    context.setExtraCantidad('bebida', 2);
    return context;
}
const session = () => { const data = new Map(); return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) }; };
const doc = (_, collection, id) => ({ id: id || 'fake-attempt-12345' });
test('client pickup preserves its type and price snapshot without forbidden public fields', () => {
    const c = cart(); c.setTipoPedido('retiro');
    const p = c.formatearParaPedido(7000, 2.5);
    assert.equal(p.tipo, 'retiro'); assert.equal(p.origen, 'web');
    assert.equal(p.total, 76000); assert.equal(p.costoDelivery, 0); assert.equal(p.distanciaKm, null);
    assert.equal(p.pizzas[0].categoria, 'clasico'); assert.equal(p.extras[0].precioUnitario, 8000);
    assert.equal('pagado' in p, false); assert.equal('descuento' in p, false); assert.equal('mesa' in p, false);
});
test('client delivery and QR match the existing public creation contract', () => {
    const c = cart();
    const delivery = c.formatearParaPedido(7000, 2.5);
    assert.equal(delivery.tipo, 'delivery'); assert.equal(delivery.total, 83000);
    c.setTipoPedido('local'); c.setMesaActual(3);
    const qr = c.formatearParaPedido(0, null);
    assert.equal(qr.origen, 'qr'); assert.equal(qr.mesa, 3); assert.equal(qr.total, 76000);
    assert.equal('tipo' in qr, false); assert.equal('pagado' in qr, false);
    const allowed = ['local', 'estado', 'creado', 'cliente', 'pizzas', 'extras', 'total', 'mensaje', 'pago', 'costoDelivery', 'distanciaKm', 'descuento', 'porcentajeDescuento', 'tipo', 'origen', 'mesa'];
    assert.ok(Object.keys(qr).every(k => allowed.includes(k)));
});
test('a rejected client write is retained, not retried with lost table/type data or sent by WhatsApp', async () => {
    const c = cart(); let attempts = 0;
    Object.assign(c, { db: {}, getPedidosCollection: () => ({}), serverTimestamp: () => 123,
        normalizarCelularPY: () => '', formatearCelularPY: x => x, escaparHtml: x => String(x),
        getEstadoLocal: () => ({ abierto: true }), getConfigLocalLista: () => true, getDeliveryState: () => ({ km: null, costo: 0, fuera: false }),
        setTimeout, clearTimeout, window: { sessionStorage: session(), location: { assign: () => { throw Error('Must not send after failure'); } } },
        fetch: async () => ({ ok: true, json: async () => ({}) }),
        doc, setDoc: async () => { attempts++; throw { code: 'permission-denied' }; } });
    load('app-cliente/js/order.js', c);
    c.setTipoPedido('local'); c.setMesaActual(3);
    const result = await c.crearYEnviarPedido({}, 'efectivo');
    assert.equal(result.ok, false); assert.equal(result.guardadoEnPanel, false); assert.equal(result.pendiente, true); assert.equal(attempts, 1);
});
test('client saves the actual nested customer coordinates for the next visit', async () => {
    const c = cart(); let saved;
    Object.assign(c, { db: {}, getPedidosCollection: () => ({}), serverTimestamp: () => 123,
        normalizarCelularPY: x => x || '', formatearCelularPY: x => x, escaparHtml: String,
        getEstadoLocal: () => ({ abierto: true }), getConfigLocalLista: () => true, getDeliveryState: () => ({ km: 2, costo: 7000, fuera: false, calculando: false, lat: -25.4, lng: -56.1 }),
        setTimeout, clearTimeout, window: { sessionStorage: session(), location: { assign() {} } }, localStorage: { setItem: (_, json) => saved = JSON.parse(json) },
        fetch: async () => ({ ok: true, json: async () => ({}) }), doc, setDoc: async () => {} });
    load('app-cliente/js/order.js', c);
    await c.crearYEnviarPedido({ nombre: 'Prueba', celular: '0981111111', direccion: 'Prueba', lat: -25.4, lng: -56.1 }, 'efectivo');
    assert.equal(saved.lat, -25.4); assert.equal(saved.lng, -56.1);
});
test('client WhatsApp handoff does not depend on popups allowed after an asynchronous save', async () => {
    const c = cart(); let opened, keepalive;
    Object.assign(c, { db: {}, getPedidosCollection: () => ({}), serverTimestamp: () => 123,
        normalizarCelularPY: () => '', formatearCelularPY: x => x, escaparHtml: String,
        getEstadoLocal: () => ({ abierto: true }), getConfigLocalLista: () => true, getDeliveryState: () => ({ km: null, costo: 0, fuera: false }),
        setTimeout, clearTimeout, localStorage: { setItem() {} },
        window: { sessionStorage: session(), open: () => { throw Error('Popup blocked'); }, location: { assign: url => opened = url } },
        fetch: async (_, opts) => { keepalive = opts.keepalive; return { ok: true, json: async () => ({}) }; }, doc, setDoc: async () => {} });
    load('app-cliente/js/order.js', c); c.setTipoPedido('retiro');
    const result = await c.crearYEnviarPedido({}, 'efectivo');
    assert.equal(result.ok, true); assert.match(opened, /^https:\/\/wa\.me\//); assert.equal(keepalive, true);
});
function worker(path) {
    const handlers = {}, deleted = [], cachedAssets = [];
    const scope = new URL('../' + path, import.meta.url).pathname.split('/').slice(-2, -1)[0];
    const cache = { addAll: async assets => cachedAssets.push(...assets), match: async () => undefined };
    const context = vm.createContext({ URL, Request: class { constructor(url) { this.url = url; } }, console,
        self: { location: { href: `https://example.test/${scope}/sw.js`, origin: 'https://example.test' }, addEventListener: (type, fn) => handlers[type] = fn,
            skipWaiting: async () => {}, clients: { claim: async () => {} } },
        caches: { keys: async () => ['mi-barrio-static-v9', 'mi-barrio-cliente-static-v1', 'mi-barrio-tpv-celular-v12', 'mi-barrio-camarero-v2', 'mi-barrio-repartidor-v2'],
            open: async () => cache, delete: async key => deleted.push(key) } });
    vm.runInContext(read(path), context);
    return { handlers, deleted, cachedAssets };
}
test('client service worker only deletes its own caches and installs real app-relative files', async () => {
    const w = worker('app-cliente/sw.js');
    await new Promise((resolve, reject) => w.handlers.activate({ waitUntil: p => p.then(resolve, reject) }));
    assert.deepEqual(w.deleted, ['mi-barrio-static-v9', 'mi-barrio-cliente-static-v1']);
    await new Promise((resolve, reject) => w.handlers.install({ waitUntil: p => p.then(resolve, reject) }));
    for (const req of w.cachedAssets) assert.ok(existsSync(new URL('../app-cliente/' + req.url, import.meta.url)), req.url);
});
test('client service worker never intercepts Firebase/Auth or another application', () => {
    const w = worker('app-cliente/sw.js');
    for (const url of ['https://firestore.googleapis.com/v1/data', 'https://identitytoolkit.googleapis.com/v1/session', 'https://example.test/panel_nuevo.html']) {
        let intercepted = false;
        w.handlers.fetch({ request: { url, method: 'GET' }, respondWith: () => intercepted = true });
        assert.equal(intercepted, false, url);
    }
});
test('waiter service worker cannot delete TPV, customer or delivery caches', async () => {
    const w = worker('mi-barrio-camarero/sw.js');
    await new Promise((resolve, reject) => w.handlers.activate({ waitUntil: p => p.then(resolve, reject) }));
    assert.deepEqual(w.deleted, ['mi-barrio-camarero-v2']);
});
test('a late waiter role response cannot reopen the app after logout', async () => {
    const source = read('mi-barrio-camarero/app.js');
    const start = source.indexOf('let revisionSesion');
    const end = source.indexOf('// ===== Menú (config/menu)', start);
    let callback, resolveRole, subscriptions = 0;
    const node = { classList: { add() {}, remove() {} } };
    const context = vm.createContext({ auth: {}, db: {}, console, wakeLock: null, document: {},
        onAuthStateChanged: (_, fn) => callback = fn,
        getDoc: () => new Promise(resolve => resolveRole = resolve), doc() {},
        cancelarListeners() {}, limpiarDatos() {}, aplicarTema() {}, leerSonido() {},
        $: () => node, escucharMenu: () => subscriptions++, escucharMesas: () => subscriptions++,
        escucharPedidos: () => subscriptions++, escucharMisSolicitudes: () => subscriptions++ });
    vm.runInContext(source.slice(start, end), context);
    const login = callback({ uid: 'fixture' });
    await callback(null);
    resolveRole({ exists: () => true, data: () => ({ rol: 'camarero', activo: true }) });
    await login;
    assert.equal(subscriptions, 0); assert.equal(context.panelAbierto, false); assert.equal(context.usuarioUid, null);
});
test('guest customer UI boots without nonexistent login helpers and restores only delivery autofill', () => {
    const source = read('app-cliente/js/ui.js');
    const start = source.indexOf('export function initUI()');
    const end = source.indexOf('// Helpers de exportación', start);
    for (const qr of [false, true]) {
        const els = { inputNombre: {}, inputCelular: {}, inputLatitud: {}, inputLongitud: {}, inputDireccion: {}, pages: {} };
        let reads = 0;
        const context = vm.createContext({ console, URLSearchParams, els, window: { location: { search: qr ? '?mesa=3' : '' } },
            cacheElements() {}, bindEvents() {}, suscribirMenu() {}, suscribirCart() {}, mesaDeUrl: () => qr ? 3 : 0,
            localStorage: { getItem: () => { reads++; return '{"nombre":"Prueba","lat":-25.4,"lng":-56.1}'; } },
            aplicarModoPedido() {}, pintarModalidad() {}, getPedidoPendiente: () => null, renderTamanos() {}, renderSabores() {}, renderBorde() {}, renderExtras() {}, actualizarTotales() {}, validarPaso1() {}, navegarA() {} });
        vm.runInContext(source.slice(start, end).replace('export ', ''), context);
        context.initUI();
        assert.equal(reads, qr ? 0 : 1);
        assert.equal(els.inputNombre.value, qr ? undefined : 'Prueba');
    }
});
