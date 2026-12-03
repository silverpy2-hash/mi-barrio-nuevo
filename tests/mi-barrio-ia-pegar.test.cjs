const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const composer = read('mi-barrio-ia-lab/whatsapp-compose.js');
const panel = read('mi-barrio-ia-lab/sidepanel.js');
const adapter = read('mi-barrio-ia-lab/assistant-frame.js');

function composerFixture() {
    const f = { name: 'Cliente de prueba', draft: '', commands: [], media: false, inserts: true };
    const header = { querySelector: () => ({ textContent: f.name }) };
    const anchor = { isConnected: true, id: 'false_test@lid_message', closest: () => null,
        getAttribute: () => anchor.id };
    const editor = { get innerText() { return f.draft; }, textContent: '', focus() { f.onFocus?.(); },
        getClientRects: () => [{}], closest: () => null, querySelector: () => f.media ? {} : null };
    const main = { querySelector: selector => selector === 'header' ? f.header : f.dialog ? {} : null,
        querySelectorAll: selector => selector === '[data-id]' ? f.anchors : f.editors,
        contains: node => f.anchors.includes(node) };
    Object.assign(f, { main, header, anchors: [anchor], editors: [editor], anchor, editor });
    const document = { visibilityState: 'visible', querySelector: () => f.main,
        createRange: () => ({ selectNodeContents(node) { assert.equal(node, editor); }, collapse() {} }),
        execCommand(...args) { f.commands.push(args); if (f.inserts) f.draft += args[0] === 'insertLineBreak' ? '\n' : args[2]; return f.inserts; } };
    const window = { getSelection: () => ({ removeAllRanges() {}, addRange() {} }) };
    let token = 0;
    vm.runInNewContext(composer, { window, document, crypto: { randomUUID: () => 'token-' + ++token } });
    Object.assign(f, { api: window.MBIAWhatsAppComposer, document });
    f.token = f.api.capture().token;
    return f;
}

