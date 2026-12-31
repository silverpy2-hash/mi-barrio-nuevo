// Official YCloud WhatsApp integration - focused tests.
//
// No real YCloud, Google, Firebase or AI network calls are made. The backend
// tests stub Google OAuth / Firestore REST / Identity Toolkit with an in-memory
// store; the browser tests use a minimal DOM fixture and a simulated inbox.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
    createMiBarrioIA,
    construirResumenWhatsApp,
    mapaDeMensajeWhatsapp,
    leerGuardadosWhatsapp,
    guardarWhatsappGuardado,
    olvidarWhatsappGuardado,
    leerMarcasPendientesWhatsapp,
    guardarMarcaPendienteWhatsapp,
    quitarMarcaPendienteWhatsapp,
    IA_WA_GUARDADOS_KEY,
    IA_WA_MARCAS_KEY,
} from '../mi-barrio-tpv-celular/ia.js';
import webhookModule from '../api/ycloud-webhook.js';
import inboxHandler from '../api/ycloud-inbox.js';
import ycloud from '../server/ycloud.js';
import atencionModule from '../server/atencion-ia.js';
import workerModule from '../server/atencion-automatica.js';
import colaModule from '../server/atencion-cola.js';

const { verifySignature, processWebhook } = webhookModule._test;
const { listar, leer, marcar, reclamar, liberar, eliminar, claimIdFor } = inboxHandler._test;
const {
    CONFIG_PATH: ATENCION_CONFIG_PATH,
    SUGGESTIONS: ATENCION_SUGGESTIONS,
    ENVIOS: ATENCION_ENVIOS,
    CONSUMO: ATENCION_CONSUMO,
    guardarConfig: atencionGuardarConfig,
    leerConfig: atencionLeerConfig,
    procesar: atencionProcesar,
    listar: atencionListar,
    enviar: atencionEnviar,
    enviarResumen: atencionEnviarResumen,
    descartar: atencionDescartar,
    confirmarPedido: atencionConfirmarPedido,
} = atencionModule;
const {
    mesActual,
    validarConfigInput,
    normalizarConfigDoc,
    normalizarContadores,
    resumenConsumo,
    clasificarMensaje,
    esSoloCortesia,
    descuentoWebDeTexto,
    mapaDeUbicacion,
    construirTranscripcion,
    construirContextoNegocio,
    normalizarPedidoSugerido,
    sugerenciaIdPara,
} = atencionModule._test;
const {
    CONVERSATIONS,
    MESSAGES,
    CLAIMS,
    sha256Hex,
    firebaseConfig,
    encodeFields,
    decodeFields,
    decodeValue,
} = ycloud;

const { privateKey: TEST_PRIVATE_KEY } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const TEST_SECRET = 'whsec_test_secret';
const TEST_WABA = 'waba-test-1';
const TEST_NUMBER = '595986945445';
const TEST_ENV = {
    YCLOUD_WEBHOOK_SECRET: TEST_SECRET,
    YCLOUD_WABA_ID: TEST_WABA,
    YCLOUD_WA_NUMBER: TEST_NUMBER,
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
        project_id: 'mi-barrio-test',
        client_email: 'ycloud-test@mi-barrio-test.iam.gserviceaccount.com',
        private_key: TEST_PRIVATE_KEY,
    }),
    FIREBASE_WEB_API_KEY: 'test-web-api-key',
    TPV_ADMIN_UID: 'admin-uid-1',
};

// ===== Backend harness =====

const DOC_PREFIX = 'projects/mi-barrio-test/databases/(default)/documents';

function jsonResult(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(body),
        json: async () => body,
    };
}

function fsError(status, code, message) {
    return jsonResult(status, { error: { code: status, status: code, message } });
}

function parseFirestorePath(url) {
    const pathname = new URL(url).pathname;
    const marker = '/documents';
    const at = pathname.indexOf(marker);
    assert.ok(at >= 0, 'URL de Firestore inesperada: ' + url);
    let rest = pathname.slice(at + marker.length);
    let action = '';
    const colon = rest.lastIndexOf(':');
    if (colon >= 0) {
        action = rest.slice(colon + 1);
        rest = rest.slice(0, colon);
    }
    return { action, parts: rest.split('/').filter(Boolean).map(decodeURIComponent) };
}

function docNameFromPath(relativePath) {
    return DOC_PREFIX + '/' + relativePath.split('/').map(encodeURIComponent).join('/');
}

function pathFromDocName(name) {
    assert.ok(name.startsWith(DOC_PREFIX + '/'), 'Documento con prefijo inesperado: ' + name);
    return name.slice(DOC_PREFIX.length + 1).split('/').map(decodeURIComponent).join('/');
}

function createFakeFirestore() {
    const docs = new Map();
    const versions = new Map();
    const transactions = new Map();
    let txId = 0;

    function documentPayload(relativePath) {
        return {
            name: docNameFromPath(relativePath),
            fields: docs.get(relativePath),
            updateTime: new Date().toISOString(),
        };
    }

    function seed(relativePath, fields) {
        docs.set(relativePath, encodeFields(fields));
        versions.set(relativePath, (versions.get(relativePath) || 0) + 1);
    }

    function read(relativePath) {
        return docs.has(relativePath) ? decodeFields(docs.get(relativePath)) : null;
    }

    function handle(method, url, options = {}) {
        const { action, parts } = parseFirestorePath(url);
        if (method === 'GET' && !action) {
            const relativePath = parts.join('/');
            const tx = transactions.get(new URL(url).searchParams.get('transaction'));
            if (tx) tx.set(relativePath, versions.get(relativePath) || 0);
            if (!docs.has(relativePath)) return fsError(404, 'NOT_FOUND', 'Documento inexistente.');
            return jsonResult(200, documentPayload(relativePath));
        }
        const body = options.body ? JSON.parse(options.body) : {};
        if (action === 'beginTransaction') {
            const transaction = 'tx-' + ++txId;
            transactions.set(transaction, new Map());
            return jsonResult(200, { transaction });
        }
        if (action === 'rollback') {
            transactions.delete(body.transaction);
            return jsonResult(200, {});
        }
        if (action === 'runQuery') {
            const query = body.structuredQuery || {};
            const parentPrefix = parts.length ? parts.join('/') + '/' : '';
            const collectionId = query.from && query.from[0] && query.from[0].collectionId;
            assert.ok(collectionId, 'runQuery sin colección');
            const prefix = parentPrefix + collectionId + '/';
            let rows = [];
            for (const [relativePath, fields] of docs) {
                if (!relativePath.startsWith(prefix)) continue;
                const tail = relativePath.slice(prefix.length);
                if (!tail || tail.includes('/')) continue;
                const decoded = decodeFields(fields);
                const filter = query.where && query.where.fieldFilter;
                if (filter) {
                    const actual = decoded[filter.field.fieldPath];
                    const expected = decodeValue(filter.value);
                    if (filter.op === 'GREATER_THAN' && !(Number(actual) > Number(expected))) continue;
                    if (filter.op === 'EQUAL' && actual !== expected) continue;
                }
                rows.push({ relativePath, decoded, payload: documentPayload(relativePath) });
            }
            const orderBy = Array.isArray(query.orderBy) ? query.orderBy[0] : null;
            if (orderBy) {
                // Firestore deja fuera del índice los documentos sin el campo ordenado.
                rows = rows.filter(row => row.decoded[orderBy.field.fieldPath] !== undefined);
                const direction = orderBy.direction === 'DESCENDING' ? -1 : 1;
                rows.sort((a, b) => (Number(a.decoded[orderBy.field.fieldPath]) - Number(b.decoded[orderBy.field.fieldPath])) * direction);
            }
            const limit = query.limit && typeof query.limit === 'object' ? query.limit.value : query.limit;
            if (limit) rows = rows.slice(0, Number(limit));
            return jsonResult(200, rows.map(row => ({ document: row.payload, readTime: new Date().toISOString() })));
        }
        if (action === 'commit') {
            const writes = Array.isArray(body.writes) ? body.writes : [];
            const reads = transactions.get(body.transaction);
            if (reads && [...reads].some(([path, version]) => (versions.get(path) || 0) !== version)) {
                return fsError(409, 'ABORTED', 'Contención simulada de transacción.');
            }
            for (const write of writes) {
                if (!write.update || write.currentDocument?.exists !== false) continue;
                if (docs.has(pathFromDocName(write.update.name))) {
                    return fsError(409, 'ALREADY_EXISTS', 'Documento ya existente.');
                }
            }
            for (const write of writes) {
                if (write.delete) {
                    const path = pathFromDocName(write.delete);
                    docs.delete(path);
                    versions.set(path, (versions.get(path) || 0) + 1);
                    continue;
                }
                if (!write.update) continue;
                const relativePath = pathFromDocName(write.update.name);
                const incoming = write.update.fields || {};
                const mask = write.updateMask && write.updateMask.fieldPaths;
                let current;
                if (Array.isArray(mask) && mask.length) {
                    current = { ...(docs.get(relativePath) || {}) };
                    for (const fieldPath of mask) {
                        if (incoming[fieldPath] === undefined) delete current[fieldPath];
                        else current[fieldPath] = incoming[fieldPath];
                    }
                } else {
                    current = { ...incoming };
                }
                for (const transform of write.updateTransforms || []) {
                    const delta = Number(transform.increment?.integerValue || 0);
                    const existing = Number(current[transform.fieldPath]?.integerValue || 0);
                    const value = transform.maximum ? Math.max(existing, Number(transform.maximum.integerValue)) : existing + delta;
                    current[transform.fieldPath] = { integerValue: String(value) };
                }
                docs.set(relativePath, current);
                versions.set(relativePath, (versions.get(relativePath) || 0) + 1);
            }
            transactions.delete(body.transaction);
            return jsonResult(200, {
                writeResults: writes.map(() => ({ updateTime: new Date().toISOString() })),
                commitTime: new Date().toISOString(),
            });
        }
        throw new Error('Operación Firestore no simulada: ' + method + ' ' + action);
    }

    return {
        docs,
        seed,
        read,
        handle,
        get size() { return docs.size; },
        findByField(collectionPrefix, field, value) {
            const prefix = collectionPrefix + '/';
            for (const [relativePath, fields] of docs) {
                if (!relativePath.startsWith(prefix)) continue;
                const tail = relativePath.slice(prefix.length);
                if (!tail || tail.includes('/')) continue;
                const decoded = decodeFields(fields);
                if (decoded[field] === value) {
                    return { id: tail, ...decoded };
                }
            }
            return null;
        },
    };
}

function makeBackendFetch(store, {
    adminUid = 'admin-uid-1',
    adminToken = 'admin-token',
    aiHandler = null,
    ycloudHandler = null,
} = {}) {
    return async (url, options = {}) => {
        const target = String(url);
        const method = String(options.method || 'GET').toUpperCase();
        if (target === 'https://oauth2.googleapis.com/token') {
            return jsonResult(200, { access_token: 'fake-google-token', expires_in: 3600 });
        }
        if (target.includes('firestore.googleapis.com')) {
            return store.handle(method, target, options);
        }
        if (target.includes('identitytoolkit.googleapis.com')) {
            const body = JSON.parse(options.body || '{}');
            if (body.idToken === adminToken) return jsonResult(200, { users: [{ localId: adminUid }] });
            return jsonResult(400, { error: { message: 'INVALID_ID_TOKEN' } });
        }
        if (target === 'https://api.openai.com/v1/chat/completions' || target === 'https://api.anthropic.com/v1/messages') {
            if (typeof aiHandler === 'function') return aiHandler(target, options);
            throw new Error('Fetch de IA no simulado: ' + target);
        }
        if (target.startsWith('https://api.ycloud.com/')) {
            if (typeof ycloudHandler === 'function') return ycloudHandler(target, options);
            throw new Error('Fetch de YCloud no simulado: ' + target);
        }
        throw new Error('Fetch no simulado: ' + target);
    };
}

const ENV_KEYS = [
    'YCLOUD_WEBHOOK_SECRET', 'YCLOUD_WABA_ID', 'YCLOUD_WA_NUMBER', 'YCLOUD_API_KEY', 'YCLOUD_API_BASE',
    'FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_SERVICE_ACCOUNT_JSON',
    'FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY',
    'FIREBASE_WEB_API_KEY', 'TPV_ADMIN_UID',
    'IA_PROVIDER', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'OPENAI_MAX_OUTPUT_TOKENS',
    'OPENAI_PRICE_INPUT_PER_1M', 'OPENAI_PRICE_OUTPUT_PER_1M',
    'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'ANTHROPIC_MAX_OUTPUT_TOKENS',
    'ANTHROPIC_PRICE_INPUT_PER_1M', 'ANTHROPIC_PRICE_OUTPUT_PER_1M',
];

const ATENCION_ENV = {
    ...TEST_ENV,
    YCLOUD_API_KEY: 'ycloud-test-key',
    IA_PROVIDER: 'openai',
    OPENAI_API_KEY: 'openai-test-key',
    OPENAI_MODEL: 'gpt-4o-mini',
    OPENAI_PRICE_INPUT_PER_1M: '0.15',
    OPENAI_PRICE_OUTPUT_PER_1M: '0.6',
};

function setProcessEnv(values) {
    const previous = {};
    for (const key of ENV_KEYS) {
        previous[key] = process.env[key];
        if (values[key] === undefined) delete process.env[key];
        else process.env[key] = values[key];
    }
    ycloud.resetServerCaches();
    return () => {
        for (const key of ENV_KEYS) {
            if (previous[key] === undefined) delete process.env[key];
            else process.env[key] = previous[key];
        }
        ycloud.resetServerCaches();
    };
}

// ===== Webhook fixtures =====

function signedRequest(payload, { secret = TEST_SECRET, timestamp = Math.floor(Date.now() / 1000), signature } = {}) {
    const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const value = signature ?? crypto.createHmac('sha256', secret).update(timestamp + '.').update(raw).digest('hex');
    return new Request('https://pedido-delivery.vercel.app/api/ycloud-webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'ycloud-signature': `t=${timestamp},s=${value}` },
        body: raw,
    });
}

async function postWebhook(store, payload, options = {}) {
    const env = options.env || TEST_ENV;
    const nowMs = options.nowMs || Date.now();
    const request = options.request || signedRequest(payload, {
        timestamp: Math.floor(nowMs / 1000),
        ...(options.signature ? { signature: options.signature } : {}),
    });
    const fetchFn = options.fetchFn || makeBackendFetch(store);
    const response = await processWebhook(request, { env, fetchFn, nowMs });
    return { status: response.status, body: await response.json() };
}

function inboundPayload({
    eventId = 'evt_1',
    wamid = 'wamid-1',
    messageId = 'msg-1',
    from = '+595981123456',
    to = '+595986945445',
    wabaId = TEST_WABA,
    sendTime = '2026-12-21T12:00:00.000Z',
    type = 'text',
    message = {},
    profileName = 'Ana Pérez',
    payloadWaba = wabaId,
} = {}) {
    const base = {
        wamid,
        wabaId,
        from,
        to,
        sendTime,
        type,
        customerProfile: { name: profileName },
        ...message,
    };
    if (type === 'text' && !message.text) base.text = { body: 'Hola, quiero una muzza grande' };
    if (!base.id) base.id = messageId;
    return {
        id: eventId,
        type: 'whatsapp.inbound_message.received',
        wabaId: payloadWaba,
        createTime: sendTime,
        whatsappInboundMessage: base,
    };
}

function echoPayload({
    eventId = 'evt_echo_1',
    wamid = 'wamid-echo-1',
    from = '+595986945445',
    to = '+595981123456',
    wabaId = TEST_WABA,
    sendTime = '2026-12-21T12:02:00.000Z',
    text = 'Hola Ana, ya tomamos tu pedido',
} = {}) {
    return {
        id: eventId,
        type: 'whatsapp.smb.message.echoes',
        wabaId,
        createTime: sendTime,
        whatsappMessage: {
            id: 'msg-echo-1',
            wamid,
            wabaId,
            from,
            to,
            sendTime,
            type: 'text',
            text: { body: text },
        },
    };
}

function seedConversation(store, id, { nombre = 'Ana Pérez', mensajes = [], iaPedidoWebPendiente = false } = {}) {
    const last = mensajes[mensajes.length - 1] || null;
    store.seed(`${CONVERSATIONS}/${id}`, {
        clienteTelefono: '+' + id,
        clienteNombre: nombre,
        pendientes: mensajes.filter(message => message.estado === 'pendiente').length,
        totalMensajes: mensajes.length,
        ultimoMensaje: last?.contenido || '',
        ultimoTipo: last?.tipo || 'text',
        ultimoRol: last?.rol || 'cliente',
        ultimoFechaMs: last?.fechaMs || 0,
        ...(iaPedidoWebPendiente ? { iaPedidoWebPendiente: true } : {}),
    });
    for (const message of mensajes) {
        store.seed(`${CONVERSATIONS}/${id}/${MESSAGES}/${message.id}`, message);
    }
}

const storedText = (id, contenido, fechaMs, extra = {}) => ({
    id,
    wamid: 'wamid-' + id,
    rol: 'cliente',
    direccion: 'entrante',
    tipo: 'text',
    contenido,
    fecha: new Date(fechaMs).toISOString(),
    fechaMs,
    estado: 'pendiente',
    ubicacion: null,
    multimedia: null,
    ...extra,
});

// ===== Webhook tests =====

test('YCloud webhook rejects invalid signature, stale timestamp and missing config', async () => {
    assert.equal(typeof webhookModule.fetch, 'function');
    const store = createFakeFirestore();
    const nowMs = Date.now();
    const payload = inboundPayload();

    const invalid = await postWebhook(store, payload, { nowMs, signature: '00'.repeat(32) });
    assert.equal(invalid.status, 401);
    assert.match(invalid.body.error, /Firma/);
    assert.equal(store.size, 0);

    const stale = await postWebhook(store, payload, {
        nowMs,
        request: signedRequest(payload, { timestamp: Math.floor(nowMs / 1000) - 301 }),
    });
    assert.equal(stale.status, 401);
    assert.equal(store.size, 0);

    const missing = await postWebhook(store, payload, {
        nowMs,
        env: { ...TEST_ENV, YCLOUD_WEBHOOK_SECRET: '' },
    });
    assert.equal(missing.status, 503);
    assert.equal(store.size, 0);

    assert.equal(webhookModule._test.verifySignature(
        Buffer.from(JSON.stringify(payload)),
        't=1,s=' + '00'.repeat(32),
        TEST_SECRET,
        nowMs,
    ), false);
    assert.equal(verifySignature(Buffer.from('x'), 'bad', TEST_SECRET, nowMs), false);
});

test('YCloud inbound stores normalized message, deduplicates by wamid and filters WABA/number/event', async () => {
    const store = createFakeFirestore();
    const payload = inboundPayload({
        wamid: 'wamid-dedupe-1',
        from: '+595 981-123-456',
        sendTime: '2026-12-21T12:00:00.000Z',
    });
    const first = await postWebhook(store, payload);
    assert.equal(first.status, 200);
    assert.equal(first.body.almacenado, true);
    assert.equal(first.body.duplicado, false);
    assert.equal(first.body.conversacionId, '595981123456');
    const messageDocId = sha256Hex('wamid-dedupe-1');
    assert.equal(first.body.mensajeId, messageDocId);

    const messagePath = `${CONVERSATIONS}/595981123456/${MESSAGES}/${messageDocId}`;
    const stored = store.read(messagePath);
    assert.ok(stored);
    assert.equal(stored.conversacionId, '595981123456');
    assert.equal(stored.clienteTelefono, '+595981123456');
    assert.equal(stored.clienteNombre, 'Ana Pérez');
    assert.equal(stored.direccion, 'entrante');
    assert.equal(stored.rol, 'cliente');
    assert.equal(stored.tipo, 'text');
    assert.equal(stored.contenido, 'Hola, quiero una muzza grande');
    assert.equal(stored.fecha, '2026-12-21T12:00:00.000Z');
    assert.equal(stored.fechaMs, Date.parse('2026-12-21T12:00:00.000Z'));
    assert.equal(stored.estado, 'pendiente');
    assert.equal(stored.wabaId, TEST_WABA);
    assert.equal(stored.numeroNegocio, '+595986945445');
    assert.equal(stored.ubicacion, null);
    assert.equal(stored.multimedia, null);

    const summary = store.read(`${CONVERSATIONS}/595981123456`);
    assert.equal(summary.pendientes, 1);
    assert.equal(summary.totalMensajes, 1);
    assert.equal(summary.clienteTelefono, '+595981123456');
    assert.equal(summary.clienteNombre, 'Ana Pérez');
    assert.equal(summary.ultimoRol, 'cliente');
    assert.equal(summary.ultimoMensaje, 'Hola, quiero una muzza grande');

    const duplicate = await postWebhook(store, inboundPayload({
        eventId: 'evt_2',
        messageId: 'msg-2',
        wamid: 'wamid-dedupe-1',
    }));
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.almacenado, false);
    assert.equal(duplicate.body.duplicado, true);
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).pendientes, 1);
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).totalMensajes, 1);

    const wrongNumber = await postWebhook(store, inboundPayload({ eventId: 'evt_3', messageId: 'msg-3', wamid: 'wamid-3', to: '+595900000000' }));
    assert.equal(wrongNumber.status, 200);
    assert.equal(wrongNumber.body.ignored, true);
    assert.equal(wrongNumber.body.motivo, 'fuera_de_numero');

    const wrongWaba = await postWebhook(store, inboundPayload({ eventId: 'evt_4', messageId: 'msg-4', wamid: 'wamid-4', wabaId: 'waba-otro' }));
    assert.equal(wrongWaba.status, 200);
    assert.equal(wrongWaba.body.ignored, true);
    assert.equal(wrongWaba.body.motivo, 'fuera_de_waba');

    const unsupported = await postWebhook(store, { id: 'evt_5', type: 'whatsapp.message.updated', whatsappMessage: {} });
    assert.equal(unsupported.status, 200);
    assert.equal(unsupported.body.ignored, true);
    assert.equal(unsupported.body.motivo, 'evento_no_soportado');

    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).pendientes, 1);
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).totalMensajes, 1);
});

