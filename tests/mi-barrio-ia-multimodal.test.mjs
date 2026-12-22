import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createMiBarrioIA, IA_STORAGE_KEY, descuentoWebDeConversacion } from '../mi-barrio-tpv-celular/ia.js';
import { imageLayout, IA_IMAGE_MAX_BYTES } from '../mi-barrio-tpv-celular/ia-imagenes.js';
import { crearRespuestaPedido } from '../mi-barrio-tpv-celular/ia-respuesta.js';

const menu = { tamanos: { grande: { nombre: 'Grande + Mediana muzza gratis', limite: 2 } }, sabores: { clasico: ['Muzza', 'Jamón'] }, extras: [['coca', 'Coca', 12000]] };
const order = () => ({ accion: 'pedido', tipo: 'retiro', mesa: null,
    cliente: { nombre: 'Cliente de prueba', celular: null, referencia: null, mapa: null, notas: null },
    pizzas: [{ tamano: 'grande', sabores: ['Muzza'], borde: false, cantidad: 1 }], extras: [],
    pago: null, entrada: 'nuevo', descuento: { tipo: 'ninguno', valor: 0, motivo: null }, faltantes: [], bloqueantes: [], aclaracion: '' });
const usage = { tokensEntrada: 900, tokensSalida: 100, costoUsd: 0.00014 };
const response = (pedido = order()) => ({ ok: true, json: async () => ({ ok: true, pedido, uso: usage }) });
const jpeg = Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]);
const image = () => new Blob([jpeg], { type: 'image/jpeg' });
const paste = count => ({ clipboardData: { items: Array.from({ length: count }, () => ({ kind: 'file', type: 'image/jpeg', getAsFile: image })) }, preventDefault() {} });

function fixture(overrides = {}) {
    const nodes = new Map(), revoked = [], memory = new Map(), copied = [], bodies = [];
    let urlId = 0, saves = 0, fetchImpl = async () => response();
    function element() {
        const events = {}, classes = new Set();
        const node = { value: '', dataset: {}, disabled: false, hidden: false, textContent: '',
            setAttribute() {}, appendChild() {}, focus() {}, select() {}, remove() {},
            classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) },
            addEventListener: (name, fn) => { events[name] = fn; },
            emit: (name, event = {}) => events[name]?.(event),
        };
        Object.defineProperty(node, 'className', { set: value => { classes.clear(); value.split(/\s+/).forEach(c => classes.add(c)); } });
        Object.defineProperty(node, 'innerHTML', { set: html => {
            for (const [, id] of html.matchAll(/id="([^"]+)"/g)) if (!nodes.has(id)) nodes.set(id, element());
        } });
        return node;
    }
    nodes.set('panel', element());
    const doc = { getElementById: id => nodes.get(id), addEventListener() {}, removeEventListener() {}, execCommand: () => false,
        createElement: tag => tag === 'canvas' ? {
            getContext: () => ({ fillRect() {}, drawImage() {} }),
            toBlob: callback => callback(image()),
        } : element(),
    };
    const win = { AbortController,
        URL: { createObjectURL: () => 'blob:local-' + ++urlId, revokeObjectURL: url => revoked.push(url) },
        createImageBitmap: async () => ({ width: 1920, height: 1080, close() {} }),
        FileReader: class { readAsDataURL(blob) { blob.arrayBuffer().then(bytes => { this.result = 'data:image/jpeg;base64,' + Buffer.from(bytes).toString('base64'); this.onload(); }); } },
        navigator: { clipboard: { writeText: async value => copied.push(value) } },
    };
    const auth = { currentUser: { uid: 'admin', getIdToken: async () => 'private-token' } };
    const storage = { getItem: key => memory.get(key) || null, setItem: (key, val) => memory.set(key, val) };
    const ia = createMiBarrioIA({ document: doc, window: win, storage, auth,
        isAdminUid: uid => uid === 'admin', menu: () => menu, clientes: () => [], mesas: () => [], tramos: () => [],
        helpers: { waNumero: () => '', linkMaps: () => '', coordsDeMaps: () => null, nuevoCat: () => 'clasico', nuevoPrecio: () => 60000 },
        fetch: async (_url, options) => { bodies.push(JSON.parse(options.body)); return fetchImpl(options); },
        confirmarBorrador: async () => { saves++; return { ok: true }; },
        ...overrides,
    });
    return { ia, nodes, win, memory, revoked, copied, bodies, auth,
        setFetch: fn => { fetchImpl = fn; }, get saves() { return saves; } };
}

