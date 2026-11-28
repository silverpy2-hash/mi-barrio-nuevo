import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
const base = new URL('../mi-barrio-ia-chrome/', import.meta.url);
const read = name => readFileSync(new URL(name, base), 'utf8');
const origin = 'https://pedido-delivery.vercel.app';
const extOrigin = 'chrome-extension://private-test';

test('manifest permits tab URL classification, not WhatsApp content or cookies', () => {
    const manifest = JSON.parse(read('manifest.json'));
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.permissions, ['sidePanel', 'tabs']);
    assert.deepEqual(manifest.host_permissions, [origin + '/*']);
    assert.deepEqual(manifest.content_scripts[0].matches, [origin + '/mi-barrio-tpv-celular/index.html*']);
    assert.equal(manifest.content_scripts[0].all_frames, true);
    assert.match(manifest.content_security_policy.extension_pages, /script-src 'self'/);
    for (const name of ['sidepanel.html', 'sidepanel.js', 'sidepanel.css', 'background.js', 'assistant-frame.js', 'icon.png']) {
        assert(existsSync(new URL(name, base)), name);
    }
    assert.doesNotMatch(read('assistant-frame.js'), /\.(value|innerText|textContent)\s*(?:\|\||\?\?|;)|fetch\s*\(|getIdToken|localStorage|navigator\.clipboard|clipboardData|querySelectorAll/);
});

function fixture({ embedded = true, optedIn = true, allowedAncestor = true } = {}) {
    const ids = new Map();
    const make = (id, hidden = false) => {
        const listeners = {};
        const classes = new Set(hidden ? ['hidden'] : []);
        const node = { id, hidden: false, listeners, children: [], classList: { contains: key => classes.has(key) },
            appendChild(child) { this.children.push(child); if (child.id) ids.set(child.id, child); },
            addEventListener(name, callback) { listeners[name] = callback; },
            click() { this.clicks = (this.clicks || 0) + 1; this.onclick?.(); },
            show() { classes.delete('hidden'); }, hide() { classes.add('hidden'); },
        };
        if (id) ids.set(id, node);
        return node;
    };
    const doc = { createElement: () => make(''), head: make(''), body: make(''), getElementById: id => ids.get(id) };
    const panel = make('panel', true), modal = make('mbia-modal', true), manual = make('modal-nuevo', true);
    const fab = make('mbia-fab'), logout = make('btn-salir');
    fab.onclick = () => modal.show();
    const messages = [], timers = [], windowEvents = {};
    const win = { parent: { postMessage: (message, target) => messages.push({ message, target }) },
        setTimeout: callback => timers.push(callback),
        addEventListener(name, callback) { windowEvents[name] = callback; } };
    if (!embedded) win.parent = win;
    let sync, observing = false;
    const context = { window: win, document: doc, URL,
        location: { href: origin + '/mi-barrio-tpv-celular/index.html' + (optedIn ? '?mbia_side_panel=1' : ''), ancestorOrigins: [allowedAncestor ? extOrigin : 'https://other.example'] },
        chrome: { runtime: { getURL: () => extOrigin + '/' } },
        MutationObserver: class { constructor(callback) { sync = callback; } observe() { observing = true; } disconnect() {} },
    };
    vm.runInNewContext(read('assistant-frame.js'), context);
    return { ids, panel, modal, manual, fab, logout, messages, timers, win, windowEvents, sync, get observing() { return observing; } };
}

test('adapter is inert in normal TPV, unrelated frames and unmarked URLs', () => {
    for (const options of [{ embedded: false }, { optedIn: false }, { allowedAncestor: false }]) {
        const f = fixture(options);
        assert.equal(f.observing, false);
        assert.equal(f.messages.length, 0);
        assert.equal(f.ids.has('mbia-extension-session'), false);
    }
});