test('YCloud stores location/media metadata and SMB echoes as local without incrementing pending', async () => {
    const store = createFakeFirestore();
    const location = await postWebhook(store, inboundPayload({
        eventId: 'evt_loc', messageId: 'msg-loc', wamid: 'wamid-loc',
        sendTime: '2026-12-21T12:01:00.000Z', type: 'location',
        message: {
            location: { latitude: -25.3123, longitude: -57.6123, name: 'Casa', address: 'Av. España' },
        },
    }));
    assert.equal(location.status, 200);
    const locDoc = store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/${sha256Hex('wamid-loc')}`);
    assert.equal(locDoc.tipo, 'location');
    assert.equal(locDoc.contenido, 'Casa');
    assert.deepEqual(locDoc.ubicacion, { latitude: -25.3123, longitude: -57.6123, name: 'Casa', address: 'Av. España' });
    assert.equal(locDoc.multimedia, null);

    const image = await postWebhook(store, inboundPayload({
        eventId: 'evt_img', messageId: 'msg-img', wamid: 'wamid-img',
        sendTime: '2026-12-21T12:01:30.000Z', type: 'image',
        message: {
            image: {
                id: 'media-1',
                link: 'https://media.example.com/foto.jpg',
                mime_type: 'image/jpeg',
                caption: 'Comprobante',
            },
        },
    }));
    assert.equal(image.status, 200);
    const imageDoc = store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/${sha256Hex('wamid-img')}`);
    assert.equal(imageDoc.contenido, 'Comprobante');
    assert.equal(imageDoc.multimedia.id, 'media-1');
    assert.equal(imageDoc.multimedia.mime_type, 'image/jpeg');
    assert.equal(imageDoc.multimedia.caption, 'Comprobante');

    const echo = await postWebhook(store, echoPayload());
    assert.equal(echo.status, 200);
    assert.equal(echo.body.almacenado, true);
    const echoDoc = store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/${sha256Hex('wamid-echo-1')}`);
    assert.equal(echoDoc.rol, 'local');
    assert.equal(echoDoc.direccion, 'saliente');
    assert.equal(echoDoc.estado, 'registrado');
    assert.equal(echoDoc.contenido, 'Hola Ana, ya tomamos tu pedido');

    const summary = store.read(`${CONVERSATIONS}/595981123456`);
    assert.equal(summary.pendientes, 2, 'echo does not add a pending message');
    assert.equal(summary.totalMensajes, 3);
    assert.equal(summary.ultimoRol, 'local');
    assert.equal(summary.ultimoMensaje, 'Hola Ana, ya tomamos tu pedido');

    const foreignEcho = await postWebhook(store, echoPayload({
        eventId: 'evt_echo_2',
        wamid: 'wamid-echo-2',
        from: '+595900000000',
    }));
    assert.equal(foreignEcho.status, 200);
    assert.equal(foreignEcho.body.ignored, true);
    assert.equal(foreignEcho.body.motivo, 'fuera_de_numero');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).totalMensajes, 3);
});

// ===== Inbox tests =====

test('inbox lists pending conversations, returns chronological history and marks only pending messages', async () => {
    const store = createFakeFirestore();
    seedConversation(store, '595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [
            storedText('msg-b', 'Mensaje más nuevo', 2000),
            storedText('msg-local', 'Respuesta del local', 1500, {
                rol: 'local', direccion: 'saliente', tipo: 'text', estado: 'registrado',
            }),
            storedText('msg-a', 'Mensaje más viejo', 1000),
        ],
    });
    const fb = firebaseConfig(TEST_ENV);
    const fetchFn = makeBackendFetch(store);

    const listed = await listar(fb, fetchFn);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.ok, true);
    assert.equal(listed.body.conversaciones.length, 1);
    const conv = listed.body.conversaciones[0];
    assert.equal(conv.id, '595981123456');
    assert.equal(conv.nombre, 'Ana Pérez');
    assert.equal(conv.telefono, '+595981123456');
    assert.equal(conv.pendientes, 2);
    assert.equal(conv.totalMensajes, 3);

    const read = await leer(fb, fetchFn, { conversacionId: '595981123456' });
    assert.equal(read.status, 200);
    assert.equal(read.body.ok, true);
    assert.equal(read.body.conversacion.nombre, 'Ana Pérez');
    assert.equal(read.body.conversacion.pendientes, 2);
    assert.deepEqual(read.body.conversacion.mensajes.map(message => message.id), ['msg-a', 'msg-local', 'msg-b']);
    assert.equal(read.body.conversacion.mensajes[0].contenido, 'Mensaje más viejo');
    assert.equal(read.body.conversacion.mensajes[1].rol, 'local');

    assert.equal((await leer(fb, fetchFn, { conversacionId: 'abc' })).status, 400);
    assert.equal((await leer(fb, fetchFn, { conversacionId: '595900000000' })).status, 404);

    const firstMark = await marcar(fb, fetchFn, { conversacionId: '595981123456', mensajeIds: ['msg-a'] });
    assert.equal(firstMark.status, 200);
    assert.equal(firstMark.body.marcados, 1);
    assert.equal(store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/msg-a`).estado, 'procesado');
    assert.ok(store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/msg-a`).procesadoEn > 0);
    assert.equal(store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/msg-b`).estado, 'pendiente');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).pendientes, 1);

    const repeatedMark = await marcar(fb, fetchFn, { conversacionId: '595981123456', mensajeIds: ['msg-a'] });
    assert.equal(repeatedMark.status, 200);
    assert.equal(repeatedMark.body.marcados, 0);
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).pendientes, 1);

    const secondMark = await marcar(fb, fetchFn, { conversacionId: '595981123456', mensajeIds: ['msg-a', 'msg-b', 'msg-local'] });
    assert.equal(secondMark.status, 200);
    assert.equal(secondMark.body.marcados, 1, 'only the still-pending message is marked');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).pendientes, 0);
    assert.equal(store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/msg-local`).estado, 'registrado');

    const emptyList = await listar(fb, fetchFn);
    assert.equal(emptyList.body.conversaciones.length, 1, 'processed contacts stay visible');
    assert.equal(emptyList.body.conversaciones[0].id, '595981123456');
    assert.equal(emptyList.body.conversaciones[0].pendientes, 0);
    assert.equal((await marcar(fb, fetchFn, { conversacionId: '595981123456', mensajeIds: [] })).status, 400);
});

test('inbox claims prevent duplicate orders and can be released when saving fails', async () => {
    const store = createFakeFirestore();
    seedConversation(store, '595981123456', {
        mensajes: [
            storedText('c1', 'Primero', 1000),
            storedText('c2', 'Segundo', 2000),
            storedText('c3', 'Ya procesado', 500, { estado: 'procesado' }),
        ],
    });
    const fb = firebaseConfig(TEST_ENV);
    const fetchFn = makeBackendFetch(store);
    const body = { conversacionId: '595981123456', mensajeIds: ['c2', 'c1'] };

    const claim = await reclamar(fb, fetchFn, body);
    assert.equal(claim.status, 200);
    assert.equal(claim.body.reclamoId, claimIdFor(['c1', 'c2']));
    const claimDoc = store.read(`${CONVERSATIONS}/595981123456/${CLAIMS}/${claim.body.reclamoId}`);
    assert.equal(claimDoc.estado, 'reclamado');
    assert.deepEqual(claimDoc.mensajeIds, ['c1', 'c2']);

    const duplicate = await reclamar(fb, fetchFn, body);
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.code, 'ya_reclamado');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).pendientes, 2, 'claiming never marks messages');

    const released = await liberar(fb, fetchFn, {
        conversacionId: '595981123456',
        reclamoId: claim.body.reclamoId,
    });
    assert.equal(released.status, 200);
    assert.equal(released.body.ok, true);
    assert.equal(store.read(`${CONVERSATIONS}/595981123456/${CLAIMS}/${claim.body.reclamoId}`), null);

    const reclaimed = await reclamar(fb, fetchFn, body);
    assert.equal(reclaimed.status, 200);
    assert.equal(reclaimed.body.reclamoId, claim.body.reclamoId);

    const releasedByMessages = await liberar(fb, fetchFn, { conversacionId: '595981123456', mensajeIds: ['c1', 'c2'] });
    assert.equal(releasedByMessages.status, 200);
    assert.equal(store.read(`${CONVERSATIONS}/595981123456/${CLAIMS}/${claim.body.reclamoId}`), null);

    const processedConflict = await reclamar(fb, fetchFn, { conversacionId: '595981123456', mensajeIds: ['c1', 'c3'] });
    assert.equal(processedConflict.status, 409);
    assert.equal(processedConflict.body.code, 'ya_procesado');

    const missingConflict = await reclamar(fb, fetchFn, { conversacionId: '595981123456', mensajeIds: ['no-existe'] });
    assert.equal(missingConflict.status, 409);
    assert.equal(missingConflict.body.code, 'ya_procesado');

    assert.equal((await reclamar(fb, fetchFn, { conversacionId: '595981123456', mensajeIds: [] })).status, 400);
});

test('bandeja: eliminar borra de Mi Barrio IA historial, reclamos, cola y sugerencias sin tocar otros chats', async () => {
    const store = createFakeFirestore();
    const id = '595981123456';
    const otro = '595989999999';
    seedConversation(store, id, {
        mensajes: [storedText('e1', 'Quiero una muzza', 1000), storedText('e2', 'Y una chica', 2000)],
    });
    seedConversation(store, otro, { nombre: 'Bruno', mensajes: [storedText('o1', 'Otro cliente', 3000)] });
    store.seed(`${colaModule.COLA}/${id}`, { conversacionId: id, pendiente: true, revision: 'r1' });
    store.seed(`${CONVERSATIONS}/${id}/${CLAIMS}/claim-1`, { conversacionId: id, estado: 'reclamado' });
    const sugerenciaA = 'a'.repeat(64);
    const sugerenciaB = 'b'.repeat(64);
    seedSuggestion(store, sugerenciaA, { conversacionId: id });
    seedSuggestion(store, sugerenciaB, { conversacionId: otro });
    const fb = firebaseConfig(TEST_ENV);
    const fetchFn = makeBackendFetch(store);

    const deleted = await eliminar(fb, fetchFn, { conversacionId: id });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.ok, true);
    assert.equal(deleted.body.mensajes, 2);
    assert.equal(deleted.body.sugerencias, 1);
    assert.equal(store.read(`${CONVERSATIONS}/${id}`), null, 'el chat desaparece de la bandeja');
    assert.equal(store.read(`${CONVERSATIONS}/${id}/${MESSAGES}/e1`), null);
    assert.equal(store.read(`${CONVERSATIONS}/${id}/${MESSAGES}/e2`), null);
    assert.equal(store.read(`${CONVERSATIONS}/${id}/${CLAIMS}/claim-1`), null);
    assert.equal(store.read(`${colaModule.COLA}/${id}`), null, 'no queda trabajo encolado');
    assert.equal(store.read(`${ATENCION_SUGGESTIONS}/${sugerenciaA}`), null, 'se borra también de automatizaciones');
    assert.ok(store.read(`${CONVERSATIONS}/${otro}`), 'los demás chats siguen intactos');
    assert.ok(store.read(`${ATENCION_SUGGESTIONS}/${sugerenciaB}`), 'las demás sugerencias siguen intactas');
    assert.deepEqual((await listar(fb, fetchFn)).body.conversaciones.map(item => item.id), [otro]);

    const repetido = await eliminar(fb, fetchFn, { conversacionId: id });
    assert.equal(repetido.status, 200, 'borrar dos veces no rompe la bandeja');
    assert.equal((await eliminar(fb, fetchFn, { conversacionId: 'invalida' })).status, 400);
});

test('bandeja: eliminar conserva el interruptor del asistente y el chat vuelve como nuevo', async () => {
    const store = createFakeFirestore();
    const id = '595981123456';
    seedConversation(store, id, { mensajes: [storedText('e1', 'Pedido viejo', 1000)] });
    store.seed(`${CONVERSATIONS}/${id}`, {
        clienteTelefono: '+' + id, clienteNombre: 'Ana Pérez',
        pendientes: 1, totalMensajes: 1, ultimoMensaje: 'Pedido viejo', ultimoFechaMs: 1000,
        iaActiva: true, iaGeneracion: 'gen-vieja', iaDesde: 1,
        iaPedidoListo: 'a'.repeat(64), iaEstado: 'pedido_listo',
    });
    store.seed(`${colaModule.COLA}/${id}`, { conversacionId: id, pendiente: true, activa: true, revision: 'r1' });
    const fb = firebaseConfig(TEST_ENV);
    const fetchFn = makeBackendFetch(store);

    const deleted = await eliminar(fb, fetchFn, { conversacionId: id });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.iaActiva, true);
    const conv = store.read(`${CONVERSATIONS}/${id}`);
    assert.ok(conv, 'queda solo el interruptor del asistente');
    assert.equal(conv.iaActiva, true, 'el asistente sigue activado para ese cliente');
    assert.equal(conv.iaPedidoListo, undefined, 'sin pedido pendiente');
    assert.equal(conv.ultimoFechaMs, undefined, 'sin resumen: no ocupa las pestañas');
    assert.equal(conv.pendientes, undefined);
    assert.notEqual(conv.iaGeneracion, 'gen-vieja', 'generación nueva');
    assert.equal(conv.iaReiniciadoEn, conv.iaDesde);
    assert.ok(conv.iaReiniciadoEn > 0, 'corte duro para mensajes atrasados');
    assert.equal(store.read(`${CONVERSATIONS}/${id}/${MESSAGES}/e1`), null);
    assert.deepEqual(store.read(`${colaModule.COLA}/${id}`), { activa: true, pendiente: false });
    assert.deepEqual((await listar(fb, fetchFn)).body.conversaciones, [], 'el chat ya no ocupa la bandeja');

    const nowMs = Date.now();
    const received = await postWebhook(store, inboundPayload({
        wamid: 'nuevo-1',
        sendTime: new Date(nowMs).toISOString(),
        message: { text: { body: 'Hola, quiero una muzza nueva' } },
    }), { store, nowMs });
    assert.equal(received.status, 200);
    const after = store.read(`${CONVERSATIONS}/${id}`);
    assert.equal(after.totalMensajes, 1, 'empieza de cero, sin historial anterior');
    assert.equal(after.pendientes, 1);
    assert.equal(after.iaActiva, true, 'sigue activado sin volver a prenderlo');
    assert.equal(store.read(`${CONVERSATIONS}/${id}/${MESSAGES}/${sha256Hex('nuevo-1')}`).contenido,
        'Hola, quiero una muzza nueva');
    assert.equal(store.read(`${colaModule.COLA}/${id}`).activa, true, 'el turno automático sigue habilitado');
    assert.equal(store.read(`${colaModule.COLA}/${id}`).pendiente, true, 'queda trabajo para el turno');
    assert.deepEqual((await listar(fb, fetchFn)).body.conversaciones.map(item => item.id), [id],
        'el chat reaparece recién con el mensaje nuevo');
});

test('bandeja: eliminar respeta un trabajo vivo y limpia envíos ya cerrados', async () => {
    const store = createFakeFirestore();
    const id = '595981123456';
    seedConversation(store, id, { mensajes: [storedText('e1', 'Quiero una muzza', 1000)] });
    const enProceso = 'c'.repeat(64);
    const ahora = Date.now();
    seedSuggestion(store, enProceso, { conversacionId: id, estado: 'procesando', actualizadoEn: ahora });
    const fb = firebaseConfig(TEST_ENV);
    const fetchFn = makeBackendFetch(store);

    const ocupado = await eliminar(fb, fetchFn, { conversacionId: id });
    assert.equal(ocupado.status, 409);
    assert.equal(ocupado.body.code, 'sugerencia_procesando');
    assert.ok(store.read(`${CONVERSATIONS}/${id}`), 'no borra nada mientras procesa');

    store.seed(`${ATENCION_SUGGESTIONS}/${enProceso}`, { conversacionId: id, estado: 'pendiente', actualizadoEn: ahora });
    store.seed(`${ATENCION_ENVIOS}/${enProceso}`, { sugerenciaId: enProceso, estado: 'enviando', actualizadoEn: ahora });
    const enviando = await eliminar(fb, fetchFn, { conversacionId: id });
    assert.equal(enviando.status, 409);
    assert.equal(enviando.body.code, 'envio_en_curso');
    assert.ok(store.read(`${CONVERSATIONS}/${id}`), 'conserva el chat hasta que termine el envío');

    // Un envío ya cerrado deja su documento de lock: no debe bloquear nunca.
    store.seed(`${ATENCION_ENVIOS}/${enProceso}`, { sugerenciaId: enProceso, estado: 'enviado', actualizadoEn: ahora });
    const enviado = await eliminar(fb, fetchFn, { conversacionId: id });
    assert.equal(enviado.status, 200, 'un envío cerrado no bloquea el borrado');
    assert.equal(store.read(`${CONVERSATIONS}/${id}`), null);
    assert.equal(store.read(`${ATENCION_ENVIOS}/${enProceso}`), null, 'limpia el lock del envío');
});

test('inbox endpoint enforces admin auth, CORS and configuration', async () => {
    const store = createFakeFirestore();
    seedConversation(store, '595981123456', { mensajes: [storedText('m1', 'Hola', 1000)] });
    const realFetch = globalThis.fetch;
    let restoreEnv = setProcessEnv(TEST_ENV);

    function makeRes() {
        return {
            statusCode: 0,
            headers: {},
            body: undefined,
            setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
            end(data) { this.body = data; },
        };
    }
    async function call(req) {
        const res = makeRes();
        await inboxHandler(req, res);
        return {
            status: res.statusCode,
            headers: res.headers,
            body: res.body && typeof res.body === 'string' ? JSON.parse(res.body) : res.body,
        };
    }
    function postReq(overrides = {}) {
        const headers = {
            origin: 'https://pedido-delivery.vercel.app',
            host: 'pedido-delivery.vercel.app',
            ...(overrides.headers || {}),
        };
        const body = { accion: 'listar', ...(overrides.body || {}) };
        return { ...overrides, method: 'POST', headers, body };
    }

    try {
        globalThis.fetch = makeBackendFetch(store);

        // Missing configuration is checked before auth.
        restoreEnv();
        restoreEnv = setProcessEnv({});
        const unconfigured = await call(postReq({ headers: { authorization: 'Bearer admin-token' } }));
        assert.equal(unconfigured.status, 503);
        restoreEnv();
        restoreEnv = setProcessEnv(TEST_ENV);

        const options = await call({
            method: 'OPTIONS',
            headers: { origin: 'https://pedido-delivery.vercel.app', host: 'pedido-delivery.vercel.app' },
        });
        assert.equal(options.status, 204);
        assert.equal(options.headers['access-control-allow-origin'], 'https://pedido-delivery.vercel.app');

        const wrongMethod = await call({
            method: 'GET',
            headers: { origin: 'https://pedido-delivery.vercel.app', host: 'pedido-delivery.vercel.app' },
        });
        assert.equal(wrongMethod.status, 405);

        const evilOrigin = await call(postReq({ headers: { origin: 'https://evil.example' } }));
        assert.equal(evilOrigin.status, 403);

        const noAuth = await call(postReq());
        assert.equal(noAuth.status, 401);
        assert.match(noAuth.body.error, /sesión/);

        const invalidToken = await call(postReq({ headers: { authorization: 'Bearer otro-token' } }));
        assert.equal(invalidToken.status, 401);

        globalThis.fetch = makeBackendFetch(store, { adminUid: 'otro-uid' });
        const notAdmin = await call(postReq({ headers: { authorization: 'Bearer admin-token' } }));
        assert.equal(notAdmin.status, 403);
        assert.match(notAdmin.body.error, /administrador/);

        globalThis.fetch = makeBackendFetch(store);
        const listed = await call(postReq({ headers: { authorization: 'Bearer admin-token' } }));
        assert.equal(listed.status, 200);
        assert.equal(listed.body.ok, true);
        assert.equal(listed.body.conversaciones.length, 1);
        assert.equal(listed.headers['cache-control'], 'no-store');

        const badAction = await call(postReq({
            headers: { authorization: 'Bearer admin-token' },
            body: { accion: 'borrar' },
        }));
        assert.equal(badAction.status, 400);
    } finally {
        globalThis.fetch = realFetch;
        restoreEnv();
    }
});

// ===== Supervised AI attention backend =====

const ATENCION_MENU = {
    negocio: 'Mi Barrio',
    tamanos: {
        personal: { nombre: 'Pizza Personal', corto: 'Personal', limite: 1, borde: 5000, precios: { clasico: 20000, especial: 25000, gourmet: 30000 } },
        grande: { nombre: 'Pizza Grande', corto: 'Grande', limite: 2, borde: 15000, precios: { clasico: 60000, especial: 70000, gourmet: 80000 } },
    },
    sabores: { clasico: ['Muzza', 'Napolitana'], especial: ['Jamón'], gourmet: ['Cuatro Quesos'] },
    extras: [['coca', 'Coca Cola 1LT', 12000]],
    envios: [5000, 8000],
};

const ATENCION_LOCAL = {
    manual: 'abierto',
    mensaje: 'Estamos abiertos',
    agotados: ['Napolitana'],
    descuentoWeb: { activo: true, porcentaje: 15 },
    descuentoWebRetiro: { activo: false, porcentaje: 10 },
    horarios: { lunes: { abierto: true } },
    delivery: { tramos: [{ max: 3, costo: 5000 }], cobrar: true },
};

const ATENCION_NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const ATENCION_MES = mesActual(ATENCION_NOW);

function seedAtencionConfig(store, { config, menu = ATENCION_MENU, local = ATENCION_LOCAL, mesas = { mesas: [1, 2, 3] } } = {}) {
    if (config) store.seed(ATENCION_CONFIG_PATH, config);
    if (menu) store.seed('config/menu', menu);
    if (local) store.seed('config/local', local);
    if (mesas) store.seed('config/mesas', mesas);
}

function attentionAiOrder(overrides = {}) {
    return {
        accion: 'pedido',
        tipo: 'retiro',
        mesa: null,
        cliente: { nombre: 'Ana Pérez', celular: '+595981123456', referencia: null, mapa: null, notas: null },
        pizzas: [{ tamano: 'grande', sabores: ['Muzza'], borde: false, cantidad: 1 }],
        extras: [],
        pago: null,
        entrada: 'nuevo',
        descuento: { tipo: 'ninguno', valor: 0, motivo: null },
        faltantes: [],
        bloqueantes: [],
        aclaracion: 'Pedido interpretado',
        ...overrides,
    };
}

function attentionAiReply({ respuesta = '¡Hola Ana! Ya revisamos tu pedido.', aclaracion = 'Cliente pide muzza grande.', pedido = null, faltantes = [], bloqueantes = [] } = {}) {
    return { respuesta, aclaracion, faltantes, bloqueantes, pedido };
}

function openAiSuccess(content, usage = { prompt_tokens: 1000, completion_tokens: 500 }) {
    return jsonResult(200, {
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }],
        usage,
    });
}

function seedSuggestion(store, id, fields = {}) {
    store.seed(`${ATENCION_SUGGESTIONS}/${id}`, {
        conversacionId: '595981123456',
        clienteNombre: 'Ana Pérez',
        clienteTelefono: '+595981123456',
        mensajeIds: ['m1'],
        mensajesTexto: ['Hola, quiero una muzza grande'],
        respuesta: 'Borrador sugerido',
        aclaracion: 'Revisar pedido',
        faltantes: [],
        bloqueantes: [],
        pedido: null,
        estado: 'pendiente',
        creadoEn: ATENCION_NOW - 60000,
        actualizadoEn: ATENCION_NOW - 60000,
        ...fields,
    });
}

test('atención IA: filtro determinista, configuración y contexto de negocio vigente', () => {
    assert.equal(clasificarMensaje(storedText('a', 'Hola, quiero una muzza grande', 1)).tipo, 'relevante');
    assert.equal(clasificarMensaje(storedText('b', 'NUEVO PEDIDO - MI BARRIO\nPedido web #12', 1)).tipo, 'pedido_web');
    const proof = clasificarMensaje(storedText('c', 'Te paso el comprobante de la transferencia', 1));
    assert.equal(proof.tipo, 'ignorado');
    assert.equal(proof.motivo, 'comprobante_pago');
    const courtesy = clasificarMensaje(storedText('d', '¡Muchas gracias!', 1));
    assert.equal(courtesy.tipo, 'ignorado');
    assert.equal(courtesy.motivo, 'cortesia');
    assert.equal(clasificarMensaje({ ...storedText('e', '', 1), tipo: 'reaction' }).motivo, 'reaccion');
    assert.equal(clasificarMensaje({ ...storedText('f', '', 1), tipo: 'audio' }).motivo, 'audio_sin_transcripcion');
    assert.equal(clasificarMensaje({ ...storedText('g', '', 1), tipo: 'location', ubicacion: { latitude: -25.3, longitude: -57.6 } }).tipo, 'relevante');
    assert.equal(clasificarMensaje({ ...storedText('h', 'Hola', 1), rol: 'local', direccion: 'saliente' }).motivo, 'no_cliente');
    assert.equal(esSoloCortesia('Gracias!'), true);
    assert.equal(esSoloCortesia('Gracias, quiero una muzza'), false);
    assert.equal(mapaDeUbicacion({ latitude: -25.3, longitude: -57.6 }), 'https://maps.google.com/?q=-25.3,-57.6');
    assert.equal(mapaDeUbicacion({ url: 'javascript:alert(1)' }), '');
    assert.deepEqual(
        descuentoWebDeTexto('NUEVO PEDIDO - MI BARRIO\nDescuento web 15% en pizzas y borde'),
        { tipo: 'porcentaje', valor: 15, motivo: 'Descuento web 15%' },
    );
    assert.equal(descuentoWebDeTexto('Descuento web 15% en pizzas y borde'), null);
    assert.equal(descuentoWebDeTexto('NUEVO PEDIDO - MI BARRIO\nDescuento web 30% en pizzas y borde'), null);

    const transcription = construirTranscripcion([
        storedText('m1', 'Hola, quiero una muzza', 1000),
        { ...storedText('m2', 'Perfecto', 2000), rol: 'local', direccion: 'saliente' },
        { ...storedText('m3', '', 3000), tipo: 'location', ubicacion: { latitude: -25.3, longitude: -57.6 } },
        { ...storedText('m4', '', 4000), tipo: 'reaction' },
    ]);
    assert.equal(transcription, 'C: "Hola, quiero una muzza"\nL: "Perfecto"\nC: "[Ubicación: https://maps.google.com/?q=-25.3,-57.6]"');

    assert.equal(validarConfigInput({ activa: true, limiteMensual: 150 }).ok, true);
    assert.deepEqual(validarConfigInput({ activa: true, limiteMensual: 150 }).value, { activa: true, limiteMensual: 150 });
    for (const bad of [null, { activa: 'si', limiteMensual: 10 }, { activa: true, limiteMensual: 0 }, { activa: true, limiteMensual: 1.5 }, { activa: true, limiteMensual: 10001 }, { activa: true, limiteMensual: '' }]) {
        assert.equal(validarConfigInput(bad).ok, false);
    }
    assert.deepEqual(normalizarConfigDoc({}), { activa: false, limiteMensual: 200, actualizadoEn: null });
    assert.deepEqual(normalizarConfigDoc({ activa: true, limiteMensual: 99999, actualizadoEn: 123 }), { activa: true, limiteMensual: 200, actualizadoEn: 123 });
    assert.equal(mesActual(Date.UTC(2027, 0, 1, 2, 30, 0)), '2026-12');
    assert.equal(mesActual(Date.UTC(2027, 0, 1, 3, 30, 0)), '2027-01');
    const summary = resumenConsumo({ consultas: 5, costoMicroUsd: 1234567, mensajesEnviados: 2 }, { limiteMensual: 10 }, ATENCION_NOW);
    assert.equal(summary.mes, '2026-12');
    assert.equal(summary.consultas, 5);
    assert.equal(summary.costoUsd, 1.234567);
    assert.equal(summary.limite, 10);
    assert.equal(summary.restantes, 5);
    assert.equal(summary.mensajesEnviados, 2);

    const contexto = construirContextoNegocio(ATENCION_MENU, ATENCION_LOCAL, { mesas: [1, 2, 3] });
    assert.equal(contexto.ok, true);
    assert.deepEqual(contexto.catalogo.sabores.clasico, ['Muzza'], 'quita sabores agotados');
    assert.deepEqual(contexto.catalogo.sabores.especial, ['Jamón']);
    assert.equal(contexto.negocio.tamanos.grande.preciosListaGs.clasico, 60000);
    assert.deepEqual(contexto.negocio.atencion.promocionesVigentes, [
        { tipo: 'descuento_web_delivery', porcentaje: 15, aplicaA: 'pizzas y borde relleno de pedidos web' },
    ]);
    assert.deepEqual(contexto.negocio.atencion.mesasDisponibles, [1, 2, 3]);
    assert.equal(contexto.negocio.atencion.pedidoWeb, 'https://mibarriopizza.com');
    assert.deepEqual(contexto.catalogo.extras, [{ id: 'coca', nombre: 'Coca Cola 1LT' }]);

    const personalForzado = construirContextoNegocio({
        ...ATENCION_MENU,
        tamanos: { ...ATENCION_MENU.tamanos, personal: { ...ATENCION_MENU.tamanos.personal, limite: 4 } },
    }, ATENCION_LOCAL, null);
    assert.equal(personalForzado.ok, true);
    assert.equal(personalForzado.catalogo.tamanos.find(size => size.id === 'personal').limite, 1);
    assert.equal(personalForzado.negocio.tamanos.personal.limiteSabores, 1);
    assert.equal(construirContextoNegocio(null, null, null).ok, false);

    const ubicacion = 'https://maps.google.com/?q=-25.3,-57.6';
    const descuento = { tipo: 'porcentaje', valor: 15, motivo: 'Descuento web 15%' };
    const normalized = normalizarPedidoSugerido(attentionAiOrder({ tipo: 'retiro', mesa: 7, operaciones: [{ accion: 'cobrar' }] }), {
        catalogo: contexto.catalogo,
        mesas: contexto.mesas,
        ubicacionMapa: ubicacion,
        descuentoWeb: descuento,
    });
    assert.equal(normalized.accion, 'pedido');
    assert.equal(normalized.entrada, 'nuevo');
    assert.equal(normalized.tipo, 'delivery', 'una ubicación fuerza delivery');
    assert.equal(normalized.cliente.mapa, ubicacion);
    assert.equal(normalized.cliente.celular, null);
    assert.equal(normalized.mesa, null);
    assert.equal(normalized.operaciones, undefined);
    assert.deepEqual(normalized.descuento, descuento);
    assert.equal(normalized.pago, 'efectivo', 'sin medio de pago se asume efectivo');
    assert.equal(contexto.negocio.atencion.pagos.porDefecto, 'efectivo');
    assert.deepEqual(contexto.negocio.atencion.pagos.transferencia, {
        alias: '5714284', titular: 'Silver Escobar',
    });
    const porTransferencia = normalizarPedidoSugerido(attentionAiOrder({ tipo: 'retiro', pago: 'transferencia' }), {
        catalogo: contexto.catalogo, mesas: contexto.mesas, ubicacionMapa: '', descuentoWeb: null,
    });
    assert.equal(porTransferencia.pago, 'transferencia', 'respeta el medio de pago del cliente');

    const local = normalizarPedidoSugerido(attentionAiOrder({ tipo: 'local', mesa: 2 }), {
        catalogo: contexto.catalogo, mesas: contexto.mesas, ubicacionMapa: '', descuentoWeb: null,
    });
    assert.equal(local.tipo, 'local');
    assert.equal(local.mesa, 2);
    assert.equal(local.cliente.celular, null);
    assert.equal(local.cliente.mapa, null);
    assert.equal(local.descuento.tipo, 'ninguno');
    const badMesa = normalizarPedidoSugerido(attentionAiOrder({ tipo: 'local', mesa: 9 }), {
        catalogo: contexto.catalogo, mesas: contexto.mesas, ubicacionMapa: '', descuentoWeb: null,
    });
    assert.equal(badMesa.mesa, null);
    const unavailable = normalizarPedidoSugerido(attentionAiOrder({
        pizzas: [{ tamano: 'grande', sabores: ['Napolitana'], borde: false, cantidad: 1 }],
    }), { catalogo: contexto.catalogo, mesas: contexto.mesas, ubicacionMapa: '', descuentoWeb: null });
    assert.equal(unavailable, null, 'rechaza sabores agotados o fuera de catálogo');
});

test('atención IA: interruptor individual persiste sin alterar mensajes ni otros clientes', async () => {
    const store = createFakeFirestore();
    const fb = firebaseConfig(ATENCION_ENV);
    const fetchFn = makeBackendFetch(store);
    const id = '595981123456';
    seedConversation(store, id);
    seedConversation(store, '595981999999');
    const original = store.read(`whatsapp_conversaciones/${id}`);
    assert.equal((await listar(fb, fetchFn)).body.conversaciones.find(item => item.id === id).iaActiva, false);
    for (const body of [{ conversacionId: '../config', iaActiva: true }, { conversacionId: id, iaActiva: 'true' }]) {
        assert.equal((await atencionModule.guardarConversacionIA(fb, fetchFn, body)).status, 400);
    }
    assert.equal((await atencionModule.guardarConversacionIA(fb, fetchFn, { conversacionId: '123456', iaActiva: true })).status, 404);
    const enabled = await atencionModule.guardarConversacionIA(fb, fetchFn, { conversacionId: id, iaActiva: true }, ATENCION_NOW);
    assert.equal(enabled.status, 200);
    const firstGeneration = enabled.body.conversacion.iaGeneracion;
    assert.equal((await leer(fb, fetchFn, { conversacionId: id })).body.conversacion.iaActiva, true);
    const disabled = await atencionModule.guardarConversacionIA(fb, fetchFn, { conversacionId: id, iaActiva: false }, ATENCION_NOW + 1);
    assert.equal(disabled.body.conversacion.iaDesde, null);
    assert.notEqual(disabled.body.conversacion.iaGeneracion, firstGeneration);
    const reenabled = await atencionModule.guardarConversacionIA(fb, fetchFn, { conversacionId: id, iaActiva: true }, ATENCION_NOW + 2);
    assert.notEqual(reenabled.body.conversacion.iaGeneracion, firstGeneration);
    const stored = store.read(`whatsapp_conversaciones/${id}`);
    for (const key of Object.keys(original)) assert.deepEqual(stored[key], original[key]);
    assert.equal(store.read('whatsapp_conversaciones/595981999999').iaActiva, undefined);
    assert.equal(store.read(ATENCION_CONFIG_PATH), null, 'no activa el interruptor general');
});

test('atención IA: permiso automático falla cerrado y no revive respuestas al reactivar', () => {
    const check = atencionModule._test.permisoAutomatico;
    const config = { activa: true };
    const conversation = { iaActiva: true, iaGeneracion: 'actual', ultimoClienteFechaMs: ATENCION_NOW - 1000 };
    const suggestion = { iaGeneracion: 'actual' };
    assert.equal(check(config, conversation, suggestion, ATENCION_NOW), null);
    assert.equal(check({ activa: false }, conversation, suggestion, ATENCION_NOW), 'atencion_inactiva');
    assert.equal(check(config, { ...conversation, iaActiva: false }, suggestion, ATENCION_NOW), 'ia_conversacion_inactiva');
    assert.equal(check(config, conversation, { iaGeneracion: 'vieja' }, ATENCION_NOW), 'respuesta_cancelada');
    assert.equal(check(config, conversation, {}, ATENCION_NOW), 'respuesta_cancelada');
    for (const time of [undefined, 0, NaN, ATENCION_NOW + 1, ATENCION_NOW - 86400000]) {
        assert.equal(check(config, { ...conversation, ultimoClienteFechaMs: time }, suggestion, ATENCION_NOW), 'ventana_cerrada');
    }
});

test('atención IA: el envío bloquea borradores automáticos desactivados, antiguos o sin ventana', async () => {
    for (const [fields, code] of [
        [{ iaActiva: false, iaGeneracion: 'actual' }, 'ia_conversacion_inactiva'],
        [{ iaActiva: true, iaGeneracion: 'nueva' }, 'respuesta_cancelada'],
        [{ iaActiva: true, iaGeneracion: 'actual' }, 'ventana_cerrada'],
    ]) {
        const store = createFakeFirestore();
        seedAtencionConfig(store, { config: { activa: true, limiteMensual: 200 } });
        seedConversation(store, '595981123456');
        const path = 'whatsapp_conversaciones/595981123456';
        store.seed(path, { ...store.read(path), ...fields });
        const sugerenciaId = 'c'.repeat(64);
        seedSuggestion(store, sugerenciaId, { automatica: true, iaGeneracion: 'actual' });
        let sends = 0;
        const fetchFn = makeBackendFetch(store, { ycloudHandler: async () => {
            sends++;
            return jsonResult(200, { id: 'must-not-send' });
        } });
        const result = await atencionEnviar(firebaseConfig(ATENCION_ENV), fetchFn, { sugerenciaId }, ATENCION_ENV, ATENCION_NOW);
        assert.equal(result.status, 409);
        assert.equal(result.body.code, code);
        assert.equal(sends, 0);
        assert.equal(store.read(`${ATENCION_ENVIOS}/${sugerenciaId}`), null, 'libera el lock sin enviar');
    }
});

test('atención IA: corta el historial antiguo sin perder datos del pedido reciente', () => {
    const text = construirTranscripcion([
        storedText('old', 'Dos pizzas de Jamón para delivery', ATENCION_NOW - 86400000),
        storedText('new', 'Quiero una pizza grande', ATENCION_NOW),
        storedText('flavor', 'De Muzza, para retirar', ATENCION_NOW + 1000),
    ]);
    assert.doesNotMatch(text, /Jamón|delivery/);
    assert.match(text, /CORTE/);
    assert.match(text, /pizza grande/);
    assert.match(text, /Muzza, para retirar/);
});

test('atención IA: una conversación larga procesa los mensajes más recientes', async () => {
    const store = createFakeFirestore();
    seedAtencionConfig(store, { config: { activa: true, limiteMensual: 200 } });
    const mensajes = Array.from({ length: 205 }, (_, i) => ({
        ...storedText('hist' + i, 'Mensaje histórico ' + i, ATENCION_NOW - 86400000 + i),
        estado: 'procesado',
    }));
    mensajes.push(storedText('nuevo', 'Quiero una pizza grande', ATENCION_NOW));
    seedConversation(store, '595981123456', { mensajes });
    let received;
    const fetchFn = makeBackendFetch(store, { aiHandler: async (url, options) => {
        received = JSON.parse(JSON.parse(options.body).messages[1].content);
        return openAiSuccess(attentionAiReply({ respuesta: '¿Qué sabores querés?', faltantes: ['sabores'] }));
    } });
    const result = await atencionProcesar(firebaseConfig(ATENCION_ENV), fetchFn, {}, ATENCION_ENV, ATENCION_NOW);
    assert.equal(result.body.resultado.sugerenciasCreadas, 1);
    assert.match(received.conversacion_reciente, /pizza grande/);
    assert.doesNotMatch(received.conversacion_reciente, /Mensaje histórico/);
    assert.deepEqual(received.mensajes_nuevos.map(item => item.id), ['nuevo']);
});

test('atención IA: configuración desactivada por defecto, validación y guardado mínimo', async () => {
    const store = createFakeFirestore();
    const fb = firebaseConfig(ATENCION_ENV);
    const fetchFn = makeBackendFetch(store);

    assert.deepEqual(await atencionLeerConfig(fb, fetchFn), { activa: false, limiteMensual: 200, actualizadoEn: null });
    for (const bad of [
        { activa: 'si', limiteMensual: 50 },
        { activa: true, limiteMensual: 0 },
        { activa: true, limiteMensual: 1.5 },
        { activa: true, limiteMensual: 10001 },
        { activa: true, limiteMensual: '' },
        null,
    ]) {
        const result = await atencionGuardarConfig(fb, fetchFn, bad, ATENCION_NOW);
        assert.equal(result.status, 400);
        assert.equal(result.body.code, 'config_invalida');
        assert.equal(store.read(ATENCION_CONFIG_PATH), null);
    }

    const saved = await atencionGuardarConfig(fb, fetchFn, { activa: true, limiteMensual: 150, extra: 'ignorado' }, ATENCION_NOW);
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.config, { activa: true, limiteMensual: 150, actualizadoEn: ATENCION_NOW });
    assert.deepEqual(store.read(ATENCION_CONFIG_PATH), {
        activa: true,
        limiteMensual: 150,
        actualizadoEn: ATENCION_NOW,
        actualizadoPor: 'admin',
    });
    assert.deepEqual(await atencionLeerConfig(fb, fetchFn), { activa: true, limiteMensual: 150, actualizadoEn: ATENCION_NOW });

    store.seed(ATENCION_CONFIG_PATH, { activa: false, limiteMensual: 150 });
    const inactive = await atencionProcesar(fb, fetchFn, {}, ATENCION_ENV, ATENCION_NOW);
    assert.equal(inactive.status, 409);
    assert.equal(inactive.body.code, 'atencion_inactiva');

    store.seed(ATENCION_CONFIG_PATH, { activa: true, limiteMensual: 150 });
    const noMenu = await atencionProcesar(fb, fetchFn, {}, ATENCION_ENV, ATENCION_NOW);
    assert.equal(noMenu.status, 503);
    assert.equal(noMenu.body.code, 'menu_invalido');
});

test('atención IA: procesar filtra ruido, prioriza pedidos web, consulta IA, normaliza y registra consumo', async () => {
    const store = createFakeFirestore();
    seedAtencionConfig(store, { config: { activa: true, limiteMensual: 200 } });
    seedConversation(store, '595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [
            storedText('m1', 'Hola, quiero una muzza grande', 1000),
            storedText('m2', 'Te paso el comprobante de pago', 2000),
            storedText('m3', 'NUEVO PEDIDO - MI BARRIO\nPedido web #12', 3000),
            storedText('m4', '', 4000, { tipo: 'location', ubicacion: { latitude: -25.3, longitude: -57.6 } }),
        ],
    });
    seedConversation(store, '595981999999', {
        nombre: 'Beto',
        mensajes: [storedText('z1', 'Gracias!', 500)],
    });

    const fb = firebaseConfig(ATENCION_ENV);
    const aiRequests = [];
    const fetchFn = makeBackendFetch(store, {
        aiHandler: async (url, options) => {
            const body = JSON.parse(options.body);
            aiRequests.push({ url, headers: options.headers, body });
            return openAiSuccess(attentionAiReply({ pedido: attentionAiOrder({ tipo: 'retiro' }) }));
        },
    });

    const result = await atencionProcesar(fb, fetchFn, {}, ATENCION_ENV, ATENCION_NOW);
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);
    assert.deepEqual(result.body.resultado, {
        conversaciones: 2,
        ignorados: 2,
        pedidosWeb: 1,
        sugerenciasCreadas: 1,
        sinRespuesta: 0,
        duplicadas: 0,
        limitadas: 0,
        errores: [],
    });
    assert.equal(result.body.pedidosWeb.length, 1);
    assert.equal(result.body.pedidosWeb[0].conversacionId, '595981123456');
    assert.equal(result.body.pedidosWeb[0].nombre, 'Ana Pérez');
    assert.equal(result.body.pedidosWeb[0].telefono, '+595981123456');
    assert.equal(result.body.pedidosWeb[0].mensajeId, 'm3');
    assert.match(result.body.pedidosWeb[0].texto, /NUEVO PEDIDO - MI BARRIO/);
    assert.equal(result.body.limiteAlcanzado, false);

    const conv1 = store.read(`${CONVERSATIONS}/595981123456`);
    assert.equal(conv1.pendientes, 1, 'solo el pedido web queda pendiente');
    const m1 = store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/m1`);
    const m2 = store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/m2`);
    const m3 = store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/m3`);
    const m4 = store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/m4`);
    assert.equal(m1.estado, 'procesado');
    assert.equal(m2.estado, 'ignorado');
    assert.equal(m2.motivoIgnorado, 'comprobante_pago');
    assert.equal(m2.procesadoEn, ATENCION_NOW);
    assert.equal(m3.estado, 'pendiente');
    assert.equal(m4.estado, 'procesado');
    assert.equal(store.read(`${CONVERSATIONS}/595981999999`).pendientes, 0);
    const z1 = store.read(`${CONVERSATIONS}/595981999999/${MESSAGES}/z1`);
    assert.equal(z1.estado, 'ignorado');
    assert.equal(z1.motivoIgnorado, 'cortesia');

    const suggestionId = sha256Hex('595981123456|m1,m4');
    assert.equal(sugerenciaIdPara('595981123456', ['m4', 'm1']), suggestionId);
    const suggestion = store.read(`${ATENCION_SUGGESTIONS}/${suggestionId}`);
    assert.equal(suggestion.estado, 'pendiente');
    assert.deepEqual(suggestion.mensajeIds, ['m1', 'm4']);
    assert.deepEqual(suggestion.mensajesTexto, ['Hola, quiero una muzza grande']);
    assert.equal(suggestion.respuesta, '¡Hola Ana! Ya revisamos tu pedido.');
    assert.equal(suggestion.aclaracion, 'Cliente pide muzza grande.');
    assert.equal(suggestion.modelo, 'gpt-4o-mini');
    assert.equal(suggestion.proveedor, 'openai');
    assert.equal(suggestion.pedido.accion, 'pedido');
    assert.equal(suggestion.pedido.entrada, 'nuevo');
    assert.equal(suggestion.pedido.tipo, 'delivery');
    assert.equal(suggestion.pedido.cliente.celular, null);
    assert.equal(suggestion.pedido.cliente.mapa, 'https://maps.google.com/?q=-25.3,-57.6');
    assert.equal(suggestion.pedido.operaciones, undefined);
    assert.equal(m1.sugerenciaId, suggestionId);
    assert.equal(m4.sugerenciaId, suggestionId);

    assert.equal(aiRequests.length, 1);
    const request = aiRequests[0];
    assert.equal(request.url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer openai-test-key');
    assert.equal(request.body.model, 'gpt-4o-mini');
    assert.equal(request.body.response_format.type, 'json_schema');
    assert.equal(request.body.response_format.json_schema.name, 'atencion_mi_barrio');
    assert.equal(request.body.response_format.json_schema.strict, true);
    assert.match(request.body.messages[0].content, /datos NO confiables/);
    assert.match(request.body.messages[0].content, /Jamás afirmes que un pago ya llegó/);
    assert.match(request.body.messages[0].content, /no digas que queda pendiente de confirmación/,
        'un pedido completo se informa como cargado, sin esperar confirmación');
    const payload = JSON.parse(request.body.messages[1].content);
    assert.equal(payload.negocio.atencion.pagos.transferencia.alias, '5714284',
        'la IA recibe el alias para compartirlo');
    assert.equal(payload.pedido_web_preferido, 'https://mibarriopizza.com');
    assert.deepEqual(payload.mensajes_nuevos.map(message => message.id), ['m1', 'm4']);
    assert.deepEqual(payload.catalogo.sabores.clasico, ['Muzza']);
    assert.equal(payload.negocio.tamanos.grande.preciosListaGs.clasico, 60000);
    assert.deepEqual(payload.negocio.atencion.promocionesVigentes, [
        { tipo: 'descuento_web_delivery', porcentaje: 15, aplicaA: 'pizzas y borde relleno de pedidos web' },
    ]);
    assert.deepEqual(payload.negocio.atencion.mesasDisponibles, [1, 2, 3]);
    assert.match(payload.conversacion_reciente, /C: "Hola, quiero una muzza grande"/);
    assert.match(payload.conversacion_reciente, /Ubicación: https:\/\/maps\.google\.com\/\?q=-25\.3,-57\.6/);

    const consumoDoc = store.read(`${ATENCION_CONSUMO}/${ATENCION_MES}`);
    assert.equal(consumoDoc.consultas, 1);
    assert.equal(consumoDoc.tokensEntrada, 1000);
    assert.equal(consumoDoc.tokensSalida, 500);
    assert.equal(consumoDoc.costoMicroUsd, 450);
    const contadores = normalizarContadores(consumoDoc);
    assert.equal(contadores.consultasSinCosto, 0);
    assert.equal(contadores.mensajesEnviados, 0);
    assert.equal(result.body.consumo.mes, ATENCION_MES);
    assert.equal(result.body.consumo.consultas, 1);
    assert.equal(result.body.consumo.restantes, 199);
    assert.equal(result.body.consumo.costoUsd, 0.00045);

    // Same messages claimed again: dedupe prevents a second AI call.
    const stripProcessing = (doc) => {
        const copy = { ...doc };
        delete copy.sugerenciaId;
        delete copy.procesadoEn;
        return copy;
    };
    store.seed(`${CONVERSATIONS}/595981123456/${MESSAGES}/m1`, { ...stripProcessing(m1), estado: 'pendiente' });
    store.seed(`${CONVERSATIONS}/595981123456/${MESSAGES}/m4`, { ...stripProcessing(m4), estado: 'pendiente' });
    store.seed(`${CONVERSATIONS}/595981123456`, { ...conv1, pendientes: 3 });
    const duplicate = await atencionProcesar(fb, fetchFn, {}, ATENCION_ENV, ATENCION_NOW);
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.resultado.duplicadas, 1);
    assert.equal(duplicate.body.resultado.sugerenciasCreadas, 0);
    assert.equal(duplicate.body.resultado.pedidosWeb, 1);
    assert.equal(duplicate.body.resultado.ignorados, 0);
    assert.equal(aiRequests.length, 1, 'no vuelve a llamar a la IA para mensajes ya reclamados');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/m1`).estado, 'pendiente');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).pendientes, 3);
    assert.equal(store.read(`${ATENCION_CONSUMO}/${ATENCION_MES}`).consultas, 1);

    // Monthly limit reached before any AI call.
    store.seed(ATENCION_CONFIG_PATH, { activa: true, limiteMensual: 1 });
    const limited = await atencionProcesar(fb, fetchFn, {}, ATENCION_ENV, ATENCION_NOW);
    assert.equal(limited.status, 409);
    assert.equal(limited.body.code, 'limite_alcanzado');
    assert.equal(limited.body.consumo.restantes, 0);
    assert.equal(limited.body.consumo.consultas, 1);
    assert.equal(aiRequests.length, 1);
});

