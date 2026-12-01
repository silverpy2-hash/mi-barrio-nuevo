import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const js = readFileSync(new URL('../mi-barrio-tpv-celular/ia.js', import.meta.url), 'utf8');
const start = js.indexOf("    input.addEventListener('keydown',");
const source = js.slice(start, js.indexOf('    if (Recognition)', start));

test('Enter interprets only in the extension; Shift+Enter and other fields are unchanged', () => {
    for (const [search, keys, expected] of [
        ['?mbia_side_panel=1', {}, 1],
        ['?mbia_side_panel=1&mbia_lab=1', {}, 1],
        ['?mbia_side_panel=1', { shiftKey: true }, 0],
        ['?mbia_side_panel=1', { altKey: true }, 0],
        ['?mbia_side_panel=1', { isComposing: true }, 0],
        ['?mbia_side_panel=1', { repeat: true }, 0],
        ['', {}, 0],
        ['', { ctrlKey: true }, 1],
        ['', { metaKey: true }, 1],
        ['?mbia_side_panel=1', { key: 'a' }, 0],
    ]) {
        let handler, calls = 0, prevented = 0;
        vm.runInNewContext(source, { URLSearchParams, win: { location: { search } },
            input: { addEventListener(name, fn) { assert.equal(name, 'keydown'); handler = fn; } },
            interpretar() { calls++; } });
        handler({ key: 'Enter', ...keys, preventDefault() { prevented++; } });
        assert.equal(calls, expected, JSON.stringify({ search, keys }));
        assert.equal(prevented, expected);
    }
});