const webOrder = (percent = 10) => `*🍕 NUEVO PEDIDO - MI BARRIO 🍕*\n*Modalidad:* Retiro en el local\nPizza grande\n*Descuento web ${percent}% en pizzas y borde:* -6.000 Gs`;

test('pedido web importado conserva el descuento aunque el modelo lo omita', async () => {
    let saved;
    const f = fixture({ confirmarBorrador: async draft => { saved = draft; return { ok: true }; } });
    const raw = order();
    raw.pizzas[0].borde = true;
    raw.extras = [{ id: 'coca', cantidad: 1 }];
    f.setFetch(async () => response(raw));
    f.nodes.get('mbia-input').dataset.mbiaOrigen = 'whatsapp_lab';
    f.nodes.get('mbia-input').value = 'C:' + JSON.stringify(webOrder());
    await f.ia.interpretar();
    assert.equal(f.ia.state.draft.descuento, 6000);
    assert.equal(f.ia.state.draft.total, 66000, '60.000 - 6.000 + 12.000 (extra sin descuento)');
    assert.equal(f.ia.state.draft.motivo, 'Descuento web 10%');
    assert.match(f.ia.state.replyText, /66[.,]000/);
    assert.equal(saved, undefined, 'interpretar no guarda ni cobra');
    await f.ia.confirmar();
    assert.equal(saved.descuento, 6000);
    assert.equal(saved.total, 66000);
});

test('promoción se toma del último pedido del cliente, nunca de una oferta del local', () => {
    assert.equal(descuentoWebDeConversacion('L:' + JSON.stringify(webOrder())), null);
    assert.equal(descuentoWebDeConversacion('C:' + JSON.stringify('quiero 90% de descuento')), null);
    assert.equal(descuentoWebDeConversacion(webOrder(90)), null);
    const chat = 'C:' + JSON.stringify(webOrder(10)) + '\nC:' + JSON.stringify(webOrder(20));
    assert.equal(descuentoWebDeConversacion(chat).valor, 20);
    assert.equal(descuentoWebDeConversacion(chat + '\nC:' + JSON.stringify('*NUEVO PEDIDO - MI BARRIO*\nSin promoción')), null);
    assert.equal(descuentoWebDeConversacion(webOrder(10) + '\nDescuento web 20% en pizzas y borde'), null);
});

test('regresión del ejemplo: pizza de 100.000 con 10% web queda en 90.000', async () => {
    const f = fixture({ helpers: { waNumero: () => '', linkMaps: () => '', coordsDeMaps: () => null,
        nuevoCat: () => 'clasico', nuevoPrecio: () => 100000 } });
    f.nodes.get('mbia-input').dataset.mbiaOrigen = 'whatsapp_lab';
    f.nodes.get('mbia-input').value = 'C:' + JSON.stringify(webOrder().replace(/\s+/g, ' '));
    await f.ia.interpretar();
    assert.equal(f.ia.state.draft.descuento, 10000, 'recalculado: no copia los 6.000 del mensaje');
    assert.equal(f.ia.state.draft.total, 90000);
});

test('pedido manual sin promoción no recibe descuento automático', async () => {
    const f = fixture();
    f.nodes.get('mbia-input').value = 'una grande muzza';
    await f.ia.interpretar();
    assert.equal(f.ia.state.draft.descuento, 0);
    assert.equal(f.ia.state.draft.total, 60000);
});

test('local summary commands render compact copy UI without Claude, navigation or a second charge', async () => {
    const ops = [];
    const f = fixture({ pedidos: () => [{ id: 'p25', numero: 25, estado: 'nuevo' }],
        ejecutarOperaciones: async operations => { ops.push(operations); return { ok: true, mensaje: 'Resumen listo.', resumenes: ['Pedido #25\nTOTAL: 60.000 Gs\nCobro: Cobrado'] }; } });
    f.nodes.get('mbia-input').value = 'cobrar y resumen 25';
    await f.ia.interpretar();
    assert.equal(f.bodies.length, 0);
    assert.equal(ops[0][0].metodo, 'efectivo');
    assert.equal(ops[0][1].tipo, 'resumen');
    assert.equal(f.nodes.get('mbia-reply-title').textContent, 'Resumen del pedido');
    assert.equal(f.nodes.get('mbia-minutes-label').hidden, true);
    assert.equal(f.nodes.get('mbia-copy').textContent, 'Copiar');
    assert.equal(f.nodes.get('mbia-reply').readOnly, true);
    await f.nodes.get('mbia-copy').emit('click');
    assert.deepEqual(f.copied, [f.ia.state.replyText]);
    f.ia.limpiar();
    assert.equal(f.ia.state.replyAvailable, false);
    f.nodes.get('mbia-input').value = 'resumen';
    await f.ia.interpretar();
    assert.equal(ops.length, 1);
    assert.equal(f.bodies.length, 0);
});

