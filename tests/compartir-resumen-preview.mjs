// Local functional fixture: real card/ticket/summary code, synthetic data, no Firebase or AI.
// Run with node tests/compartir-resumen-preview.mjs, then open /pc or /celular.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const between = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
const pedido = {
    id: 'prueba', numero: 25, estado: 'en_camino', tipo: 'delivery', creado: Date.now(),
    cliente: { nombre: 'Cliente de prueba', celular: '595981000000', direccion: 'Dirección ficticia 123',
        notas: 'No tocar timbre', mapa: 'https://maps.google.com/?q=-25.3,-57.6' },
    pizzas: [{ nombre: 'Grande + Mediana muzza gratis', tamano: 'grande', sabores: ['Muzza', 'Jamón'], borde: true, precio: 75000 }],
    extras: [{ item: 'Gaseosa', cantidad: 2, precioUnitario: 10000 }],
    costoDelivery: 5000, descuento: 15000, porcentajeDescuento: 20, motivoDescuento: 'Promoción web', total: 85000,
    pagado: false, pago: 'transferencia',
};

function page(mobile, assistant = false) {
    const html = read(mobile ? 'mi-barrio-tpv-celular/index.html' : 'panel_nuevo.html');
    return `<!doctype html><meta charset="utf-8"><title>Prueba local de resumen</title>
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{font:16px system-ui;margin:20px;max-width:${mobile ? '390' : '1000'}px}.hidden{display:none}button,a{display:inline-block;padding:8px;margin:3px}article{border:1px solid #ccc;padding:12px}pre{white-space:pre-wrap;background:#eee;padding:12px}</style>
    <h1>TPV ${mobile ? 'celular simulado' : 'PC'} — prueba local</h1>
    <p>Datos ficticios. Compartir y copiar capturan el texto aquí; no salen del navegador.</p>
    <div id="panel"></div><div id="lista"></div><pre id="resultado">Esperando pulsación</pre><pre id="validacion"></pre>
    <script type="module">
    import { resumenDesdeTicket, resumenParaRepartidor, compartirTextoResumen as compartir } from '/compartir-resumen.js';
    const p = ${JSON.stringify(pedido)};
    const $ = id => document.getElementById(id);
    const gs = value => Number(value || 0).toLocaleString('es-PY') + ' Gs';
    const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const creadoMs = p => Number(p.creado), estadoDe = p => p.estado;
    const numeroCorto = p => '#' + p.numero, fechaCorta = value => new Date(value).toLocaleString('es-PY');
    const telBonito = value => value, waNumero = value => value;
    const NOMBRE_LOCAL = 'Mi Barrio', ACTIVOS = ['nuevo','preparacion','en_camino'];
    const ESTADOS = { en_camino: { label: 'En camino', badge: '', siguiente: 'entregado', btn: 'Entregar' } };
    const TIPOS = { delivery: { label: 'Delivery', icono: '🛵' } };
    const PAGOS = { transferencia: { label: 'Transferencia', icono: '💳' }, efectivo: { label: 'Efectivo', icono: '💵' }, pos: { label: 'POS', icono: '💳' } };
    const recien = new Set(), abiertos = new Set(['prueba']);
    const esDelivery = false, esCamarero = false;
    const claseTiempo = () => '', hace = () => 'ahora', msgCamino = () => '', cobroInfoHtml = () => '';
    const direccionHtml = text => '<div>' + esc(text) + '</div>';
    const result = window.__resultado = { copied: [], shared: [], navigation: [], errors: [] };
    const display = text => { $('resultado').textContent = text; };
    const nav = { userAgent: ${JSON.stringify(mobile ? 'Android' : 'Windows')},
        clipboard: { writeText: async text => { result.copied.push(text); display(text); } },
        share: async data => { result.shared.push(data); display(data.text); } };
    const compartirTextoResumen = text => compartir(text, { nav, doc: document,
        win: { location: { assign: url => { result.navigation.push(url); } }, prompt: () => { throw Error('Unexpected prompt'); } } });
    const mostrarToast = text => { result.toast = text; };
    const mostrarError = text => { result.errors.push(text); display(text); };
    ${between(html, '        async function compartirResumenPedido(', '        function htmlTicket(')}
    ${between(html, '        function htmlTicket(', '        function imprimirTicket(')}
    ${between(html, '        function tarjeta(', '        function render()')}
    $('lista').innerHTML = tarjeta(p);
    $('lista').addEventListener('click', e => {
        const button = e.target.closest('[data-accion="compartir-resumen"]');
        if (button) compartirResumenPedido(p);
    });
    const text = resumenDesdeTicket(p, htmlTicket(p, false));
    const checks = {
        products: text.includes('1× PIZZA 1') && text.includes('Muzza / Jamón') && text.includes('BORDE RELLENO'),
        extras: text.includes('Gaseosa x2'), promotion: text.includes('Mediana muzza gratis') && text.includes('DESCUENTO WEB 20%'),
        discount: text.includes('15.000 Gs'), total: text.includes('85.000 Gs'),
        payment: text.includes('Pendiente de cobro') && text.includes('Transferencia'),
        delivery: text.includes('Dirección ficticia 123') && text.includes('595981000000') && text.includes(p.cliente.mapa) && text.includes('5.000 Gs'),
        notes: text.includes('No tocar timbre'), noPrint: !text.includes('Impreso'),
        noPhone: tarjeta({ ...p, cliente: { nombre: 'Sin teléfono' } }).includes('data-accion="compartir-resumen"'),
    };
    result.checks = checks;
    $('validacion').textContent = JSON.stringify(checks, null, 2);
    if (Object.values(checks).some(value => !value)) throw Error('Summary fixture failed');
    ${assistant ? `
    const { createMiBarrioIA } = await import('/mi-barrio-tpv-celular/ia.js');
    const { buildPaymentPlan } = await import('/mi-barrio-tpv-celular/push-helpers.js');
    const pedidos = [p], db = {}, usuarioUid = 'prueba';
    const auth = { currentUser: { uid: usuarioUid } }, isAdminUid = () => true;
    const TRANSICIONES = { nuevo: ['preparacion','entregado','cancelado'], preparacion: ['en_camino','entregado','cancelado'], en_camino: ['entregado','cancelado'] };
    const store = new Map([[p.id, structuredClone(p)]]);
    result.writes = []; result.claudeCalls = 0;
    const doc = (_, name, id) => ({ id });
    const serverTimestamp = () => Date.now();
    const getDocFromServer = async ref => ({ id: ref.id, exists: () => store.has(ref.id), data: () => structuredClone(store.get(ref.id)) });
    const runTransaction = async (_, fn) => {
        const writes = [];
        const value = await fn({ get: getDocFromServer, update: (ref, value) => writes.push([ref.id, value]) });
        for (const [id, value] of writes) { result.writes.push(value); store.set(id, { ...store.get(id), ...value }); }
        return value;
    };
    const updateDoc = async (ref, value) => { result.writes.push(value); store.set(ref.id, { ...store.get(ref.id), ...value }); };
    ${between(html, '        // ===== Mi Barrio IA: adaptador', '        async function cambiarPago(')}
    window.__ia = createMiBarrioIA({ document, window: { navigator: nav, AbortController },
        auth, isAdminUid, menu: () => ({}), pedidos: () => pedidos, ejecutarOperaciones: ejecutarOperacionesIA,
        fetch: () => { result.claudeCalls++; throw Error('Claude must not be called'); }, helpers: {}, storage: null });
    window.__ia.open();
    $('lista').hidden = true;
    ` : ''}
    </script>`;
}

const server = createServer((req, res) => {
    if (req.url === '/compartir-resumen.js') {
        res.setHeader('content-type', 'text/javascript; charset=utf-8');
        res.end(read('compartir-resumen.js'));
    } else if (/^\/mi-barrio-tpv-celular\/(?:ia|ia-imagenes|ia-respuesta|ia-operaciones|push-helpers)\.js$/.test(req.url || '')) {
        res.setHeader('content-type', 'text/javascript; charset=utf-8');
        res.end(read(req.url.slice(1)));
    } else if (['/', '/pc', '/celular', '/ia'].includes(req.url)) {
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(page(req.url === '/celular' || req.url === '/ia', req.url === '/ia'));
    } else { res.statusCode = 404; res.end(); }
});
const port = Number(process.env.PORT) || 4178;
server.listen(port, '127.0.0.1', () => console.log(`Functional fixture: http://127.0.0.1:${port}/pc, /celular and /ia`));
