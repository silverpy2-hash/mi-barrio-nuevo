import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { detectarConsultaNegocio, responderConsultaNegocio, cargarDatosNegocio } from '../mi-barrio-tpv-celular/ia-negocio.js';
const M = createRequire(import.meta.url)('../comercial/motor.js');
const now = Date.parse('2026-12-01T04:00:00Z'); // 01:00 Paraguay: previous business day.
const cfg = M.defaults();
const record = (id, fields = {}) => ({ pedidoId: id, jornada: '2026-11-30', estado: 'entregado', total: 10000,
    pagado: true, pago: 'efectivo', cobradoMs: now, corte: 5, lineas: [], advertencias: [], meta: {}, ...fields });
const records = [record('paid'), record('owed', { pagado: false }), record('new', { estado: 'nuevo' }),
    record('cancelled', { estado: 'cancelado', pagado: false }), record('yesterday', { jornada: '2026-11-29', cobradoMs: null })];
const data = { cfg, records, pedidos: [{ id: 'a', numero: 1, estado: 'nuevo', total: 10000, pagado: true },
    { id: 'b', numero: 2, estado: 'entregado', total: 10000, pagado: false }], advertencias: [] };
const answer = (tipo, contexto = null) => responderConsultaNegocio({ tipo }, { M, now, cargarDatos: async () => structuredClone(data), contexto });

test('business questions are read-only, contextual, and do not intercept existing commands or customer orders', () => {
    for (const text of ['¿Cuánto vendimos hoy?', 'ventas de hoy']) assert.equal(detectarConsultaNegocio(text)?.tipo, 'ventas');
    assert.equal(detectarConsultaNegocio('¿Cómo está la caja?')?.tipo, 'caja');
    assert.equal(detectarConsultaNegocio('¿Qué falta entregar?')?.tipo, 'entregas');
    assert.equal(detectarConsultaNegocio('¿Qué pedidos siguen sin cobrar?')?.tipo, 'deuda');
    assert.equal(detectarConsultaNegocio('¿Y de eso cuánto fue efectivo?', { tipo: 'ventas', jornada: '2026-11-30' })?.tipo, 'efectivo');
    assert.equal(detectarConsultaNegocio('¿Y de eso cuánto fue efectivo?')?.tipo, 'aclarar');
    for (const text of ['cobrar pedido 25', 'entregar mesa 2', 'resumen 83', 'una pizza grande en efectivo', 'cerrar caja']) {
        assert.equal(detectarConsultaNegocio(text), null, text);
    }
    assert.equal(detectarConsultaNegocio('¿Cuánto vendimos ayer?')?.tipo, 'periodo');
    assert.equal(detectarConsultaNegocio('ventas de hoy y cobrar pedido 25')?.tipo, 'aclarar');
});

test('sales follow existing delivered-only rule including closed snapshots, not advances; no mutations', async () => {
    const before = JSON.stringify(data);
    const result = await answer('ventas');
    assert.match(result.texto, /2026-11-30/);
    assert.match(result.texto, /Ventas entregadas: 20[.,]000 Gs/);
    assert.match(result.texto, /Cobrado de esas ventas: 10[.,]000 Gs/);
    assert.match(result.texto, /Pendiente de esas ventas: 10[.,]000 Gs/);
    assert.equal(JSON.stringify(data), before);
    assert.equal(result.contexto.tipo, 'ventas');
});

test('cash is collections by payment date, not sales, and never claims counted physical cash', async () => {
    const result = await answer('caja');
    assert.match(result.texto, /Cobros registrados: 20[.,]000 Gs/);
    assert.match(result.texto, /Efectivo: 20[.,]000 Gs/);
    assert.match(result.texto, /no es un arqueo/i);
});

test('followup cash preserves sales scope and refuses silently switching business day', async () => {
    const result = await answer('efectivo', { tipo: 'ventas', jornada: '2026-11-30' });
    assert.match(result.texto, /10[.,]000 Gs/);
    const expired = await answer('efectivo', { tipo: 'ventas', jornada: '2026-11-29' });
    assert.match(expired.texto, /cambió la jornada/i);
});

test('delivery and unpaid lists are different and retain order numbers', async () => {
    const deliveries = await answer('entregas');
    assert.match(deliveries.texto, /#1/); assert.doesNotMatch(deliveries.texto, /#2/);
    const owed = await answer('deuda');
    assert.match(owed.texto, /#2/); assert.doesNotMatch(owed.texto, /#1/);
});

test('configuration cutoff is respected and unknown data never becomes a zero result', async () => {
    const result = await responderConsultaNegocio({ tipo: 'ventas' }, { M, now, cargarDatos: async () => ({ ...data, cfg: { ...cfg, corte: 0 } }) });
    assert.equal(result.contexto.jornada, '2026-12-01');
    await assert.rejects(() => responderConsultaNegocio({ tipo: 'ventas' }, { M, now, cargarDatos: async () => { throw Error('offline'); } }), /offline/);
    await assert.rejects(() => responderConsultaNegocio({ tipo: 'ventas' }, { M, now, cargarDatos: async () => ({ ...data, cfg: null }) }), /configuración/i);
});

test('reader includes closed snapshots once, overlays live orders, warns about legacy archive, never writes', async () => {
    const closed = record('closed', { id: 'closed', cierreId: 'close-1' });
    const live = { id: 'live', numero: 9, estado: 'entregado', total: 20000, pagado: false, creado: now };
    const collections = { pedidos: [{ id: 'closed', estado: 'archivado' }, live, { id: 'legacy', estado: 'archivado' }],
        comercial_pedidos: [closed, record('live', { id: 'live', total: 10000 })] };
    const before = JSON.stringify(collections);
    const result = await cargarDatosNegocio({ M, menu: {}, leerConfig: async () => cfg,
        leerPagina: async name => ({ rows: collections[name], more: false }) });
    assert.equal(result.records.length, 2);
    assert.equal(result.records.find(x => x.pedidoId === 'closed').estado, 'entregado');
    assert.equal(result.records.find(x => x.pedidoId === 'live').total, 20000);
    assert.equal(result.advertencias.length, 1);
    assert.equal(JSON.stringify(collections), before);
});

test('reader paginates with exact cursor and refuses incomplete histories or permission failures', async () => {
    const calls = [];
    const paged = await cargarDatosNegocio({ M, menu: {}, leerConfig: async () => cfg,
        leerPagina: async (name, cursor) => { calls.push([name, cursor]); return { rows: [], cursor: 'next', more: cursor === null }; } });
    assert.equal(paged.records.length, 0);
    assert.ok(calls.some(([name, cursor]) => name === 'pedidos' && cursor === 'next'));
    await assert.rejects(() => cargarDatosNegocio({ M, leerConfig: async () => cfg,
        leerPagina: async () => ({ rows: [], cursor: 'next', more: true }) }), /límite/);
    await assert.rejects(() => cargarDatosNegocio({ M, leerConfig: async () => cfg,
        leerPagina: async () => { throw Error('permission-denied'); } }), /permission-denied/);
});
