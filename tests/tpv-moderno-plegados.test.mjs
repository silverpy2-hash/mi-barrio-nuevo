import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../mi-barrio-tpv-celular/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../mi-barrio-tpv-celular/mobile.css', import.meta.url), 'utf8');

test('modern folded cards have fixed symmetric headers, without renumbering or opening details', () => {
    assert.match(html, /article\[data-abierto="0"\] \.pedido-head \{[^}]*height: 76px;/);
    assert.match(html, /article\[data-abierto="0"\] \.pedido-cliente \{[^}]*text-overflow: ellipsis;/);
    assert.match(html, /#lista:not\(:has\(> article\[data-abierto="1"\]\)\) \{[^}]*column-count: 2;/);
    assert.match(html, /#lista:not\(:has\(> article\[data-abierto="1"\]\)\) > article \{[^}]*break-inside: avoid;/);
    assert.ok(html.includes('${esc(numeroCorto(p))}'), 'keep the existing real order number');
    assert.match(html, /\.detalle-pedido:not\(\.hidden\)/, 'keep the existing hidden/open guard');
});

test('side panel contact list reserves room for three compact rows', () => {
    assert.match(css, /\.mbia-side-panel[^\n]*\.mbia-wa-list \{ max-height: 216px;/);
    assert.match(css, /\.mbia-side-panel[^\n]*\.mbia-wa-item \{[^}]*height: 68px;/);
});
