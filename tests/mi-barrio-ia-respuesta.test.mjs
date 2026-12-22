import test from 'node:test';
import assert from 'node:assert/strict';
import { crearRespuestaPedido } from '../mi-barrio-tpv-celular/ia-respuesta.js';

test('customer reply excludes internal notes without changing the order', () => {
    for (const tipo of ['delivery', 'retiro', 'local']) {
        const notas = 'Pregunta si alcanza con 100 mil para pagar; pide llegada en 25 a 30 min.';
        const draft = {
            listo: true, accion: 'pedido', tipo,
            cliente: { notas },
            pizzas: [{ tamano: 'mediano', sabores: ['Muzza'], borde: false, precio: 30000 }],
            extras: [], descuento: 0, envio: tipo === 'delivery' ? 6000 : 0,
            total: tipo === 'delivery' ? 36000 : 30000, pago: 'efectivo',
        };
        const before = structuredClone(draft);
        const menu = { tamanos: { mediano: { nombre: 'Pizza Mediana' } } };
        const reply = crearRespuestaPedido(draft, menu, 25);

        assert.doesNotMatch(reply, /Observaciones:/i);
        assert.equal(reply.includes(notas), false);
        assert.match(reply, /Pizza Mediana: Muzza/);
        assert.ok(reply.includes(`*Total: ${draft.total.toLocaleString('es-PY')} Gs*`));
        assert.match(reply, /Pago: Efectivo/);
        assert.match(reply, /25 minutos/);
        assert.deepEqual(draft, before, 'internal notes remain available in the order');
        assert.equal(crearRespuestaPedido({ ...draft, cliente: { notas: null } }, menu, 25), reply);
    }
});

test('transferencia: la respuesta incluye el alias y el titular del local', () => {
    const draft = {
        listo: true, accion: 'pedido', tipo: 'retiro',
        cliente: { notas: null },
        pizzas: [{ tamano: 'grande', sabores: ['Muzza'], borde: false, precio: 60000 }],
        extras: [], descuento: 0, envio: 0, total: 60000, pago: 'transferencia',
    };
    const menu = { tamanos: { grande: { nombre: 'Pizza Grande' } } };
    const reply = crearRespuestaPedido(draft, menu, 10);
    assert.match(reply, /Pago: Transferencia/);
    assert.match(reply, /Alias 5714284 . Silver Escobar/);
    const efectivo = crearRespuestaPedido({ ...draft, pago: 'efectivo' }, menu, 10);
    assert.doesNotMatch(efectivo, /5714284|Silver Escobar/);
});