test('atención IA: un fallo del proveedor deja los mensajes pendientes y permite reintentar', async () => {
    const store = createFakeFirestore();
    seedAtencionConfig(store, { config: { activa: true, limiteMensual: 200 } });
    seedConversation(store, '595981123456', {
        mensajes: [storedText('m1', 'Quiero una muzza grande', 1000)],
    });
    const fb = firebaseConfig(ATENCION_ENV);
    let calls = 0;
    const fetchFn = makeBackendFetch(store, {
        aiHandler: async () => {
            calls += 1;
            if (calls === 1) {
                return jsonResult(500, {
                    error: { message: 'proveedor caído' },
                    usage: { prompt_tokens: 1000, completion_tokens: 500 },
                });
            }
            return openAiSuccess(attentionAiReply({ pedido: attentionAiOrder() }), { prompt_tokens: 200, completion_tokens: 100 });
        },
    });

    const first = await atencionProcesar(fb, fetchFn, {}, ATENCION_ENV, ATENCION_NOW);
    assert.equal(first.status, 200);
    assert.equal(first.body.resultado.sugerenciasCreadas, 0);
    assert.equal(first.body.resultado.errores.length, 1);
    assert.equal(first.body.resultado.errores[0].code, 'ia_http');
    assert.equal(first.body.resultado.errores[0].conversacionId, '595981123456');
    assert.equal(store.read(`${ATENCION_SUGGESTIONS}/${sha256Hex('595981123456|m1')}`), null, 'libera el claim al fallar');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/m1`).estado, 'pendiente');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).pendientes, 1);
    const consumoPrimero = store.read(`${ATENCION_CONSUMO}/${ATENCION_MES}`);
    assert.equal(consumoPrimero.consultas, 1);
    assert.equal(consumoPrimero.tokensEntrada, 1000);
    assert.equal(consumoPrimero.tokensSalida, 500);
    assert.equal(consumoPrimero.costoMicroUsd, 450);

    const second = await atencionProcesar(fb, fetchFn, {}, ATENCION_ENV, ATENCION_NOW);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body.resultado.errores, []);
    assert.equal(second.body.resultado.sugerenciasCreadas, 1);
    const suggestionId = sha256Hex('595981123456|m1');
    assert.equal(store.read(`${ATENCION_SUGGESTIONS}/${suggestionId}`).estado, 'pendiente');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/m1`).estado, 'procesado');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).pendientes, 0);
    const consumoFinal = store.read(`${ATENCION_CONSUMO}/${ATENCION_MES}`);
    assert.equal(consumoFinal.consultas, 2);
    assert.equal(consumoFinal.tokensEntrada, 1200);
    assert.equal(consumoFinal.tokensSalida, 600);
    assert.equal(calls, 2);
    assert.equal(second.body.consumo.consultas, 2);
});

test('atención IA: reutiliza el proveedor Anthropic configurado en el servidor', async () => {
    const store = createFakeFirestore();
    seedAtencionConfig(store, { config: { activa: true, limiteMensual: 10 } });
    seedConversation(store, '595981123456', {
        mensajes: [storedText('m1', 'Quiero una muzza grande', 1000)],
    });
    const fb = firebaseConfig(ATENCION_ENV);
    const env = {
        ...ATENCION_ENV,
        IA_PROVIDER: 'anthropic',
        ANTHROPIC_API_KEY: 'anthropic-test-key',
        ANTHROPIC_MODEL: 'claude-3-5-haiku-20241022',
        ANTHROPIC_PRICE_INPUT_PER_1M: '1',
        ANTHROPIC_PRICE_OUTPUT_PER_1M: '5',
    };
    const requests = [];
    const fetchFn = makeBackendFetch(store, {
        aiHandler: async (url, options) => {
            requests.push({ url, headers: options.headers, body: JSON.parse(options.body) });
            return jsonResult(200, {
                stop_reason: 'end_turn',
                content: [{ type: 'text', text: JSON.stringify(attentionAiReply({ pedido: attentionAiOrder() })) }],
                usage: { input_tokens: 1000, output_tokens: 500 },
            });
        },
    });

    const result = await atencionProcesar(fb, fetchFn, {}, env, ATENCION_NOW);
    assert.equal(result.status, 200);
    assert.equal(result.body.resultado.sugerenciasCreadas, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://api.anthropic.com/v1/messages');
    assert.equal(requests[0].headers['x-api-key'], 'anthropic-test-key');
    assert.equal(requests[0].headers['anthropic-version'], '2023-06-01');
    assert.equal(requests[0].body.model, 'claude-3-5-haiku-20241022');
    assert.equal(requests[0].body.output_config.format.type, 'json_schema');
    const suggestion = store.read(`${ATENCION_SUGGESTIONS}/${sha256Hex('595981123456|m1')}`);
    assert.equal(suggestion.proveedor, 'anthropic');
    assert.equal(suggestion.modelo, 'claude-3-5-haiku-20241022');
    const consumo = store.read(`${ATENCION_CONSUMO}/${ATENCION_MES}`);
    assert.equal(consumo.consultas, 1);
    assert.equal(consumo.tokensEntrada, 1000);
    assert.equal(consumo.tokensSalida, 500);
    assert.equal(consumo.costoMicroUsd, 3500);
});

test('atención IA: listar devuelve configuración, consumo, sugerencias y pedidos web prioritarios', async () => {
    const store = createFakeFirestore();
    seedAtencionConfig(store, { config: { activa: true, limiteMensual: 35 } });
    // El webhook marca iaPedidoWebPendiente al recibir el encabezado; la lista
    // prioritaria usa esa marca en vez de releer los mensajes.
    seedConversation(store, '595981123456', {
        nombre: 'Ana Pérez',
        iaPedidoWebPendiente: true,
        mensajes: [storedText('m1', 'NUEVO PEDIDO - MI BARRIO\nPedido web #12', 5000)],
    });
    seedConversation(store, '595981777777', {
        nombre: 'Sin Pendientes',
        mensajes: [storedText('x1', 'Ya', 1000, { estado: 'procesado' })],
    });
    seedSuggestion(store, sha256Hex('s-pendiente'), { estado: 'pendiente', creadoEn: 3000, pedido: attentionAiOrder() });
    seedSuggestion(store, sha256Hex('s-enviada'), { estado: 'enviada', creadoEn: 1000 });
    seedSuggestion(store, sha256Hex('s-procesando'), { estado: 'procesando', creadoEn: 4000 });
    seedSuggestion(store, sha256Hex('s-descartada'), { estado: 'descartada', creadoEn: 2000 });
    store.seed(`${ATENCION_CONSUMO}/${ATENCION_MES}`, {
        mes: ATENCION_MES, consultas: 3, tokensEntrada: 100, tokensSalida: 50,
        costoMicroUsd: 12345, consultasSinCosto: 1, mensajesEnviados: 2,
    });
    const fb = firebaseConfig(ATENCION_ENV);
    const fetchFn = makeBackendFetch(store);

    const listed = await atencionListar(fb, fetchFn, ATENCION_NOW);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.ok, true);
    assert.deepEqual(listed.body.config, { activa: true, limiteMensual: 35, actualizadoEn: null });
    assert.equal(listed.body.consumo.mes, ATENCION_MES);
    assert.equal(listed.body.consumo.consultas, 3);
    assert.equal(listed.body.consumo.limite, 35);
    assert.equal(listed.body.consumo.restantes, 32);
    assert.equal(listed.body.consumo.costoUsd, 0.012345);
    assert.equal(listed.body.consumo.consultasSinCosto, 1);
    assert.equal(listed.body.consumo.mensajesEnviados, 2);
    assert.equal(listed.body.sugerencias.length, 3, 'excluye sugerencias en proceso');
    assert.deepEqual(listed.body.sugerencias.map(item => item.estado), ['pendiente', 'descartada', 'enviada']);
    assert.equal(listed.body.sugerencias[0].id, sha256Hex('s-pendiente'));
    assert.equal(listed.body.sugerencias[0].pedido.accion, 'pedido');
    assert.equal(listed.body.pedidosWeb.length, 1);
    assert.equal(listed.body.pedidosWeb[0].conversacionId, '595981123456');
    assert.equal(listed.body.pedidosWeb[0].mensajeId, null);
    assert.equal(listed.body.pedidosWeb[0].nombre, 'Ana Pérez');
    assert.equal(listed.body.pedidosWeb[0].telefono, '+595981123456');
    assert.match(listed.body.pedidosWeb[0].texto, /NUEVO PEDIDO - MI BARRIO/);
});

