import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const panel = read('panel_nuevo.html');
const mobile = read('mi-barrio-tpv-celular/index.html');
const start = panel.indexOf('function encolarComandasPendientes()');
const end = panel.indexOf('async function procesarColaTickets()', start);
const source = panel.slice(start, end);

function printer(store) {
    const printed = [], errors = [];
    let lock = Promise.resolve();
    const runTransaction = (_db, fn) => {
        const task = lock.then(async () => {
            const writes = [];
            const result = await fn({
                get: async id => ({ exists: () => store.has(id), data: () => ({ ...store.get(id) }) }),
                update: (id, data) => writes.push([id, data]),
            });
            for (const [id, data] of writes) store.set(id, { ...store.get(id), ...data });
            return result;
        });
        lock = task.catch(() => {});
        return task;
    };
    return {
        printed, errors,
        pc(vistos = null, autoImprimir = true) {
            const ctx = {
                Date, Set, Map, vistos, autoImprimir, esDelivery: false, esCamarero: false,
                pedidos: [...store].map(([id, p]) => ({ id, ...p })),
                colaComanda: new Map(), procesandoComandas: false,
                db: {}, doc: (_db, _collection, id) => id, runTransaction,
                mostrarError: message => errors.push(message),
                imprimirComandaAuto: p => printed.push(p.id),
                setTimeout() {},
            };
            vm.createContext(ctx);
            vm.runInContext(source, ctx);
            return ctx;
        },
    };
}

test('IA requests printing through existing comandaImpresa field; mobile printing remains off', () => {
    assert.match(mobile, /if \(n\.comandaPendienteIA\) datos\.comandaImpresa = false;/);
    assert.match(mobile, /nuevo\.comandaPendienteIA = true;/);
    assert.match(mobile, /nuevo\.comandaPendienteIA = false;/);
    assert.match(mobile, /let autoImprimir = false;/);
    assert.match(mobile, /if \(!mobileAutoPrintAllowed\(\) \|\| !autoImprimir \|\| esDelivery\) \{ colaComanda\.clear\(\); return; \}/);
    const saved = mobile.slice(mobile.indexOf('const datos = {', mobile.indexOf('async function guardarNuevo()')), mobile.indexOf("const ref = doc(collection(db, 'pedidos'));", mobile.indexOf('async function guardarNuevo()')));
    assert.match(saved, /origen: 'panel'/);
    assert.match(saved, /estado: n\.entrada/);
    assert.doesNotMatch(saved, /comandaImpresa\s*[:=]\s*true/);
});

test('initial snapshot recovers explicit pending IA orders, not historical web orders', async () => {
    const engine = printer(new Map([
        ['ia', { estado: 'nuevo', numero: 12, origen: 'panel', comandaImpresa: false }],
        ['old-web', { estado: 'nuevo', numero: 11, origen: 'web' }],
        ['done', { estado: 'nuevo', numero: 10, comandaImpresa: true }],
    ]));
    const pc = engine.pc();
    pc.encolarComandasPendientes();
    assert.deepEqual([...pc.colaComanda.keys()], ['ia']);
    await pc.procesarColaComandas();
    assert.deepEqual(engine.printed, ['ia']);
});

test('new web orders still enter the same queue without an explicit pending flag', async () => {
    const engine = printer(new Map([['web', { estado: 'nuevo', numero: 13, origen: 'web' }]]));
    const pc = engine.pc(new Set());
    pc.encolarComandasPendientes();
    await pc.procesarColaComandas();
    assert.deepEqual(engine.printed, ['web']);
});

test('two PCs and repeated snapshots share one transactional claim', async () => {
    const store = new Map([['ia', { estado: 'nuevo', numero: 14, comandaImpresa: false }]]);
    const engine = printer(store);
    const pcs = [engine.pc(), engine.pc()];
    pcs.forEach(pc => pc.encolarComandasPendientes());
    await Promise.all(pcs.map(pc => pc.procesarColaComandas()));
    pcs.forEach(pc => pc.encolarComandasPendientes());
    await Promise.all(pcs.map(pc => pc.procesarColaComandas()));
    assert.equal(store.get('ia').comandaImpresa, true);
    assert.deepEqual(engine.printed, ['ia']);
});

test('Auto OFF preserves pending claim for later ON; canceled latest document is not printed', async () => {
    const store = new Map([['ia', { estado: 'nuevo', numero: 15, comandaImpresa: false }]]);
    const engine = printer(store);
    const pc = engine.pc(new Set(['ia']), false);
    pc.encolarComandasPendientes(); await pc.procesarColaComandas();
    assert.deepEqual(engine.printed, []);
    assert.equal(store.get('ia').comandaImpresa, false);
    pc.autoImprimir = true;
    pc.encolarComandasPendientes();
    store.get('ia').estado = 'cancelado';
    await pc.procesarColaComandas();
    assert.deepEqual(engine.printed, []);
    assert.equal(store.get('ia').comandaImpresa, false);
});
