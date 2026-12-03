import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resumenParaRepartidor } from '../compartir-resumen.js';

function pedido(overrides = {}) {
    return { numero: 89, tipo: 'delivery', estado: 'nuevo', pagado: false, total: 91000, costoDelivery: 6000,
        cliente: { nombre: 'Cliente de prueba', celular: '595981000000', lat: -25.46755, lng: -56.02118,
            notas: 'Nota interna', direccion: 'Dirección detallada', referencia: 'Referencia interna' },
        pizzas: [{ nombre: 'Pizza Tren Grande', sabores: ['Pollo bbq', 'Choclo', 'Muzza'], precio: 85000, borde: false }],
        extras: [], ...overrides };
}

test('IA delivery summary contains only order, customer, products, amount due, phone and one Maps link', () => {
    const p = pedido(), before = structuredClone(p);
    assert.equal(resumenParaRepartidor(p), [
        'Pedido #89', 'Cliente: Cliente de prueba', 'Celular: 595981000000', '',
        '• 1 × Pizza Tren Grande: Pollo bbq / Choclo / Muzza', '', 'Delivery: 6.000 Gs',
        'A cobrar: 91.000 Gs', '', 'Ubicación:', 'https://maps.google.com/?q=-25.46755,-56.02118',
    ].join('\n'));
    assert.deepEqual(p, before);
    assert.doesNotMatch(resumenParaRepartidor(p), /85\.000|Estado:|Método|Nota interna|Dirección detallada|Referencia interna|GPS:/);
});

test('paid orders cannot request collecting their total again; products retain quantities, borders and extras', () => {
    const p = pedido({ pagado: true, descuento: 5000, pizzas: [
        { nombre: 'Pizza Mediana', sabores: ['Muzza'], borde: true },
        { nombre: 'Pizza Mediana', sabores: ['Muzza'], borde: true },
    ], extras: [{ item: 'Coca 1.5L', cantidad: 2 }] });
    const text = resumenParaRepartidor(p);
    assert.match(text, /• 2 × Pizza Mediana: Muzza · borde relleno/);
    assert.match(text, /• 2 × Coca 1.5L/);
    assert.match(text, /A cobrar: 0 Gs — ya pagado/);
    assert.doesNotMatch(text, /91\.000|Descuento/);
});

test('saved Maps links work without GPS; invalid or missing locations and totals are not invented', () => {
    for (const source of [
        { mapa: 'https://maps.app.goo.gl/prueba' },
        { direccion: 'https://www.google.com/maps?q=-25,-56' },
    ]) {
        const text = resumenParaRepartidor(pedido({ cliente: { nombre: 'Cliente', ...source } }));
        assert.match(text, /Ubicación:\nhttps:\/\//);
        assert.equal((text.match(/https:\/\//g) || []).length, 1);
    }
    const noData = resumenParaRepartidor(pedido({ total: null, cliente: { mapa: 'https://maps.google.com.evil.invalid/', lat: null, lng: null } }));
    assert.match(noData, /Celular: No registrado/);
    assert.match(noData, /Ubicación:\nNo registrada/);
    assert.match(noData, /A cobrar: consultar importe/);
    assert.doesNotMatch(noData, /evil\.invalid|q=0,0/);
});

test('payment method appears only when collected and registered; delivery cost never changes the total', () => {
    assert.doesNotMatch(resumenParaRepartidor(pedido({ pago: 'transferencia' })), /Pago:/);
    for (const [pago, label] of [['efectivo', 'Efectivo'], ['transferencia', 'Transferencia'], ['pos', 'POS']]) {
        const text = resumenParaRepartidor(pedido({ pagado: true, pago }));
        assert.ok(text.includes('Pago: ' + label));
        assert.match(text, /A cobrar: 0 Gs — ya pagado/);
        assert.match(text, /Delivery: 6\.000 Gs/);
    }
    assert.doesNotMatch(resumenParaRepartidor(pedido({ pagado: true, pago: null })), /Pago:/);
    assert.doesNotMatch(resumenParaRepartidor(pedido({ pagado: true, pago: 'desconocido' })), /Pago:/);
    assert.doesNotMatch(resumenParaRepartidor(pedido({ tipo: 'retiro', costoDelivery: 0 })), /Delivery:/);
    assert.match(resumenParaRepartidor(pedido()), /A cobrar: 91\.000 Gs/);
});

test('only IA summary operation uses compact format; manual sharing and printed tickets stay unchanged', () => {
    const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    const mobile = read('mi-barrio-tpv-celular/index.html');
    assert.match(mobile, /resumenes\.push\(resumenParaRepartidor\(fresco\)\)/);
    for (const html of [mobile, read('panel_nuevo.html')]) {
        assert.match(html, /const texto = resumenDesdeTicket\(p, htmlTicket\(p, false\)\)/);
        assert.match(html, /function imprimirTicket\(p\)/);
    }
    assert.doesNotMatch(read('panel_nuevo.html'), /resumenParaRepartidor/);
});