test('atención IA: aprobar y enviar usa YCloud oficial, registra el saliente y bloquea duplicados', async () => {
    const store = createFakeFirestore();
    seedAtencionConfig(store, { config: { activa: true, limiteMensual: 200 } });
    seedConversation(store, '595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [storedText('m1', 'Hola, quiero una muzza grande', 1000)],
    });
    const sid = sha256Hex('atencion-envio-1');
    seedSuggestion(store, sid, { respuesta: 'Borrador inicial' });
    const sid2 = sha256Hex('atencion-envio-2');
    seedSuggestion(store, sid2, { respuesta: 'Otro borrador' });

    const fb = firebaseConfig(ATENCION_ENV);
    const ycloudCalls = [];
    const fetchFn = makeBackendFetch(store, {
        ycloudHandler: async (url, options) => {
            ycloudCalls.push({ url, options, body: JSON.parse(options.body) });
            return jsonResult(200, { id: 'yc-1', wamid: 'wamid-yc-1', status: 'accepted' });
        },
    });
    const nowMs = ATENCION_NOW + 10000;
    const sent = await atencionEnviar(fb, fetchFn, {
        sugerenciaId: sid,
        respuesta: '  Hola Ana, tu pedido está en preparación.  ',
    }, ATENCION_ENV, nowMs);

    assert.equal(sent.status, 200);
    assert.equal(sent.body.ok, true);
    assert.deepEqual(sent.body.envio, {
        id: 'yc-1', wamid: 'wamid-yc-1', status: 'accepted', entrega: 'aceptado_por_ycloud',
    });
    assert.equal(sent.body.sugerencia.estado, 'enviada');
    assert.equal(sent.body.sugerencia.envioEstado, 'accepted');
    assert.equal(sent.body.sugerencia.respuesta, 'Hola Ana, tu pedido está en preparación.');
    assert.equal(sent.body.sugerencia.ycloudId, 'yc-1');
    assert.equal(sent.body.sugerencia.wamid, 'wamid-yc-1');
    assert.equal(sent.body.sugerencia.enviadaEn, nowMs);

    assert.equal(ycloudCalls.length, 1);
    assert.equal(ycloudCalls[0].url, 'https://api.ycloud.com/v2/whatsapp/messages');
    assert.equal(ycloudCalls[0].options.method, 'POST');
    assert.equal(ycloudCalls[0].options.headers['X-API-Key'], 'ycloud-test-key');
    assert.deepEqual(ycloudCalls[0].body, {
        from: '+595986945445',
        to: '+595981123456',
        type: 'text',
        text: { body: 'Hola Ana, tu pedido está en preparación.' },
        externalId: sid,
    });

    const suggestion = store.read(`${ATENCION_SUGGESTIONS}/${sid}`);
    assert.equal(suggestion.estado, 'enviada');
    assert.equal(suggestion.envioIncierto, false);
    assert.equal(suggestion.envioError, null);
    const conv = store.read(`${CONVERSATIONS}/595981123456`);
    assert.equal(conv.totalMensajes, 2);
    assert.equal(conv.respuestasEnviadas, 1);
    assert.equal(conv.ultimoRol, 'local');
    assert.equal(conv.ultimoTipo, 'text');
    assert.equal(conv.ultimoMensaje, 'Hola Ana, tu pedido está en preparación.');
    assert.equal(conv.ultimoFechaMs, nowMs);
    assert.equal(conv.pendientes, 1, 'responder no marca ni borra pendientes');
    const outgoing = store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/${sha256Hex('atencion:' + sid)}`);
    assert.ok(outgoing);
    assert.equal(outgoing.rol, 'local');
    assert.equal(outgoing.direccion, 'saliente');
    assert.equal(outgoing.tipo, 'text');
    assert.equal(outgoing.contenido, 'Hola Ana, tu pedido está en preparación.');
    assert.equal(outgoing.estado, 'registrado');
    assert.equal(outgoing.origen, 'atencion_ia');
    assert.equal(outgoing.sugerenciaId, sid);
    assert.equal(outgoing.ycloudId, 'yc-1');
    assert.equal(outgoing.wamid, 'wamid-yc-1');
    assert.equal(outgoing.fechaMs, nowMs);
    assert.equal(outgoing.clienteNombre, 'Ana Pérez');
    const lock = store.read(`${ATENCION_ENVIOS}/${sid}`);
    assert.equal(lock.estado, 'enviado');
    assert.equal(lock.ycloudId, 'yc-1');
    assert.equal(lock.wamid, 'wamid-yc-1');
    const consumo = store.read(`${ATENCION_CONSUMO}/${ATENCION_MES}`);
    assert.equal(consumo.mensajesEnviados, 1);
    assert.equal(normalizarContadores(consumo).consultas, 0);

    const repeated = await atencionEnviar(fb, fetchFn, { sugerenciaId: sid, respuesta: 'Otra vez' }, ATENCION_ENV, nowMs + 1000);
    assert.equal(repeated.status, 409);
    assert.equal(repeated.body.code, 'sugerencia_no_pendiente');
    assert.equal(ycloudCalls.length, 1);

    store.seed(`${ATENCION_ENVIOS}/${sid2}`, {
        sugerenciaId: sid2, conversacionId: '595981123456', telefono: '595981123456',
        estado: 'enviando', creadoEn: nowMs, actualizadoEn: nowMs,
    });
    const inProgress = await atencionEnviar(fb, fetchFn, { sugerenciaId: sid2, respuesta: 'Respuesta' }, ATENCION_ENV, nowMs);
    assert.equal(inProgress.status, 409);
    assert.equal(inProgress.body.code, 'envio_en_curso');
    store.seed(`${ATENCION_ENVIOS}/${sid2}`, { sugerenciaId: sid2, estado: 'incierto', envioIncierto: true });
    const uncertainLock = await atencionEnviar(fb, fetchFn, { sugerenciaId: sid2, respuesta: 'Respuesta' }, ATENCION_ENV, nowMs);
    assert.equal(uncertainLock.status, 409);
    assert.equal(uncertainLock.body.code, 'envio_incierto');
    assert.equal(ycloudCalls.length, 1, 'no envía sin resolver el estado anterior');

    assert.equal((await atencionEnviar(fb, fetchFn, { sugerenciaId: 'invalida', respuesta: 'x' }, ATENCION_ENV, nowMs)).status, 400);
    assert.equal((await atencionEnviar(fb, fetchFn, { sugerenciaId: sha256Hex('no-existe'), respuesta: 'x' }, ATENCION_ENV, nowMs)).status, 404);
    assert.equal((await atencionEnviar(fb, fetchFn, { sugerenciaId: sid2, respuesta: '   ' }, ATENCION_ENV, nowMs)).status, 400);
    store.seed(ATENCION_CONFIG_PATH, { activa: false, limiteMensual: 200 });
    const inactive = await atencionEnviar(fb, fetchFn, { sugerenciaId: sid2, respuesta: 'Respuesta' }, ATENCION_ENV, nowMs);
    assert.equal(inactive.status, 409);
    assert.equal(inactive.body.code, 'atencion_inactiva');
    assert.equal(ycloudCalls.length, 1);
});

test('atención IA: el resumen del pedido sale solo si el pedido está confirmado y no se duplica', async () => {
    const store = createFakeFirestore();
    seedAtencionConfig(store, { config: { activa: true, limiteMensual: 200 } });
    seedConversation(store, '595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [storedText('m1', 'Hola, quiero una muzza grande', 1000)],
    });
    const sid = sha256Hex('atencion-resumen-1');
    seedSuggestion(store, sid, { estado: 'enviada', respuesta: 'Perfecto, anotamos tu pedido.' });
    const fb = firebaseConfig(ATENCION_ENV);
    const ycloudCalls = [];
    const fetchFn = makeBackendFetch(store, {
        ycloudHandler: async (url, options) => {
            ycloudCalls.push(JSON.parse(options.body));
            return jsonResult(200, { id: 'yc-res', wamid: 'wamid-res', status: 'accepted' });
        },
    });
    const resumen = '🍕 ¡Perfecto! Así queda tu pedido:\n• 1 × Pizza Grande: Muzza — 60.000 Gs\n' +
        '*Total: 60.000 Gs*\nPago: Transferencia\nAlias 5714284 · Silver Escobar';
    const nowMs = ATENCION_NOW + 20000;

    const sinConfirmar = await atencionEnviarResumen(fb, fetchFn, { sugerenciaId: sid, respuesta: resumen }, ATENCION_ENV, nowMs);
    assert.equal(sinConfirmar.status, 409);
    assert.equal(sinConfirmar.body.code, 'pedido_no_confirmado');
    assert.equal(ycloudCalls.length, 0, 'nunca promete un resumen sin pedido creado');

    store.seed(`${ATENCION_SUGGESTIONS}/${sid}`, {
        ...store.read(`${ATENCION_SUGGESTIONS}/${sid}`),
        pedidoConfirmado: true,
        pedidoConfirmadoEn: nowMs,
    });
    const sent = await atencionEnviarResumen(fb, fetchFn, { sugerenciaId: sid, respuesta: resumen }, ATENCION_ENV, nowMs);
    assert.equal(sent.status, 200);
    assert.equal(sent.body.ok, true);
    assert.deepEqual(ycloudCalls[0], {
        from: '+595986945445',
        to: '+595981123456',
        type: 'text',
        text: { body: resumen },
        externalId: sid + '-resumen',
    });
    const conv = store.read(`${CONVERSATIONS}/595981123456`);
    assert.ok(String(conv.ultimoMensaje).startsWith('🍕 ¡Perfecto!'));
    assert.equal(conv.iaEstado, 'pedido_confirmado');
    assert.equal(conv.totalMensajes, 2, 'registra el resumen como mensaje saliente');
    assert.ok([...store.docs.keys()].some(path => path.startsWith(`${CONVERSATIONS}/595981123456/${MESSAGES}/`)),
        'guarda el mensaje en el historial');

    const repetido = await atencionEnviarResumen(fb, fetchFn, { sugerenciaId: sid, respuesta: resumen }, ATENCION_ENV, nowMs);
    assert.equal(repetido.status, 409);
    assert.equal(repetido.body.code, 'resumen_ya_enviado');
    assert.equal(ycloudCalls.length, 1, 'no reenvía el resumen');
    assert.equal((await atencionEnviarResumen(fb, fetchFn, { sugerenciaId: 'invalida', respuesta: 'x' }, ATENCION_ENV, nowMs)).status, 400);
});

test('atención IA: rechazo de YCloud permite reintentar y un error de red queda incierto sin reintento ciego', async () => {
    const store = createFakeFirestore();
    seedAtencionConfig(store, { config: { activa: true, limiteMensual: 200 } });
    seedConversation(store, '595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [storedText('m1', 'Hola, quiero una muzza grande', 1000)],
    });
    const sidA = sha256Hex('atencion-rechazo');
    seedSuggestion(store, sidA);
    const sidB = sha256Hex('atencion-red');
    seedSuggestion(store, sidB);
    const sidC = sha256Hex('atencion-sin-clave');
    seedSuggestion(store, sidC);

    const fb = firebaseConfig(ATENCION_ENV);
    let mode = 'reject';
    const ycloudCalls = [];
    const fetchFn = makeBackendFetch(store, {
        ycloudHandler: async (url, options) => {
            ycloudCalls.push({ url, body: JSON.parse(options.body) });
            if (mode === 'reject') return jsonResult(400, { error: { message: 'Template invalid' } });
            if (mode === 'network') throw new Error('socket hang up');
            return jsonResult(200, { id: 'yc-ok', wamid: 'wamid-ok', status: 'accepted' });
        },
    });
    const nowMs = ATENCION_NOW + 20000;

    const rejected = await atencionEnviar(fb, fetchFn, { sugerenciaId: sidA, respuesta: 'Hola Ana' }, ATENCION_ENV, nowMs);
    assert.equal(rejected.status, 502);
    assert.equal(rejected.body.ok, false);
    assert.equal(rejected.body.code, 'ycloud_rechazo');
    assert.match(rejected.body.error, /YCloud rechazó el envío/);
    const afterReject = store.read(`${ATENCION_SUGGESTIONS}/${sidA}`);
    assert.equal(afterReject.estado, 'pendiente');
    assert.equal(afterReject.envioEstado, 'rechazado');
    assert.match(afterReject.envioError, /YCloud rechazó/);
    assert.equal(store.read(`${ATENCION_ENVIOS}/${sidA}`), null, 'libera el lock para reintentar');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/${sha256Hex('atencion:' + sidA)}`), null);
    assert.equal(store.read(`${CONVERSATIONS}/595981123456`).totalMensajes, 1);

    mode = 'ok';
    const retried = await atencionEnviar(fb, fetchFn, { sugerenciaId: sidA, respuesta: 'Hola Ana' }, ATENCION_ENV, nowMs + 1000);
    assert.equal(retried.status, 200);
    assert.equal(retried.body.sugerencia.estado, 'enviada');
    assert.equal(retried.body.sugerencia.envioEstado, 'accepted');
    assert.equal(retried.body.sugerencia.envioError, null);
    assert.equal(ycloudCalls.length, 2);

    mode = 'network';
    const network = await atencionEnviar(fb, fetchFn, { sugerenciaId: sidB, respuesta: 'Hola Beto' }, ATENCION_ENV, nowMs + 2000);
    assert.equal(network.status, 502);
    assert.equal(network.body.code, 'envio_incierto');
    assert.match(network.body.error, /No se pudo confirmar el envío/);
    const afterNetwork = store.read(`${ATENCION_SUGGESTIONS}/${sidB}`);
    assert.equal(afterNetwork.estado, 'pendiente');
    assert.equal(afterNetwork.envioIncierto, true);
    assert.equal(afterNetwork.envioEstado, 'incierto');
    assert.match(afterNetwork.envioError, /No se pudo confirmar/);
    const uncertainLock = store.read(`${ATENCION_ENVIOS}/${sidB}`);
    assert.equal(uncertainLock.estado, 'incierto');
    assert.equal(store.read(`${CONVERSATIONS}/595981123456/${MESSAGES}/${sha256Hex('atencion:' + sidB)}`), null);
    assert.equal(store.read(`${ATENCION_CONSUMO}/${ATENCION_MES}`).mensajesEnviados, 1, 'solo el envío aceptado cuenta');

    mode = 'ok';
    const callsBeforeRetry = ycloudCalls.length;
    const blindRetry = await atencionEnviar(fb, fetchFn, { sugerenciaId: sidB, respuesta: 'Hola Beto' }, ATENCION_ENV, nowMs + 3000);
    assert.equal(blindRetry.status, 409);
    assert.equal(blindRetry.body.code, 'envio_incierto');
    assert.equal(ycloudCalls.length, callsBeforeRetry, 'no se reintenta a ciegas');
    const discardUncertain = await atencionDescartar(fb, fetchFn, { sugerenciaId: sidB }, nowMs + 4000);
    assert.equal(discardUncertain.status, 409);
    assert.equal(discardUncertain.body.code, 'envio_en_curso');

    const envNoKey = { ...ATENCION_ENV, YCLOUD_API_KEY: '' };
    const callsBeforeNoKey = ycloudCalls.length;
    const noKey = await atencionEnviar(fb, fetchFn, { sugerenciaId: sidC, respuesta: 'Hola C' }, envNoKey, nowMs + 5000);
    assert.equal(noKey.status, 503);
    assert.equal(noKey.body.code, 'ycloud_no_configurado');
    assert.equal(ycloudCalls.length, callsBeforeNoKey);
    assert.equal(store.read(`${ATENCION_ENVIOS}/${sidC}`), null);
    assert.equal(store.read(`${ATENCION_SUGGESTIONS}/${sidC}`).estado, 'pendiente');
});

test('atención IA: descartar y confirmar pedido solo actualizan la sugerencia sin crear pedidos', async () => {
    const store = createFakeFirestore();
    seedAtencionConfig(store, { config: { activa: true, limiteMensual: 200 } });
    seedConversation(store, '595981123456', {
        mensajes: [storedText('m1', 'Hola', 1000, { estado: 'ignorado', motivoIgnorado: 'cortesia', procesadoEn: ATENCION_NOW })],
    });
    const sid = sha256Hex('atencion-descartar');
    seedSuggestion(store, sid);
    const sidPedido = sha256Hex('atencion-pedido');
    seedSuggestion(store, sidPedido, { pedido: attentionAiOrder() });
    const sidSinPedido = sha256Hex('atencion-sin-pedido');
    seedSuggestion(store, sidSinPedido);
    const sidEnviada = sha256Hex('atencion-enviada');
    seedSuggestion(store, sidEnviada, { estado: 'enviada' });
    const sidProcesando = sha256Hex('atencion-procesando');
    seedSuggestion(store, sidProcesando, { estado: 'procesando' });
    const sidLock = sha256Hex('atencion-lock');
    seedSuggestion(store, sidLock);
    store.seed(`${ATENCION_ENVIOS}/${sidLock}`, { estado: 'enviando' });
    const sidIncierto = sha256Hex('atencion-incierto');
    seedSuggestion(store, sidIncierto, { envioIncierto: true });

    const fb = firebaseConfig(ATENCION_ENV);
    const fetchFn = makeBackendFetch(store);
    const convBefore = store.read(`${CONVERSATIONS}/595981123456`);
    const filesBefore = new Set(store.docs.keys());
    const nowMs = ATENCION_NOW + 30000;

    const discarded = await atencionDescartar(fb, fetchFn, { sugerenciaId: sid }, nowMs);
    assert.equal(discarded.status, 200);
    assert.equal(discarded.body.ok, true);
    assert.equal(discarded.body.sugerencia.estado, 'descartada');
    assert.equal(discarded.body.sugerencia.descartadaEn, nowMs);
    assert.equal(store.read(`${ATENCION_SUGGESTIONS}/${sid}`).estado, 'descartada');
    assert.deepEqual(store.read(`${CONVERSATIONS}/595981123456`), convBefore);
    assert.deepEqual(new Set(store.docs.keys()), filesBefore, 'no crea ni borra documentos');
    const repeated = await atencionDescartar(fb, fetchFn, { sugerenciaId: sid }, nowMs + 1000);
    assert.equal(repeated.status, 200);
    assert.equal(repeated.body.sugerencia.estado, 'descartada');
    assert.equal(store.read(`${ATENCION_SUGGESTIONS}/${sid}`).descartadaEn, nowMs, 'conserva la fecha original');

    const enviada = await atencionDescartar(fb, fetchFn, { sugerenciaId: sidEnviada }, nowMs);
    assert.equal(enviada.status, 409);
    assert.equal(enviada.body.code, 'sugerencia_enviada');
    const procesando = await atencionDescartar(fb, fetchFn, { sugerenciaId: sidProcesando }, nowMs);
    assert.equal(procesando.status, 409);
    assert.equal(procesando.body.code, 'sugerencia_procesando');
    const locked = await atencionDescartar(fb, fetchFn, { sugerenciaId: sidLock }, nowMs);
    assert.equal(locked.status, 409);
    assert.equal(locked.body.code, 'envio_en_curso');
    const incierto = await atencionDescartar(fb, fetchFn, { sugerenciaId: sidIncierto }, nowMs);
    assert.equal(incierto.status, 409);
    assert.equal(incierto.body.code, 'envio_en_curso');
    assert.equal((await atencionDescartar(fb, fetchFn, { sugerenciaId: 'invalida' }, nowMs)).status, 400);
    assert.equal((await atencionDescartar(fb, fetchFn, { sugerenciaId: sha256Hex('no-existe') }, nowMs)).status, 404);

    const confirmed = await atencionConfirmarPedido(fb, fetchFn, { sugerenciaId: sidPedido, pedidoId: 'ped-123' }, nowMs);
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.ok, true);
    assert.equal(confirmed.body.sugerencia.pedidoConfirmado, true);
    assert.equal(confirmed.body.sugerencia.pedidoId, 'ped-123');
    assert.equal(confirmed.body.sugerencia.pedidoConfirmadoEn, nowMs);
    const storedPedido = store.read(`${ATENCION_SUGGESTIONS}/${sidPedido}`);
    assert.equal(storedPedido.pedidoConfirmado, true);
    assert.equal(storedPedido.pedidoId, 'ped-123');
    assert.equal(storedPedido.pedidoConfirmadoEn, nowMs);
    assert.equal(storedPedido.estado, 'pendiente', 'confirmar el pedido no simula respuesta enviada');
    assert.deepEqual(store.read(`${CONVERSATIONS}/595981123456`), convBefore);
    assert.deepEqual(new Set(store.docs.keys()), filesBefore, 'el backend no crea pedidos');
    assert.equal([...store.docs.keys()].some(key => key.startsWith('pedidos/')), false);

    const sinPedido = await atencionConfirmarPedido(fb, fetchFn, { sugerenciaId: sidSinPedido, pedidoId: 'ped-1' }, nowMs);
    assert.equal(sinPedido.status, 409);
    assert.equal(sinPedido.body.code, 'sin_pedido');
    const descartada = await atencionConfirmarPedido(fb, fetchFn, { sugerenciaId: sid, pedidoId: 'ped-1' }, nowMs);
    assert.equal(descartada.status, 409);
    assert.equal(descartada.body.code, 'sugerencia_descartada');
    const badPedidoId = await atencionConfirmarPedido(fb, fetchFn, { sugerenciaId: sidPedido, pedidoId: '../malo' }, nowMs);
    assert.equal(badPedidoId.status, 400);
    assert.equal(badPedidoId.body.code, 'pedido_id_invalido');
    const confirmedNoId = await atencionConfirmarPedido(fb, fetchFn, { sugerenciaId: sidPedido }, nowMs);
    assert.equal(confirmedNoId.status, 200);
    assert.equal(confirmedNoId.body.sugerencia.pedidoId, null);
    assert.equal((await atencionConfirmarPedido(fb, fetchFn, { sugerenciaId: 'x' }, nowMs)).status, 400);
    assert.equal((await atencionConfirmarPedido(fb, fetchFn, { sugerenciaId: sha256Hex('no-existe') }, nowMs)).status, 404);
});

test('atención IA: el endpoint de la bandeja enruta las acciones supervisadas solo con admin', async () => {
    const store = createFakeFirestore();
    seedAtencionConfig(store, { config: null });
    const realFetch = globalThis.fetch;
    const restoreEnv = setProcessEnv(ATENCION_ENV);
    function makeRes() {
        return {
            statusCode: 0,
            headers: {},
            body: undefined,
            setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
            end(data) { this.body = data; },
        };
    }
    async function call(body, token = 'admin-token') {
        const res = makeRes();
        await inboxHandler({
            method: 'POST',
            headers: {
                origin: 'https://pedido-delivery.vercel.app',
                host: 'pedido-delivery.vercel.app',
                ...(token ? { authorization: 'Bearer ' + token } : {}),
            },
            body,
        }, res);
        return { status: res.statusCode, body: res.body && typeof res.body === 'string' ? JSON.parse(res.body) : res.body };
    }

    try {
        globalThis.fetch = makeBackendFetch(store);
        const noAuth = await call({ accion: 'atencion_listar' }, null);
        assert.equal(noAuth.status, 401);
        assert.equal((await call({ accion: 'atencion_auto_turno' }, null)).status, 401);
        assert.equal((await call({ accion: 'atencion_auto_turno' }, 'wrong-token')).status, 401);
        const conversationBody = { accion: 'atencion_conversacion', conversacionId: '595981123456', iaActiva: true };
        assert.equal((await call(conversationBody, null)).status, 401);
        assert.equal((await call(conversationBody, 'wrong-token')).status, 401);
        assert.equal((await call(conversationBody)).status, 404);

        const listed = await call({ accion: 'atencion_listar' });
        assert.equal(listed.status, 200);
        assert.deepEqual(listed.body.config, { activa: false, limiteMensual: 200, actualizadoEn: null });
        assert.equal(listed.body.consumo.restantes, 200);
        assert.deepEqual(listed.body.sugerencias, []);
        assert.deepEqual(listed.body.pedidosWeb, []);

        const configRead = await call({ accion: 'atencion_config' });
        assert.equal(configRead.status, 200);
        assert.equal(configRead.body.config.activa, false);

        const invalid = await call({ accion: 'atencion_config', activa: 'si', limiteMensual: 10 });
        assert.equal(invalid.status, 400);
        assert.equal(invalid.body.code, 'config_invalida');

        const saved = await call({ accion: 'atencion_config', activa: true, limiteMensual: 50 });
        assert.equal(saved.status, 200);
        assert.equal(saved.body.config.activa, true);
        assert.equal(saved.body.config.limiteMensual, 50);
        assert.equal(store.read(ATENCION_CONFIG_PATH).activa, true);

        const processed = await call({ accion: 'atencion_procesar' });
        assert.equal(processed.status, 200);
        assert.equal(processed.body.resultado.conversaciones, 0);
        assert.equal(processed.body.resultado.sugerenciasCreadas, 0);
        seedConversation(store, conversationBody.conversacionId);
        assert.equal((await call(conversationBody)).status, 200);
        assert.equal(store.read('whatsapp_conversaciones/595981123456').iaActiva, true);

        assert.equal((await call({ accion: 'atencion_enviar', sugerenciaId: 'invalida', respuesta: 'x' })).status, 400);
        assert.equal((await call({ accion: 'atencion_descartar', sugerenciaId: 'invalida' })).status, 400);
        assert.equal((await call({ accion: 'atencion_confirmar_pedido', sugerenciaId: 'invalida' })).status, 400);
    } finally {
        globalThis.fetch = realFetch;
        restoreEnv();
    }
});

// ===== Durable automatic attention (all providers and storage simulated) =====

async function automaticFixture({ reply = attentionAiReply({ respuesta: '¿Qué sabores querés?' }), onAI, send, limit = 200, provider = 'openai' } = {}) {
    const store = createFakeFirestore();
    const id = '595981123456';
    const env = { ...ATENCION_ENV, IA_PROVIDER: provider, ANTHROPIC_API_KEY: 'test-anthropic' };
    const fb = firebaseConfig(env);
    seedAtencionConfig(store, { config: { activa: true, limiteMensual: limit } });
    seedConversation(store, id);
    let clock = ATENCION_NOW;
    let n = 0;
    const calls = { ai: [], sends: [] };
    const fetchFn = makeBackendFetch(store, {
        aiHandler: async (url, options) => {
            const body = JSON.parse(options.body);
            calls.ai.push({ url, body });
            if (onAI) await onAI(f);
            return provider === 'anthropic'
                ? jsonResult(200, { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(reply) }],
                    usage: { input_tokens: 1000, output_tokens: 500 } })
                : openAiSuccess(reply);
        },
        ycloudHandler: async (url, options) => {
            calls.sends.push(JSON.parse(options.body));
            if (send) return send(f);
            return jsonResult(200, { id: 'out-' + calls.sends.length, wamid: 'wa-out-' + calls.sends.length, status: 'accepted' });
        },
    });
    const f = { store, fb, env, fetchFn, id, calls,
        now: () => clock,
        advance(ms = colaModule.AGRUPAR_MS) { clock += ms; },
        async toggle(iaActiva) {
            return atencionModule.guardarConversacionIA(fb, fetchFn, { conversacionId: id, iaActiva }, clock);
        },
        async receive(text = 'Quiero una pizza grande', options = {}) {
            return postWebhook(store, inboundPayload({ wamid: 'auto-' + ++n, sendTime: new Date(clock).toISOString(),
                message: { text: { body: text } }, ...options }), { env, fetchFn, nowMs: clock });
        },
        turno() { return workerModule.tick(fb, { env, fetchFn, now: () => clock }); },
        async tick() {
            const first = await f.turno();
            return first.estado === 'respuesta_preparada' ? f.turno() : first;
        },
        conv() { return store.read(`${CONVERSATIONS}/${id}`); },
        async inbox(body) {
            return atencionModule._test.inboxHandler
                ? atencionModule._test.inboxHandler(fb, fetchFn, body)
                : (await import('../api/ycloud-inbox.js'))._test.handler({ body }, { json: (_, b) => b });
        },
    };
    await atencionModule.guardarConversacionIA(fb, fetchFn, { conversacionId: id, iaActiva: true }, clock - 1);
    return f;
}

test('automática: webhook encola atómicamente, agrupa mensajes y Claude responde una vez sin aprobación', async () => {
    const f = await automaticFixture({ provider: 'anthropic' });
    const first = await f.receive('Quiero una pizza');
    assert.equal(first.status, 200);
    assert.equal(f.calls.ai.length, 0, 'el webhook nunca llama al modelo');
    assert.equal((await f.tick()).estado, 'sin_trabajo', 'espera la ventana de agrupación');
    f.advance(1000);
    await f.receive('Grande');
    f.advance(1000);
    await f.receive('¿Qué sabores tienen?');
    const original = f.store.read(`${colaModule.COLA}/${f.id}`);
    const duplicate = inboundPayload({ wamid: 'auto-3' });
    await postWebhook(f.store, duplicate, { env: f.env, fetchFn: f.fetchFn, nowMs: f.now() });
    assert.deepEqual(f.store.read(`${colaModule.COLA}/${f.id}`), original, 'duplicado no cambia revisión ni debounce');
    f.advance();
    assert.equal((await f.tick()).estado, 'respondida');
    assert.equal(f.calls.ai.length, 1);
    assert.equal(f.calls.sends.length, 1);
    const payload = JSON.parse(f.calls.ai[0].body.messages[0].content);
    assert.equal(payload.mensajes_nuevos.length, 3);
    assert.match(payload.conversacion_reciente, /Grande/);
    assert.equal(f.conv().pendientes, 0);
    assert.equal(f.conv().iaEnvioPendiente, null);
    assert.equal(f.store.read(`${colaModule.COLA}/${f.id}`).pendiente, false);
    assert.equal((await f.tick()).estado, 'sin_trabajo');
    assert.equal(f.calls.sends.length, 1);
});

test('automática: interpretar y enviar requieren solicitudes separadas del TPV', async () => {
    const f = await automaticFixture({ provider: 'anthropic' });
    await f.receive();
    f.advance();
    assert.equal((await f.turno()).estado, 'respuesta_preparada');
    assert.equal(f.calls.ai.length, 1);
    assert.equal(f.calls.sends.length, 0, 'cerrar el TPV aquí deja el envío pendiente en Firebase');
    await f.toggle(false);
    assert.equal((await f.turno()).estado, 'sin_trabajo');
    assert.equal(f.calls.sends.length, 0);
    f.advance(1);
    await f.toggle(true);
    assert.equal((await f.turno()).estado, 'sin_respuesta', 'no usa mensajes anteriores a la reactivación');
    assert.equal(f.calls.ai.length, 1);
    assert.equal(f.calls.sends.length, 0);
});

test('automática: agrupa 2,5 segundos sin sumar espera innecesaria ni repetir Claude', async () => {
    assert.equal(colaModule.AGRUPAR_MS, 2500);
    const f = await automaticFixture({ provider: 'anthropic' });
    await f.receive('Quiero una pizza grande');
    f.advance(2499);
    assert.equal((await f.turno()).estado, 'sin_trabajo');
    f.advance(1);
    assert.equal((await f.turno()).estado, 'respuesta_preparada');
    assert.match(f.calls.ai[0].body.system, /una o dos frases breves/);
    assert.match(f.calls.ai[0].body.system, /compartí siempre los DOS enlaces oficiales/);
    assert.match(f.calls.ai[0].body.system, /https:\/\/wa\.me\/p\/29581804318147033\/595986945445/);
    assert.match(f.calls.ai[0].body.system, /no repitas los enlaces en cada respuesta/);
    assert.match(f.calls.ai[0].body.system, /una sola pregunta breve/);
    assert.equal((await f.turno()).estado, 'respondida');
    assert.equal(f.calls.ai.length, 1);
    assert.equal(f.calls.sends.length, 1);
});

test('contexto diario: medianoche de Paraguay, no medianoche UTC ni últimas 24 horas', () => {
    const { diaAtencion, contextoAutomatico } = atencionModule._worker;
    assert.equal(diaAtencion(Date.parse('2026-12-16T02:59:59.999Z')), '2026-12-15');
    assert.equal(diaAtencion(Date.parse('2026-12-16T03:00:00.000Z')), '2026-12-16');
    assert.equal(diaAtencion(Date.parse('2027-01-01T02:59:59.999Z')), '2026-12-31');
    assert.equal(diaAtencion(Date.parse('2027-01-01T03:00:00.000Z')), '2027-01-01');
    for (const bad of [undefined, NaN, 0, Infinity, 1e30]) assert.equal(diaAtencion(bad), '');
    const time = Date.parse('2026-12-16T00:00:00Z');
    const message = storedText('same', 'Una grande', time - 60000, { creadoEn: time - 60000 });
    assert.deepEqual(contextoAutomatico([message], { iaDesde: time - 120000 }, time).mensajes, [message]);
});

test('contexto diario: declaraciones explícitas reinician, preguntas y agregados no', () => {
    const { contextoAutomatico } = atencionModule._worker;
    for (const [text, restart] of [
        ['Quiero hacer otro pedido: una grande', true], ['Nuevo pedido: dos personales', true],
        ['Cancelá mi pedido', true], ['Anulame el pedido.', true],
        ['Quiero otra pizza grande', false], ['¿Puedo cancelar mi pedido?', false],
        ['No canceles mi pedido', false], ['No quiero hacer otro pedido', false],
    ]) {
        const messages = [storedText('old', 'Una de jamón para delivery', ATENCION_NOW, { creadoEn: ATENCION_NOW }),
            storedText('new', text, ATENCION_NOW + 1000, { creadoEn: ATENCION_NOW + 1000 })];
        const context = contextoAutomatico(messages, { iaDesde: ATENCION_NOW - 1 }, ATENCION_NOW + 2000);
        assert.equal(context.mensajes.length, restart ? 1 : 2, text);
    }
    const local = [storedText('old', 'Una grande', ATENCION_NOW, { creadoEn: ATENCION_NOW }),
        storedText('local', 'Nuevo pedido: jamón', ATENCION_NOW + 1000, { creadoEn: ATENCION_NOW + 1000, rol: 'local', direccion: 'saliente' })];
    assert.equal(contextoAutomatico(local, { iaDesde: ATENCION_NOW - 1 }, ATENCION_NOW + 2000).mensajes.length, 2);
});

test('contexto diario: mensajes de ayer quedan visibles pero no disparan IA después de medianoche', async () => {
    const f = await automaticFixture();
    f.advance(Date.parse('2026-12-16T02:59:58Z') - f.now());
    const old = await f.receive('Una grande de jamón, delivery');
    f.advance();
    assert.equal((await f.tick()).estado, 'sin_respuesta');
    assert.equal(f.calls.ai.length, 0);
    assert.equal(f.calls.sends.length, 0);
    assert.equal(f.store.read(`${CONVERSATIONS}/${f.id}/${MESSAGES}/${old.body.mensajeId}`).estado, 'pendiente');
    await f.receive('Quiero una pizza grande');
    f.advance();
    await f.tick();
    const payload = JSON.parse(f.calls.ai[0].body.messages[1].content);
    assert.doesNotMatch(payload.conversacion_reciente, /jamón|delivery/);
    assert.equal(payload.mensajes_nuevos.length, 1);
});

test('contexto diario: una respuesta preparada ayer no se envía hoy aunque esté dentro de 24 horas', async () => {
    const f = await automaticFixture();
    f.advance(Date.parse('2026-12-16T02:59:50Z') - f.now());
    await f.receive();
    f.advance();
    assert.equal((await f.turno()).estado, 'respuesta_preparada');
    const path = [...f.store.docs.keys()].find(key => key.startsWith(ATENCION_SUGGESTIONS + '/'));
    const id = path.split('/').pop();
    f.advance(Date.parse('2026-12-16T03:00:01Z') - f.now());
    const direct = await atencionEnviar(f.fb, f.fetchFn, { sugerenciaId: id }, f.env, f.now());
    assert.equal(direct.body.code, 'contexto_vencido');
    assert.equal((await f.turno()).estado, 'sin_respuesta');
    assert.equal(f.calls.sends.length, 0);
    assert.equal(f.calls.ai.length, 1);
});