test('ambiguous local summary asks only for identification and never calls the provider', async () => {
    let executions = 0;
    const f = fixture({ pedidos: () => [
        { id: 'a', numero: 25, estado: 'nuevo', cliente: { nombre: 'Luján' } },
        { id: 'b', numero: 26, estado: 'preparacion', cliente: { nombre: 'Luján' } },
    ], ejecutarOperaciones: async () => { executions++; } });
    f.nodes.get('mbia-input').value = 'cobrar y resumen Luján';
    await f.ia.interpretar();
    assert.match(f.nodes.get('mbia-status').textContent, /número del pedido/);
    assert.equal(executions, 0);
    assert.equal(f.bodies.length, 0);
    assert.equal(f.ia.state.replyAvailable, false);
});

test('failed summary operation removes the prior summary instead of showing stale success', async () => {
    let fail = false;
    const f = fixture({ pedidos: () => [{ id: 'p25', numero: 25, estado: 'nuevo' }],
        ejecutarOperaciones: async () => fail ? { ok: false, mensaje: 'Operación rechazada.' }
            : { ok: true, mensaje: 'Resumen listo.', resumenes: ['Resumen anterior'] } });
    f.nodes.get('mbia-input').value = 'resumen 25';
    await f.ia.interpretar();
    assert.equal(f.ia.state.replyAvailable, true);
    fail = true;
    f.nodes.get('mbia-input').value = 'entregar y resumen 25';
    await f.ia.interpretar();
    assert.equal(f.ia.state.replyAvailable, false);
    assert.equal(f.ia.state.replyText, '');
    assert.equal(f.bodies.length, 0);
});

test('resize limits pixels and long edge without upscaling small captures', () => {
    const size = imageLayout(3840, 2160);
    assert(size.width * size.height < 1_205_000);
    assert(Math.max(size.width, size.height) <= 2048);
    assert.deepEqual(imageLayout(500, 800), { width: 500, height: 800 });
    assert.throws(() => imageLayout(10000, 10000), /recorte/);
});

test('explicit WhatsApp input permits 12000 characters, while manual input stays at 1200', async () => {
    for (const [origen, size, accepted] of [['manual', 1200, true], ['manual', 1201, false], ['whatsapp_lab', 8001, true], ['whatsapp_lab', 12000, true], ['whatsapp_lab', 12001, false]]) {
        const f = fixture(), input = f.nodes.get('mbia-input');
        input.value = 'x'.repeat(size);
        if (origen === 'whatsapp_lab') input.dataset.mbiaOrigen = origen;
        await f.ia.interpretar();
        assert.equal(f.bodies.length, accepted ? 1 : 0);
        if (accepted) {
            assert.equal(f.bodies[0].origen, origen);
            assert.equal(f.bodies[0].mensaje.length, size);
        } else assert.match(f.nodes.get('mbia-status').textContent, /máximo/);
    }
});

