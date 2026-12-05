import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../mi-barrio-tpv-celular/index.html', import.meta.url), 'utf8');
const startup = html.slice(html.indexOf('const firebaseConfig ='), html.indexOf('const db = getFirestore(app);'));

test('TPV y extensión usan Auth persistente; nunca pasan la sesión a memoria', () => {
    assert.doesNotMatch(startup, /inMemoryPersistence|setPersistence|initializeAuth/);
    assert.match(html, /import \{ getAuth,.*firebase-auth\.js/);
    const calls = [];
    const open = embedded => {
        const self = {}, window = { self, top: embedded ? {} : self };
        vm.runInNewContext(startup, { window,
            initializeApp: (config, name = '[DEFAULT]') => ({ config, name }),
            getAuth: app => { calls.push(app); return {}; },
        });
        return calls.at(-1);
    };
    assert.equal(open(false).name, '[DEFAULT]', 'el panel conserva su sesión existente');
    assert.equal(open(true).name, 'mi-barrio-ia');
    assert.equal(open(true).name, 'mi-barrio-ia', 'reabrir IA reutiliza el mismo almacén');
    assert.equal(JSON.stringify(calls[0].config), JSON.stringify(calls[1].config), 'mismo proyecto y permisos de Firebase');
});

test('el panel de PC también conserva la persistencia predeterminada', () => {
    const panel = readFileSync(new URL('../panel_nuevo.html', import.meta.url), 'utf8');
    assert.match(panel, /const auth = getAuth\(app\)/);
    assert.doesNotMatch(panel, /inMemoryPersistence|browserSessionPersistence/);
});