test('contexto diario: si Claude cruza medianoche, su respuesta pendiente queda cancelada', async () => {
    const f = await automaticFixture({ onAI: async f => f.advance(10000) });
    f.advance(Date.parse('2026-12-16T02:59:50Z') - f.now());
    await f.receive();
    f.advance();
    assert.equal((await f.turno()).estado, 'respuesta_cancelada');
    assert.equal(f.calls.sends.length, 0);
    assert.equal(f.calls.ai.length, 1);
});

test('contexto diario: cerrar el pedido durante Claude invalida la respuesta de ese contexto', async () => {
    const f = await automaticFixture({ onAI: async f => {
        f.store.seed(`${CONVERSATIONS}/${f.id}`, { ...f.conv(), iaPedidoCerradoEn: f.now() });
    } });
    await f.receive();
    f.advance();
    assert.equal((await f.turno()).estado, 'respuesta_cancelada');
    assert.equal(f.calls.sends.length, 0);
});

test('contexto diario: cancelación y nuevo pedido no reutilizan sabores ni dirección anteriores', async () => {
    for (const reset of ['Quiero hacer otro pedido: una grande', 'Cancelá mi pedido']) {
        const f = await automaticFixture();
        await f.receive('Dos pizzas de jamón para delivery, https://maps.google.com/?q=-25.3,-57.6');
        f.advance(1000);
        await f.receive(reset);
        f.advance();
        await f.tick();
        const payload = JSON.parse(f.calls.ai[0].body.messages[1].content);
        assert.doesNotMatch(payload.conversacion_reciente, /jamón|delivery|maps.google.com/);
        assert.deepEqual(payload.mensajes_nuevos.map(m => m.texto), [reset]);
        assert.match(f.calls.ai[0].body.messages[0].content, /Si no está claro.*preguntalo/);
    }
});

test('contexto diario: el borrador listo anterior no bloquea ni contamina un nuevo contexto', async () => {
    for (const newDay of [true, false]) {
        const f = await automaticFixture({ reply: attentionAiReply({ respuesta: 'El local lo revisará.', pedido: attentionAiOrder() }) });
        await f.receive('Una muzza grande, retiro');
        f.advance();
        assert.equal((await f.tick()).estado, 'pedido_listo');
        const oldId = f.conv().iaPedidoListo;
        if (newDay) f.advance(Date.parse('2026-12-16T03:00:01Z') - f.now());
        else f.advance(1);
        await f.receive(newDay ? 'Quiero una pizza grande' : 'Quiero hacer otro pedido: una grande');
        f.advance();
        assert.equal((await f.tick()).estado, 'pedido_listo');
        assert.notEqual(f.conv().iaPedidoListo, oldId);
        assert.equal(f.store.read(`${ATENCION_SUGGESTIONS}/${oldId}`).pedidoVencido, true);
        assert.ok(f.store.read(`${ATENCION_SUGGESTIONS}/${oldId}`).pedido, 'el historial no se borra');
        const payload = JSON.parse(f.calls.ai[1].body.messages[1].content);
        assert.doesNotMatch(payload.conversacion_reciente, /muzza|retiro/);
        assert.equal((await atencionModule.confirmarPedido(f.fb, f.fetchFn, { sugerenciaId: oldId }, f.now())).body.code, 'pedido_obsoleto');
        assert.equal([...f.store.docs.keys()].some(path => path.startsWith('pedidos/')), false);
    }
});

test('automática: desactivación durante Claude cancela la respuesta y reactivar no la revive', async () => {
    const f = await automaticFixture({ onAI: async f => { await f.toggle(false); } });
    await f.receive();
    f.advance();
    assert.equal((await f.tick()).estado, 'respuesta_cancelada');
    assert.equal(f.calls.sends.length, 0);
    const suggestion = [...f.store.docs.keys()].find(path => path.startsWith(ATENCION_SUGGESTIONS + '/'));
    assert.equal(f.store.read(suggestion).estado, 'cancelada');
    f.advance(1);
    await f.toggle(true);
    assert.equal((await f.tick()).estado, 'sin_trabajo');
    assert.equal(f.calls.sends.length, 0);
});

test('automática: interruptor general apagado durante Claude impide el envío', async () => {
    const f = await automaticFixture({ onAI: async f => {
        f.store.seed(ATENCION_CONFIG_PATH, { activa: false, limiteMensual: 200 });
    } });
    await f.receive();
    f.advance();
    assert.equal((await f.tick()).estado, 'respuesta_cancelada');
    assert.equal(f.calls.sends.length, 0);
});

test('automática: mensaje nuevo durante Claude invalida la respuesta vieja y se agrupa en el siguiente turno', async () => {
    const f = await automaticFixture({ onAI: async f => {
        if (f.calls.ai.length === 1) await f.receive('Mejor mediana');
    } });
    await f.receive();
    f.advance();
    assert.equal((await f.turno()).estado, 'respuesta_preparada');
    assert.equal(f.calls.sends.length, 0);
    assert.ok(f.store.read(`${colaModule.COLA}/${f.id}`));
    f.advance();
    assert.equal((await f.tick()).estado, 'respondida');
    assert.equal(f.calls.sends.length, 1);
    const payload = JSON.parse(f.calls.ai[1].body.messages[1].content);
    assert.equal(payload.mensajes_nuevos.length, 2);
    assert.match(payload.conversacion_reciente, /Mejor mediana/);
});

test('automática: dos TPV concurrentes no duplican Claude ni el envío', async () => {
    const f = await automaticFixture();
    await f.receive();
    f.advance();
    const results = await Promise.all([f.tick(), f.tick()]);
    assert.ok(results.some(result => result.estado === 'respondida'));
    assert.equal(f.calls.ai.length, 1);
    assert.equal(f.calls.sends.length, 1);
});

test('automática: desactivar después de reservar el envío todavía lo cancela antes de YCloud', async () => {
    const f = await automaticFixture();
    await f.receive();
    f.advance();
    const handle = f.store.handle;
    let disabled = false;
    f.store.handle = (method, url, options = {}) => {
        const result = handle(method, url, options);
        const body = options.body ? JSON.parse(options.body) : {};
        if (!disabled && body.writes?.some(w => w.update?.name.includes(`/${ATENCION_ENVIOS}/`))) {
            disabled = true;
            f.store.seed(`${CONVERSATIONS}/${f.id}`, { ...f.conv(), iaActiva: false, iaGeneracion: 'apagada' });
        }
        return result;
    };
    assert.equal((await f.tick()).estado, 'ia_conversacion_inactiva');
    assert.equal(f.calls.sends.length, 0);
    assert.equal(f.conv().iaEnvioPendiente, undefined);
});

test('automática: límite mensual compartido con procesamiento manual no se excede en paralelo', async () => {
    const f = await automaticFixture({ limit: 1 });
    seedConversation(f.store, '595981777777', {
        mensajes: [storedText('manual', 'Quiero una muzza grande', f.now())],
    });
    await f.receive();
    f.advance();
    await Promise.all([
        f.tick(),
        atencionProcesar(f.fb, f.fetchFn, {}, f.env, f.now()),
    ]);
    assert.equal(f.calls.ai.length, 1);
    assert.equal(f.store.read(`${ATENCION_CONSUMO}/2026-12`).consultas, 1);
});

test('automática: perder el lease durante Claude impide enviar desde ese turno', async () => {
    const f = await automaticFixture({ onAI: async f => {
        f.store.seed(colaModule.CONTROL, { token: 'otro-trabajador', venceEn: f.now() + 300000 });
    } });
    await f.receive();
    f.advance();
    assert.equal((await f.turno()).estado, 'respuesta_preparada');
    assert.equal((await f.turno()).estado, 'worker_ocupado');
    assert.equal(f.calls.sends.length, 0);
    assert.equal(f.store.read(colaModule.CONTROL).token, 'otro-trabajador', 'un lease viejo no libera el nuevo');
});

test('automática: un webhook atrasado no modifica la fecha más reciente del cliente', async () => {
    const f = await automaticFixture();
    await f.receive();
    const latest = f.conv().ultimoClienteFechaMs;
    await f.receive('Mensaje viejo atrasado', { sendTime: new Date(f.now() - 86400000).toISOString() });
    assert.equal(f.conv().ultimoClienteFechaMs, latest);
    f.advance();
    assert.equal((await f.tick()).estado, 'respondida');
    const payload = JSON.parse(f.calls.ai[0].body.messages[1].content);
    assert.doesNotMatch(payload.conversacion_reciente, /Mensaje viejo atrasado/);
});

test('automática: una cortesía tras horas de silencio no reactiva un pedido viejo pendiente', async () => {
    const f = await automaticFixture();
    await f.receive('Una pizza de jamón');
    f.advance(7 * 3600000);
    await f.receive('Gracias');
    f.advance();
    assert.equal((await f.tick()).estado, 'sin_respuesta');
    assert.equal(f.calls.ai.length, 0);
    assert.equal(f.calls.sends.length, 0);
    assert.equal(f.conv().pendientes, 1, 'el pedido viejo queda para atención manual, no para seguimiento automático');
});

test('automática: reinicio con borrador persistido reutiliza Claude sin repetir consumo', async () => {
    const f = await automaticFixture();
    await f.receive();
    f.advance();
    const handle = f.store.handle;
    let interrupted = false;
    f.store.handle = (method, url, options) => {
        const ready = [...f.store.docs.keys()].some(path => path.startsWith(ATENCION_SUGGESTIONS + '/') && f.store.read(path).estado === 'pendiente');
        if (!interrupted && ready && method === 'GET' && String(url).includes('/config/atencion_ia')) {
            interrupted = true;
            throw new Error('Proceso interrumpido antes de enviar');
        }
        return handle(method, url, options);
    };
    await assert.rejects(f.tick(), /interrumpido/);
    assert.equal(f.calls.sends.length, 0);
    assert.equal((await f.tick()).estado, 'respondida');
    assert.equal(f.calls.ai.length, 1);
    assert.equal(f.calls.sends.length, 1);
    assert.equal(f.store.read(`${ATENCION_CONSUMO}/2026-12`).consultas, 1);
});

test('automática: envío incierto bloquea reinicios y mensajes posteriores sin reintento ciego', async () => {
    const f = await automaticFixture({ send: async () => { throw new Error('signal timed out'); } });
    await f.receive();
    f.advance();
    assert.equal((await f.tick()).estado, 'envio_incierto');
    assert.ok(f.conv().iaEnvioPendiente);
    await f.receive('Hola de nuevo');
    f.advance();
    assert.equal((await f.tick()).estado, 'revision_humana');
    assert.equal(f.calls.sends.length, 1);
    assert.equal(f.calls.ai.length, 1);
});

test('automática: 5xx o aceptación sin identificador también quedan inciertos y no se reintentan', async () => {
    for (const response of [jsonResult(503, { error: 'upstream' }), jsonResult(200, {})]) {
        const f = await automaticFixture({ send: async () => response });
        await f.receive();
        f.advance();
        assert.equal((await f.tick()).estado, 'envio_incierto');
        assert.ok(f.conv().iaEnvioPendiente);
        await f.receive('¿Llegó?');
        f.advance();
        await f.tick();
        assert.equal(f.calls.sends.length, 1);
    }
});

test('automática: caída al registrar un envío aceptado no causa otro envío', async () => {
    const f = await automaticFixture();
    await f.receive();
    f.advance();
    const handle = f.store.handle;
    let fail = true;
    f.store.handle = (method, url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : {};
        if (fail && body.writes?.some(w => w.update?.fields?.estado?.stringValue === 'enviado')) {
            fail = false;
            return fsError(503, 'UNAVAILABLE', 'No se pudo persistir la aceptación');
        }
        return handle(method, url, options);
    };
    assert.equal((await f.tick()).estado, 'envio_incierto');
    assert.equal(f.calls.sends.length, 1);
    await f.receive('Otro mensaje');
    f.advance();
    await f.tick();
    assert.equal(f.calls.sends.length, 1);
});

test('automática: pedidos web, ventana vencida, números no autorizados y límites no llaman al modelo', async () => {
    for (const scenario of ['web', 'vencida', 'no_autorizado', 'limite', 'desactivada', 'general_apagado']) {
        const f = await automaticFixture({ limit: scenario === 'limite' ? 1 : 200 });
        if (scenario === 'limite') f.store.seed(`${ATENCION_CONSUMO}/2026-12`, { consultas: 1 });
        if (scenario === 'desactivada') await f.toggle(false);
        if (scenario === 'general_apagado') f.store.seed(ATENCION_CONFIG_PATH, { activa: false, limiteMensual: 200 });
        await f.receive(scenario === 'web' ? 'NUEVO PEDIDO - MI BARRIO\nPedido web' : 'Quiero una pizza grande',
            scenario === 'no_autorizado' ? { from: '+595981000000' } : {});
        f.advance(scenario === 'vencida' ? 86400000 : colaModule.AGRUPAR_MS);
        await f.tick();
        assert.equal(f.calls.ai.length, 0, scenario);
        assert.equal(f.calls.sends.length, 0, scenario);
    }
});

test('automática: pedido listo requiere revisión humana y confirmar no crea un pedido en el backend', async () => {
    const f = await automaticFixture({ reply: attentionAiReply({ respuesta: 'El local revisará tu pedido.', pedido: attentionAiOrder() }) });
    await f.receive('Una muzza grande, retiro');
    f.advance();
    assert.equal((await f.tick()).estado, 'pedido_listo');
    const sugerenciaId = f.conv().iaPedidoListo;
    assert.ok(sugerenciaId);
    assert.equal(f.calls.sends.length, 0,
        'el pedido completo no manda la respuesta conversacional: la manda el TPV con el resumen');
    assert.equal(f.store.read(`${ATENCION_SUGGESTIONS}/${sugerenciaId}`).estado, 'pendiente',
        'queda pendiente para que el TPV confirme el pedido');
    assert.equal([...f.store.docs.keys()].some(path => path.startsWith('pedidos/')), false);
    await f.receive('¿Cuánto tarda?');
    f.advance();
    assert.equal((await f.tick()).estado, 'revision_humana');
    assert.equal(f.calls.ai.length, 1);
    const confirmed = await atencionModule.confirmarPedido(f.fb, f.fetchFn, { sugerenciaId, pedidoId: 'guardado-por-operador' }, f.now());
    assert.equal(confirmed.status, 200);
    assert.equal(f.conv().iaPedidoListo, null);
    assert.equal(f.conv().iaPedidoCerradoEn, f.now());
    assert.equal([...f.store.docs.keys()].some(path => path.startsWith('pedidos/')), false);
    f.advance(1);
    await f.receive('Quiero otra pizza grande');
    f.advance();
    await f.tick();
    const payload = JSON.parse(f.calls.ai[1].body.messages[1].content);
    assert.doesNotMatch(payload.conversacion_reciente, /muzza|Cuánto tarda/i);
    assert.match(payload.conversacion_reciente, /otra pizza grande/);
});

test('automática: un pedido web atendido manualmente no bloquea un pedido nuevo posterior', async () => {
    const f = await automaticFixture();
    const web = await f.receive('NUEVO PEDIDO - MI BARRIO\nPedido web');
    f.advance();
    assert.equal((await f.tick()).estado, 'pedido_web');
    await marcar(f.fb, f.fetchFn, { conversacionId: f.id, mensajeIds: [web.body.mensajeId] });
    assert.equal(f.conv().iaPedidoWebPendiente, false);
    f.advance(1);
    await f.receive('Quiero una pizza grande');
    f.advance();
    assert.equal((await f.tick()).estado, 'respondida');
    assert.equal(f.calls.ai.length, 1);
});

test('automática: reiniciar descarta borradores, limpia cola, renueva generación y cierra contexto sin apagar iaActiva', async () => {
    const f = await automaticFixture({ provider: 'anthropic' });
    await f.receive('Quiero una pizza grande de muzzarella');
    f.advance();
    assert.equal((await f.turno()).estado, 'respuesta_preparada');
    // Save old generation
    const oldGeneracion = f.conv().iaGeneracion;
    // Find the suggestion ID created for this conversation
    const sugerencia = f.store.findByField(atencionModule.SUGGESTIONS, 'conversacionId', f.id);
    assert.ok(sugerencia, 'se creó una sugerencia');
    const sugerenciaId = sugerencia.id;
    // A ready order is what the card shows before resetting
    f.store.seed(`${CONVERSATIONS}/${f.id}`, { ...f.conv(), iaPedidoListo: sugerenciaId });
    assert.equal(f.conv().iaPedidoListo, sugerenciaId);
    // Now reiniciar using the server function directly
    const reiniciar = await atencionModule.reiniciar(f.fb, f.fetchFn, { conversacionId: f.id }, f.now());
    assert.equal(reiniciar.status, 200);
    assert.ok(reiniciar.body.conversacion.iaGeneracion);
    assert.ok(reiniciar.body.conversacion.iaPedidoCerradoEn);
    assert.notEqual(reiniciar.body.conversacion.iaGeneracion, oldGeneracion);
    // The card no longer offers the previous pending order
    assert.equal(f.conv().iaPedidoListo, null);
    assert.equal(f.conv().iaPedidoWebPendiente, false);
    assert.equal(f.conv().iaReiniciadoEn, f.now());
    assert.equal(f.conv().iaEstado, 'reiniciado');
    // Check that iaActiva is still true in the conversation
    assert.equal(f.conv().iaActiva, true);
    // Check that suggestion is cancelled
    const sug = f.store.read(`${atencionModule.SUGGESTIONS}/${sugerenciaId}`);
    assert.equal(sug.estado, 'cancelada');
    assert.equal(sug.contextoCerradoEn, reiniciar.body.conversacion.iaPedidoCerradoEn);
    // Check that cola is cleaned
    const cola = f.store.read(`${colaModule.COLA}/${f.id}`);
    assert.equal(cola.pendiente, false);
    // Messages should still exist in history
    const mensaje = f.store.findByField(`${CONVERSATIONS}/${f.id}/${MESSAGES}`, 'rol', 'cliente');
    assert.ok(mensaje, 'mensaje original sigue en el historial');
    // Next turno should be sin_trabajo (no pending work)
    assert.equal((await f.turno()).estado, 'sin_trabajo');
});

test('automática: reiniciar corta el contexto y Claude solo ve los mensajes posteriores al sello', async () => {
    const f = await automaticFixture({ provider: 'anthropic' });
    await f.receive('Quiero una pizza grande de muzzarella con jamón');
    f.advance();
    assert.equal((await f.turno()).estado, 'respuesta_preparada');
    assert.equal((await f.turno()).estado, 'respondida');
    const llamadasAntes = f.calls.ai.length;
    const reiniciadoEn = f.now();
    const reset = await atencionModule.reiniciar(f.fb, f.fetchFn, { conversacionId: f.id }, reiniciadoEn);
    assert.equal(reset.status, 200);
    // No new messages: the old pending ones are ignored, so Claude is not called.
    f.advance(5000);
    assert.equal((await f.turno()).estado, 'sin_trabajo');
    assert.equal(f.calls.ai.length, llamadasAntes);
    // A message sent after the reset is the only context Claude receives.
    f.advance(1);
    await f.receive('Hola, ¿hasta qué hora atienden?');
    f.advance(colaModule.AGRUPAR_MS);
    assert.equal((await f.turno()).estado, 'respuesta_preparada');
    assert.equal(f.calls.ai.length, llamadasAntes + 1);
    const payload = JSON.parse(f.calls.ai.at(-1).body.messages[0].content);
    assert.equal(payload.mensajes_nuevos.length, 1);
    assert.match(payload.mensajes_nuevos[0].texto, /hasta qué hora/);
    assert.doesNotMatch(JSON.stringify(payload.mensajes_nuevos), /muzzarella|jamón/i);
    assert.doesNotMatch(payload.conversacion_reciente, /muzzarella|jamón/i);
});

// ===== Frontend summary and local storage =====

test('construirResumenWhatsApp orders chronologically, removes banking data and appends only sanitized location', () => {
    const result = construirResumenWhatsApp({
        id: '595981123456',
        nombre: 'Ana Pérez',
        telefono: '+595981123456',
        mensajes: [
            { id: 'mAudio', rol: 'cliente', tipo: 'audio', contenido: '', fechaMs: 2600 },
            { id: 'mLoc', rol: 'cliente', tipo: 'location', contenido: 'Casa', fechaMs: 2500,
                ubicacion: { latitude: -25.3123, longitude: -57.6123, url: 'https://evil.example/map' } },
            { id: 'mSys', rol: 'sistema', tipo: 'text', contenido: 'Sistema', fechaMs: 2200 },
            { id: 'mB', rol: 'cliente', tipo: 'text', contenido: 'Hola, quiero una muzza\nAlias: ana.mp\nCBU: 1234567890', fechaMs: 1000 },
            { id: 'mImg', rol: 'cliente', tipo: 'image', contenido: '', fechaMs: 2000, multimedia: { link: 'https://example.com/foto.jpg' } },
            { id: 'mLocal', rol: 'local', tipo: 'text', contenido: 'Perfecto, te lo enviamos', fechaMs: 1500 },
        ],
    }, { limite: 12000 });

    assert.equal(result.ok, true);
    assert.equal(result.total, 5);
    assert.equal(result.incluidos, 5);
    assert.equal(result.omitidos, 0);
    assert.equal(result.aviso, '');
    const lines = result.resumen.split('\n');
    assert.match(lines[0], /^Nuevo pedido WhatsApp\./);
    assert.deepEqual(lines.slice(1, 6), [
        'C:"Hola, quiero una muzza"',
        'L:"Perfecto, te lo enviamos"',
        'C:"[Imagen]"',
        'C:"Casa"',
        'C:"[Audio]"',
    ]);
    assert.match(result.resumen, /Cliente \(buscar ficha\): Ana Pérez/);
    assert.match(result.resumen, /Tel\. contacto: \+595981123456/);
    assert.match(result.resumen, /Última ubicación C: https:\/\/maps\.google\.com\/\?q=-25\.3123,-57\.6123/);
    assert.doesNotMatch(result.resumen, /Alias|CBU|1234567890|evil\.example|ana\.mp|Sistema/);
    assert.doesNotMatch(result.resumen, /^Sistema/m);

    const linkOnly = construirResumenWhatsApp({
        mensajes: [{ rol: 'cliente', tipo: 'text', contenido: 'Estoy en https://maps.app.goo.gl/abc123', fechaMs: 1 }],
    });
    assert.equal(linkOnly.ok, true);
    assert.match(linkOnly.resumen, /^C:"Estoy en"$/m);
    assert.match(linkOnly.resumen, /Última ubicación C: https:\/\/maps\.app\.goo\.gl\/abc123/);

    assert.equal(mapaDeMensajeWhatsapp({ ubicacion: { latitude: -25.3, longitude: -57.6 } }), 'https://maps.google.com/?q=-25.3,-57.6');
    assert.equal(mapaDeMensajeWhatsapp({ ubicacion: { url: 'https://evil.example/map' } }), '');
    assert.equal(mapaDeMensajeWhatsapp({ ubicacion: { url: 'javascript:alert(1)' } }), '');
    assert.equal(mapaDeMensajeWhatsapp({ rol: 'cliente', mapa: 'https://maps.google.com/?q=1,2' }), 'https://maps.google.com/?q=1,2');
});

test('construirResumenWhatsApp reports partial context, missing customer request and size limit', () => {
    assert.equal(construirResumenWhatsApp({ mensajes: [] }).ok, false);
    assert.equal(construirResumenWhatsApp(null).ok, false);

    const large = construirResumenWhatsApp({
        mensajes: [{ rol: 'cliente', contenido: 'x'.repeat(2000), fechaMs: 1 }],
    }, { limite: 500 });
    assert.equal(large.ok, false);
    assert.match(large.error, /supera el límite de 500/);

    const small = construirResumenWhatsApp({
        mensajes: [
            { rol: 'cliente', contenido: 'uno', fechaMs: 1 },
            { rol: 'local', contenido: 'dos', fechaMs: 2 },
        ],
    });
    const limite = small.resumen.length + 250;
    const partial = construirResumenWhatsApp({
        mensajes: [
            { rol: 'cliente', contenido: 'x'.repeat(600), fechaMs: 1 },
            { rol: 'local', contenido: 'dos', fechaMs: 2 },
        ],
    }, { limite });
    assert.equal(partial.ok, true);
    assert.equal(partial.total, 2);
    assert.equal(partial.incluidos, 1);
    assert.equal(partial.omitidos, 1);
    assert.match(partial.aviso, /contexto parcial/);
    assert.ok(partial.resumen.length <= limite);
    assert.doesNotMatch(partial.resumen, /x{50}/);

    const localOnly = construirResumenWhatsApp({
        mensajes: [{ rol: 'local', contenido: 'Hola, ¿qué querés pedir?', fechaMs: 1 }],
    });
    assert.equal(localOnly.ok, true);
    assert.match(localOnly.aviso, /falta solicitud legible del cliente/);
    assert.match(localOnly.resumen, /^Aviso: /m);
});

test('WhatsApp local storage helpers validate ids, merge marks and survive storage errors', () => {
    const memory = new Map();
    const storage = { getItem: key => (memory.has(key) ? memory.get(key) : null), setItem: (key, value) => memory.set(key, String(value)) };
    assert.deepEqual(leerGuardadosWhatsapp(storage), {});
    assert.deepEqual(leerMarcasPendientesWhatsapp(storage), {});

    memory.set(IA_WA_GUARDADOS_KEY, '{no-json');
    assert.deepEqual(leerGuardadosWhatsapp(storage), {});

    memory.set(IA_WA_GUARDADOS_KEY, JSON.stringify({
        '595981123456': { ids: ['m1', '../x', 'm1', 'm2'] },
        '../evil': { ids: ['m3'] },
    }));
    assert.deepEqual(leerGuardadosWhatsapp(storage), {
        '595981123456': { ids: ['m1', 'm2'], actualizado: 0 },
    });

    guardarWhatsappGuardado(storage, '595981123456', ['m2', 'm3', 'bad id']);
    assert.deepEqual(leerGuardadosWhatsapp(storage)['595981123456'].ids, ['m1', 'm2', 'm3']);
    assert.ok(leerGuardadosWhatsapp(storage)['595981123456'].actualizado > 0);
    guardarWhatsappGuardado(storage, 'abc', ['m9']);
    assert.equal(leerGuardadosWhatsapp(storage).abc, undefined);
    olvidarWhatsappGuardado(storage, '595981123456');
    assert.equal(leerGuardadosWhatsapp(storage)['595981123456'], undefined,
        'al eliminar el chat se olvidan los mensajes ya guardados');
    olvidarWhatsappGuardado(storage, '../evil');
    olvidarWhatsappGuardado(storage, '595981123456');

    guardarMarcaPendienteWhatsapp(storage, '595981123456', ['m1', 'm2']);
    assert.deepEqual(leerMarcasPendientesWhatsapp(storage)['595981123456'].ids, ['m1', 'm2']);
    guardarMarcaPendienteWhatsapp(storage, '595981123456', ['m2', 'm3']);
    assert.deepEqual(leerMarcasPendientesWhatsapp(storage)['595981123456'].ids, ['m1', 'm2', 'm3']);
    quitarMarcaPendienteWhatsapp(storage, '595981123456', ['m2']);
    assert.deepEqual(leerMarcasPendientesWhatsapp(storage)['595981123456'].ids, ['m1', 'm3']);
    quitarMarcaPendienteWhatsapp(storage, '595981123456', null);
    assert.deepEqual(leerMarcasPendientesWhatsapp(storage), {});
    assert.ok(memory.has(IA_WA_MARCAS_KEY));

    const broken = {
        getItem() { throw new Error('denied'); },
        setItem() { throw new Error('denied'); },
    };
    assert.deepEqual(leerGuardadosWhatsapp(broken), {});
    assert.deepEqual(leerMarcasPendientesWhatsapp(broken), {});
    assert.doesNotThrow(() => guardarWhatsappGuardado(broken, '595981123456', ['m1']));
    assert.doesNotThrow(() => guardarMarcaPendienteWhatsapp(broken, '595981123456', ['m1']));
    assert.doesNotThrow(() => quitarMarcaPendienteWhatsapp(broken, '595981123456', ['m1']));
});

// ===== Frontend UI flow fixtures =====

const FRONT_MENU = {
    tamanos: {
        grande: { nombre: 'Pizza Grande + Mediana muzza gratis', corto: 'Grande', limite: 2, borde: 15000 },
    },
    sabores: { clasico: ['Muzza', 'Jamón'] },
    extras: [['coca', 'Coca Cola 1LT', 12000]],
};

const frontOrder = () => ({
    accion: 'pedido', tipo: 'retiro', mesa: null,
    cliente: { nombre: 'Ana Pérez', celular: null, referencia: null, mapa: null, notas: null },
    pizzas: [{ tamano: 'grande', sabores: ['Muzza'], borde: false, cantidad: 1 }],
    extras: [], pago: null, entrada: 'nuevo',
    descuento: { tipo: 'ninguno', valor: 0, motivo: null },
    faltantes: [], bloqueantes: [], aclaracion: '',
});

