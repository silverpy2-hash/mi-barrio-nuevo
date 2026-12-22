'use strict';

/**
 * Official YCloud WhatsApp webhook (Vercel Function, Web Request handler).
 *
 * Event types stored:
 *   - whatsapp.inbound_message.received (customer -> business)
 *   - whatsapp.smb.message.echoes     (business app -> customer, coexistence)
 *
 * Contract:
 *   - Validates YCloud-Signature over the exact raw request bytes.
 *   - Requires our WABA id and business number.
 *   - Deduplicates by WhatsApp message id (wamid / id).
 *   - Stores normalized messages in whatsapp_conversaciones/{phone}/mensajes.
 *   - Atomically queues inbound work for the independent opt-in worker.
 *   - Never calls the AI and never calls the YCloud send API.
 *   - Firestore access uses a server-only service account.
 *
 * Environment variables (Vercel):
 *   YCLOUD_WEBHOOK_SECRET            signing secret shown by YCloud (required)
 *   YCLOUD_WABA_ID                   WhatsApp Business Account id (required)
 *   YCLOUD_WA_NUMBER                 business number, default 595986945445
 *   FIREBASE_SERVICE_ACCOUNT         service account JSON (or split vars below)
 *   FIREBASE_PROJECT_ID              alternative to JSON
 *   FIREBASE_CLIENT_EMAIL            alternative to JSON
 *   FIREBASE_PRIVATE_KEY             alternative to JSON
 */

const crypto = require('node:crypto');
const { encolarWrite } = require('../server/atencion-cola.js');
const {
    CONVERSATIONS,
    MESSAGES,
    isPlainObject,
    cleanText,
    normalizePhone,
    normalizeIsoDate,
    sha256Hex,
    webhookConfig,
    firebaseConfig,
    commit,
    updateWrite,
    incrementTransform,
    isAlreadyExists,
} = require('../server/ycloud.js');

const MAX_BODY_BYTES = 1024 * 1024;
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;
const TARGET_EVENTS = new Set([
    'whatsapp.inbound_message.received',
    'whatsapp.smb.message.echoes',
]);
const MEDIA_TYPES = new Set(['image', 'video', 'audio', 'document', 'sticker']);
const MEDIA_PLACEHOLDERS = {
    image: '[Imagen]',
    video: '[Video]',
    audio: '[Audio]',
    document: '[Documento]',
    sticker: '[Sticker]',
    location: '[Ubicación]',
    contacts: '[Contacto]',
    reaction: '[Reacción]',
    interactive: '[Interacción]',
    button: '[Botón]',
    system: '[Sistema]',
};

function jsonResponse(status, body) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
        },
    });
}

function parseSignatureHeader(header) {
    if (Array.isArray(header)) header = header[0];
    if (typeof header !== 'string' || !header.trim()) return null;
    let timestamp = null;
    let signature = null;
    for (const part of header.split(',')) {
        const item = part.trim();
        const separator = item.indexOf('=');
        if (separator <= 0) continue;
        const key = item.slice(0, separator).trim();
        const value = item.slice(separator + 1).trim();
        if (key === 't') timestamp = value;
        else if (key === 's') signature = value;
    }
    if (!timestamp || !/^\d{1,15}$/.test(timestamp)) return null;
    if (!signature || !/^[0-9a-fA-F]+$/.test(signature) || signature.length % 2 !== 0) return null;
    return { timestamp: Number(timestamp), signature: signature.toLowerCase() };
}

function verifySignature(rawBody, header, secret, nowMs = Date.now(), toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS) {
    if (!secret || typeof secret !== 'string') return false;
    if (!Buffer.isBuffer(rawBody)) return false;
    const parsed = parseSignatureHeader(header);
    if (!parsed) return false;
    const nowSeconds = Math.floor(nowMs / 1000);
    if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) return false;
    const expected = crypto
        .createHmac('sha256', secret)
        .update(parsed.timestamp + '.')
        .update(rawBody)
        .digest();
    let provided;
    try { provided = Buffer.from(parsed.signature, 'hex'); }
    catch (e) { return false; }
    if (provided.length !== expected.length) return false;
    try { return crypto.timingSafeEqual(provided, expected); }
    catch (e) { return false; }
}