test('paste inserts exact multiline plain text once, without any send action', () => {
    const f = composerFixture();
    const text = '🍕 Tu pedido\nTotal: 91.000 Gs\n25 minutos 😊';
    assert.equal(f.api.paste(f.token, text).ok, true);
    assert.equal(f.draft, text);
    assert.deepEqual(f.commands, [['insertText', false, '🍕 Tu pedido'], ['insertLineBreak', false],
        ['insertText', false, 'Total: 91.000 Gs'], ['insertLineBreak', false], ['insertText', false, '25 minutos 😊']]);
    assert.match(f.api.paste(f.token, text).error, /borrador/);
    assert.equal(f.commands.length, 5);
    assert.doesNotMatch(composer, /\.click\(|KeyboardEvent|dispatchEvent|fetch\(|XMLHttpRequest|setInterval|MutationObserver|innerHTML\s*=/);
});

test('an existing draft, emoji or attachment is never replaced', () => {
    for (const configure of [f => { f.draft = 'Ya estoy escribiendo'; }, f => { f.media = true; }, f => { f.dialog = true; }]) {
        const f = composerFixture(); configure(f);
        assert.ok(f.api.paste(f.token, 'Respuesta').error);
        assert.equal(f.commands.length, 0);
    }
});

test('changed chats, reused names, hidden tabs and changed message nodes fail closed', () => {
    for (const change of [
        f => { f.name = 'Otro cliente'; },
        f => { f.header = { querySelector: () => ({ textContent: f.name }) }; },
        f => { f.main = {}; },
        f => { f.anchor.isConnected = false; },
        f => { f.anchor.id = 'false_other@lid_other'; },
        f => { f.anchors = []; },
        f => { f.document.visibilityState = 'hidden'; },
        f => { f.token = 'otro-token'; },
    ]) {
        const f = composerFixture(); change(f);
        assert.match(f.api.paste(f.token, 'Respuesta').error, /chat|verificarlo/);
        assert.equal(f.commands.length, 0);
    }
});

test('missing identity, expired captures, ambiguous editors and focus races never insert', () => {
    const f = composerFixture();
    const old = f.token;
    f.token = f.api.capture().token;
    assert.ok(f.api.paste(old, 'Anterior').error);
    f.anchors = [];
    assert.ok(f.api.capture().error);
    assert.ok(f.api.paste(f.token, 'Respuesta').error);
    for (const configure of [
        f => { f.editors = []; }, f => { f.editors = [f.editor, f.editor]; },
        f => { f.onFocus = () => { f.draft = 'Borrador recién escrito'; }; },
        f => { f.onFocus = () => { f.anchor.id = 'otro'; }; },
    ]) {
        const race = composerFixture(); configure(race);
        assert.ok(race.api.paste(race.token, 'Respuesta').error);
        assert.equal(race.commands.length, 0);
    }
});

test('unsupported editing and failed insertions report errors without automatic retry', () => {
    const f = composerFixture();
    f.inserts = false;
    assert.match(f.api.paste(f.token, 'Respuesta').error, /Revisá el borrador/);
    assert.equal(f.commands.length, 1);
    f.document.execCommand = undefined;
    assert.match(f.api.paste(f.token, 'Respuesta').error, /Copiar respuesta/);
    for (const text of ['', ' ', null, 'x'.repeat(12001)]) assert.ok(f.api.paste(f.token, text).error);
    assert.equal(f.commands.length, 1);
});

function panelFixture() {
    const f = { calls: [], posts: [], listeners: new Set(), nodes: new Map(), active: { id: 4, url: 'https://web.whatsapp.com/' } };
    const node = id => {
        if (!f.nodes.has(id)) f.nodes.set(id, { dataset: {}, handlers: {}, contentWindow: { postMessage(data) { f.posts.push(data); } }, addEventListener(name, fn) { this.handlers[name] = fn; } });
        return f.nodes.get(id);
    };
    const chrome = { runtime: { id: 'extension-id', onMessage: { addListener(fn) { f.receive = fn; } } },
        tabs: { query: async () => { if (f.query) return f.query(); return [f.active]; } },
        scripting: { executeScript: async args => { f.calls.push(args); return [{ result: { ok: true, message: 'Pegado sin enviar' } }]; } } };
    f.chrome = chrome;
    f.context = vm.createContext({ chrome, URL, crypto: { randomUUID: () => 'new-channel' }, document: { getElementById: node },
        window: { addEventListener(type, fn) { if (type === 'message') f.listeners.add(fn); },
            removeEventListener(type, fn) { f.listeners.delete(fn); }, setTimeout() { return 1; }, clearTimeout() {} } });
    vm.runInContext(panel, f.context);
    vm.runInContext("frameReady = true; readVersion = 7; pasteChannel = 'channel'; pasteContext = { tabId: 4, token: 'token', readId: 7 };", f.context);
    f.sender = { id: 'extension-id', url: 'https://pedido-delivery.vercel.app/mi-barrio-tpv-celular/index.html?mbia_side_panel=1&mbia_lab=1' };
    f.request = (changes = {}, sender = f.sender) => {
        let resolve;
        const response = new Promise(done => { resolve = done; });
        const keep = f.receive({ type: 'mbia-paste-response', channel: 'channel', readId: 7, text: 'Respuesta', ...changes }, sender, resolve);
        return keep === true ? response : Promise.resolve(null);
    };
    return f;
}

test('successful Leer chat binds paste to that reading without exposing its DOM token to the website', async () => {
    const f = panelFixture();
    f.chrome.scripting.executeScript = async args => {
        if (args.files) { assert.ok(args.files.includes('whatsapp-compose.js')); return []; }
        if (args.args?.[0] === 30) return [{ result: { messages: [{ role: 'cliente', text: 'Una pizza' }], composerToken: 'bound-token' } }];
        f.calls.push(args);
        return [{ result: { ok: true } }];
    };
    const pending = f.nodes.get('read-chat').handlers.click();
    const clear = f.posts.at(-1);
    assert.equal(clear.type, 'mbia-side-panel-clear');
    for (const fn of [...f.listeners]) fn({ source: f.nodes.get('assistant').contentWindow,
        origin: 'https://pedido-delivery.vercel.app', data: { type: 'mbia-lab-clear-result', readId: clear.readId } });
    await pending;
    const imported = f.posts.at(-1);
    assert.equal(imported.type, 'mbia-lab-chat-data');
    assert.equal(imported.data.composerToken, undefined);
    assert.equal(imported.pasteChannel, 'new-channel');
    assert.equal((await f.request({ channel: imported.pasteChannel, readId: imported.readId })).ok, true);
    assert.equal(f.calls[0].args[0], 'bound-token');
});

test('only our content script and current reading channel may request an explicit paste', async () => {
    const f = panelFixture();
    for (const sender of [
        { ...f.sender, id: 'another-extension' }, { ...f.sender, url: 'https://evil.invalid/' },
        { ...f.sender, url: 'https://pedido-delivery.vercel.app/index.html' },
        { ...f.sender, url: 'https://pedido-delivery.vercel.app/mi-barrio-tpv-celular/index.html?mbia_side_panel=1' },
    ]) assert.equal(await f.request({}, sender), null);
    assert.equal(await f.request({ channel: 'other-panel' }), null);
    assert.equal(f.calls.length, 0);
    assert.equal((await f.request()).ok, true);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0].args)), ['token', 'Respuesta']);
    assert.equal(f.calls[0].target.tabId, 4);
});

test('switching tabs, stale reads, logout, clear and simultaneous clicks block writes', async () => {
    const f = panelFixture();
    f.active = { id: 5, url: 'https://web.whatsapp.com/' };
    assert.ok((await f.request()).error);
    assert.equal(f.calls.length, 0);
    f.active.id = 4;
    assert.ok((await f.request({ readId: 6 })).error);
    vm.runInContext('frameReady = false', f.context);
    assert.ok((await f.request()).error);
    vm.runInContext('frameReady = true', f.context);
    let release;
    f.query = () => new Promise(resolve => { release = resolve; });
    const pending = f.request();
    assert.ok((await f.request()).error);
    vm.runInContext('pasteContext = null; pasteChannel = null; readVersion++', f.context);
    release([f.active]);
    assert.ok((await pending).error);
    assert.equal(f.calls.length, 0);
});