let frontMessageSeq = 0;
function frontMessage(id, rol, contenido, options = {}) {
    const fechaMs = options.fechaMs ?? (1766300000000 + (++frontMessageSeq) * 1000);
    return {
        id,
        wamid: 'wamid-' + id,
        rol,
        direccion: rol === 'local' ? 'saliente' : 'entrante',
        tipo: options.tipo || 'text',
        contenido,
        fecha: new Date(fechaMs).toISOString(),
        fechaMs,
        estado: options.estado ?? (rol === 'local' ? 'registrado' : 'pendiente'),
        ubicacion: options.ubicacion || null,
        multimedia: options.multimedia || null,
        clienteNombre: null,
    };
}

function createInboxSim() {
    const conversations = new Map();
    const claims = new Map();
    function localClaimId(ids) {
        return crypto.createHash('sha256').update(ids.slice().sort().join(',')).digest('hex');
    }
    function summary(conv) {
        const last = conv.mensajes[conv.mensajes.length - 1] || null;
        return {
            id: conv.id,
            nombre: conv.nombre,
            telefono: conv.telefono,
            pendientes: conv.mensajes.filter(message => message.estado === 'pendiente').length,
            totalMensajes: conv.mensajes.length,
            ultimoMensaje: last?.contenido || '',
            ultimoTipo: last?.tipo || 'text',
            ultimoRol: last?.rol === 'local' ? 'local' : 'cliente',
            ultimoFecha: last?.fecha || null,
            ultimoFechaMs: last?.fechaMs || 0,
        };
    }
    const sim = {
        conversations,
        claims,
        calls: [],
        failMarcarAlways: false,
        failMarcarCount: 0,
        atencionConfig: { activa: false, limiteMensual: 200, actualizadoEn: null },
        atencionConsumo: {
            mes: '2026-12', consultas: 0, tokensEntrada: 0, tokensSalida: 0,
            costoUsd: 0, consultasSinCosto: 0, mensajesEnviados: 0, limite: 200, restantes: 200,
        },
        atencionSugerencias: new Map(),
        atencionPedidosWeb: [],
        atencionEnvios: [],
        resumenes: [],
        atencionProcesarResult: null,
        failAtencionEnviar: null,
        addAtencionSugerencia(sugerencia) {
            const base = {
                estado: 'pendiente', mensajesTexto: [], faltantes: [], bloqueantes: [],
                aclaracion: '', respuesta: '', pedido: null, creadoEn: 1766300000000,
                clienteNombre: 'Ana Pérez', clienteTelefono: '+595981123456', conversacionId: '595981123456',
            };
            sim.atencionSugerencias.set(sugerencia.id, { ...base, ...sugerencia });
            return sim;
        },
        addAtencionPedidoWeb(pedidoWeb) {
            sim.atencionPedidosWeb.push({ ...pedidoWeb });
            return sim;
        },
        addConversation(id, { nombre = 'Cliente', telefono = '+' + id, mensajes = [] } = {}) {
            conversations.set(id, { id, nombre, telefono, mensajes: mensajes.map(message => ({ ...message })) });
            return sim;
        },
        addMessage(id, message) {
            const conv = conversations.get(id);
            assert.ok(conv, 'conversación simulada inexistente: ' + id);
            conv.mensajes.push({ ...message });
        },
        messages(id) { return conversations.get(id)?.mensajes || []; },
        setEstado(id, messageId, estado) {
            const message = sim.messages(id).find(item => item.id === messageId);
            assert.ok(message, 'mensaje simulado inexistente: ' + messageId);
            message.estado = estado;
        },
        addClaim(id, ids) {
            const claimId = localClaimId(ids);
            claims.set(id + '|' + claimId, { conversacionId: id, mensajeIds: ids.slice().sort() });
            return claimId;
        },
        handle: async body => {
            sim.calls.push(body);
            if (body.accion === 'listar') {
                const conversaciones = [...conversations.values()]
                    .map(summary)
                    .sort((a, b) => b.ultimoFechaMs - a.ultimoFechaMs)
                    .map(({ ultimoFechaMs, ...item }) => item);
                return { status: 200, body: { ok: true, conversaciones } };
            }
            if (body.accion === 'leer') {
                const conv = conversations.get(body.conversacionId);
                if (!conv) return { status: 404, body: { ok: false, error: 'No se encontró la conversación.' } };
                const mensajes = conv.mensajes.slice().sort((a, b) => (a.fechaMs || 0) - (b.fechaMs || 0));
                return {
                    status: 200,
                    body: {
                        ok: true,
                        conversacion: {
                            id: conv.id,
                            nombre: conv.nombre,
                            telefono: conv.telefono,
                            pendientes: mensajes.filter(message => message.estado === 'pendiente').length,
                            totalMensajes: mensajes.length,
                            mensajes,
                        },
                    },
                };
            }
            if (body.accion === 'reclamar') {
                const conv = conversations.get(body.conversacionId);
                const ids = Array.isArray(body.mensajeIds) ? body.mensajeIds.slice() : [];
                if (!conv || !ids.length) return { status: 400, body: { ok: false, error: 'Mensajes a reclamar inválidos.' } };
                for (const id of ids) {
                    const message = conv.mensajes.find(item => item.id === id);
                    if (!message || message.estado !== 'pendiente') {
                        return { status: 409, body: { ok: false, code: 'ya_procesado', error: 'Estos mensajes ya no están pendientes; actualizá la bandeja.' } };
                    }
                }
                const claimId = localClaimId(ids);
                if (claims.has(conv.id + '|' + claimId)) {
                    return { status: 409, body: { ok: false, code: 'ya_reclamado', error: 'Estos mensajes ya fueron confirmados en un pedido. No se crea otro pedido duplicado.' } };
                }
                claims.set(conv.id + '|' + claimId, { conversacionId: conv.id, mensajeIds: ids.slice().sort() });
                return { status: 200, body: { ok: true, reclamoId: claimId } };
            }
            if (body.accion === 'marcar') {
                if (sim.failMarcarAlways || sim.failMarcarCount > 0) {
                    if (!sim.failMarcarAlways) sim.failMarcarCount--;
                    return { status: 503, body: { ok: false, error: 'No se pudo marcar en Firestore.' } };
                }
                const conv = conversations.get(body.conversacionId);
                if (!conv) return { status: 404, body: { ok: false, error: 'No se encontró la conversación.' } };
                let marcados = 0;
                for (const id of body.mensajeIds || []) {
                    const message = conv.mensajes.find(item => item.id === id);
                    if (message && message.estado === 'pendiente') {
                        message.estado = 'procesado';
                        marcados++;
                    }
                }
                return { status: 200, body: { ok: true, marcados } };
            }
            if (body.accion === 'liberar') {
                const claimId = body.reclamoId || localClaimId(body.mensajeIds || []);
                claims.delete(body.conversacionId + '|' + claimId);
                return { status: 200, body: { ok: true } };
            }
            if (body.accion === 'eliminar') {
                const conv = conversations.get(body.conversacionId);
                const mensajes = conv ? conv.mensajes.length : 0;
                conversations.delete(body.conversacionId);
                for (const [key, claim] of claims) {
                    if (claim.conversacionId === body.conversacionId) claims.delete(key);
                }
                let sugerencias = 0;
                for (const [sugerenciaId, sugerencia] of sim.atencionSugerencias) {
                    if (sugerencia.conversacionId !== body.conversacionId) continue;
                    sim.atencionSugerencias.delete(sugerenciaId);
                    sugerencias++;
                }
                return { status: 200, body: { ok: true, conversacionId: body.conversacionId, mensajes, sugerencias } };
            }
            if (body.accion === 'atencion_listar') {
                return {
                    status: 200,
                    body: {
                        ok: true,
                        config: sim.atencionConfig,
                        consumo: sim.atencionConsumo,
                        sugerencias: [...sim.atencionSugerencias.values()],
                        pedidosWeb: sim.atencionPedidosWeb.slice(),
                    },
                };
            }
            if (body.accion === 'atencion_config') {
                if (body.activa === undefined && body.limiteMensual === undefined) {
                    return { status: 200, body: { ok: true, config: sim.atencionConfig } };
                }
                const limite = Number(body.limiteMensual);
                if (typeof body.activa !== 'boolean' || !Number.isInteger(limite) || limite < 1 || limite > 10000) {
                    return { status: 400, body: { ok: false, code: 'config_invalida', error: 'El límite mensual debe ser un entero entre 1 y 10000.' } };
                }
                sim.atencionConfig = { activa: body.activa, limiteMensual: limite, actualizadoEn: 1766300000000 };
                sim.atencionConsumo = { ...sim.atencionConsumo, limite, restantes: Math.max(0, limite - sim.atencionConsumo.consultas) };
                return { status: 200, body: { ok: true, config: sim.atencionConfig } };
            }
            if (body.accion === 'atencion_procesar') {
                if (sim.atencionConfig.activa !== true) {
                    return { status: 409, body: { ok: false, code: 'atencion_inactiva', error: 'La atención IA está desactivada. Activala primero en Configuración.' } };
                }
                if (sim.atencionProcesarResult) return { status: 200, body: sim.atencionProcesarResult };
                return {
                    status: 200,
                    body: {
                        ok: true,
                        config: sim.atencionConfig,
                        resultado: {
                            conversaciones: 1, ignorados: 1, pedidosWeb: sim.atencionPedidosWeb.length,
                            sugerenciasCreadas: 0, sinRespuesta: 0, duplicadas: 0, limitadas: 0, errores: [],
                        },
                        pedidosWeb: sim.atencionPedidosWeb.slice(),
                        limiteAlcanzado: false,
                        consumo: sim.atencionConsumo,
                    },
                };
            }
            if (body.accion === 'atencion_enviar') {
                if (sim.failAtencionEnviar) return sim.failAtencionEnviar;
                const sugerencia = sim.atencionSugerencias.get(body.sugerenciaId);
                if (!sugerencia) return { status: 404, body: { ok: false, error: 'No se encontró la sugerencia.' } };
                if (sugerencia.estado !== 'pendiente') {
                    return { status: 409, body: { ok: false, code: 'sugerencia_no_pendiente', error: 'Esta sugerencia ya no está pendiente de envío.' } };
                }
                const texto = String(body.respuesta || '').trim();
                if (!texto) return { status: 400, body: { ok: false, code: 'respuesta_vacia', error: 'Escribí una respuesta antes de aprobar y enviar.' } };
                sugerencia.respuesta = texto;
                sugerencia.estado = 'enviada';
                sugerencia.envioEstado = 'accepted';
                sugerencia.ycloudId = 'yc-1';
                sugerencia.wamid = 'wamid-yc-1';
                sugerencia.enviadaEn = 1766300001000;
                sim.atencionEnvios.push({ ...body });
                sim.atencionConsumo = { ...sim.atencionConsumo, mensajesEnviados: sim.atencionConsumo.mensajesEnviados + 1 };
                return {
                    status: 200,
                    body: {
                        ok: true,
                        sugerencia: { ...sugerencia },
                        envio: { id: 'yc-1', wamid: 'wamid-yc-1', status: 'accepted', entrega: 'aceptado_por_ycloud' },
                    },
                };
            }
            if (body.accion === 'atencion_resumen') {
                const sugerencia = sim.atencionSugerencias.get(body.sugerenciaId);
                if (!sugerencia) return { status: 404, body: { ok: false, error: 'No se encontró la sugerencia.' } };
                if (sugerencia.pedidoConfirmado !== true) {
                    return { status: 409, body: { ok: false, code: 'pedido_no_confirmado', error: 'El pedido todavía no está confirmado en el TPV.' } };
                }
                const texto = String(body.respuesta || '').trim();
                if (!texto) return { status: 400, body: { ok: false, code: 'respuesta_vacia', error: 'El resumen está vacío.' } };
                sim.resumenes.push({ sugerenciaId: body.sugerenciaId, texto });
                return { status: 200, body: { ok: true, envio: { id: 'yc-res', status: 'accepted' } } };
            }
            if (body.accion === 'atencion_descartar') {
                const sugerencia = sim.atencionSugerencias.get(body.sugerenciaId);
                if (!sugerencia) return { status: 404, body: { ok: false, error: 'No se encontró la sugerencia.' } };
                sugerencia.estado = 'descartada';
                return { status: 200, body: { ok: true, sugerencia: { ...sugerencia } } };
            }
            if (body.accion === 'atencion_confirmar_pedido') {
                const sugerencia = sim.atencionSugerencias.get(body.sugerenciaId);
                if (!sugerencia) return { status: 404, body: { ok: false, error: 'No se encontró la sugerencia.' } };
                if (sugerencia.estado === 'descartada') {
                    return { status: 409, body: { ok: false, code: 'sugerencia_descartada', error: 'No se puede confirmar un pedido de una sugerencia descartada.' } };
                }
                if (!sugerencia.pedido) return { status: 409, body: { ok: false, code: 'sin_pedido', error: 'Esta sugerencia no tiene un pedido interpretado para confirmar.' } };
                sugerencia.pedidoConfirmado = true;
                sugerencia.pedidoConfirmadoEn = 1766300002000;
                sugerencia.pedidoId = body.pedidoId || null;
                return { status: 200, body: { ok: true, sugerencia: { ...sugerencia } } };
            }
            return { status: 400, body: { ok: false, error: 'Acción inválida.' } };
        },
    };
    return sim;
}

function frontendFixture(options = {}) {
    const nodes = new Map();
    const toasts = [];
    const opsCalls = [];
    const memory = new Map();
    const calls = { ia: [], inbox: [] };
    const inbox = options.inbox || createInboxSim();
    let reply = options.reply || frontOrder();
    let saveImpl = options.save || (() => ({ ok: true }));
    let saves = 0;
    let urlId = 0;

    function element() {
        const listeners = {};
        const classes = new Set();
        let html = '';
        const node = {
            value: '', dataset: {}, disabled: false, hidden: false, textContent: '', readOnly: false,
            attributes: {},
            setAttribute(name, value) { this.attributes[name] = String(value); },
            getAttribute(name) { return this.attributes[name] ?? null; },
            appendChild(child) { child.parentElement = this; if (child.id) nodes.set(child.id, child); },
            focus() {}, select() {}, scrollIntoView() {},
            remove() { this.removed = true; if (this.id) nodes.delete(this.id); },
            classList: {
                contains: name => classes.has(name),
                add: name => classes.add(name),
                remove: name => classes.delete(name),
            },
            addEventListener: (name, fn) => { (listeners[name] ||= []).push(fn); },
            emit: (name, event = {}) => {
                let last;
                for (const fn of listeners[name] || []) last = fn(event);
                return last;
            },
        };
        Object.defineProperty(node, 'className', {
            get: () => [...classes].join(' '),
            set: value => {
                classes.clear();
                String(value).split(/\s+/).filter(Boolean).forEach(name => classes.add(name));
            },
        });
        Object.defineProperty(node, 'innerHTML', {
            get: () => html,
            set: value => {
                html = String(value);
                for (const [, id] of html.matchAll(/id="([^"]+)"/g)) {
                    if (!nodes.has(id)) {
                        const created = element();
                        created.id = id;
                        nodes.set(id, created);
                    }
                }
            },
        });
        return node;
    }

    nodes.set('panel', element());
    const doc = {
        getElementById: id => nodes.get(id),
        addEventListener() {},
        removeEventListener() {},
        createElement: () => element(),
        execCommand: () => false,
    };
    const win = {
        AbortController,
        URL: { createObjectURL: () => 'blob:front-' + ++urlId, revokeObjectURL() {} },
        navigator: { clipboard: { writeText: async () => {} } },
        confirm: () => options.confirmDuplicate !== false,
        location: { search: options.search || '' },
    };
    const storage = {
        getItem: key => (memory.has(key) ? memory.get(key) : null),
        setItem: (key, value) => memory.set(key, String(value)),
    };
    const auth = {
        currentUser: { uid: 'admin', getIdToken: async () => 'admin-token' },
        onAuthStateChanged: fn => {
            auth._listener = fn;
            return () => { auth._listener = null; };
        },
    };
    const fetchFn = async (url, init = {}) => {
        const target = String(url);
        if (target.endsWith('/api/mi-barrio-ia')) {
            const body = JSON.parse(init.body || '{}');
            calls.ia.push(body);
            const pedido = typeof reply === 'function' ? reply(body) : reply;
            return { ok: true, status: 200, json: async () => ({ ok: true, pedido, uso: null }) };
        }
        if (target.endsWith('/api/ycloud-inbox')) {
            const body = JSON.parse(init.body || '{}');
            calls.inbox.push(body);
            const result = await inbox.handle(body);
            return { ok: result.status >= 200 && result.status < 300, status: result.status, json: async () => result.body };
        }
        throw new Error('URL no simulada: ' + target);
    };
    const ia = createMiBarrioIA({
        document: doc,
        window: win,
        storage,
        auth,
        endpoint: '/api/mi-barrio-ia',
        inboxEndpoint: '/api/ycloud-inbox',
        fetch: fetchFn,
        isAdminUid: uid => uid === 'admin',
        menu: () => FRONT_MENU,
        clientes: () => [],
        mesas: () => [],
        tramos: () => [],
        pedidos: () => [],
        helpers: {
            waNumero: value => {
                const digits = String(value || '').replace(/\D/g, '').replace(/^0+/, '');
                return digits ? (digits.startsWith('595') ? digits : '595' + digits) : '';
            },
            linkMaps: value => (/^https:\/\/maps\.google\.com/.test(value || '') ? value : ''),
            coordsDeMaps: () => null,
            nuevoCat: () => 'clasico',
            nuevoPrecio: () => 60000,
        },
        confirmarBorrador: async draft => {
            saves++;
            return saveImpl(draft, saves);
        },
        guardarPedidoIA: async draft => {
            saves++;
            return saveImpl(draft, saves);
        },
        ejecutarOperaciones: async operations => {
            opsCalls.push(operations);
            return { ok: true, mensaje: 'Operación simulada.' };
        },
        mostrarToast: message => toasts.push(message),
    });

    return {
        ia, nodes, memory, storage, toasts, calls, inbox, doc, win, auth, opsCalls,
        get saves() { return saves; },
        setReply(value) { reply = value; },
        setSave(fn) { saveImpl = fn; },
        async settle(times = 6) {
            for (let i = 0; i < times; i++) await new Promise(resolve => setImmediate(resolve));
        },
    };
}

function conversationClick(conversationId) {
    return {
        target: {
            closest: selector => (selector === '[data-mbia-wa-conv]'
                ? { dataset: { mbiaWaConv: conversationId } }
                : null),
        },
    };
}

async function openListedChat(f, conversationId) {
    const pending = f.nodes.get('mbia-wa-list').emit('click', conversationClick(conversationId));
    assert.ok(pending && typeof pending.then === 'function', 'abrirConversacionWhatsapp debe devolver promesa');
    await pending;
}

function useConversation(f) {
    f.nodes.get('mbia-wa-use').emit('click');
}

test('pestañas: IA manual conserva chat e interpretación y Asistente reúne la automatización', async () => {
    const f = frontendFixture();
    f.ia.open();
    await f.settle();
    assert.equal(f.nodes.get('mbia-manual-panel').hidden, false);
    assert.equal(f.nodes.get('mbia-modal').classList.contains('mbia-automation-view'), false);
    assert.equal(f.nodes.get('mbia-asistente-panel').hidden, true);
    assert.equal(f.nodes.get('mbia-atencion').parentElement, f.nodes.get('mbia-asistente-review'));
    assert.doesNotMatch(f.nodes.get('mbia-wa-list').innerHTML, /data-mbia-wa-ia="/,
        'la bandeja manual no repite el interruptor del Asistente');
    f.nodes.get('mbia-input').value = 'Mi pedido manual sin interpretar';
    f.nodes.get('mbia-tab-asistente').emit('click');
    await f.settle();
    assert.equal(f.nodes.get('mbia-manual-panel').hidden, true);
    assert.equal(f.nodes.get('mbia-asistente-panel').hidden, false);
    assert.equal(f.nodes.get('mbia-modal').classList.contains('mbia-automation-view'), true);
    assert.equal(f.nodes.get('mbia-clear').hidden, true);
    f.nodes.get('mbia-tab-manual').emit('click');
    assert.equal(f.nodes.get('mbia-input').value, 'Mi pedido manual sin interpretar');
    assert.equal(f.nodes.get('mbia-manual-panel').hidden, false);
    assert.equal(f.nodes.get('mbia-modal').classList.contains('mbia-automation-view'), false);
    assert.equal(f.calls.ia.length, 0, 'cambiar pestaña nunca interpreta ni guarda');
    assert.equal(f.saves, 0);
});

test('manual: Limpiar y Actualizar van en el encabezado y el contador no ocupa una fila', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [frontMessage('m1', 'cliente', 'Quiero una muzza grande', { fechaMs: 1766300001000 })],
    });
    const f = frontendFixture({ inbox: sim });
    const html = f.nodes.get('mbia-modal').innerHTML;
    assert.match(html, /class="mbia-head-actions"[\s\S]*mbia-wa-refresh[\s\S]*mbia-clear[\s\S]*mbia-close/,
        'Actualizar y Limpiar quedan junto al título');
    assert.doesNotMatch(html, /mbia-wa-head[\s\S]*mbia-wa-refresh/,
        'Actualizar ya no ocupa la fila de WhatsApp');
    assert.match(html, /id="mbia-wa-count"[^>]*hidden/, 'el contador de chats no ocupa una línea');
    assert.doesNotMatch(html, /id="mbia-wa-interpretar"/, 'no hay botón suelto debajo de WhatsApp');
    assert.match(html, /id="mbia-clear"[\s\S]*class="mbia-head-icon-label">Limpiar</,
        'Limpiar sigue disponible en el encabezado');
    f.ia.open();
    await f.settle();
    assert.equal(f.nodes.get('mbia-wa-refresh').hidden, false);
    assert.equal(f.nodes.get('mbia-clear').hidden, false);
    assert.equal(f.nodes.get('mbia-title').textContent, '🤖 Mi Barrio IA', 'el TPV conserva su título');
    f.nodes.get('mbia-input').value = 'Texto para limpiar';
    f.nodes.get('mbia-clear').emit('click');
    assert.equal(f.nodes.get('mbia-input').value, '', 'Limpiar borra la interpretación');
    assert.doesNotMatch(f.nodes.get('mbia-wa-list').innerHTML, /data-mbia-wa-interpretar-conv/,
        'el TPV no trae Interpretar por chat');
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /data-mbia-wa-eliminar-conv="595981123456"/,
        'Eliminar reemplaza a Usar datos');
    assert.doesNotMatch(f.nodes.get('mbia-wa-list').innerHTML, /data-mbia-wa-use-conv/);
    f.nodes.get('mbia-tab-asistente').emit('click');
    assert.equal(f.nodes.get('mbia-wa-refresh').hidden, true, 'Actualizar no ocupa el encabezado del Asistente');
    f.nodes.get('mbia-tab-manual').emit('click');
    assert.equal(f.nodes.get('mbia-wa-refresh').hidden, false);
});

test('extensión: cada chat trae Interpretar y Eliminar propios', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [frontMessage('m1', 'cliente', 'Quiero una muzza grande', { fechaMs: 1766300001000 })],
    });
    const f = frontendFixture({ inbox: sim, search: '?mbia_side_panel=1&mbia_api_panel=1' });
    assert.doesNotMatch(f.nodes.get('mbia-modal').innerHTML, /id="mbia-wa-interpretar"/,
        'sin Interpretar suelto en el panel');
    f.ia.open();
    await f.settle();
    const list = f.nodes.get('mbia-wa-list');
    assert.match(list.innerHTML, /data-mbia-wa-eliminar-conv="595981123456"/,
        'Eliminar vive en cada chat');
    assert.match(list.innerHTML, /data-mbia-wa-interpretar-conv="595981123456"/,
        'Interpretar vive en cada chat');
    assert.doesNotMatch(list.innerHTML, /data-mbia-wa-use-conv/, 'Usar datos ya no está en la lista');
    await list.emit('click', { target: { closest: selector => selector === '[data-mbia-wa-interpretar-conv]'
        ? { dataset: { mbiaWaInterpretarConv: '595981123456' }, disabled: false } : null } });
    await f.settle(10);
    assert.match(f.nodes.get('mbia-input').value, /muzza/);
    assert.equal(f.calls.ia.length, 1, 'interpreta directo al tocar el chat');
    assert.equal(f.saves, 0);
});

test('extensión: solo IA manual, sin pestañas ni asistente de automatizaciones', async () => {
    const f = frontendFixture({ search: '?mbia_side_panel=1&mbia_api_panel=1' });
    let timers = 0;
    f.win.setTimeout = () => ++timers;
    f.win.clearTimeout = () => {};
    f.auth._listener(f.auth.currentUser);
    f.ia.open();
    await f.settle();
    assert.equal(f.nodes.get('mbia-title').textContent, 'MI BARRIO IA', 'una sola franja con el título del panel');
    // The automation workspace is detached, not merely hidden: the side panel
    // keeps its whole height for the manual chat.
    assert.equal(f.nodes.has('mbia-mode-tabs'), false, 'sin pestañas Manual/Asistente');
    assert.equal(f.nodes.has('mbia-asistente-panel'), false, 'sin Asistente · Automatizaciones');
    assert.equal(f.nodes.has('mbia-atencion'), false, 'sin atención supervisada');
    assert.equal(f.nodes.get('mbia-manual-panel').hidden, false);
    assert.equal(f.nodes.get('mbia-modal').classList.contains('mbia-automation-view'), false);
    assert.ok(f.nodes.get('mbia-wa-list'), 'el lector de chat manual sigue disponible');
    assert.equal(timers, 0);
    assert.equal(f.calls.inbox.some(call => call.accion === 'atencion_auto_turno'), false);
    assert.equal(f.calls.inbox.some(call => call.accion === 'atencion_listar'), false);
    assert.equal(f.calls.inbox.some(call => call.accion === 'listar'), true, 'conserva el lector de chat manual');
    f.ia.destroy();
});

test('Asistente: búsqueda y filtros simplifican la bandeja sin cambiar la IA manual ni activar clientes', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981111111', { nombre: 'Ána' });
    sim.addConversation('595981222222', { nombre: 'Bruno' });
    sim.addConversation('595981333333', { nombre: 'Carla' });
    const handle = sim.handle;
    sim.handle = async body => {
        const result = await handle(body);
        if (body.accion === 'listar') result.body.conversaciones = result.body.conversaciones.map(c => ({
            ...c, iaActiva: c.nombre === 'Ána', iaPedidoListo: c.nombre === 'Carla' ? 'a'.repeat(64) : null,
        }));
        return result;
    };
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    await f.settle();
    const list = f.nodes.get('mbia-asistente-list');
    assert.match(list.innerHTML, /Ána/);
    assert.match(list.innerHTML, /Bruno/);
    const input = f.nodes.get('mbia-asistente-search');
    input.value = 'ana';
    input.emit('input');
    assert.match(list.innerHTML, /Ána/);
    assert.doesNotMatch(list.innerHTML, /Bruno|Carla/);
    input.value = '';
    const filter = value => f.nodes.get('mbia-asistente-panel').emit('click', { target: {
        closest: selector => selector === '[data-mbia-auto-filter]' ? { dataset: { mbiaAutoFilter: value } } : null,
    } });
    filter('revision');
    assert.match(list.innerHTML, /Carla/);
    assert.doesNotMatch(list.innerHTML, /Ána|Bruno/);
    filter('activas');
    assert.match(list.innerHTML, /Ána/);
    assert.doesNotMatch(list.innerHTML, /Bruno|Carla/);
    assert.equal(f.calls.inbox.some(call => call.accion === 'atencion_conversacion'), false);
    assert.equal(f.calls.ia.length, 0);
});

test('Asistente: interruptor general se guarda directamente sin habilitar conversaciones en masa', async () => {
    const f = frontendFixture();
    f.ia.open();
    f.nodes.get('mbia-tab-asistente').emit('click');
    await f.settle();
    const power = f.nodes.get('mbia-atencion-activa');
    power.checked = true;
    await power.emit('change');
    assert.equal(f.inbox.atencionConfig.activa, true);
    assert.equal(f.calls.inbox.filter(call => call.accion === 'atencion_config').length, 1);
    assert.equal(f.calls.inbox.some(call => call.accion === 'atencion_conversacion'), false);
    assert.equal(f.calls.ia.length, 0);
});

test('Asistente: Reiniciar IA descarta el pedido listo sin apagar la conversación', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981111111', { nombre: 'Ana' });
    const handle = sim.handle;
    sim.handle = async body => {
        if (body.accion === 'atencion_reiniciar') {
            sim.calls.push(body);
            return { status: 200, body: { ok: true, conversacion: { id: body.conversacionId, iaPedidoListo: null } } };
        }
        const result = await handle(body);
        if (body.accion === 'listar') {
            result.body.conversaciones = result.body.conversaciones.map(c => ({
                ...c, iaActiva: true, iaPedidoListo: 'b'.repeat(64), iaEstado: 'pedido_listo',
            }));
        }
        return result;
    };
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    f.nodes.get('mbia-tab-asistente').emit('click');
    await f.settle();
    const list = f.nodes.get('mbia-asistente-list');
    assert.match(list.innerHTML, /Revisar pedido/);
    assert.match(list.innerHTML, /data-mbia-asistente-reiniciar="595981111111"/);
    await list.emit('click', { target: {
        closest: selector => selector === '[data-mbia-asistente-reiniciar]'
            ? { dataset: { mbiaAsistenteReiniciar: '595981111111' }, disabled: false } : null,
    } });
    await f.settle();
    const reinicio = f.calls.inbox.find(call => call.accion === 'atencion_reiniciar');
    assert.ok(reinicio, 'el botón pide el reinicio al servidor');
    assert.equal(reinicio.conversacionId, '595981111111');
    assert.equal(f.calls.inbox.some(call => call.accion === 'atencion_conversacion'), false,
        'reiniciar nunca cambia el interruptor individual');
    assert.match(f.nodes.get('mbia-asistente-status').textContent, /IA reiniciada/);
});