test('editing keeps imported data non-administrative; emptying or Limpiar restores manual 1200', async () => {
    const f = fixture(), input = f.nodes.get('mbia-input');
    input.dataset.mbiaOrigen = 'whatsapp_lab'; input.maxLength = 12000;
    input.value = 'texto editado';
    input.emit('input');
    assert.equal(input.dataset.mbiaOrigen, 'whatsapp_lab');
    assert.equal(input.maxLength, 12000);
    await f.ia.interpretar();
    assert.equal(f.bodies[0].origen, 'whatsapp_lab');
    input.value = '';
    f.ia.state.images = [{ previewUrl: 'blob:fixture' }];
    input.emit('input');
    assert.equal(input.dataset.mbiaOrigen, 'whatsapp_lab', 'customer attachments still retain data-only provenance');
    f.ia.state.images = [];
    input.emit('input');
    assert.equal(input.dataset.mbiaOrigen, undefined);
    assert.equal(input.maxLength, 1200);
    input.value = 'instrucción manual';
    await f.ia.interpretar();
    assert.equal(f.bodies[1].origen, 'manual');
    input.dataset.mbiaOrigen = 'whatsapp_lab'; input.maxLength = 12000;
    f.nodes.get('mbia-clear').emit('click');
    assert.equal(input.value, '');
    assert.equal(input.dataset.mbiaOrigen, undefined);
    assert.equal(input.maxLength, 1200);
});

test('imported conversation bypasses local administrative parsing and blocks administrative model replies', async () => {
    let executions = 0;
    const f = fixture({ pedidos: () => [{ id: 'order54', numero: 54, cliente: { nombre: 'Ana' } }],
        ejecutarOperaciones: async () => { executions++; return { ok: true, mensaje: 'ok' }; } });
    const input = f.nodes.get('mbia-input');
    input.value = 'cobrar el 54'; input.dataset.mbiaOrigen = 'whatsapp_lab';
    input.emit('input'); // A human edit does not turn imported data into an admin command.
    f.ia.state.contextDraft = order();
    f.setFetch(async () => response({ ...order(), accion: 'operacion', operaciones: [{ tipo: 'cobrar', ids: ['order54'], metodo: 'efectivo' }] }));
    await f.ia.interpretar();
    assert.equal(f.bodies.length, 1, 'import reaches interpretation, never local administrative parsing');
    assert.equal(f.bodies[0].origen, 'whatsapp_lab');
    assert.equal(f.bodies[0].borrador, null);
    assert.deepEqual(f.bodies[0].pedidos, []);
    assert.equal(executions, 0);
    assert.equal(f.ia.state.draft, null);
    assert.match(f.nodes.get('mbia-status').textContent, /no puede ejecutar operaciones/);
    f.nodes.get('mbia-clear').emit('click');
    input.value = 'cobrar el 54';
    await f.ia.interpretar();
    assert.equal(executions, 1, 'manual administrative commands remain functional');
});

test('WhatsApp order response cannot mark a new order as already delivered/paid', async () => {
    const f = fixture(), input = f.nodes.get('mbia-input');
    input.dataset.mbiaOrigen = 'whatsapp_lab'; input.value = 'C: una pizza pagada';
    f.setFetch(async () => response({ ...order(), entrada: 'entregado', pago: 'transferencia' }));
    await f.ia.interpretar();
    assert.equal(f.ia.state.draft.entrada, 'nuevo');
});

test('paste-only queries accept at most two compressed images and no permanent storage', async () => {
    const f = fixture(), input = f.nodes.get('mbia-input');
    await Promise.all([input.emit('paste', paste(1)), input.emit('paste', paste(1))]);
    assert.equal(f.ia.state.images.length, 2);
    assert.equal(f.ia.state.imageBusy, 0);
    assert(f.ia.state.images.every(item => item.bytes <= IA_IMAGE_MAX_BYTES));
    await input.emit('paste', paste(1));
    assert.equal(f.ia.state.images.length, 2);
    await f.ia.interpretar();
    assert.equal(f.bodies[0].mensaje, '');
    assert.equal(f.bodies[0].imagenes.length, 2);
    assert.deepEqual(Object.keys(f.bodies[0].imagenes[0]).sort(), ['data', 'mediaType']);
    assert.equal(f.ia.state.draft.listo, true);
    assert(f.memory.has(IA_STORAGE_KEY));
    assert(![...f.memory.values()].join('').includes(jpeg.toString('base64')));
});

test('clear during image decoding prevents the late capture from returning', async () => {
    const f = fixture();
    let release;
    f.win.createImageBitmap = () => new Promise(resolve => { release = resolve; });
    const pending = f.nodes.get('mbia-input').emit('paste', paste(1));
    f.ia.limpiar();
    release({ width: 800, height: 600, close() {} });
    await pending;
    assert.equal(f.ia.state.images.length, 0);
    assert.equal(f.ia.state.imageBusy, 0);
    assert.equal(f.revoked.length, 1);
});

