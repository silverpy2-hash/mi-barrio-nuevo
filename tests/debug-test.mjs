import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync('index.html', 'utf8');
function between(source, start, end) {
    const a = source.indexOf(start);
    const b = source.indexOf(end, a + start.length);
    return source.slice(a, b);
}

const ctx = vm.createContext({
    window: { 
        DESCUENTO_WEB: 20, 
        DESCUENTO_WEB_LISTO: false, 
        PEDIDO_WEB_ENVIANDO: false, 
        MESA_ACTUAL: null, 
        MODALIDAD_PEDIDO: 'retiro', 
        LOCAL_CERRADO: false,
        alert: (msg) => console.log('ALERT:', msg),
        open: (url) => { console.log('window.open called with:', url); return { document: { body: {} }, location: { set href(u) { console.log('href set:', u); } }, close() {} }; }
    }
});

const code = `(async function enviarPedido(pago) {` + 
    html.slice(
        html.indexOf('async function enviarPedido('),
        html.indexOf('// Botones de cantidad')
    ) + `})();`;

vm.runInContext(code, ctx);