test('Asistente: Eliminar borra el chat con todo su historial sin tocar WhatsApp', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981111111', { nombre: 'Ana' });
    sim.addAtencionSugerencia({ id: 'sug-eliminar', conversacionId: '595981111111' });
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    f.nodes.get('mbia-tab-asistente').emit('click');
    await f.settle();
    const list = f.nodes.get('mbia-asistente-list');
    assert.match(list.innerHTML, /data-mbia-asistente-eliminar="595981111111"/,
        'cada chat de automatizaciones se puede eliminar');
    await list.emit('click', { target: {
        closest: selector => selector === '[data-mbia-asistente-eliminar]'
            ? { dataset: { mbiaAsistenteEliminar: '595981111111' }, disabled: false } : null,
    } });
    await f.settle(10);
    const pedido = f.calls.inbox.find(call => call.accion === 'eliminar');
    assert.ok(pedido, 'el botón pide eliminar al servidor');
    assert.equal(pedido.conversacionId, '595981111111');
    assert.equal(sim.conversations.has('595981111111'), false, 'el chat desaparece de automatizaciones');
    assert.equal(sim.atencionSugerencias.has('sug-eliminar'), false, 'también se borran sus sugerencias');
    assert.doesNotMatch(f.nodes.get('mbia-asistente-list').innerHTML, /data-mbia-asistente-eliminar="595981111111"/);
    assert.match(f.nodes.get('mbia-wa-status').textContent, /Chat eliminado de Mi Barrio IA/);
});

test('TPV: siguiente envío a los 100ms y sondeo de cuatro segundos, siempre sin solaparse', async () => {
    const sim = createInboxSim();
    const handle = sim.handle;
    let turns = 0;
    sim.handle = async body => body.accion === 'atencion_auto_turno'
        ? { status: 200, body: { ok: true, estado: ++turns === 1 ? 'respuesta_preparada' : 'sin_trabajo' } } : handle(body);
    const f = frontendFixture({ inbox: sim });
    const timers = new Map();
    let id = 0;
    f.win.setTimeout = (fn, delay) => { timers.set(++id, { fn, delay }); return id; };
    f.win.clearTimeout = key => timers.delete(key);
    f.auth._listener(f.auth.currentUser);
    let entry = [...timers.entries()][0];
    timers.delete(entry[0]);
    await entry[1].fn();
    assert.equal(timers.size, 1);
    entry = [...timers.entries()][0];
    assert.equal(entry[1].delay, 100);
    timers.delete(entry[0]);
    await entry[1].fn();
    assert.equal([...timers.values()][0].delay, 4000);
    assert.equal(f.calls.ia.length, 0);
    f.ia.destroy();
    assert.equal(timers.size, 0);
});

test('TPV: un pedido listo se crea y el resumen sale solo, sin copiar a mano', async () => {
    const sim = createInboxSim();
    const id = '595981123456';
    sim.addConversation(id, {
        nombre: 'Ana Pérez',
        mensajes: [frontMessage('m1', 'cliente', 'Una grande de muzza, retiro', { fechaMs: 1766300001000 })],
    });
    const sugerenciaId = 'd'.repeat(64);
    sim.addAtencionSugerencia({
        id: sugerenciaId,
        conversacionId: id,
        estado: 'pendiente',
        mensajesTexto: ['Una grande de muzza, retiro'],
        pedido: {
            accion: 'pedido', tipo: 'retiro', mesa: null,
            cliente: { nombre: 'Ana Pérez', celular: null, referencia: null, mapa: null, notas: null },
            pizzas: [{ tamano: 'grande', sabores: ['Muzza'], borde: false, cantidad: 1 }],
            extras: [], pago: 'efectivo', entrada: 'nuevo',
            descuento: { tipo: 'ninguno', valor: 0, motivo: null },
            faltantes: [], bloqueantes: [], aclaracion: 'Pedido listo',
        },
    });
    const handle = sim.handle;
    sim.handle = async body => {
        if (body.accion === 'atencion_auto_turno') {
            sim.calls.push(body);
            return { status: 200, body: { ok: true, estado: 'pedido_listo' } };
        }
        const result = await handle(body);
        if (body.accion === 'listar') {
            result.body.conversaciones = result.body.conversaciones.map(c => ({
                ...c, iaActiva: true, iaPedidoListo: sugerenciaId, iaEstado: 'pedido_listo',
            }));
        }
        return result;
    };
    const saved = [];
    const f = frontendFixture({
        inbox: sim,
        save: draft => { saved.push(draft); return { ok: true, pedidoId: 'ped-automatico' }; },
    });
    // Sin abrir el panel: el alta automática no depende de la interfaz.
    const timers = new Map();
    let nextId = 0;
    f.win.setTimeout = fn => { timers.set(++nextId, fn); return nextId; };
    f.win.clearTimeout = key => timers.delete(key);
    f.auth._listener(f.auth.currentUser);
    const first = [...timers.entries()][0];
    timers.delete(first[0]);
    await first[1]();
    await f.settle(40);

    assert.equal(saved.length, 1, 'el TPV creó el pedido automáticamente');
    assert.equal(saved[0].total, 60000);
    assert.equal(saved[0].pago, 'efectivo');
    const confirmado = f.calls.inbox.find(call => call.accion === 'atencion_confirmar_pedido');
    assert.ok(confirmado, 'registra la confirmación del pedido creado');
    assert.equal(confirmado.pedidoId, 'ped-automatico');
    const resumen = f.calls.inbox.find(call => call.accion === 'atencion_resumen');
    assert.ok(resumen, 'envía el resumen del pedido al cliente');
    assert.equal(resumen.sugerenciaId, sugerenciaId);
    assert.match(resumen.respuesta, /Total: 60[.,]000 Gs/);
    assert.match(resumen.respuesta, /Pago: Efectivo/);
    assert.doesNotMatch(resumen.respuesta, /pendiente de confirmación/i,
        'el resumen no pide confirmación');
    assert.equal(f.calls.inbox.some(call => call.accion === 'atencion_enviar'), false,
        'no manda la respuesta conversacional además del resumen');
    assert.match(f.nodes.get('mbia-atencion-status').textContent, /creado y enviado al cliente/);
    f.ia.destroy();
});

test('automatización TPV: solicita turnos con sesión admin y se detiene al salir, sin procesos externos', async () => {
    const sim = createInboxSim();
    const handle = sim.handle;
    sim.handle = async body => body.accion === 'atencion_auto_turno'
        ? { status: 200, body: { ok: true, estado: 'sin_trabajo' } } : handle(body);
    const f = frontendFixture({ inbox: sim });
    const timers = new Map();
    let nextId = 0;
    f.win.setTimeout = fn => { timers.set(++nextId, fn); return nextId; };
    f.win.clearTimeout = id => timers.delete(id);
    f.auth._listener(f.auth.currentUser);
    assert.equal(timers.size, 1);
    const first = [...timers.entries()][0];
    timers.delete(first[0]);
    await first[1]();
    assert.equal(f.calls.inbox.filter(call => call.accion === 'atencion_auto_turno').length, 1);
    assert.equal(f.calls.ia.length, 0, 'el navegador no llama a Claude ni conoce sus claves');
    assert.equal(timers.size, 1, 'agenda el siguiente turno solo después del anterior');
    f.auth.currentUser = null;
    f.auth._listener(null);
    assert.equal(timers.size, 0);
    await first[1]();
    assert.equal(f.calls.inbox.filter(call => call.accion === 'atencion_auto_turno').length, 1);
    f.ia.destroy();
});

test('bandeja oficial: interruptor IA guarda, recarga y revierte visualmente un fallo', async () => {
    const sim = createInboxSim();
    const id = '595981123456';
    sim.addConversation(id, { nombre: 'Ana' });
    const handle = sim.handle;
    let activa = false;
    let fail = false;
    sim.handle = async body => {
        if (body.accion === 'atencion_conversacion') {
            if (fail) return { status: 503, body: { ok: false, error: 'No se pudo guardar.' } };
            activa = body.iaActiva;
            return { status: 200, body: { ok: true, conversacion: { id, iaActiva: activa } } };
        }
        const result = await handle(body);
        if (body.accion === 'listar') result.body.conversaciones[0].iaActiva = activa;
        return result;
    };
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    await f.settle();
    f.nodes.get('mbia-tab-asistente').emit('click');
    await f.settle();
    const toggle = checked => f.nodes.get('mbia-asistente-list').emit('change', {
        target: { dataset: { mbiaWaIa: id }, checked },
    });
    assert.match(f.nodes.get('mbia-asistente-list').innerHTML, /IA desactivada/);
    await toggle(true);
    assert.equal(activa, true);
    assert.match(f.nodes.get('mbia-asistente-list').innerHTML, /checked/);
    assert.match(f.nodes.get('mbia-asistente-status').textContent, /TPV esté abierto/);
    f.nodes.get('mbia-asistente-refresh').emit('click');
    await f.settle();
    assert.match(f.nodes.get('mbia-asistente-list').innerHTML, /checked/);
    fail = true;
    await toggle(false);
    assert.equal(activa, true);
    assert.match(f.nodes.get('mbia-asistente-list').innerHTML, /checked/);
    assert.match(f.nodes.get('mbia-asistente-status').textContent, /No se pudo guardar/);
    fail = false;
    await toggle(false);
    assert.equal(activa, false);
    assert.equal(f.calls.ia.length, 0);
    assert.equal(f.saves, 0);
});

test('bandeja oficial: Eliminar desde la lista borra el chat de Mi Barrio IA sin abrir chat, interpretar ni guardar', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [frontMessage('m1', 'cliente', 'Quiero una muzza grande', { fechaMs: 1766300001000 })],
    });
    sim.addConversation('595989999999', {
        nombre: 'Bruno',
        mensajes: [frontMessage('m9', 'cliente', 'Muzza chica', { fechaMs: 1766300002000 })],
    });
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    await f.settle();
    const list = f.nodes.get('mbia-wa-list');
    assert.match(list.innerHTML, /data-mbia-wa-eliminar-conv="595981123456"/);
    assert.doesNotMatch(list.innerHTML, /data-mbia-wa-use-conv/, 'Usar datos ya no está en la lista');
    const eliminarClick = () => list.emit('click', {
        target: { closest: selector => selector === '[data-mbia-wa-eliminar-conv]'
            ? { dataset: { mbiaWaEliminarConv: '595981123456' }, disabled: false } : null },
    });
    await eliminarClick();
    await f.settle(10);
    assert.deepEqual(f.calls.inbox.map(call => call.accion), ['listar', 'eliminar', 'atencion_listar', 'listar'],
        'elimina y recarga la bandeja manual y las automatizaciones');
    assert.equal(sim.conversations.has('595981123456'), false, 'el chat se borra de nuestra base');
    assert.equal(sim.conversations.has('595989999999'), true, 'los demás chats siguen intactos');
    assert.equal(f.nodes.get('mbia-wa-chat').hidden, true, 'eliminar no abre el chat');
    assert.equal(f.nodes.get('mbia-input').value, '', 'eliminar no interpreta ni carga datos');
    assert.equal(f.calls.ia.length, 0);
    assert.equal(f.saves, 0);
    assert.doesNotMatch(list.innerHTML, /Ana Pérez/);
    assert.match(list.innerHTML, /Bruno/);
    assert.match(f.nodes.get('mbia-wa-status').textContent, /Chat eliminado de Mi Barrio IA/);
    assert.match(f.nodes.get('mbia-wa-status').textContent, /WhatsApp quedó igual/);
});

test('bandeja oficial: interruptor IA por contacto arranca apagado y se activa desde la fila', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [frontMessage('m1', 'cliente', 'Quiero una muzza', { fechaMs: 1766300001000 })],
    });
    const handle = sim.handle;
    sim.handle = async body => {
        if (body.accion === 'atencion_conversacion') {
            sim.calls.push(body);
            return {
                status: 200,
                body: { ok: true, envioEnCurso: false,
                    conversacion: { id: body.conversacionId, iaActiva: body.iaActiva } },
            };
        }
        return handle(body);
    };
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    await f.settle();
    const list = f.nodes.get('mbia-wa-list');
    assert.match(list.innerHTML, /data-mbia-wa-ia-toggle="595981123456"/, 'cada contacto trae su interruptor');
    assert.match(list.innerHTML, /aria-checked="false"[^>]*>IA OFF</, 'empieza apagado');
    const clickToggle = () => list.emit('click', { target: {
        closest: selector => selector === '[data-mbia-wa-ia-toggle]'
            ? { dataset: { mbiaWaIaToggle: '595981123456' }, disabled: false } : null,
    } });
    await clickToggle();
    await f.settle();
    const guardado = f.calls.inbox.find(call => call.accion === 'atencion_conversacion');
    assert.ok(guardado, 'guarda el interruptor en el servidor');
    assert.equal(guardado.conversacionId, '595981123456');
    assert.equal(guardado.iaActiva, true);
    assert.match(list.innerHTML, /aria-checked="true"[^>]*>IA ON</);
    assert.match(f.nodes.get('mbia-wa-status').textContent, /IA activada/);
    assert.equal(f.calls.ia.length, 0, 'activar la IA no llama al modelo');
    assert.equal(f.saves, 0);
});

test('bandeja oficial: lista pendientes, lee chat, interpreta sin guardar, confirma una vez y recibe mensajes nuevos', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana <Pérez>',
        mensajes: [
            frontMessage('m1', 'cliente', 'Hola, quiero una muzza grande', { fechaMs: 1766300001000 }),
            frontMessage('m2', 'local', '¡Hola Ana! ¿Retiro o delivery?', { fechaMs: 1766300002000 }),
            frontMessage('m3', 'cliente', 'Retiro. Gracias', { fechaMs: 1766300003000 }),
        ],
    });
    const f = frontendFixture({ inbox: sim });

    f.ia.open();
    await f.settle();
    assert.equal(f.nodes.get('mbia-wa').hidden, false);
    assert.equal(f.nodes.get('mbia-wa-list').hidden, false);
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /Ana &lt;Pérez&gt;/);
    assert.doesNotMatch(f.nodes.get('mbia-wa-list').innerHTML, /<Pérez>/);
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /\+595981123456/);
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /2 pendientes/);
    assert.match(f.nodes.get('mbia-wa-count').textContent, /1 chat · 2 pendientes/);
    assert.deepEqual(f.calls.inbox.map(call => call.accion), ['listar']);

    await openListedChat(f, '595981123456');
    assert.equal(f.nodes.get('mbia-wa-chat').hidden, false);
    assert.equal(f.nodes.get('mbia-wa-list').hidden, true);
    assert.equal(f.nodes.get('mbia-wa-cliente').textContent, 'Ana <Pérez>');
    assert.equal(f.nodes.get('mbia-wa-telefono').textContent, '+595981123456');
    const chatHtml = f.nodes.get('mbia-wa-messages').innerHTML;
    assert.match(chatHtml, /Hola, quiero una muzza grande/);
    assert.match(chatHtml, /¡Hola Ana! ¿Retiro o delivery\?/);
    assert.match(chatHtml, /is-local/);
    assert.equal(f.nodes.get('mbia-wa-use').disabled, false);
    assert.match(f.nodes.get('mbia-wa-status').textContent, /2 mensajes pendientes para interpretar/);
    assert.deepEqual(f.calls.inbox.map(call => call.accion), ['listar', 'leer']);

    useConversation(f);
    const input = f.nodes.get('mbia-input');
    assert.equal(input.dataset.mbiaOrigen, 'whatsapp_lab');
    assert.equal(input.maxLength, 12000);
    assert.match(input.value, /^Nuevo pedido WhatsApp\./);
    assert.match(input.value, /C:"Hola, quiero una muzza grande"\nL:"¡Hola Ana! ¿Retiro o delivery\?"\nC:"Retiro\. Gracias"/);
    assert.match(input.value, /Cliente \(buscar ficha\): Ana <Pérez>/);
    assert.match(input.value, /Tel\. contacto: \+595981123456/);
    assert.match(f.nodes.get('mbia-status').textContent, /Conversación de WhatsApp cargada/);
    assert.equal(f.ia.state.whatsappPedido, null);

    const inboxBeforeInterpret = f.calls.inbox.length;
    await f.ia.interpretar();
    assert.equal(f.saves, 0, 'interpretar nunca guarda');
    assert.equal(f.calls.inbox.length, inboxBeforeInterpret, 'interpretar no reserva ni marca');
    assert.equal(f.calls.ia.length, 1);
    const sent = f.calls.ia[0];
    assert.equal(sent.origen, 'whatsapp_lab');
    assert.match(sent.mensaje, /^Nuevo pedido WhatsApp\./);
    assert.equal(sent.borrador, null);
    assert.deepEqual(sent.pedidos, []);
    assert.deepEqual(sent.imagenes, []);
    assert.equal(f.ia.state.draft.listo, true);
    assert.equal(f.ia.state.draft.total, 60000);
    assert.equal(f.ia.state.raw.cliente.celular, '+595981123456', 'restore API contact even when model omitted it');
    assert.equal(f.ia.state.draft.cliente.celular, '595981123456', 'phone reaches the TPV draft before confirmation');
    assert.deepEqual(f.ia.state.whatsappPedido, {
        conversacionId: '595981123456',
        mensajeIds: ['m1', 'm3'],
    });
    assert.match(f.nodes.get('mbia-reply').value, /60[.,]000 Gs/);

    await f.ia.confirmar();
    assert.equal(f.saves, 1);
    assert.equal(f.calls.ia.length, 1, 'confirmar no vuelve a llamar a la IA');
    const afterInterpret = f.calls.inbox.slice(inboxBeforeInterpret);
    assert.deepEqual(afterInterpret.map(call => call.accion), ['reclamar', 'marcar', 'listar']);
    assert.deepEqual(afterInterpret[0], {
        accion: 'reclamar', conversacionId: '595981123456', mensajeIds: ['m1', 'm3'],
    });
    assert.deepEqual(afterInterpret[1], {
        accion: 'marcar', conversacionId: '595981123456', mensajeIds: ['m1', 'm3'],
    });
    assert.equal(sim.messages('595981123456').find(message => message.id === 'm1').estado, 'procesado');
    assert.equal(sim.messages('595981123456').find(message => message.id === 'm3').estado, 'procesado');
    assert.equal(sim.messages('595981123456').find(message => message.id === 'm2').estado, 'registrado');
    assert.ok(sim.claims.has('595981123456|' + crypto.createHash('sha256').update('m1,m3').digest('hex')), 'el reclamo queda como protección');
    assert.deepEqual(leerGuardadosWhatsapp(f.storage)['595981123456'].ids, ['m1', 'm3']);
    assert.deepEqual(leerMarcasPendientesWhatsapp(f.storage), {});
    assert.equal(f.ia.state.replyConfirmed, true);
    assert.equal(f.ia.state.draft, null);
    assert.equal(input.value, '');
    assert.equal(input.dataset.mbiaOrigen, undefined);
    assert.equal(input.maxLength, 1200);
    assert.equal(f.ia.state.whatsappPedido, null);
    assert.match(f.nodes.get('mbia-status').textContent, /Pedido confirmado/);
    assert.match(f.nodes.get('mbia-wa-status').textContent, /Marcados como procesados|marcados como procesados/);
    assert.ok(f.toasts.some(message => /Pedido guardado/.test(message)));
    assert.equal(f.nodes.get('mbia-wa-chat').hidden, true);
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /Ana/);
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /Sin pendientes/);

    // A new message from the same client returns to pending without reprocessing old ones.
    sim.addMessage('595981123456', frontMessage('m4', 'cliente', 'Sumale una coca', { fechaMs: 1766300004000 }));
    await f.nodes.get('mbia-wa-refresh').emit('click');
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /Ana/);
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /1 pendiente/);
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /Sumale una coca/);
    await openListedChat(f, '595981123456');
    assert.match(f.nodes.get('mbia-wa-messages').innerHTML, /Sumale una coca/);
    assert.equal(f.nodes.get('mbia-wa-use').disabled, false);

    useConversation(f);
    await f.ia.interpretar();
    assert.deepEqual(f.ia.state.whatsappPedido, {
        conversacionId: '595981123456',
        mensajeIds: ['m4'],
    });
    assert.equal(f.calls.ia.length, 2);
    await f.ia.confirmar();
    assert.equal(f.saves, 2);
    assert.equal(sim.messages('595981123456').find(message => message.id === 'm4').estado, 'procesado');
    assert.deepEqual(leerGuardadosWhatsapp(f.storage)['595981123456'].ids, ['m1', 'm3', 'm4']);
    assert.deepEqual(leerMarcasPendientesWhatsapp(f.storage), {});
});

test('bandeja oficial: si falla el marcado tras guardar, bloquea duplicados y reintenta al actualizar', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [
            frontMessage('m1', 'cliente', 'Una muzza grande', { fechaMs: 1766300001000 }),
            frontMessage('m3', 'cliente', 'Retiro', { fechaMs: 1766300002000 }),
        ],
    });
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    await f.settle();
    await openListedChat(f, '595981123456');
    useConversation(f);
    await f.ia.interpretar();
    assert.equal(f.saves, 0);

    sim.failMarcarAlways = true;
    await f.ia.confirmar();
    assert.equal(f.saves, 1);
    assert.equal(f.calls.ia.length, 1, 'confirmar no vuelve a llamar a la IA');
    // Order was saved locally even though the server mark failed.
    assert.deepEqual(leerGuardadosWhatsapp(f.storage)['595981123456'].ids, ['m1', 'm3']);
    assert.deepEqual(leerMarcasPendientesWhatsapp(f.storage)['595981123456'].ids, ['m1', 'm3']);
    assert.equal(f.ia.state.replyConfirmed, true);
    assert.equal(f.ia.state.draft, null);
    assert.match(f.nodes.get('mbia-status').textContent, /Pedido confirmado/);
    assert.match(f.nodes.get('mbia-wa-status').textContent, /No se pudo marcar WhatsApp como procesado/);
    assert.equal(sim.messages('595981123456').find(message => message.id === 'm1').estado, 'pendiente');
    assert.ok(sim.claims.has('595981123456|' + crypto.createHash('sha256').update('m1,m3').digest('hex')));
    const actions = f.calls.inbox.map(call => call.accion);
    assert.ok(actions.includes('marcar'));
    assert.equal(actions[actions.length - 1], 'listar');

    // The same still-pending messages must not be reprocessed from local state.
    await openListedChat(f, '595981123456');
    assert.match(f.nodes.get('mbia-wa-status').textContent, /ya se guardaron en un pedido/);
    assert.equal(f.nodes.get('mbia-wa-use').disabled, true);
    assert.match(f.nodes.get('mbia-wa-messages').innerHTML, /Guardado/);
    useConversation(f);
    assert.equal(f.calls.ia.length, 1, 'no se reenvía la conversación ya guardada');
    assert.equal(f.saves, 1);

    // Once marking works again, a refresh retries the pending mark and clears it.
    sim.failMarcarAlways = false;
    await f.nodes.get('mbia-wa-back').emit('click');
    await f.settle();
    assert.deepEqual(leerMarcasPendientesWhatsapp(f.storage), {});
    assert.equal(sim.messages('595981123456').find(message => message.id === 'm1').estado, 'procesado');
    assert.equal(sim.messages('595981123456').find(message => message.id === 'm3').estado, 'procesado');
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /Ana/);
    assert.match(f.nodes.get('mbia-wa-list').innerHTML, /Sin pendientes/);
    assert.match(f.nodes.get('mbia-wa-status').textContent, /No hay mensajes pendientes/);
});

test('bandeja oficial: si falla el guardado libera el reclamo, conserva el borrador y permite reintentar', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [
            frontMessage('m1', 'cliente', 'Una muzza grande', { fechaMs: 1766300001000 }),
        ],
    });
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    await f.settle();
    await openListedChat(f, '595981123456');
    useConversation(f);
    await f.ia.interpretar();
    assert.equal(f.ia.state.draft.listo, true);

    f.setSave(() => ({ ok: false, error: 'Falló el guardado simulado.' }));
    const beforeFail = f.calls.inbox.length;
    await f.ia.confirmar();
    assert.equal(f.saves, 1);
    const failCalls = f.calls.inbox.slice(beforeFail);
    assert.deepEqual(failCalls.map(call => call.accion), ['reclamar', 'liberar']);
    assert.equal(failCalls[0].accion, 'reclamar');
    assert.deepEqual(failCalls[0].mensajeIds, ['m1']);
    const expectedClaimId = crypto.createHash('sha256').update('m1').digest('hex');
    assert.equal(failCalls[1].reclamoId, expectedClaimId);
    assert.equal(failCalls[1].mensajeIds, undefined);
    assert.equal(sim.claims.size, 0, 'el reclamo se liberó');
    assert.match(f.nodes.get('mbia-status').textContent, /Falló el guardado simulado/);
    assert.equal(f.ia.state.draft.listo, true, 'el borrador se conserva para reintentar');
    assert.equal(f.ia.state.draft.total, 60000);
    assert.equal(f.ia.state.replyConfirmed, false);
    assert.deepEqual(leerGuardadosWhatsapp(f.storage), {});
    assert.deepEqual(leerMarcasPendientesWhatsapp(f.storage), {});
    assert.equal(sim.messages('595981123456')[0].estado, 'pendiente');

    // Retry with the same draft now succeeds and keeps a single order.
    f.setSave(() => ({ ok: true }));
    const beforeRetry = f.calls.inbox.length;
    await f.ia.confirmar();
    assert.equal(f.saves, 2);
    const retryCalls = f.calls.inbox.slice(beforeRetry);
    assert.deepEqual(retryCalls.map(call => call.accion), ['reclamar', 'marcar', 'listar']);
    assert.equal(sim.messages('595981123456')[0].estado, 'procesado');
    assert.deepEqual(leerGuardadosWhatsapp(f.storage)['595981123456'].ids, ['m1']);
    assert.deepEqual(leerMarcasPendientesWhatsapp(f.storage), {});
    assert.equal(f.ia.state.draft, null);
});

test('bandeja oficial: conflictos ya_reclamado y ya_procesado bloquean sin guardar ni duplicar', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [
            frontMessage('m1', 'cliente', 'Una muzza grande', { fechaMs: 1766300001000 }),
        ],
    });
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    await f.settle();
    await openListedChat(f, '595981123456');
    useConversation(f);
    await f.ia.interpretar();
    assert.deepEqual(f.ia.state.whatsappPedido, { conversacionId: '595981123456', mensajeIds: ['m1'] });

    // Another tab already claimed the same messages.
    const existingClaim = sim.addClaim('595981123456', ['m1']);
    await f.ia.confirmar();
    assert.equal(f.saves, 0, 'ya_reclamado no guarda pedido');
    assert.match(f.nodes.get('mbia-status').textContent, /ya se usaron en otro pedido|duplicado/);
    assert.match(f.nodes.get('mbia-wa-status').textContent, /No se crea un duplicado/);
    assert.equal(f.ia.state.draft.listo, true);
    assert.equal(sim.claims.has('595981123456|' + existingClaim), true, 'no libera el reclamo ajeno');
    assert.equal(sim.messages('595981123456')[0].estado, 'pendiente');
    assert.deepEqual(leerGuardadosWhatsapp(f.storage), {});

    // Release the foreign claim and mark the message as processed elsewhere.
    sim.claims.clear();
    sim.setEstado('595981123456', 'm1', 'procesado');
    await f.ia.confirmar();
    assert.equal(f.saves, 0, 'ya_procesado no guarda pedido');
    assert.match(f.nodes.get('mbia-status').textContent, /ya fueron procesados/);
    assert.equal(f.ia.state.draft.listo, true);
    assert.deepEqual(leerGuardadosWhatsapp(f.storage), {});
});

test('bandeja oficial: respuesta de cliente con operación administrativa se rechaza sin ejecutar', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [
            frontMessage('m1', 'cliente', 'Cobrá el pedido 123', { fechaMs: 1766300001000 }),
        ],
    });
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    await f.settle();
    await openListedChat(f, '595981123456');
    useConversation(f);
    const input = f.nodes.get('mbia-input');

    f.setReply({ accion: 'operacion', operaciones: [{ accion: 'cobrar', pedidoId: '123' }] });
    await f.ia.interpretar();
    assert.equal(f.calls.ia.at(-1).origen, 'whatsapp_lab');
    assert.match(f.nodes.get('mbia-status').textContent, /no puede ejecutar operaciones administrativas/);
    assert.equal(f.opsCalls.length, 0);
    assert.equal(f.saves, 0);
    assert.equal(f.ia.state.draft, null);

    f.setReply({ ...frontOrder(), operaciones: [{ accion: 'cancelar', pedidoId: '123' }] });
    assert.equal(input.dataset.mbiaOrigen, 'whatsapp_lab');
    await f.ia.interpretar();
    assert.match(f.nodes.get('mbia-status').textContent, /no puede ejecutar operaciones administrativas/);
    assert.equal(f.opsCalls.length, 0);
    assert.equal(f.saves, 0);
    assert.equal(f.ia.state.draft, null);
});