function extractContent(message, type) {
    const text = cleanText(message?.text?.body, 4096);
    if (type === 'text') return { contenido: text, multimedia: null };
    if (MEDIA_TYPES.has(type)) {
        const media = isPlainObject(message?.[type]) ? message[type] : {};
        const metadata = {};
        for (const key of ['id', 'link', 'mime_type', 'caption', 'filename', 'sha256']) {
            const value = cleanText(media[key], key === 'link' ? 2000 : 300);
            if (value) metadata[key] = value;
        }
        return {
            contenido: cleanText(media.caption, 2048) || (type === 'audio' ? '' : ''),
            multimedia: Object.keys(metadata).length ? metadata : null,
        };
    }
    if (type === 'button') {
        return { contenido: cleanText(message?.button?.text || message?.button?.payload, 1024), multimedia: null };
    }
    if (type === 'interactive') {
        const interactive = isPlainObject(message?.interactive) ? message.interactive : {};
        return {
            contenido: cleanText(
                interactive.button_reply?.title ||
                interactive.list_reply?.title ||
                interactive.nfm_reply?.response_json ||
                interactive.button_reply?.id ||
                interactive.list_reply?.id,
                2048,
            ),
            multimedia: null,
        };
    }
    if (type === 'location') {
        const location = isPlainObject(message?.location) ? message.location : {};
        const latitude = Number(location.latitude);
        const longitude = Number(location.longitude);
        const normalized = {};
        if (Number.isFinite(latitude)) normalized.latitude = latitude;
        if (Number.isFinite(longitude)) normalized.longitude = longitude;
        const name = cleanText(location.name, 200);
        const address = cleanText(location.address, 300);
        const url = cleanText(location.url, 1000);
        if (name) normalized.name = name;
        if (address) normalized.address = address;
        if (url) normalized.url = url;
        return {
            contenido: cleanText(name || address || 'Ubicación compartida', 1024),
            multimedia: null,
            ubicacion: Object.keys(normalized).length ? normalized : null,
        };
    }
    if (type === 'reaction') {
        return { contenido: cleanText(message?.reaction?.emoji, 32), multimedia: null };
    }
    if (type === 'contacts') {
        const first = Array.isArray(message?.contacts) ? message.contacts[0] : null;
        return { contenido: cleanText(first?.name?.formatted_name || 'Contacto compartido', 512), multimedia: null };
    }
    if (type === 'system') {
        return { contenido: cleanText(message?.system?.body, 1024), multimedia: null };
    }
    if (type === 'order') {
        return { contenido: cleanText(message?.order?.text, 2048), multimedia: null };
    }
    return { contenido: text, multimedia: null };
}

function placeholderFor(type) {
    return MEDIA_PLACEHOLDERS[type] || '[Mensaje]';
}

function buildMessageRecord(payload, expected, nowMs = Date.now()) {
    if (!isPlainObject(payload)) return { error: 'El evento no es un objeto JSON válido.' };
    const eventType = cleanText(payload.type, 80);
    if (!TARGET_EVENTS.has(eventType)) return { ignored: 'evento_no_soportado' };

    const isInbound = eventType === 'whatsapp.inbound_message.received';
    const message = isInbound ? payload.whatsappInboundMessage : payload.whatsappMessage;
    if (!isPlainObject(message)) return { error: 'El evento no contiene el mensaje de WhatsApp.' };

    const wabaId = cleanText(String(message.wabaId || payload.wabaId || ''), 200);
    if (!wabaId || wabaId !== expected.wabaId) return { ignored: 'fuera_de_waba' };

    const fromRaw = cleanText(String(message.from || ''), 60);
    const toRaw = cleanText(String(message.to || ''), 60);
    const from = normalizePhone(fromRaw);
    const to = normalizePhone(toRaw);
    if (!from || !to) return { error: 'El evento no tiene remitente o destinatario.' };

    if (isInbound) {
        if (to !== expected.waNumber) return { ignored: 'fuera_de_numero' };
    } else if (from !== expected.waNumber) {
        return { ignored: 'fuera_de_numero' };
    }

    const clientPhone = isInbound ? from : to;
    if (!/^\d{5,20}$/.test(clientPhone)) return { error: 'El teléfono del cliente es inválido.' };

    const messageKey = cleanText(String(message.wamid || message.id || payload.id || ''), 300);
    if (!messageKey) return { error: 'El evento no tiene identificador de mensaje.' };
    const messageDocId = sha256Hex(messageKey);

    const fecha = normalizeIsoDate(message.sendTime || payload.createTime || message.createTime)
        || new Date(nowMs).toISOString();
    const fechaMs = Date.parse(fecha);
    const type = cleanText(String(message.type || 'unknown'), 40) || 'unknown';
    const { contenido, multimedia, ubicacion } = extractContent(message, type);
    const profileName = cleanText(
        String(message.customerProfile?.name || message.customerProfile?.username || ''),
        120,
    );
    const preview = (contenido || placeholderFor(type)).replace(/\s+/g, ' ').trim().slice(0, 160);
    const direction = isInbound ? 'entrante' : 'saliente';
    const role = isInbound ? 'cliente' : 'local';
    const estado = isInbound ? 'pendiente' : 'registrado';
    const phone = '+' + clientPhone;

    const record = {
        eventoId: cleanText(String(payload.id || ''), 200) || null,
        tipoEvento: eventType,
        mensajeId: cleanText(String(message.id || ''), 200) || null,
        wamid: cleanText(String(message.wamid || ''), 300) || null,
        conversacionId: clientPhone,
        clienteTelefono: phone,
        clienteNombre: profileName || null,
        direccion: direction,
        rol: role,
        tipo: type,
        contenido,
        fecha,
        fechaMs,
        estado,
        procesadoEn: null,
        wabaId,
        numeroNegocio: '+' + expected.waNumber,
        remitente: fromRaw,
        destinatario: toRaw,
        ubicacion: ubicacion || null,
        multimedia: multimedia || null,
        creadoEn: nowMs,
    };

    return {
        eventType,
        isInbound,
        messageDocId,
        clientPhone,
        phone,
        profileName,
        preview,
        type,
        role,
        fechaMs,
        record,
    };
}

