import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import { prepararPanelLateral } from '../mi-barrio-tpv-celular/ia.js';

const base = new URL('../mi-barrio-ia-chrome/', import.meta.url);
const read = name => readFileSync(new URL(name, base), 'utf8');

test('manifest keeps only sidePanel permission, with no site access or injection', () => {
    const manifest = JSON.parse(read('manifest.json'));
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.version, '1.1.3');
    assert.deepEqual(manifest.permissions, ['sidePanel']);
    for (const key of ['host_permissions', 'optional_host_permissions', 'optional_permissions',
        'content_scripts', 'externally_connectable', 'web_accessible_resources']) {
        assert.equal(manifest[key], undefined, key);
    }
    assert.doesNotMatch(JSON.stringify(manifest), /web\.whatsapp\.com|<all_urls>|https?:\/\/\*/);
    assert.match(manifest.content_security_policy.extension_pages, /script-src 'self'/);
    assert.match(manifest.content_security_policy.extension_pages, /frame-src https:\/\/pedido-delivery\.vercel\.app;/);
    assert.equal(existsSync(new URL('assistant-frame.js', base)), false);
    for (const name of readdirSync(base).filter(name => /\.(js|html|json)$/.test(name))) {
        assert.doesNotMatch(read(name), /chrome\.(scripting|cookies|debugger|webRequest|storage)\b|executeScript|postMessage|contentWindow|BEGIN .*PRIVATE KEY|sk-ant-/, name);
        // background.js usa chrome.tabs para habilitar/deshabilitar el sidePanel solo en WhatsApp Web
        // (sin content_scripts, sin host_permissions, sin inyección/lectura de DOM)
    }
});

test('background enables the native panel only on WhatsApp Web tabs', async () => {
    const tabs = new Map();
    tabs.set(1, { id: 1, url: 'https://web.whatsapp.com/' });
    tabs.set(2, { id: 2, url: 'https://example.com' });
    const calls = [], options = [], callbacks = [];
    const context = { console, chrome: {
        sidePanel: {
            setOptions: async value => options.push(value),
            setPanelBehavior: async value => calls.push(value),
        },
        tabs: {
            get: async tabId => tabs.get(tabId) || null,
            onActivated: { addListener: fn => callbacks.push({ type: 'activated', fn }) },
            onUpdated: { addListener: fn => callbacks.push({ type: 'updated', fn }) },
        },
        runtime: {
            onInstalled: { addListener: fn => callbacks.push({ type: 'installed', fn }) },
            onStartup: { addListener: fn => callbacks.push({ type: 'startup', fn }) },
        },
    } };
    vm.runInNewContext(read('background.js'), context);
    // Initial configurePanel
    await context.configurePanel();
    // Find installed/startup callbacks
    const installed = callbacks.find(c => c.type === 'installed')?.fn;
    const startup = callbacks.find(c => c.type === 'startup')?.fn;
    if (installed) await installed();
    if (startup) await startup();
    // Should have setPanelBehavior called
    assert(calls.length >= 1);
    assert(calls.every(value => value.openPanelOnActionClick === true));
    // Simulate tab activation on WhatsApp
    const activated = callbacks.find(c => c.type === 'activated')?.fn;
    if (activated) await activated({ tabId: 1 });
    // Simulate tab activation on non-WhatsApp
    if (activated) await activated({ tabId: 2 });
    // Check options were called with correct tabId and enabled values
    const whatsAppOption = options.find(o => o.tabId === 1);
    const otherOption = options.find(o => o.tabId === 2);
    assert.ok(whatsAppOption, 'debe llamar setOptions para pestaña WhatsApp');
    assert.equal(whatsAppOption.enabled, true);
    assert.equal(whatsAppOption.path, 'sidepanel.html');
    assert.ok(otherOption, 'debe llamar setOptions para pestaña no-WhatsApp');
    assert.equal(otherOption.enabled, false);
    assert.equal(otherOption.path, 'sidepanel.html');
});

