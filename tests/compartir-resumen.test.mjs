import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compartirTextoResumen, esDispositivoMovil } from '../compartir-resumen.js';
import { parseOperacionesLocal } from '../mi-barrio-tpv-celular/ia-operaciones.js';

const texto = 'Pedido #25\nMuzza / Jamón · borde\nTOTAL: 68.000 Gs\nPendiente de cobro';
const pedidos = [
    { id: 'a', numero: 25, estado: 'nuevo', cliente: { nombre: 'Luján', celular: '595981123456' } },
    { id: 'b', numero: 26, estado: 'preparacion', mesa: 2, cliente: { nombre: 'Paola' } },
];

test('PC copies without native sharing, navigation or a WhatsApp tab', async () => {
    const copied = [];
    const result = await compartirTextoResumen(texto, { nav: { userAgent: 'Windows',
        clipboard: { writeText: async text => copied.push(text) }, share() { assert.fail('PC must copy'); } },
        win: { location: { assign() { assert.fail('No navigation'); } } } });
    assert.equal(result, 'copiado');
    assert.deepEqual(copied, [texto]);
});

test('mobile shares text only and user cancellation has no fallback', async () => {
    const shared = [], visited = [];
    const nav = { userAgent: 'Android', share: async data => shared.push(data) };
    const win = { location: { assign: url => visited.push(url) } };
    assert.equal(await compartirTextoResumen(texto, { nav, win }), 'compartido');
    assert.deepEqual(shared, [{ text: texto }]);
    nav.share = async () => { throw Object.assign(new Error('Cancel'), { name: 'AbortError' }); };
    assert.equal(await compartirTextoResumen(texto, { nav, win }), 'cancelado');
    assert.deepEqual(visited, []);
});

test('mobile fallback wa.me has no recipient and round-trips the encoded summary', async () => {
    for (const share of [undefined, async () => { throw new Error('Not supported'); }]) {
        const visited = [];
        assert.equal(await compartirTextoResumen(texto, { nav: { userAgent: 'iPhone', share },
            win: { location: { assign: url => visited.push(url) } } }), 'whatsapp');
        const url = new URL(visited[0]);
        assert.equal(url.origin + url.pathname, 'https://wa.me/');
        assert.equal(url.searchParams.get('text'), texto);
    }
});

test('desktop clipboard failure offers copy without opening WhatsApp', async () => {
    const prompts = [];
    let removed = false, focused = false;
    const input = { style: {}, select() {}, remove() { removed = true; } };
    const doc = { activeElement: { focus() { focused = true; } }, createElement: () => input,
        body: { appendChild() {} }, execCommand: () => false };
    assert.equal(await compartirTextoResumen(texto, { nav: {}, doc,
        win: { prompt: (...args) => prompts.push(args) } }), 'manual');
    assert.equal(prompts[0][1], texto);
    assert.ok(removed && focused);
    assert.ok(esDispositivoMovil({ platform: 'MacIntel', maxTouchPoints: 5 }));
    assert.equal(esDispositivoMovil({ userAgent: 'Windows', maxTouchPoints: 10 }), false);
});

test('summary aliases and order references resolve locally without implying a payment', () => {
    for (const command of ['resumen 25', 'ticket resumido pedido 25', 'sacar resumen de Luján',
        'copiar pedido 25', 'pasar pedido 25', 'resumen 0981 123456', 'resumen +595 981 123456']) {
        assert.deepEqual(parseOperacionesLocal(command, pedidos), { operaciones: [{ tipo: 'resumen', ids: ['a'] }] }, command);
    }
    assert.deepEqual(parseOperacionesLocal('resumen mesa 2', pedidos), { operaciones: [{ tipo: 'resumen', ids: ['b'] }] });
});

test('client names saved with the order number resolve by name, with or without that number', () => {
    const clientes = [{ id: 'm', numero: 112, estado: 'nuevo', cliente: { nombre: 'Mario 34', celular: '595992657534' } }];
    for (const command of ['resumen mario', 'resumen mario34', 'resumen merio34', 'sacar resumen de mario',
        'copiar pedido mario']) {
        assert.deepEqual(parseOperacionesLocal(command, clientes), { operaciones: [{ tipo: 'resumen', ids: ['m'] }] }, command);
    }
    assert.match(parseOperacionesLocal('resumen pedro', clientes)?.pregunta || '', /pedido|nombre/i);
});

test('combined commands sequence mutation before summary and cash remains default', () => {
    for (const [command, tipo] of [['cobrar', 'cobrar'], ['entregar', 'entregado'], ['en camino', 'en_camino']]) {
        const result = parseOperacionesLocal(`${command} y resumen pedido 25`, pedidos);
        assert.equal(result.operaciones[0].tipo, tipo);
        assert.equal(result.operaciones[1].tipo, 'resumen');
        assert.deepEqual(result.operaciones[0].ids, ['a']);
        if (tipo === 'cobrar') assert.equal(result.operaciones[0].metodo, 'efectivo');
    }
    assert.equal(parseOperacionesLocal('cobrar por transferencia y resumen 25', pedidos).operaciones[0].metodo, 'transferencia');
});

test('ambiguous, missing, negated or conflicting summaries ask locally and do not mutate', () => {
    const duplicados = [...pedidos, { ...pedidos[0], id: 'c', numero: 27 }];
    for (const command of ['resumen Luján', 'cobrar y resumen Luján', 'resumen 0981 123456']) {
        assert.match(parseOperacionesLocal(command, duplicados).pregunta, /número/);
    }
    for (const command of ['resumen', 'resumen 999', 'no cobrar y resumen 25',
        'cobrar pedido 25 y resumen pedido 26', 'cancelar y resumen 25']) {
        assert.ok(parseOperacionesLocal(command, pedidos)?.pregunta, command);
    }
});

test('both TPVs reuse the ticket generator and show share even without a phone', () => {
    for (const file of ['panel_nuevo.html', 'mi-barrio-tpv-celular/index.html']) {
        const html = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
        assert.match(html, /import \{ resumenDesdeTicket, compartirTextoResumen(?:, resumenParaRepartidor)? \} from/);
        assert.match(html, /resumenDesdeTicket\(p, htmlTicket\(p, false\)\)/);
        const contact = html.slice(html.indexOf('<div class="pedido-cabecera'), html.indexOf('<div class="pedido-total', html.indexOf('<div class="pedido-cabecera')));
        assert.ok(contact.indexOf("` : ''}") < contact.indexOf('data-accion="compartir-resumen"'));
        assert.match(contact, /📞 Llamar[\s\S]*💬 WhatsApp[\s\S]*Compartir resumen/);
    }
});