function buildWrites(fb, parsed, nowMs = Date.now()) {
    const messagePath = `${CONVERSATIONS}/${parsed.clientPhone}/${MESSAGES}/${parsed.messageDocId}`;
    const conversationPath = `${CONVERSATIONS}/${parsed.clientPhone}`;
    const summaryFields = {
        clienteTelefono: parsed.phone,
        ultimoMensaje: parsed.preview,
        ultimoTipo: parsed.type,
        ultimoRol: parsed.role,
        ultimoFechaMs: parsed.fechaMs,
        actualizadoEn: nowMs,
    };
    const mask = Object.keys(summaryFields);
    if (parsed.profileName) {
        summaryFields.clienteNombre = parsed.profileName;
        mask.push('clienteNombre');
    }
    const transforms = [incrementTransform('totalMensajes', 1)];
    if (parsed.isInbound) {
        transforms.push(incrementTransform('pendientes', 1));
        // A delayed webhook must not reopen/shorten the customer service window.
        transforms.push({ fieldPath: 'ultimoClienteFechaMs', maximum: { integerValue: String(parsed.fechaMs) } });
        if (/\bnuevo\s+pedido\s*[-–—]\s*mi\s+barrio\b/i.test(parsed.record.contenido || '')) {
            summaryFields.iaPedidoWebPendiente = true;
            mask.push('iaPedidoWebPendiente');
        }
    }
    const writes = [
        updateWrite(fb, messagePath, parsed.record, { exists: false }),
        updateWrite(fb, conversationPath, summaryFields, { mask, transforms }),
    ];
    if (parsed.isInbound) writes.push(encolarWrite(fb, parsed.clientPhone, parsed.messageDocId, nowMs));
    return writes;
}

async function processWebhook(request, { env = process.env, fetchFn = globalThis.fetch, nowMs = Date.now() } = {}) {
    if (!request || String(request.method || '').toUpperCase() !== 'POST') {
        return jsonResponse(405, { ok: false, error: 'Método no permitido.' });
    }
    const config = webhookConfig(env);
    const fb = firebaseConfig(env);
    if (!config.secret || !config.wabaId || !fb) {
        return jsonResponse(503, { ok: false, error: 'El webhook de WhatsApp no está configurado en el servidor.' });
    }

    let rawBody;
    try {
        rawBody = Buffer.from(await request.arrayBuffer());
    } catch (e) {
        return jsonResponse(400, { ok: false, error: 'No se pudo leer el cuerpo original.' });
    }
    if (rawBody.length > MAX_BODY_BYTES) {
        return jsonResponse(413, { ok: false, error: 'El evento es demasiado grande.' });
    }

    const signature = request.headers.get('ycloud-signature');
    if (!verifySignature(rawBody, signature, config.secret, nowMs)) {
        return jsonResponse(401, { ok: false, error: 'Firma de YCloud inválida.' });
    }

    let payload;
    try { payload = JSON.parse(rawBody.toString('utf8')); }
    catch (e) { return jsonResponse(400, { ok: false, error: 'El cuerpo no es JSON válido.' }); }

    const parsed = buildMessageRecord(payload, config, nowMs);
    if (parsed.ignored) return jsonResponse(200, { ok: true, ignored: true, motivo: parsed.ignored });
    if (parsed.error) return jsonResponse(400, { ok: false, error: parsed.error });

    try {
        await commit(fb, buildWrites(fb, parsed, nowMs), { fetchFn, now: nowMs });
        console.log(JSON.stringify({
            event: 'ycloud_webhook',
            tipo: parsed.eventType,
            almacenado: true,
            duplicado: false,
            at: new Date(nowMs).toISOString(),
        }));
        return jsonResponse(200, {
            ok: true,
            almacenado: true,
            duplicado: false,
            conversacionId: parsed.clientPhone,
            mensajeId: parsed.messageDocId,
        });
    } catch (error) {
        if (isAlreadyExists(error)) {
            return jsonResponse(200, { ok: true, almacenado: false, duplicado: true });
        }
        console.error('[ycloud-webhook]', error.status || 502, error.code || error.message || 'error');
        return jsonResponse(503, { ok: false, error: 'No se pudo almacenar el mensaje; reintentar.' });
    }
}

async function fetch(request) {
    return processWebhook(request);
}

module.exports = { fetch };
module.exports._test = {
    verifySignature,
    parseSignatureHeader,
    buildMessageRecord,
    buildWrites,
    extractContent,
    processWebhook,
    TARGET_EVENTS,
};