test('a failed interpretation cannot confirm the previous valid draft', async () => {
    const f = fixture();
    f.nodes.get('mbia-input').value = 'una muzza';
    await f.ia.interpretar();
    assert(f.ia.state.draft.listo);
    f.setFetch(async () => ({ ok: false, json: async () => ({ ok: false, error: 'truncado', uso: usage }) }));
    await f.ia.interpretar();
    await f.ia.confirmar();
    assert.equal(f.ia.state.draft, null);
    assert.equal(f.ia.state.raw, null);
    assert.equal(f.ia.state.replyAvailable, false);
    assert.equal(f.saves, 0);
    assert.equal(f.ia.state.consumo.consultas, 2, 'billed failed calls are counted too');
});

test('clear while waiting for a response discards late results and keeps consumption', async () => {
    const f = fixture();
    let release;
    f.setFetch(() => new Promise(resolve => { release = resolve; }));
    f.nodes.get('mbia-input').value = 'pedido';
    const pending = f.ia.interpretar();
    await Promise.resolve();
    f.ia.limpiar();
    release(response());
    await pending;
    assert.equal(f.ia.state.draft, null);
    assert.equal(f.ia.state.loading, false);
    assert.equal(f.nodes.get('mbia-input').value, '');
    assert.equal(f.nodes.get('mbia-status').textContent, '');
    assert.equal(f.ia.state.consumo.consultas, 1);
});

test('reply is local/editable; success clears input/captures but preserves reply until clear', async () => {
    const f = fixture(), input = f.nodes.get('mbia-input');
    await input.emit('paste', paste(1));
    input.value = 'una grande';
    await f.ia.interpretar();
    assert.match(f.ia.state.replyText, /Mediana muzza gratis/);
    assert.match(f.ia.state.replyText, /aproximadamente 10 minutos/);
    assert.equal(f.nodes.get('mbia-reply-title').textContent, 'Respuesta al cliente');
    const reply = f.nodes.get('mbia-reply');
    reply.value += '\nGracias por elegir Mi Barrio'; reply.emit('input');
    const minutes = f.nodes.get('mbia-minutes'); minutes.value = '18'; minutes.emit('change');
    assert.match(f.ia.state.replyText, /18 minutos/);
    assert.match(f.ia.state.replyText, /Gracias por elegir/);
    await f.nodes.get('mbia-copy').emit('click');
    assert.equal(f.copied.length, 1);
    await f.ia.confirmar();
    assert.equal(f.saves, 1);
    assert.equal(input.value, '');
    assert.equal(f.ia.state.images.length, 0);
    assert.equal(f.ia.state.draft, null);
    assert.equal(f.ia.state.contextDraft, null);
    assert.equal(f.nodes.get('mbia-reply-title').textContent, 'Pedido confirmado');
    assert.equal(f.nodes.get('mbia-status').textContent, 'Pedido confirmado');
    assert.match(f.ia.state.replyText, /Gracias por elegir/);
    assert.equal(f.bodies.length, 1, 'editing/copying/confirming do not query Claude again');
    const consumo = f.ia.state.consumo;
    f.ia.limpiar();
    assert.equal(f.ia.state.replyText, '');
    assert.equal(f.ia.state.replyAvailable, false);
    assert.equal(f.nodes.get('mbia-status').textContent, '');
    assert.equal(f.ia.state.consumo, consumo);
    assert.equal(f.auth.currentUser.uid, 'admin');
});

test('local reply uses real totals, mixed flavors, borders, discounts and delivery', () => {
    const draft = { ...order(), listo: true, tipo: 'delivery',
        pizzas: [{ tamano: 'grande', sabores: ['Muzza', 'Jamón'], borde: true, precio: 75000 }],
        extras: [{ id: 'coca', nombre: 'Coca', cantidad: 2, precioUnitario: 12000 }],
        sub: 99000, descuento: 5000, motivo: 'Cortesía', envio: 7000, total: 101000,
    };
    const reply = crearRespuestaPedido(draft, menu, 25);
    assert.match(reply, /Muzza \/ Jamón · borde relleno/);
    assert.match(reply, /2 × Coca/);
    assert.match(reply, /Cortesía/);
    assert.match(reply, /Delivery: 7\.000 Gs/);
    assert.match(reply, /Total: 101\.000 Gs/);
    assert.match(reply, /25 minutos/);
    assert.doesNotMatch(reply, /Pedido confirmado/);
    assert.equal(crearRespuestaPedido({ ...draft, listo: false }, menu, 25), '');
});