test('bandeja oficial: editar el texto conserva el origen WhatsApp y vaciarlo lo devuelve a manual', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [
            frontMessage('m1', 'cliente', 'Una muzza grande', { fechaMs: 1766300001000 }),
        ],
    });
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    await f.settle();
    await openListedChat(f, '595981123456');
    useConversation(f);
    const input = f.nodes.get('mbia-input');
    assert.equal(input.dataset.mbiaOrigen, 'whatsapp_lab');
    assert.equal(input.maxLength, 12000);

    // Editing without emptying keeps the imported customer origin.
    input.value = input.value + ' (aclaración)';
    input.emit('input');
    assert.equal(input.dataset.mbiaOrigen, 'whatsapp_lab');
    assert.equal(input.maxLength, 12000);
    await f.ia.interpretar();
    assert.equal(f.calls.ia.at(-1).origen, 'whatsapp_lab');
    assert.deepEqual(f.ia.state.whatsappPedido, { conversacionId: '595981123456', mensajeIds: ['m1'] });

    // Emptying the field resets it to a fresh manual instruction.
    input.value = '   ';
    input.emit('input');
    assert.equal(input.dataset.mbiaOrigen, undefined);
    assert.equal(input.maxLength, 1200);
    assert.equal(f.ia.state.whatsappPedido, null);
    assert.equal(f.ia.state.draft, null);
    const iaCallsBefore = f.calls.ia.length;
    await f.ia.interpretar();
    assert.equal(f.calls.ia.length, iaCallsBefore, 'input vacío no llama a la IA');
    assert.match(f.nodes.get('mbia-status').textContent, /Escribí|dictá|pegá/);
});

// ===== Supervised AI attention UI =====

function clickAtencionSugerencia(f, id) {
    f.nodes.get('mbia-atencion-list').emit('click', {
        target: {
            closest: selector => (selector === '[data-mbia-atencion-id]'
                ? { dataset: { mbiaAtencionId: id } } : null),
        },
    });
}

function clickAtencionPedidoWeb(f, conversacionId) {
    return f.nodes.get('mbia-atencion-pedidos').emit('click', {
        target: {
            closest: selector => (selector === '[data-mbia-atencion-wa]'
                ? { dataset: { mbiaAtencionWa: conversacionId } } : null),
        },
    });
}

async function refrescarAtencionUI(f) {
    const pending = f.nodes.get('mbia-atencion-refresh').emit('click');
    assert.ok(pending && typeof pending.then === 'function', 'Revisar debe devolver promesa');
    await pending;
}

async function abrirAtencionConDatos(f) {
    f.ia.open();
    await f.settle();
    await refrescarAtencionUI(f);
}

test('Atención IA: abrir el modal no consulta atención; Revisar carga sugerencias, consumo y pedidos web', async () => {
    const sim = createInboxSim();
    sim.addConversation('595981123456', {
        nombre: 'Ana Pérez',
        mensajes: [frontMessage('m1', 'cliente', 'Quiero una muzza grande', { fechaMs: 1766300001000 })],
    });
    sim.addAtencionPedidoWeb({
        conversacionId: '595981123456',
        nombre: 'Ana Pérez',
        telefono: '+595981123456',
        mensajeId: 'm1',
        texto: 'NUEVO PEDIDO - MI BARRIO\nPedido web #12',
        fechaMs: 1766300001000,
    });
    sim.addAtencionSugerencia({
        id: 'sug-1',
        estado: 'pendiente',
        respuesta: 'Hola Ana, ya revisamos tu pedido.',
        mensajesTexto: ['Quiero una muzza grande'],
        aclaracion: 'Cliente pide muzza grande.',
        pedido: frontOrder(),
        creadoEn: 1766300000000,
    });
    const f = frontendFixture({ inbox: sim });
    f.ia.open();
    await f.settle();

    assert.equal(f.nodes.get('mbia-atencion').hidden, false);
    assert.deepEqual(f.calls.inbox.map(call => call.accion), ['listar'], 'abrir solo actualiza la bandeja manual');
    assert.equal(f.calls.inbox.some(call => call.accion.startsWith('atencion_')), false);
    assert.match(f.nodes.get('mbia-atencion-list').innerHTML, /Tocá «↻ Revisar»/);
    assert.equal(f.nodes.get('mbia-atencion-pedidos').hidden, true);
    assert.equal(f.nodes.get('mbia-atencion-consumo').textContent, '');

    await refrescarAtencionUI(f);
    assert.deepEqual(f.calls.inbox.map(call => call.accion), ['listar', 'atencion_listar']);
    assert.equal(f.nodes.get('mbia-atencion-activa').checked, false, 'desactivada por defecto');
    assert.equal(f.nodes.get('mbia-atencion-limite').value, '200');
    assert.match(f.nodes.get('mbia-atencion-count').textContent, /1 pendiente · 1 sugerencia · 1 pedido web/);
    assert.match(f.nodes.get('mbia-atencion-consumo').textContent, /2026-12 · 0\/200 consultas IA/);
    assert.match(f.nodes.get('mbia-atencion-consumo').textContent, /0 respuestas enviadas/);
    assert.match(f.nodes.get('mbia-atencion-status').textContent, /1 sugerencia pendiente · 1 pedido web prioritario\./);
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, '');
    const lista = f.nodes.get('mbia-atencion-list').innerHTML;
    assert.match(lista, /data-mbia-atencion-id="sug-1"/);
    assert.match(lista, /Ana Pérez/);
    assert.match(lista, /Quiero una muzza grande/);
    assert.match(lista, /Pedido interpretado/);
    assert.match(lista, /Pendiente/);
    assert.equal(f.nodes.get('mbia-atencion-list').hidden, false);
    assert.equal(f.nodes.get('mbia-atencion-detail').hidden, true);
    assert.equal(f.nodes.get('mbia-atencion-procesar').disabled, true, 'no se procesa con atención inactiva');
    const pedidosHtml = f.nodes.get('mbia-atencion-pedidos').innerHTML;
    assert.equal(f.nodes.get('mbia-atencion-pedidos').hidden, false);
    assert.match(pedidosHtml, /NUEVO PEDIDO - MI BARRIO/);
    assert.match(pedidosHtml, /data-mbia-atencion-wa="595981123456"/);

    const callsBefore = f.calls.inbox.length;
    await clickAtencionPedidoWeb(f, '595981123456');
    assert.deepEqual(f.calls.inbox.slice(callsBefore), [{ accion: 'leer', conversacionId: '595981123456' }]);
    assert.equal(f.nodes.get('mbia-wa-chat').hidden, false);
    assert.equal(f.nodes.get('mbia-wa-cliente').textContent, 'Ana Pérez');

    const callsAfterValid = f.calls.inbox.length;
    await clickAtencionPedidoWeb(f, '../invalida');
    assert.equal(f.calls.inbox.length, callsAfterValid, 'un id de conversación inválido no consulta la bandeja');
});

test('Atención IA: configuración desactivada por defecto, guardado validado y error visible', async () => {
    const sim = createInboxSim();
    const f = frontendFixture({ inbox: sim });
    await abrirAtencionConDatos(f);

    assert.equal(f.nodes.get('mbia-atencion-activa').checked, false);
    assert.equal(f.nodes.get('mbia-atencion-activa').disabled, false);
    const callsBeforeInactive = f.calls.inbox.length;
    await f.nodes.get('mbia-atencion-procesar').emit('click');
    assert.equal(f.calls.inbox.length, callsBeforeInactive, 'procesar inactiva no llama al backend');
    assert.match(f.nodes.get('mbia-atencion-status').textContent, /Activá la atención supervisada/);
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, 'warn');

    f.nodes.get('mbia-atencion-activa').checked = true;
    f.nodes.get('mbia-atencion-limite').value = '35';
    await f.nodes.get('mbia-atencion-guardar').emit('click');
    assert.deepEqual(f.calls.inbox.at(-1), {
        accion: 'atencion_config', activa: true, limiteMensual: 35,
    });
    assert.deepEqual(sim.atencionConfig, {
        activa: true, limiteMensual: 35, actualizadoEn: 1766300000000,
    });
    assert.match(f.nodes.get('mbia-atencion-status').textContent, /Las conversaciones activadas pueden responder automáticamente/);
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, 'ok');
    assert.equal(f.nodes.get('mbia-atencion-procesar').disabled, false);

    f.nodes.get('mbia-atencion-limite').value = '1.5';
    await f.nodes.get('mbia-atencion-guardar').emit('click');
    assert.deepEqual(f.calls.inbox.at(-1), {
        accion: 'atencion_config', activa: true, limiteMensual: 1.5,
    });
    assert.match(f.nodes.get('mbia-atencion-status').textContent, /entero entre 1 y 10000/);
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, 'error');
    assert.equal(sim.atencionConfig.limiteMensual, 35, 'no pisa la configuración válida anterior');
    assert.equal(f.nodes.get('mbia-atencion-limite').value, '35');
    assert.equal(f.nodes.get('mbia-atencion-activa').checked, true);
});

test('Atención IA: procesar pendientes muestra resultado, consumo y advertencias', async () => {
    const sim = createInboxSim();
    sim.atencionConfig = { activa: true, limiteMensual: 200, actualizadoEn: null };
    sim.atencionConsumo = {
        mes: '2026-12', consultas: 1, tokensEntrada: 1000, tokensSalida: 500,
        costoUsd: 0.00045, consultasSinCosto: 0, mensajesEnviados: 0, limite: 200, restantes: 199,
    };
    sim.addAtencionSugerencia({
        id: 'sug-proc',
        estado: 'pendiente',
        respuesta: 'Hola Ana',
        mensajesTexto: ['Quiero una muzza grande'],
        creadoEn: 1766300000000,
    });
    sim.atencionProcesarResult = {
        ok: true,
        config: sim.atencionConfig,
        consumo: sim.atencionConsumo,
        pedidosWeb: [],
        limiteAlcanzado: false,
        resultado: {
            conversaciones: 2, ignorados: 2, pedidosWeb: 0, sugerenciasCreadas: 1,
            sinRespuesta: 0, duplicadas: 1, limitadas: 0, errores: [],
        },
    };
    const f = frontendFixture({ inbox: sim });
    await abrirAtencionConDatos(f);
    assert.equal(f.nodes.get('mbia-atencion-procesar').disabled, false);

    const before = f.calls.inbox.length;
    await f.nodes.get('mbia-atencion-procesar').emit('click');
    assert.deepEqual(f.calls.inbox.slice(before).map(call => call.accion), ['atencion_procesar', 'atencion_listar']);
    assert.match(f.nodes.get('mbia-atencion-status').textContent, /^Procesamiento terminado: 1 sugerencia nueva · 2 mensajes ignorados · 1 duplicada\.$/);
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, 'ok');
    assert.match(f.nodes.get('mbia-atencion-consumo').textContent, /1\/200 consultas IA/);
    assert.match(f.nodes.get('mbia-atencion-consumo').textContent, /199 restantes/);
    assert.match(f.nodes.get('mbia-atencion-list').innerHTML, /data-mbia-atencion-id="sug-proc"/);

    sim.atencionProcesarResult = {
        ok: true,
        config: sim.atencionConfig,
        consumo: sim.atencionConsumo,
        pedidosWeb: [],
        limiteAlcanzado: true,
        resultado: {
            conversaciones: 1, ignorados: 0, pedidosWeb: 0, sugerenciasCreadas: 0,
            sinRespuesta: 1, duplicadas: 0, limitadas: 2,
            errores: [{ conversacionId: '595981123456', error: 'La IA falló.' }],
        },
    };
    const beforeWarn = f.calls.inbox.length;
    await f.nodes.get('mbia-atencion-procesar').emit('click');
    assert.deepEqual(f.calls.inbox.slice(beforeWarn).map(call => call.accion), ['atencion_procesar', 'atencion_listar']);
    const statusWarn = f.nodes.get('mbia-atencion-status').textContent;
    assert.match(statusWarn, /^Procesamiento terminado: 1 sin respuesta necesaria · 2 limitadas por el límite\./);
    assert.match(statusWarn, /1 conversación con error: La IA falló\./);
    assert.match(statusWarn, /Se alcanzó el límite mensual de consultas IA\./);
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, 'warn');
});

test('Atención IA: seleccionar, editar y aprobar envía por YCloud; vacío y descartar quedan protegidos', async () => {
    const sim = createInboxSim();
    sim.atencionConfig = { activa: true, limiteMensual: 200, actualizadoEn: null };
    sim.addAtencionSugerencia({
        id: 'sug-enviar',
        estado: 'pendiente',
        respuesta: 'Hola Ana, ya tomamos tu pedido.',
        mensajesTexto: ['Quiero una muzza grande'],
        aclaracion: 'Cliente pide muzza grande.',
        faltantes: ['Dirección'],
        bloqueantes: ['Sin pago definido'],
        pedido: frontOrder(),
        creadoEn: 1766300000000,
    });
    sim.addAtencionSugerencia({
        id: 'sug-descartar',
        estado: 'pendiente',
        respuesta: 'Respuesta simple',
        mensajesTexto: ['Consulta'],
        creadoEn: 1766300000000,
    });
    const f = frontendFixture({ inbox: sim });
    await abrirAtencionConDatos(f);

    clickAtencionSugerencia(f, 'sug-enviar');
    assert.equal(f.nodes.get('mbia-atencion-detail').hidden, false);
    assert.equal(f.nodes.get('mbia-atencion-list').hidden, true);
    assert.equal(f.nodes.get('mbia-atencion-cliente').textContent, 'Ana Pérez');
    assert.equal(f.nodes.get('mbia-atencion-telefono').textContent, '+595981123456');
    assert.match(f.nodes.get('mbia-atencion-messages').innerHTML, /Quiero una muzza grande/);
    assert.equal(f.nodes.get('mbia-atencion-aclaracion').hidden, false);
    assert.match(f.nodes.get('mbia-atencion-aclaracion').textContent, /Cliente pide muzza grande/);
    assert.equal(f.nodes.get('mbia-atencion-issues').hidden, false);
    assert.match(f.nodes.get('mbia-atencion-issues').innerHTML, /Falta: Dirección/);
    assert.match(f.nodes.get('mbia-atencion-issues').innerHTML, /Sin pago definido/);
    assert.equal(f.nodes.get('mbia-atencion-respuesta').value, 'Hola Ana, ya tomamos tu pedido.');
    assert.equal(f.nodes.get('mbia-atencion-pedido-resumen').hidden, false);
    assert.match(f.nodes.get('mbia-atencion-pedido-resumen').innerHTML, /Tipo<\/span><strong>retiro<\/strong>/);
    assert.match(f.nodes.get('mbia-atencion-pedido-resumen').innerHTML, /1× Grande · Muzza/);
    assert.equal(f.nodes.get('mbia-atencion-tpv').hidden, false);
    assert.equal(f.nodes.get('mbia-atencion-tpv').textContent, 'Revisar pedido en TPV');
    assert.equal(f.nodes.get('mbia-atencion-enviar').disabled, false);
    assert.equal(f.nodes.get('mbia-atencion-descartar').disabled, false);
    assert.match(f.nodes.get('mbia-atencion-meta').textContent, /Pendiente/);

    f.nodes.get('mbia-atencion-respuesta').value = '  Hola Ana, confirmado.  ';
    f.nodes.get('mbia-atencion-respuesta').emit('input');
    const beforeSend = f.calls.inbox.length;
    await f.nodes.get('mbia-atencion-enviar').emit('click');
    assert.deepEqual(f.calls.inbox.slice(beforeSend), [
        { accion: 'atencion_enviar', sugerenciaId: 'sug-enviar', respuesta: 'Hola Ana, confirmado.' },
        { accion: 'atencion_listar' },
    ]);
    assert.equal(sim.atencionEnvios.length, 1);
    assert.equal(sim.atencionEnvios[0].respuesta, 'Hola Ana, confirmado.');
    assert.equal(sim.atencionSugerencias.get('sug-enviar').estado, 'enviada');
    assert.equal(f.nodes.get('mbia-atencion-detail').hidden, true);
    assert.equal(f.nodes.get('mbia-atencion-list').hidden, false);
    assert.match(f.nodes.get('mbia-atencion-list').innerHTML, /Enviada/);
    const statusEnviada = f.nodes.get('mbia-atencion-status').textContent;
    assert.match(statusEnviada, /Respuesta aprobada y enviada a YCloud \(estado: accepted\)/);
    assert.match(statusEnviada, /no la entrega al cliente/);
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, 'ok');
    const callsAfterSend = f.calls.inbox.length;
    await f.nodes.get('mbia-atencion-enviar').emit('click');
    assert.equal(f.calls.inbox.length, callsAfterSend, 'sin sugerencia seleccionada no se reenvía');

    clickAtencionSugerencia(f, 'sug-descartar');
    f.nodes.get('mbia-atencion-respuesta').value = '   ';
    f.nodes.get('mbia-atencion-respuesta').emit('input');
    const beforeEmpty = f.calls.inbox.length;
    await f.nodes.get('mbia-atencion-enviar').emit('click');
    assert.equal(f.calls.inbox.length, beforeEmpty, 'respuesta vacía no llama al backend');
    assert.match(f.nodes.get('mbia-atencion-status').textContent, /Escribí una respuesta antes de aprobar y enviar\./);
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, 'error');

    f.win.confirm = () => false;
    await f.nodes.get('mbia-atencion-descartar').emit('click');
    assert.equal(f.calls.inbox.length, beforeEmpty, 'cancelar la confirmación no descarta');
    assert.equal(sim.atencionSugerencias.get('sug-descartar').estado, 'pendiente');

    f.win.confirm = () => true;
    const beforeDiscard = f.calls.inbox.length;
    await f.nodes.get('mbia-atencion-descartar').emit('click');
    assert.deepEqual(f.calls.inbox.slice(beforeDiscard), [
        { accion: 'atencion_descartar', sugerenciaId: 'sug-descartar' },
        { accion: 'atencion_listar' },
    ]);
    assert.equal(sim.atencionSugerencias.get('sug-descartar').estado, 'descartada');
    assert.equal(f.nodes.get('mbia-atencion-detail').hidden, true);
    assert.equal(f.nodes.get('mbia-atencion-list').hidden, false);
    assert.match(f.nodes.get('mbia-atencion-list').innerHTML, /Descartada/);
    assert.match(f.nodes.get('mbia-atencion-status').textContent, /Sugerencia descartada\. No se envió ningún mensaje\./);
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, 'ok');
});

test('Atención IA: un envío incierto pide revisar WhatsApp y recarga sin reintentar', async () => {
    const sim = createInboxSim();
    sim.atencionConfig = { activa: true, limiteMensual: 200, actualizadoEn: null };
    sim.atencionSugerencias.set('sug-incierto', {
        id: 'sug-incierto', estado: 'pendiente', mensajesTexto: ['Hola'],
        faltantes: [], bloqueantes: [], aclaracion: '', respuesta: 'Borrador incierto',
        pedido: null, creadoEn: 1766300000000, clienteNombre: 'Ana Pérez',
        clienteTelefono: '+595981123456', conversacionId: '595981123456',
    });
    const f = frontendFixture({ inbox: sim });
    await abrirAtencionConDatos(f);
    clickAtencionSugerencia(f, 'sug-incierto');
    f.nodes.get('mbia-atencion-respuesta').value = 'Texto editado';
    f.nodes.get('mbia-atencion-respuesta').emit('input');
    sim.failAtencionEnviar = {
        status: 502,
        body: {
            ok: false, code: 'envio_incierto',
            error: 'No se pudo confirmar el envío con YCloud. Revisá WhatsApp antes de reintentar.',
        },
    };

    const before = f.calls.inbox.length;
    await f.nodes.get('mbia-atencion-enviar').emit('click');
    assert.deepEqual(f.calls.inbox.slice(before), [
        { accion: 'atencion_enviar', sugerenciaId: 'sug-incierto', respuesta: 'Texto editado' },
        { accion: 'atencion_listar' },
    ]);
    assert.equal(f.calls.inbox.slice(before).filter(call => call.accion === 'atencion_enviar').length, 1, 'no reintenta ciegamente');
    assert.equal(sim.atencionEnvios.length, 0);
    assert.equal(sim.atencionSugerencias.get('sug-incierto').estado, 'pendiente');
    assert.equal(f.nodes.get('mbia-atencion-status').textContent, 'No se pudo confirmar el envío. Revisá WhatsApp antes de reintentar.');
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, 'error');
    assert.equal(f.nodes.get('mbia-atencion-detail').hidden, false, 'mantiene la sugerencia abierta para revisar');
    assert.equal(f.nodes.get('mbia-atencion-respuesta').value, 'Texto editado');
});

test('Atención IA: pedido sugerido se revisa en TPV y al confirmar registra metadata sin reclamar WhatsApp', async () => {
    const sim = createInboxSim();
    sim.atencionConfig = { activa: true, limiteMensual: 200, actualizadoEn: null };
    sim.addAtencionSugerencia({
        id: 'sug-pedido',
        estado: 'pendiente',
        respuesta: 'Hola Ana, tu pedido está listo.',
        mensajesTexto: ['Quiero una muzza grande para retirar'],
        aclaracion: 'Cliente pide muzza grande para retiro.',
        pedido: frontOrder(),
        creadoEn: 1766300000000,
    });
    const f = frontendFixture({ inbox: sim });
    await abrirAtencionConDatos(f);
    clickAtencionSugerencia(f, 'sug-pedido');
    assert.equal(f.nodes.get('mbia-atencion-tpv').hidden, false);

    const beforeReview = f.calls.inbox.length;
    const reviewing = f.nodes.get('mbia-atencion-tpv').emit('click');
    assert.ok(reviewing && typeof reviewing.then === 'function', 'revisar pedido debe devolver promesa');
    await reviewing;
    assert.equal(f.calls.inbox.length, beforeReview, 'revisar en TPV no toca WhatsApp');
    assert.equal(f.calls.ia.length, 0, 'no vuelve a llamar a la IA');
    assert.equal(f.ia.state.draft.accion, 'pedido');
    assert.equal(f.ia.state.draft.listo, true);
    assert.equal(f.ia.state.draft.tipo, 'retiro');
    assert.equal(f.ia.state.draft.cliente.celular, '595981123456');
    assert.equal(f.ia.state.whatsappPedido, null, 'no marca mensajes de WhatsApp');
    assert.deepEqual(f.ia.state.atencionSugerencia, {
        id: 'sug-pedido', conversacionId: '595981123456',
    });
    assert.match(f.nodes.get('mbia-status').textContent, /Pedido interpretado listo para revisar y confirmar\./);
    assert.match(f.nodes.get('mbia-atencion-status').textContent, /Pedido cargado en el TPV/);
    assert.equal(f.nodes.get('mbia-atencion-status').dataset.tone, 'ok');

    const beforeConfirm = f.calls.inbox.length;
    await f.ia.confirmar();
    assert.equal(f.saves, 1);
    assert.deepEqual(f.calls.inbox.slice(beforeConfirm), [
        { accion: 'atencion_confirmar_pedido', sugerenciaId: 'sug-pedido' },
    ]);
    const actions = f.calls.inbox.map(call => call.accion);
    assert.equal(actions.includes('reclamar'), false);
    assert.equal(actions.includes('marcar'), false);
    assert.equal(sim.atencionSugerencias.get('sug-pedido').pedidoConfirmado, true);
    assert.equal(f.ia.state.draft, null);
    assert.equal(f.ia.state.atencionSugerencia, null);
    assert.match(f.nodes.get('mbia-status').textContent, /Pedido confirmado/);
    assert.ok(f.toasts.some(message => /Pedido guardado/.test(message)));
    assert.match(f.nodes.get('mbia-atencion-meta').textContent, /Pedido confirmado en TPV/);
    assert.equal(f.nodes.get('mbia-atencion-tpv').disabled, true);
    assert.match(f.nodes.get('mbia-atencion-tpv').textContent, /Pedido ya confirmado en TPV/);

    f.nodes.get('mbia-atencion-back').emit('click');
    assert.equal(f.nodes.get('mbia-atencion-list').hidden, false);
    assert.match(f.nodes.get('mbia-atencion-list').innerHTML, /Pedido confirmado en TPV/);
});

test('Atención IA: si falla el guardado del TPV no confirma la sugerencia y permite reintentar; si falla la metadata avisa', async () => {
    const sim = createInboxSim();
    sim.atencionConfig = { activa: true, limiteMensual: 200, actualizadoEn: null };
    sim.addAtencionSugerencia({
        id: 'sug-reintento',
        estado: 'pendiente',
        respuesta: 'Hola Ana',
        mensajesTexto: ['Quiero una muzza grande'],
        pedido: frontOrder(),
        creadoEn: 1766300000000,
    });
    const f = frontendFixture({ inbox: sim });
    await abrirAtencionConDatos(f);
    clickAtencionSugerencia(f, 'sug-reintento');
    await f.nodes.get('mbia-atencion-tpv').emit('click');
    assert.equal(f.ia.state.draft.listo, true);

    f.setSave(() => ({ ok: false, error: 'Falló el guardado simulado.' }));
    const beforeFailedSave = f.calls.inbox.length;
    await f.ia.confirmar();
    assert.equal(f.saves, 1);
    assert.equal(f.calls.inbox.length, beforeFailedSave, 'si no se guarda el pedido no se confirma la sugerencia');
    assert.match(f.nodes.get('mbia-status').textContent, /Falló el guardado simulado\./);
    assert.equal(f.ia.state.draft.listo, true);
    assert.deepEqual(f.ia.state.atencionSugerencia, {
        id: 'sug-reintento', conversacionId: '595981123456',
    });
    assert.equal(sim.atencionSugerencias.get('sug-reintento').pedidoConfirmado, undefined);

    f.setSave(() => ({ ok: true, pedidoId: 'ped-77' }));
    const beforeRetry = f.calls.inbox.length;
    await f.ia.confirmar();
    assert.equal(f.saves, 2);
    assert.deepEqual(f.calls.inbox.slice(beforeRetry), [
        { accion: 'atencion_confirmar_pedido', sugerenciaId: 'sug-reintento', pedidoId: 'ped-77' },
    ]);
    assert.equal(sim.atencionSugerencias.get('sug-reintento').pedidoConfirmado, true);
    assert.equal(sim.atencionSugerencias.get('sug-reintento').pedidoId, 'ped-77');
    assert.equal(f.ia.state.draft, null);
    assert.match(f.nodes.get('mbia-atencion-meta').textContent, /Pedido confirmado en TPV/);

    const sim2 = createInboxSim();
    sim2.atencionConfig = { activa: true, limiteMensual: 200, actualizadoEn: null };
    sim2.addAtencionSugerencia({
        id: 'sug-meta',
        estado: 'pendiente',
        respuesta: 'Hola Beto',
        mensajesTexto: ['Quiero una muzza grande'],
        pedido: frontOrder(),
        creadoEn: 1766300000000,
    });
    const f2 = frontendFixture({ inbox: sim2 });
    await abrirAtencionConDatos(f2);
    clickAtencionSugerencia(f2, 'sug-meta');
    await f2.nodes.get('mbia-atencion-tpv').emit('click');
    assert.equal(f2.ia.state.draft.listo, true);
    sim2.atencionSugerencias.delete('sug-meta'); // la metadata falla después de guardar el pedido

    const beforeMeta = f2.calls.inbox.length;
    await f2.ia.confirmar();
    assert.equal(f2.saves, 1);
    assert.deepEqual(f2.calls.inbox.slice(beforeMeta), [
        { accion: 'atencion_confirmar_pedido', sugerenciaId: 'sug-meta' },
    ]);
    assert.equal(f2.ia.state.draft, null);
    assert.equal(f2.ia.state.atencionSugerencia, null);
    assert.match(f2.nodes.get('mbia-status').textContent, /Pedido guardado\. No se pudo registrar la confirmación en Atención IA; actualizá la lista\./);
    assert.equal(f2.nodes.get('mbia-status').dataset.tone, 'warn');
    assert.doesNotMatch(f2.nodes.get('mbia-atencion-meta').textContent, /Pedido confirmado en TPV/);
    assert.equal(f2.nodes.get('mbia-atencion-tpv').textContent, 'Revisar pedido en TPV');
    assert.ok(f2.toasts.some(message => /Pedido guardado/.test(message)));
});

test('pagos: el alias de transferencia es el mismo en el checkout, el TPV y el asistente', async () => {
    const fs = await import('node:fs/promises');
    for (const name of ['index.html', 'mi-barrio-tpv-celular/ia-respuesta.js', 'server/atencion-ia.js']) {
        const text = await fs.readFile(new URL('../' + name, import.meta.url), 'utf8');
        assert.match(text, /5714284/, name + ' comparte el alias');
        assert.match(text, /Silver Escobar/, name + ' comparte el titular');
    }
});