function fixture({ embedded = true, optedIn = true, ancestor = 'chrome-extension://test', lab = false } = {}) {
    const ids = new Map(), events = {};
    const make = (id, hidden = false) => {
        const classes = new Set(hidden ? ['hidden'] : []);
        const node = { id, hidden: false, children: [], listeners: {},
            classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) },
            appendChild(child) { this.children.push(child); if (child.id) ids.set(child.id, child); },
            addEventListener(name, fn) { this.listeners[name] = fn; },
            remove() {}, click() { this.clicks = (this.clicks || 0) + 1; this.onclick?.(); },
            show() { classes.delete('hidden'); }, hide() { classes.add('hidden'); },
        };
        if (id) ids.set(id, node);
        return node;
    };
    const doc = { body: make('body'), createElement: () => make(''), getElementById: id => ids.get(id) };
    const panel = make('panel', true), modal = make('mbia-modal', true), manual = make('modal-nuevo', true);
    const fab = make('mbia-fab'), logout = make('btn-salir');
    const toolbar = make('toolbar'), refreshParent = make('inbox-head');
    const clear = make('mbia-clear'), refresh = make('mbia-wa-refresh');
    clear.parentElement = toolbar;
    refresh.parentElement = refreshParent;
    fab.onclick = () => modal.show();
    let sync, observing = false, disconnected = false;
    const win = {
        parent: {},
        location: { search: optedIn ? '?mbia_side_panel=1' + (lab ? '&mbia_lab=1' : '&mbia_api_panel=1') : '', ancestorOrigins: [ancestor] },
        addEventListener(name, fn) { events[name] = fn; },
        MutationObserver: class {
            constructor(fn) { sync = fn; }
            observe() { observing = true; }
            disconnect() { disconnected = true; }
        },
    };
    if (!embedded) win.parent = win;
    const destroy = prepararPanelLateral(doc, win);
    return { ids, doc, panel, modal, manual, fab, logout, toolbar, refreshParent, refresh, events, sync, destroy,
        get observing() { return observing; }, get disconnected() { return disconnected; } };
}

test('website layout is inert in normal TPV, LAB and unrelated frames', () => {
    for (const options of [{ embedded: false }, { optedIn: false }, { ancestor: 'https://other.example' }, { lab: true }]) {
        const f = fixture(options);
        assert.equal(f.observing, false);
        assert.equal(f.destroy, null);
    }
});

test('website reuses login, assistant, editing and logout without extension injection', () => {
    const f = fixture();
    assert.equal(f.observing, true);
    assert(f.toolbar.children.includes(f.refresh), 'existing refresh button moves next to Limpiar');
    assert.equal(f.fab.clicks, undefined);
    assert(f.doc.body.classList.contains('mbia-side-panel'));
    f.panel.show(); f.sync();
    assert.equal(f.fab.clicks, 1);
    assert.equal(f.ids.get('mbia-side-session').hidden, false);
    f.modal.hide(); f.manual.show(); f.sync();
    assert.equal(f.fab.clicks, 1, 'do not reopen over the existing edit form');
    f.manual.hide(); f.sync();
    assert.equal(f.fab.clicks, 2);
    f.ids.get('mbia-side-session').children[0].listeners.click();
    assert.equal(f.logout.clicks, 1);
    f.panel.hide(); f.sync();
    assert.equal(f.ids.get('mbia-side-session').hidden, true);
    f.destroy();
    assert(f.refreshParent.children.includes(f.refresh), 'destroy restores the original control');
    assert.equal(f.disconnected, true);
});

test('extension reload controls only its own iframe; no message or tab listeners', () => {
    const events = {}, timers = [];
    const frame = { src: 'https://pedido-delivery.vercel.app/mi-barrio-tpv-celular/index.html?mbia_side_panel=1&mbia_api_panel=1',
        addEventListener: (name, fn) => { events[name] = fn; } };
    const status = { hidden: true, dataset: {} };
    const reload = { addEventListener: (name, fn) => { events.reload = fn; } };
    vm.runInNewContext(read('sidepanel.js'), {
        document: { getElementById: id => ({ assistant: frame, status, reload })[id] },
        window: { confirm: () => true, setTimeout: fn => timers.push(fn) },
    });
    events.reload();
    assert.equal(status.hidden, false);
    events.load();
    assert.equal(status.hidden, true);
    timers.forEach(fn => fn());
    assert.equal(status.dataset.error, 'false');
    const html = read('sidepanel.html');
    assert.match(html, /mbia_api_panel=1/);
    assert.doesNotMatch(html, /mbia_lab|assistant-frame|whatsapp-reader|whatsapp-compose/);
});