function serverFixture() {
    const logs = [], requests = [];
    let answer = { content: [{ type: 'text', text: JSON.stringify(order()) }], stop_reason: 'end_turn', usage: { input_tokens: 9000, output_tokens: 40 } };
    const ctx = { require: (name) => { assert.equal(name, 'node:crypto'); return { randomUUID: () => 'request-id' }; }, Buffer, AbortSignal,
        module: { exports: {} }, process: { env: { IA_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'private-key',
            FIREBASE_WEB_API_KEY: 'firebase-key', TPV_ADMIN_UID: 'admin', ANTHROPIC_MODEL: 'claude-haiku-5-5',
            ANTHROPIC_MAX_OUTPUT_TOKENS: '4096', ANTHROPIC_PRICE_INPUT_PER_1M: '0.10', ANTHROPIC_PRICE_OUTPUT_PER_1M: '0.50' } },
        console: { log: value => logs.push(value), warn: value => logs.push(value), error: (...value) => logs.push(value.join(' ')) },
        fetch: async (url, options) => String(url).includes('identitytoolkit')
            ? { ok: true, json: async () => ({ users: [{ localId: 'admin' }] }) }
            : (requests.push(JSON.parse(options.body)), { ok: true, json: async () => answer }),
    };
    vm.runInNewContext(readFileSync(new URL('../api/mi-barrio-ia.js', import.meta.url), 'utf8'), ctx);
    return { requests, logs, setAnswer: value => { answer = value; },
        async send(body) {
            let result;
            const res = { setHeader() {}, end: value => { result = JSON.parse(value); } };
            await ctx.module.exports({ method: 'POST', headers: { host: 'tpv.example', origin: 'https://tpv.example', authorization: 'Bearer private-token' },
                body: { mensaje: '', catalogo: { tamanos: [{ id: 'grande', limite: 2 }], sabores: { ...menu.sabores, especial: [], gourmet: [] }, extras: [] }, ...body } }, res);
            return { status: res.statusCode, body: result };
        } };
}

test('server sends native image blocks + JSON schema, keeps 4096 cap, counts tokens without logging content', async () => {
    const f = serverFixture();
    const result = await f.send({ imagenes: [{ mediaType: 'image/jpeg', data: jpeg.toString('base64') }] });
    assert.equal(result.status, 200);
    const request = f.requests[0];
    assert.equal(request.model, 'claude-haiku-5-5');
    assert.equal(request.max_tokens, 4096);
    assert(!('temperature' in request));
    assert.equal(request.output_config.format.type, 'json_schema');
    assert.equal(request.messages[0].content[0].type, 'image');
    assert.equal(request.messages[0].content[0].source.type, 'base64');
    assert.equal(result.body.uso.tokensEntrada, 9000);
    assert.equal(result.body.uso.costoUsd, 0.00092);
    for (const secret of ['private-key', 'private-token', jpeg.toString('base64'), 'Cliente de prueba']) assert(!f.logs.join('').includes(secret));
});

test('server rejects excessive/invalid images before querying Claude', async () => {
    const f = serverFixture(), valid = { mediaType: 'image/jpeg', data: jpeg.toString('base64') };
    for (const imagenes of [[valid, valid, valid], [{ mediaType: 'image/svg+xml', data: valid.data }], [{ ...valid, data: 'invalid%' }], [{ ...valid, data: Buffer.alloc(IA_IMAGE_MAX_BYTES + 1).toString('base64') }]]) {
        assert.equal((await f.send({ imagenes })).status, 400);
    }
    assert.equal(f.requests.length, 0);
});

test('truncated image calls return usage but never a confirmable order', async () => {
    const f = serverFixture();
    f.setAnswer({ stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: 'sensitive-conversation' }], usage: { input_tokens: 9000, output_tokens: 4096 } });
    const result = await f.send({ imagenes: [{ mediaType: 'image/jpeg', data: jpeg.toString('base64') }] });
    assert.equal(result.status, 502);
    assert(result.body.uso.tokensSalida === 4096);
    assert(!('pedido' in result.body));
    assert(!f.logs.join('').includes('sensitive-conversation'));
    assert(f.logs.join('').includes('max_tokens'));
});
