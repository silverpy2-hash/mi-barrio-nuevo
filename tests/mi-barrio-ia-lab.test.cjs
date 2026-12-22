const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const reader = read('mi-barrio-ia-lab/whatsapp-reader.js');
const adapter = read('mi-barrio-ia-lab/assistant-frame.js');
const panel = read('mi-barrio-ia-lab/sidepanel.js');
const ia = read('mi-barrio-tpv-celular/ia.js');

// Minimal DOM fixtures for the selectors actually used by the reader. No
// WhatsApp session, network, storage or customer conversations are involved.
class Element {
    constructor(tag = 'div', attrs = {}, text = '', children = []) {
        this.tag = tag;
        this.attrs = attrs;
        this.text = text;
        this.children = [];
        children.forEach(child => this.append(child));
    }
    append(child) { child.parent = this; this.children.push(child); return child; }
    get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
    get href() { return this.attrs.href; }
    getAttribute(name) { return this.attrs[name] ?? null; }
    contains(node) { return node === this || this.children.some(c => c.contains(node)); }
    matches(selectors) {
        return selectors.split(',').some(selector => {
            const tokens = selector.trim().split(/\s+(?![^\[]*\])/);
            const match = (node, index) => {
                if (!node || index < 0) return false;
                if (!simple(node, tokens[index])) return false;
                if (index === 0) return true;
                if (tokens[index - 1] === '>') return match(node.parent, index - 2);
                for (let p = node.parent; p; p = p.parent) if (match(p, index - 1)) return true;
                return false;
            };
            return match(this, tokens.length - 1);
        });
    }
    closest(selector) {
        for (let node = this; node; node = node.parent) if (node.matches(selector)) return node;
        return null;
    }
    querySelectorAll(selector) {
        const result = [];
        const visit = node => {
            for (const child of node.children) {
                if (child.matches(selector)) result.push(child);
                visit(child);
            }
        };
        visit(this);
        return result;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    cloneNode() { return new Element(this.tag, { ...this.attrs }, this.text, this.children.map(c => c.cloneNode(true))); }
    remove() { this.parent.children = this.parent.children.filter(c => c !== this); }
    compareDocumentPosition(other) {
        let root = this;
        while (root.parent) root = root.parent;
        const all = [];
        const visit = node => { all.push(node); node.children.forEach(visit); };
        visit(root);
        return all.indexOf(this) < all.indexOf(other) ? 4 : 2;
    }
}

function simple(node, selector) {
    const tag = selector.match(/^[\w-]+/);
    if (tag && tag[0] !== node.tag) return false;
    for (const token of selector.match(/\.[\w-]+|#[\w-]+|\[[^\]]+\]/g) || []) {
        if (token[0] === '.' && !(node.attrs.class || '').split(' ').includes(token.slice(1))) return false;
        if (token[0] === '#' && node.attrs.id !== token.slice(1)) return false;
        if (token[0] === '[') {
            const [, key, op, value] = token.match(/^\[([^=*\]]+)(?:(\*?=)"([^"]*)")?\]$/);
            const attr = node.attrs[key];
            if (attr === undefined || (op === '=' && attr !== value) || (op === '*=' && !attr.includes(value))) return false;
        }
    }
    return true;
}

function message(id, text, role = 'cliente', extra = []) {
    return new Element('div', { class: role === 'local' ? 'message-out' : 'message-in', 'data-id': `${role === 'local' ? 'true' : 'false'}_contact_${id}` }, '', [
        new Element('div', { 'data-testid': 'msg-container' }, '', [
            new Element('span', { class: 'selectable-text' }, text), ...extra
        ])
    ]);
}

function extract(children, title = 'Cliente prueba', phone = '', maxMessages = 30) {
    const header = new Element('header', {}, '', [
        new Element('span', { 'data-testid': 'conversation-info-header-chat-title' }, title),
        new Element('span', { 'data-testid': 'conversation-info-header-phone' }, phone)
    ]);
    const main = new Element('div', { id: 'main' }, '', [header,
        new Element('div', { 'data-testid': 'conversation-panel-messages', class: '_akbu' }, '', children)
    ]);
    const document = new Element('document', {}, '', [main]);
    const context = vm.createContext({ document, window: {}, URL, console });
    vm.runInContext(reader, context);
    return context.window.extractWhatsAppChat(maxMessages);
}

const summarySource = adapter.slice(adapter.indexOf('    function validMapLink('), adapter.indexOf('    const visible ='));
function summary(data, limit = 12000) {
    const context = vm.createContext({ data, limit, URL });
    return vm.runInContext(summarySource + '\nbuildChatSummary(data, limit)', context);
}

test('deduplicates wrappers and duplicate IDs BEFORE taking the last 30 in DOM order', () => {
    const nodes = Array.from({ length: 35 }, (_, i) => message(i, `pedido ${i}`, i % 2 ? 'local' : 'cliente'));
    nodes.push(message(34, 'pedido 34')); // rendered clone, same real message
    nodes.push(new Element('div', { class: '_ak9s' }, 'tail-inic-fast-forward'));
    const result = extract(nodes);
    assert.equal(result.loadedCount, 35);
    assert.equal(result.recoveredCount, 30);
    assert.deepEqual(Array.from(result.messages, m => m.text), Array.from({ length: 30 }, (_, i) => `pedido ${i + 5}`));
    assert.equal(result.messages[0].role, 'local');
    assert.equal(result.messages[1].role, 'cliente');
    assert.equal(result.contextLimited, true);
    assert.equal(extract(nodes, 'Cliente', '', 100).recoveredCount, 30);
});

test('recovers 22 messages and sends readable context despite one unreadable audio message', () => {
    const nodes = Array.from({ length: 21 }, (_, i) => message(i, `m${i}`));
    nodes.splice(8, 0, message('media', '', 'cliente', [new Element('audio', { src: 'blob:fixture' })]));
    const result = extract(nodes);
    assert.equal(result.recoveredCount, 22);
    assert.equal(result.loadedCount, 22);
    assert.equal(result.contextLimited, false);
    const outgoing = summary(result);
    assert.equal(outgoing.error, undefined);
    assert.match(outgoing.summary, /C:"m0"/);
    assert.match(outgoing.summary, /C:"m20"/);
    assert.doesNotMatch(outgoing.message, /mensajes reales recuperados|cargados/);
    assert.match(outgoing.message, /Contexto parcial/);
});

test('has no viewport dependency; reads messages loaded by manual scroll', () => {
    const older = Array.from({ length: 8 }, (_, i) => message(i, `anterior ${i}`));
    const recent = Array.from({ length: 4 }, (_, i) => message(i + 8, `reciente ${i}`));
    assert.equal(extract(recent).recoveredCount, 4);
    const result = extract([...older, ...recent]);
    assert.equal(result.recoveredCount, 12);
    assert.equal(result.messages[0].text, 'anterior 0');
    assert.doesNotMatch(reader, /getBoundingClientRect|scrollIntoView|scrollTo|MutationObserver|setInterval/);
});

test('ignores decorations, quotes, reactions and metadata but retains an express customer time', () => {
    const node = message(1, 'Quiero a las 20:30', 'cliente', [
        new Element('svg', {}, 'tail-inic-fast-forward'),
        new Element('button', {}, 'reenviar'),
        new Element('div', { 'data-testid': 'reaction' }, '👍'),
        new Element('span', { 'data-testid': 'msg-meta' }, '18:15'),
        new Element('div', { 'data-testid': 'quoted-message' }, '', [new Element('span', { class: 'selectable-text' }, 'pedido viejo')])
    ]);
    const result = extract([node]);
    assert.equal(result.messages[0].text, 'Quiero a las 20:30');
    assert.equal(node.querySelector('svg').textContent, 'tail-inic-fast-forward'); // real DOM unchanged
    assert.equal(extract([new Element('div', { class: '_ak9s' }, 'tail-inic-fast-forward')]).recoveredCount, 0);
});

test('fallback text excludes icon titles and a metadata time without changing the original DOM', () => {
    const node = new Element('div', { class: 'message-in', 'data-id': 'false_contact_1' }, 'Una pizza a las 21:00\n', [
        new Element('svg', {}, 'tail-inic-fast-forward'),
        new Element('span', { class: '_ak8l' }, '12:00'),
        new Element('span', { 'data-icon': 'forward' }, 'forward'),
        new Element('span', { 'data-testid': 'msg-reaction' }, 'reacción'),
        new Element('button', {}, 'responder')
    ]);
    const result = extract([node]);
    assert.equal(result.messages[0].text, 'Una pizza a las 21:00');
    assert.match(node.textContent, /tail-inic-fast-forward/);
});

test('does not deduplicate genuinely distinct messages with the same text', () => {
    const result = extract([message(1, 'Otra pizza'), message(2, 'Otra pizza')]);
    assert.equal(result.recoveredCount, 2);
    assert.equal(result.loadedCount, 2);
});

test('a quoted message with bubble classes is not counted as another real message', () => {
    const quoted = message('old', 'pedido anterior', 'local');
    const current = message('new', 'Quiero una Carbonara', 'cliente', [
        new Element('div', { 'data-testid': 'quoted-message' }, '', [quoted])
    ]);
    const result = extract([current]);
    assert.equal(result.recoveredCount, 1);
    assert.equal(result.messages[0].text, 'Quiero una Carbonara');
    assert.equal(result.messages[0].role, 'cliente');
});

test('unreadable audio warns without blocking available-context interpretation', () => {
    const result = extract([message('audio', '', 'cliente', [new Element('audio', { src: 'blob:fixture' })])]);
    assert.equal(result.recoveredCount, 1);
    assert.equal(result.incomplete, true);
    const outgoing = summary(result);
    assert.equal(outgoing.error, undefined);
    assert.match(outgoing.message, /Contexto parcial/);
    assert.match(outgoing.summary, /Falta solicitud legible del cliente/);
    assert.doesNotMatch(outgoing.summary, /Mensaje multimedia sin texto legible/);
});

test('ignores image-only and catalog messages before counting the last 30 useful messages', () => {
    const nodes = Array.from({ length: 30 }, (_, i) => message(i, `pedido ${i}`));
    for (let i = 0; i < 35; i++) {
        nodes.push(message(`image-${i}`, '', 'local', [
            new Element('img', { src: 'blob:fixture' }),
            new Element('span', { 'data-testid': 'msg-time' }, '20:30')
        ]));
    }
    nodes.push(message('catalog', '', 'local', [
        new Element('div', { 'data-testid': 'product-message' }, '', [
            new Element('img', { src: 'blob:catalog' }),
            new Element('span', { class: 'selectable-text' }, 'Pizza promoción 50.000')
        ])
    ]));
    const result = extract(nodes);
    assert.equal(result.recoveredCount, 30);
    assert.equal(result.loadedCount, 30);
    assert.equal(result.contextLimited, false);
    assert.equal(result.incomplete, false);
    assert.deepEqual(Array.from(result.messages, m => m.text), Array.from({ length: 30 }, (_, i) => `pedido ${i}`));
    const outgoing = summary(result);
    assert.equal(outgoing.message, '');
    assert.doesNotMatch(outgoing.summary, /Contexto parcial|promoción|multimedia/);
});

test('keeps captions outside visual/catalog content and does not filter messages by keywords', () => {
    for (const testId of ['catalog-message', 'product-message']) {
        const bubble = message(testId, 'Quiero la del catálogo, una grande con borde', 'cliente', [
            new Element('div', { 'data-testid': testId }, '', [
                new Element('img', { src: 'blob:fixture' }),
                new Element('span', { class: 'selectable-text' }, 'Texto de la tarjeta, no es el pedido')
            ])
        ]);
        const result = extract([bubble]);
        assert.equal(result.recoveredCount, 1);
        assert.equal(result.messages[0].text, 'Quiero la del catálogo, una grande con borde');
        assert.equal(result.incomplete, false);
        assert.match(bubble.textContent, /Texto de la tarjeta/); // Real DOM remains unchanged.
    }
});

test('keeps an actual caption inside an image wrapper but ignores its photo controls', () => {
    const result = extract([message('caption', '', 'cliente', [
        new Element('div', { 'data-testid': 'msg-image' }, '', [
            new Element('img', { src: 'blob:fixture' }),
            new Element('span', { class: '_akbu' }, 'Foto'),
            new Element('span', { class: 'selectable-text' }, 'Una grande con borde')
        ])
    ])]);
    assert.equal(result.recoveredCount, 1);
    assert.equal(result.messages[0].text, 'Una grande con borde');
    assert.equal(result.incomplete, false);
});

test('fallback text ignores image/catalog labels but preserves separate customer text', () => {
    const bubble = new Element('div', { class: 'message-in' }, 'Una Carbonara', [
        new Element('div', { 'data-testid': 'msg-image' }, 'Foto'),
        new Element('div', { 'data-testid': 'catalog-message' }, 'Catálogo de pizzas')
    ]);
    assert.equal(extract([bubble]).messages[0].text, 'Una Carbonara');
    assert.equal(extract([message('only-images', '', 'local', [new Element('img')])]).recoveredCount, 0);
});

test('keeps a Maps location with an image thumbnail without warning about unreadable content', () => {
    const result = extract([message('location', '', 'cliente', [
        new Element('a', { href: 'https://maps.app.goo.gl/ubicacion' }, '', [new Element('img', { src: 'blob:map' })])
    ])]);
    assert.equal(result.recoveredCount, 1);
    assert.equal(result.incomplete, false);
    assert.equal(result.messages[0].mapLink, 'https://maps.app.goo.gl/ubicacion');
    assert.match(summary(result).summary, /Última ubicación C: https:\/\/maps.app.goo.gl\/ubicacion/);
});

test('keeps fallback selectors and treats a message without outgoing signals as customer', () => {
    const legacy = new Element('div', { class: 'copyable-text', 'data-pre-plain-text': '[10:00] prueba' }, 'Una pizza');
    const result = extract([legacy]);
    assert.equal(result.recoveredCount, 1);
    assert.equal(result.messages[0].role, 'cliente');
    const outgoing = summary({ ...result, messages: [...result.messages, { role: 'cliente', text: 'Una grande Carbonara' }] });
    assert.equal(outgoing.error, undefined);
    assert.match(outgoing.summary, /Una grande Carbonara/);
    assert.match(outgoing.summary, /C:"Una pizza"/);
    assert.doesNotMatch(outgoing.message, /sin remitente identificado/);
});

test('send-status data-icon identifies local messages, but the timestamp data-testid does not', () => {
    for (const icon of ['msg-time', 'msg-check', 'msg-dblcheck', 'msg-check-ack', 'msg-dblcheck-ack']) {
        const bubble = new Element('div', { 'data-testid': 'msg-container' }, '', [
            new Element('span', { class: 'selectable-text' }, '¿Con borde?'),
            new Element('span', { 'data-icon': icon })
        ]);
        assert.equal(extract([bubble]).messages[0].role, 'local', icon);
    }
    const timestamp = new Element('div', { 'data-testid': 'msg-container' }, '', [
        new Element('span', { class: 'selectable-text' }, 'Una pizza'),
        new Element('span', { 'data-testid': 'msg-time' }, '20:30')
    ]);
    assert.equal(extract([timestamp]).messages[0].role, 'cliente');
});

test('message-in alone identifies the customer and quoted status icons are not outgoing signals', () => {
    const bubble = new Element('div', { class: 'message-in' }, '', [
        new Element('span', { class: 'selectable-text' }, 'Sí, con borde')
    ]);
    assert.equal(extract([bubble]).messages[0].role, 'cliente');
    bubble.append(new Element('div', { 'data-testid': 'quoted-message' }, '', [
        new Element('span', { 'data-icon': 'msg-dblcheck' })
    ]));
    assert.equal(extract([bubble]).messages[0].role, 'cliente');
});

test('contradictory incoming and outgoing signals remain unknown and are omitted from the summary', () => {
    for (const attrs of [
        { class: 'message-in message-out' },
        { class: 'message-in', 'data-id': 'true_contact_conflict' },
        { class: 'message-out', 'data-id': 'false_contact_conflict' },
        { class: 'message-in' },
        { 'data-testid': 'msg-container', 'data-id': 'false_contact_conflict' }
    ]) {
        const bubble = new Element('div', attrs, '', [
            new Element('span', { class: 'selectable-text' }, 'Mensaje contradictorio'),
            new Element('span', { 'data-icon': 'msg-check' })
        ]);
        const result = extract([bubble]);
        assert.equal(result.messages[0].role, 'desconocido');
        const outgoing = summary({ ...result, messages: [...result.messages, { role: 'cliente', text: 'Una grande Carbonara' }] });
        assert.doesNotMatch(outgoing.summary, /Mensaje contradictorio/);
        assert.match(outgoing.summary, /C:"Una grande Carbonara"/);
        assert.match(outgoing.message, /sin remitente identificado/);
    }
});

test('header identity only; location-only messages survive; Google Maps domains validated', () => {
    const result = extract([
        message(1, 'El número de otra persona es 0999123456'),
        message(2, '', 'cliente', [new Element('a', { href: 'https://maps.app.goo.gl/prueba' })]),
        message(3, 'link falso', 'local', [new Element('a', { href: 'https://maps.google.com.evil.invalid/maps' })])
    ], 'Cliente registrado', '');
    assert.equal(result.client.name, 'Cliente registrado');
    assert.equal(result.client.phone, '');
    assert.equal(result.messages[1].mapLink, 'https://maps.app.goo.gl/prueba');
    assert.equal(result.messages[1].text, '[Ubicación compartida]');
    assert.equal(result.messages[2].mapLink, null);
    const phone = extract([message(1, 'pedido')], '+595 981 123 456');
    assert.equal(phone.client.phone, '+595 981 123 456');
    assert.equal(phone.client.name, '');
});

test('summary separates roles, avoids bank references, keeps only latest client map and skips greetings', () => {
    const result = summary({ loadedCount: 30, client: { name: 'Cliente registrado' }, messages: [
        { role: 'cliente', text: 'Hola' },
        { role: 'local', text: 'Ofrezco dos pizzas\nAlias: banco.alias\nTitular: cuenta anterior' },
        { role: 'cliente', text: 'Una pizza grande Carbonada, no dos; a las 20:30', mapLink: 'https://maps.app.goo.gl/viejo' },
        { role: 'cliente', text: 'Cambio la ubicación https://maps.app.goo.gl/nuevo', mapLink: 'https://maps.app.goo.gl/nuevo' },
        { role: 'local', text: 'Local https://maps.app.goo.gl/local', mapLink: 'https://maps.app.goo.gl/local' }
    ] });
    assert.ok(!result.error);
    assert.match(result.summary, /L:"Ofrezco dos pizzas/);
    assert.match(result.summary, /C:"Una pizza grande Carbonada/);
    assert.match(result.summary, /20:30/);
    assert.match(result.summary, /Cliente \(buscar ficha\): Cliente registrado/);
    assert.doesNotMatch(result.summary, /banco.alias|cuenta anterior|goo.gl\/viejo|goo.gl\/local|C:"Hola"/);
    assert.equal(result.summary.split('https://maps.app.goo.gl/nuevo').length - 1, 1);
    assert.equal(result.message, '');
});

test('WhatsApp instructions default omitted size to grande without overriding explicit size', () => {
    const result = summary({ messages: [{ role: 'cliente', text: 'Una mitad pollo y mitad margarita' }] });
    assert.match(result.summary, /Tamaño omitido: grande del catálogo/);
    assert.match(result.summary, /conservar tamaño explícito y correcciones/);
    assert.match(result.summary, /grande no disponible al omitir tamaño: faltantes/);
    assert.doesNotMatch(result.summary, /Sin pedido\/cantidad\/tamaño\/sabor/);
});

test('never silently clips WhatsApp context or exceeds its 12000-character limit', () => {
    const long = summary({ messages: [{ role: 'cliente', text: 'producto '.repeat(1500) }] });
    assert.match(long.error, /límite es 12000/);
    assert.equal(long.summary, undefined);
    assert.match(summary({ messages: [{ role: 'local', text: 'Ofrezco pizza' }] }).summary, /Falta solicitud legible del cliente/);
    const partial = summary({ incomplete: true, messages: [{ role: 'cliente', text: 'Una pizza' }] });
    assert.equal(partial.error, undefined);
    assert.match(partial.summary, /Contexto parcial/);
    const expanded = summary({ messages: [{ role: 'cliente', text: 'pizza '.repeat(1700) }] });
    assert.ok(expanded.summary.length > 8000 && expanded.summary.length <= 12000);
    assert.equal(expanded.message, '');
    assert.equal(summary({ messages: [{ role: 'cliente', text: 'Una pizza grande Carbonara' }] }, 100).summary, undefined);
});

function frameFixture() {
    const reset = ia.slice(ia.indexOf('    function resetInputs('), ia.indexOf('    async function pasteImages('));
    const handlers = adapter.slice(adapter.indexOf('    let activeReadId'), adapter.indexOf('    const visible ='));
    const listeners = [], posts = [];
    const parent = { postMessage: data => posts.push(data) };
    const input = { value: 'cliente anterior', dataset: {}, maxLength: 1200, disabled: false, focus() {} };
    const state = { confirming: false, imageEpoch: 0, images: [], draft: { cliente: 'anterior' }, raw: {}, contextDraft: {}, replyText: 'anterior' };
    const clear = { disabled: false, click() { vm.runInContext('limpiar()', context); } };
    const status = { dataset: {} };
    const globals = {
        extensionOrigin: 'chrome-extension://lab', isLab: true, URL, AbortController,
        IA_MAX_MESSAGE: 1200, IA_MAX_WHATSAPP_MESSAGE: 12000,
        state, input, revision: 0, requestController: { abort() { globals.aborted = true; } },
        context: { limpiarBorrador() {} }, stopSpeech() {}, disposeImages() { state.images = []; },
        setStatus() {}, renderImages() {}, renderPreview() {}, renderReply() {},
        document: { getElementById: id => ({ 'mbia-input': input, 'mbia-clear': clear, 'mbia-status': status })[id] },
        window: { parent, addEventListener(type, handler) { listeners.push(handler); } }
    };
    const context = vm.createContext(globals);
    vm.runInContext(reset + '\n' + handlers, context);
    const deliver = data => listeners.forEach(handler => handler({ source: parent, origin: 'chrome-extension://lab', data }));
    return { context, globals, state, input, clear, posts, deliver };
}

test('clear handshake aborts old draft immediately; stale deliveries cannot replace next chat', () => {
    const f = frameFixture();
    f.deliver({ type: 'mbia-side-panel-clear', readId: 1 });
    assert.equal(f.globals.aborted, true);
    assert.equal(f.state.draft, null);
    assert.equal(f.state.raw, null);
    assert.equal(f.state.contextDraft, null);
    assert.equal(f.input.value, '');
    assert.equal(f.posts[0].type, 'mbia-lab-clear-result');
    f.deliver({ type: 'mbia-side-panel-clear', readId: 2 });
    f.deliver({ type: 'mbia-lab-chat-data', readId: 1, data: { messages: [{ role: 'cliente', text: 'viejo' }] } });
    assert.equal(f.input.value, '');
    f.deliver({ type: 'mbia-lab-chat-data', readId: 2, data: { messages: [{ role: 'cliente', text: 'nuevo' }] } });
    assert.match(f.input.value, /C:"nuevo"/);
    assert.doesNotMatch(f.input.value, /viejo/);
    f.clear.disabled = true;
    f.deliver({ type: 'mbia-side-panel-clear', readId: 3 });
    assert.match(f.posts.at(-1).error, /confirmación/);
});

test('frame loads readable partial context after clearing the old draft and reports a warning', () => {
    const f = frameFixture();
    f.deliver({ type: 'mbia-side-panel-clear', readId: 1 });
    f.deliver({ type: 'mbia-lab-chat-data', readId: 1, data: {
        incomplete: true, loadedCount: 22,
        messages: [{ role: 'cliente', text: 'Una grande Carbonara' }, { role: 'cliente', text: '[Mensaje multimedia sin texto legible]', unreadable: true }]
    } });
    assert.match(f.input.value, /C:"Una grande Carbonara"/);
    assert.match(f.input.value, /Contexto parcial/);
    assert.equal(f.state.draft, null);
    assert.equal(f.posts.at(-1).error, undefined);
    assert.match(f.posts.at(-1).message, /Contexto parcial/);
});

test('frame reports temporary customer/local counts without adding them to the imported conversation', () => {
    const f = frameFixture();
    f.deliver({ type: 'mbia-side-panel-clear', readId: 1 });
    f.deliver({ type: 'mbia-lab-chat-data', readId: 1, data: {
        messages: [
            { role: 'cliente', text: 'Una grande Carbonara' },
            { role: 'local', text: '¿Con borde?' },
            { role: 'cliente', text: 'Sí' },
            { role: 'desconocido', text: 'Contradictorio' }
        ]
    } });
    assert.match(f.posts.at(-1).message, /^Cliente: 2 · Local: 1 · /);
    assert.match(f.posts.at(-1).message, /sin remitente identificado/);
    assert.equal(f.globals.document.getElementById('mbia-status').textContent, f.posts.at(-1).message);
    assert.doesNotMatch(f.input.value, /Cliente: 2 · Local: 1/);
});

test('LAB marks an imported conversation over 1200 as WhatsApp and resets the marker on Limpiar', () => {
    const f = frameFixture();
    f.deliver({ type: 'mbia-side-panel-clear', readId: 1 });
    f.deliver({ type: 'mbia-lab-chat-data', readId: 1, data: {
        messages: [{ role: 'cliente', text: 'pizza '.repeat(300) }]
    } });
    assert.ok(f.input.value.length > 1200);
    assert.ok(f.input.value.length <= 12000);
    assert.equal(f.input.dataset.mbiaOrigen, 'whatsapp_lab');
    assert.equal(f.input.maxLength, 12000);
    assert.equal(f.posts.at(-1).error, undefined);
    f.deliver({ type: 'mbia-side-panel-clear', readId: 2 });
    assert.equal(f.input.dataset.mbiaOrigen, undefined);
    assert.equal(f.input.maxLength, 1200);
});

test('real TPV revision guard discards a previous Claude response after existing Limpiar', async () => {
    const f = frameFixture();
    let release, started;
    const fetchStarted = new Promise(resolve => { started = resolve; });
    const response = new Promise(resolve => { release = resolve; });
    Object.assign(f.globals, {
        win: { AbortController },
        parseOperacionesLocal: () => null, detectarConsultaNegocio: () => null, negocioContext: null,
        rawFromDraft: () => ({}), clearUnconfirmedReply() {}, updateBusy() {},
        buildCatalog: () => ({}), candidatosParaIA: () => [], endpoint: '/api/mi-barrio-ia',
        fetchFn: () => { started(); return response; },
        prepararBorrador: () => { throw Error('Late response must not reach draft preparation'); }
    });
    f.globals.context.auth = { currentUser: { getIdToken: async () => 'test' } };
    f.globals.state.loading = false;
    f.globals.state.revalidando = false;
    f.globals.state.imageBusy = 0;
    vm.runInContext(ia.slice(ia.indexOf('    async function interpretar('), ia.indexOf('    async function ejecutarOperaciones(')), f.context);
    const pending = vm.runInContext('interpretar()', f.context);
    await fetchStarted;
    f.deliver({ type: 'mbia-side-panel-clear', readId: 7 });
    f.deliver({ type: 'mbia-lab-chat-data', readId: 7, data: { messages: [{ role: 'cliente', text: 'nuevo cliente' }] } });
    const newText = f.input.value;
    release({ ok: true, json: async () => ({ ok: true, pedido: { accion: 'pedido', cliente: { nombre: 'anterior' } } }) });
    await pending;
    assert.equal(f.input.value, newText);
    assert.equal(f.state.draft, null);
    assert.equal(f.state.contextDraft, null);
});

test('panel does not inject until clear ACK; manual clear invalidates an extraction in flight', async () => {
    const nodes = new Map(), listeners = new Set(), timers = new Map(), calls = [];
    let resolveExtraction;
    function node(id) {
        if (!nodes.has(id)) nodes.set(id, { disabled: false, dataset: {}, handlers: {}, addEventListener(type, fn) { this.handlers[type] = fn; }, contentWindow: { postMessage: data => calls.push(data) } });
        return nodes.get(id);
    }
    const frame = node('assistant');
    const deliver = data => [...listeners].forEach(fn => fn({ source: frame.contentWindow, origin: 'https://pedido-delivery.vercel.app', data }));
    const globals = {
        document: { getElementById: node },
        window: { addEventListener(type, fn) { listeners.add(fn); }, removeEventListener(type, fn) { listeners.delete(fn); }, setTimeout(fn) { const id = timers.size + 1; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); } },
        chrome: { tabs: { query: async query => { assert.deepEqual(JSON.parse(JSON.stringify(query)), { active: true, currentWindow: true }); return [{ id: 4, url: 'https://web.whatsapp.com/' }]; } }, scripting: { executeScript: async args => { calls.push(args); return args.files ? [] : new Promise(resolve => { resolveExtraction = resolve; }); } } }
    };
    vm.runInNewContext(panel, globals);
    deliver({ type: 'mbia-side-panel-status', status: 'lab_mode' });
    const pending = node('read-chat').handlers.click();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].type, 'mbia-side-panel-clear');
    deliver({ type: 'mbia-lab-clear-result', readId: calls[0].readId, error: '' });
    // Flush the query and file-injection microtasks; no real network or timers.
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.ok(resolveExtraction);
    node('clear').handlers.click();
    resolveExtraction([{ result: { messages: [{ role: 'cliente', text: 'anterior' }] } }]);
    await pending;
    assert.equal(calls.filter(c => c.type === 'mbia-lab-chat-data').length, 0);
    assert.equal(timers.size, 0);
});

test('Mi Barrio IA 2 keeps its orange identity, permissions and no permanent LAB notice', () => {
    const manifest = JSON.parse(read('mi-barrio-ia-lab/manifest.json'));
    assert.equal(manifest.name, 'Mi Barrio IA 2');
    assert.equal(manifest.version, '2.0.0');
    assert.equal(manifest.version_name, '2.0.0');
    assert.deepEqual(manifest.permissions, ['sidePanel', 'tabs', 'activeTab', 'scripting']);
    assert.deepEqual(manifest.host_permissions, ['https://pedido-delivery.vercel.app/*']);
    assert.deepEqual(manifest.optional_host_permissions, ['https://web.whatsapp.com/*']);
    assert.doesNotMatch(read('mi-barrio-ia-lab/sidepanel.html'), /\bLAB\b|12 mensajes/);
    assert.match(read('mi-barrio-ia-lab/sidepanel.css'), /#e87d1a/);
    assert.doesNotMatch(adapter, /mbia-lab-banner|MODO LAB/);
    assert.match(adapter, /blockFirestoreWrites\(\)/);
});

test('panel hides successful reads but retains real errors and missing-data warnings', () => {
    const nodes = new Map(), listeners = [];
    const node = id => {
        if (!nodes.has(id)) nodes.set(id, { dataset: {}, addEventListener() {}, contentWindow: {} });
        return nodes.get(id);
    };
    vm.runInNewContext(panel, {
        document: { getElementById: node },
        window: { addEventListener: (_type, fn) => listeners.push(fn) }
    });
    const deliver = data => listeners[0]({ origin: 'https://pedido-delivery.vercel.app', source: node('assistant').contentWindow, data });
    deliver({ type: 'mbia-side-panel-status', status: 'lab_mode' });
    assert.equal(node('status').hidden, true);
    deliver({ type: 'mbia-lab-chat-result', readId: 0, message: '' });
    assert.equal(node('status').hidden, true);
    deliver({ type: 'mbia-lab-chat-result', readId: 0, message: 'Cliente: 2 · Local: 1' });
    assert.equal(node('status').hidden, false);
    assert.equal(node('status').textContent, 'Cliente: 2 · Local: 1');
    deliver({ type: 'mbia-lab-chat-result', readId: 0, message: 'Contexto parcial: hay mensajes no legibles.' });
    assert.equal(node('status').hidden, false);
    assert.equal(node('status').dataset.warn, 'true');
    deliver({ type: 'mbia-lab-chat-result', readId: 0, error: 'Faltan datos del chat.' });
    assert.equal(node('status').hidden, false);
    assert.equal(node('status').dataset.error, 'true');
});

test('background disables global/foreign panels and opens only the active WhatsApp tab', async () => {
    const events = {}, options = [], opened = [];
    const event = name => ({ addListener(fn) { events[name] = fn; } });
    const chrome = {
        sidePanel: { setOptions: async value => options.push(value), setPanelBehavior: async () => {}, open: async value => opened.push(value) },
        tabs: { query: async () => [{ id: 1, url: 'https://web.whatsapp.com/' }, { id: 2, url: 'https://example.com/' }],
            get: async id => ({ id, url: 'https://example.com/' }), onUpdated: event('updated'), onActivated: event('activated') },
        action: { onClicked: event('clicked') }, commands: { onCommand: event('command') },
        runtime: { onInstalled: event('installed'), onStartup: event('startup') }
    };
    vm.runInNewContext(read('mi-barrio-ia-lab/background.js'), { chrome, URL, console });
    await events.installed();
    assert.ok(options.some(o => o.tabId === undefined && o.enabled === false));
    assert.ok(options.some(o => o.tabId === 1 && o.enabled === true));
    assert.ok(options.some(o => o.tabId === 2 && o.enabled === false));
    for (const url of ['https://example.com/', 'https://web.whatsapp.com.evil.invalid/', 'https://pedido-delivery.vercel.app/']) {
        events.clicked({ id: 2, active: true, url });
        events.command('leer-chat-whatsapp', { id: 2, active: true, url });
    }
    events.clicked({ id: 1, active: false, url: 'https://web.whatsapp.com/' });
    assert.equal(opened.length, 0);
    events.clicked({ id: 1, active: true, url: 'https://web.whatsapp.com/' });
    assert.equal(opened[0].tabId, 1);
    await events.activated({ tabId: 1 });
    assert.equal(options.at(-1).enabled, false);
    events.updated(1, { url: 'https://web.whatsapp.com/' }, {});
    assert.equal(options.at(-1).enabled, true);
});

test('tab switches stop extraction and delivery without reading another tab', async () => {
    const nodes = new Map(), listeners = [], calls = [];
    let active = { id: 4, url: 'https://web.whatsapp.com/' };
    const node = id => {
        if (!nodes.has(id)) nodes.set(id, { dataset: {}, addEventListener() {}, contentWindow: {} });
        return nodes.get(id);
    };
    const context = vm.createContext({
        document: { getElementById: node },
        window: { addEventListener: (_type, fn) => listeners.push(fn) },
        chrome: {
            tabs: { query: async () => [active] },
            scripting: { executeScript: async args => { calls.push(args); active = { id: 5, url: 'https://example.com/' }; } }
        }
    });
    vm.runInContext(panel, context);
    await assert.rejects(vm.runInContext('extractFromTab(4)', context), /pestaña activa cambió/);
    assert.equal(calls.length, 1, 'no reader invocation after switching away during injection');
    await assert.rejects(vm.runInContext('requireActiveWhatsApp(4)', context), /pestaña activa cambió/);
    assert.equal(calls.length, 1);
});