test('login, assistant opening, manual editing and logout delegate to existing controls', () => {
    const f = fixture();
    assert.equal(f.messages.at(-1).message.status, 'login');
    assert.equal(f.fab.clicks, undefined);
    f.panel.show(); f.sync();
    assert.equal(f.fab.clicks, 1);
    assert.equal(f.messages.at(-1).message.status, 'ready');
    assert.equal(f.messages.at(-1).target, extOrigin);
    f.modal.hide(); f.manual.show(); f.sync();
    assert.equal(f.fab.clicks, 1, 'never reopen over the manual form');
    f.manual.hide(); f.sync();
    assert.equal(f.fab.clicks, 2);
    f.ids.get('mbia-extension-session').children[0].listeners.click();
    assert.equal(f.logout.clicks, 1, 'session exit delegates to the existing TPV button');
    f.panel.hide(); f.sync();
    assert.equal(f.messages.at(-1).message.status, 'login');
    assert.equal(f.ids.get('mbia-extension-session').hidden, true);
    assert(f.messages.every(({ message }) => Object.keys(message).sort().join(',') === 'status,type'));
});

test('Limpiar is the only parent command accepted by the TPV iframe', () => {
    const f = fixture();
    const clear = { clicks: 0, click() { this.clicks++; } };
    f.ids.set('mbia-clear', clear);
    const send = (source, origin, type) => f.windowEvents.message({ source, origin, data: { type } });
    send({}, extOrigin, 'mbia-side-panel-clear');
    send(f.win.parent, origin, 'mbia-side-panel-clear');
    send(f.win.parent, extOrigin, 'mbia-side-panel-save');
    assert.equal(clear.clicks, 0);
    send(f.win.parent, extOrigin, 'mbia-side-panel-clear');
    assert.equal(clear.clicks, 1);
});

test('side panel accepts only enum statuses from the exact owned iframe', () => {
    const events = {};
    const frame = { contentWindow: {}, src: origin + '/mi-barrio-tpv-celular/index.html?mbia_side_panel=1' };
    const status = { textContent: 'initial', dataset: {} }, reload = { addEventListener() {} }, clear = { addEventListener() {} };
    vm.runInNewContext(read('sidepanel.js'), {
        document: { getElementById: id => ({ assistant: frame, status, reload, clear })[id] },
        window: { addEventListener: (event, callback) => { events[event] = callback; }, setTimeout() {}, confirm: () => false },
    });
    const message = (o = origin, source = frame.contentWindow, value = 'ready') => events.message({
        origin: o, source, data: { type: 'mbia-side-panel-status', status: value },
    });
    message('https://web.whatsapp.com'); message(origin, {}); message(origin, frame.contentWindow, '__proto__');
    assert.equal(status.textContent, 'initial');
    message();
    assert.equal(status.textContent, '');
    assert.equal(status.hidden, true);
});

test('panel is disabled globally and enabled only on exact HTTPS WhatsApp origin', async () => {
    const calls = [], callbacks = [], events = {};
    const options = [];
    const context = { console, URL,
        chrome: { sidePanel: {
            setPanelBehavior: async value => { calls.push(value); },
            setOptions: async value => { options.push(value); },
        }, tabs: {
            query: async () => [{ id: 1, url: 'https://web.whatsapp.com/' }, { id: 2, url: 'https://other.example/' }],
            get: async id => ({ id, url: 'https://other.example/' }),
            onUpdated: { addListener: f => { events.updated = f; } },
            onActivated: { addListener: f => { events.activated = f; } },
        }, runtime: { onInstalled: { addListener: f => callbacks.push(f) }, onStartup: { addListener: f => callbacks.push(f) } } },
    };
    vm.runInNewContext(read('background.js'), context);
    await context.configurePanel();
    assert.equal(callbacks.length, 2);
    assert.equal(calls[0].openPanelOnActionClick, true);
    assert(options.some(o => !('tabId' in o) && o.enabled === false));
    assert(options.some(o => o.tabId === 1 && o.enabled === true));
    assert(options.some(o => o.tabId === 2 && o.enabled === false));
    for (const url of ['https://web.whatsapp.com.evil.example/', 'http://web.whatsapp.com/', 'chrome://extensions/', 'https://pedido-delivery.vercel.app/']) {
        assert.equal(context.isWhatsApp(url), false);
    }
    events.updated(1, { url: 'https://other.example/' }, {});
    assert.equal(options.at(-1).enabled, false);
    await events.activated({ tabId: 1 });
    assert.equal(options.at(-1).enabled, false);
});