test('button permits every IA text without a prior read or channel, pasting directly into the open chat', async () => {
    const nodes = new Map();
    const f = { requests: [] };
    const node = id => ({ id, handlers: {}, disabled: false, hidden: false, value: '',
        addEventListener(name, fn) { this.handlers[name] = fn; } });
    for (const id of ['mbia-copy', 'mbia-reply', 'mbia-reply-box', 'mbia-status', 'mbia-clear']) nodes.set(id, node(id));
    nodes.get('mbia-copy').className = 'mbia-btn';
    nodes.get('mbia-copy').insertAdjacentElement = (_, button) => nodes.set(button.id, button);
    nodes.get('mbia-status').dataset = {};
    nodes.get('mbia-reply').value = 'Respuesta editada 😊';
    const context = vm.createContext({ document: { getElementById: id => nodes.get(id), createElement: () => node('') },
        solicitarCanalPegado: async () => 'fresh-channel', sync() {},
        chrome: { runtime: { sendMessage: async request => { f.requests.push(request); return { ok: true, message: 'Pegado, sin enviar' }; } } } });
    const source = adapter.slice(adapter.indexOf('    function syncPasteButton('), adapter.indexOf("    let lastStatus ="));
    vm.runInContext("const isLab = true; let pasteChannel = null, summaryPasteChannel = null, activeReadId = null, pastePending = false, lastStatus = '';" + source + '\nsyncPasteButton()', context);
    const button = nodes.get('mbia-paste-whatsapp');
    assert.equal(button.textContent, 'Pegar en WhatsApp');
    assert.equal(button.disabled, false, 'channel setup must not silently lock an otherwise copyable text');
    assert.equal(nodes.get('mbia-copy').className, 'mbia-btn');
    await button.handlers.click({ isTrusted: false });
    assert.equal(f.requests.length, 0);
    await button.handlers.click({ isTrusted: true });
    assert.equal(f.requests[0].text, 'Respuesta editada 😊');
    nodes.get('mbia-reply').readOnly = true;
    vm.runInContext('syncPasteButton()', context);
    assert.equal(button.disabled, false);
    await button.handlers.click({ isTrusted: true });
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1].summary, true);
    assert.equal(f.requests[1].channel, 'fresh-channel');
    assert.equal(f.requests[0].summary, true, 'ordinary replies and summaries use the same open-chat route');
    nodes.get('mbia-reply').readOnly = false;
    nodes.get('mbia-clear').handlers.click();
    assert.equal(button.disabled, false, 'lack of a reading is not a text-type restriction');
    nodes.get('mbia-reply').value = '';
    vm.runInContext('syncPasteButton()', context);
    assert.equal(button.disabled, true);
});

test('all IA text pastes in the active chat without Leer chat, dialogs or automatic sending', async () => {
        const f = panelFixture();
        vm.runInContext("pasteContext = null; pasteChannel = null; summaryPasteChannel = 'summary-channel';", f.context);
        let inserted = 0;
        f.context.window.confirm = () => assert.fail('Pasting must not open a confirmation dialog');
        f.chrome.scripting.executeScript = async args => {
            if (args.files) return [];
            if (!args.args) return [{ result: { token: 'recipient-token', name: 'Delivery de prueba' } }];
            inserted++;
            assert.equal(args.args[0], 'recipient-token');
            return [{ result: { ok: true } }];
        };
        const result = await f.request({ summary: true, channel: 'summary-channel', readId: null });
        assert.equal(inserted, 1);
        assert.equal(result.ok, true);
});

test('on-demand channel handshake works after a missed initial notification and cleans up its listener', async () => {
    const listeners = new Set(), timers = new Set();
    const parent = { postMessage(message) {
        for (const fn of [...listeners]) fn({ source: parent, origin: 'chrome-extension://fixture',
            data: { type: 'mbia-summary-paste-channel', channel: 'new-channel', requestId: message.requestId } });
    } };
    const context = vm.createContext({ extensionOrigin: 'chrome-extension://fixture', crypto: { randomUUID: () => 'request' },
        window: { parent, addEventListener(_, fn) { listeners.add(fn); }, removeEventListener(_, fn) { listeners.delete(fn); },
            setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); } } });
    vm.runInContext(adapter.slice(adapter.indexOf('    function solicitarCanalPegado('), adapter.indexOf('    function syncPasteButton(')), context);
    assert.equal(await vm.runInContext('solicitarCanalPegado()', context), 'new-channel');
    assert.equal(listeners.size, 0);
    assert.equal(timers.size, 0);
});
