'use strict';

/**
 * Shared server-side helpers for the official YCloud WhatsApp integration.
 *
 * Imported by Vercel Functions and the private queue worker. Credentials are
 * read from the server environment and never returned to the browser.
 */

const crypto = require('node:crypto');

const DEFAULT_WA_NUMBER = '595986945445';
const CONVERSATIONS = 'whatsapp_conversaciones';
const MESSAGES = 'mensajes';
const CLAIMS = 'reclamos';

const IDENTITY_URL = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const REQUEST_TIMEOUT_MS = 10000;
const YCLOUD_API_BASE = 'https://api.ycloud.com/v2';
const YCLOUD_SEND_TIMEOUT_MS = 12000;

const tokenCache = new Map();

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, max = 4096) {
    if (typeof value !== 'string') return '';
    return value.replace(/\u0000/g, '').trim().slice(0, max);
}

function normalizePhone(value) {
    return String(value == null ? '' : value).replace(/\D/g, '');
}

function normalizeIsoDate(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function sha256Hex(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function webhookConfig(env = process.env) {
    return {
        secret: String(env.YCLOUD_WEBHOOK_SECRET || '').trim(),
        wabaId: String(env.YCLOUD_WABA_ID || '').trim(),
        waNumber: normalizePhone(env.YCLOUD_WA_NUMBER || DEFAULT_WA_NUMBER),
    };
}

function firebaseConfig(env = process.env) {
    let serviceAccount = null;
    const raw = env.FIREBASE_SERVICE_ACCOUNT || env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (typeof raw === 'string' && raw.trim()) {
        try {
            let text = raw.trim();
            if (!text.startsWith('{')) {
                const decoded = Buffer.from(text, 'base64').toString('utf8').trim();
                if (decoded.startsWith('{')) text = decoded;
            }
            serviceAccount = JSON.parse(text);
        } catch (e) {
            serviceAccount = null;
        }
    }
    const projectId = cleanText(String(serviceAccount?.project_id || env.FIREBASE_PROJECT_ID || ''), 200);
    const clientEmail = cleanText(String(serviceAccount?.client_email || env.FIREBASE_CLIENT_EMAIL || ''), 300);
    let privateKey = serviceAccount?.private_key || env.FIREBASE_PRIVATE_KEY || '';
    if (!projectId || !clientEmail || !privateKey) return null;
    privateKey = String(privateKey).replace(/\\n/g, '\n');
    return { projectId, clientEmail, privateKey };
}

function adminConfig(env = process.env) {
    const webApiKey = cleanText(String(env.FIREBASE_WEB_API_KEY || ''), 300);
    const adminUid = cleanText(String(env.TPV_ADMIN_UID || ''), 200);
    return webApiKey && adminUid ? { webApiKey, adminUid } : null;
}

function decodeValue(value) {
    if (!isPlainObject(value)) return null;
    if ('nullValue' in value) return null;
    if ('stringValue' in value) return value.stringValue;
    if ('booleanValue' in value) return !!value.booleanValue;
    if ('integerValue' in value) return Number(value.integerValue);
    if ('doubleValue' in value) return Number(value.doubleValue);
    if ('timestampValue' in value) return value.timestampValue;
    if ('referenceValue' in value) return value.referenceValue;
    if ('geoPointValue' in value) return { latitude: value.geoPointValue?.latitude, longitude: value.geoPointValue?.longitude };
    if ('arrayValue' in value) return (value.arrayValue?.values || []).map(decodeValue);
    if ('mapValue' in value) return decodeFields(value.mapValue?.fields || {});
    return null;
}

function decodeFields(fields) {
    const result = {};
    for (const [key, value] of Object.entries(fields || {})) result[key] = decodeValue(value);
    return result;
}

function encodeValue(value) {
    if (value === null || value === undefined) return { nullValue: null };
    if (typeof value === 'string') return { stringValue: value };
    if (typeof value === 'boolean') return { booleanValue: value };
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return { nullValue: null };
        return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
    }
    if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
    if (isPlainObject(value)) return { mapValue: { fields: encodeFields(value) } };
    return { nullValue: null };
}

function encodeFields(fields) {
    const result = {};
    for (const [key, value] of Object.entries(fields || {})) {
        if (value !== undefined) result[key] = encodeValue(value);
    }
    return result;
}

function decodeDocument(document) {
    if (!isPlainObject(document)) return null;
    const name = String(document.name || '');
    const id = decodeURIComponent(name.split('/').pop() || '');
    return {
        id,
        ...decodeFields(document.fields || {}),
        _name: name,
        _updateTime: document.updateTime || null,
    };
}

function documentName(fb, relativePath) {
    const encoded = String(relativePath)
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/');
    return `projects/${fb.projectId}/databases/(default)/documents/${encoded}`;
}

function firestoreUrl(fb, suffix) {
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(fb.projectId)}/databases/(default)/documents${suffix}`;
}

function requestSignal() {
    try { return AbortSignal.timeout(REQUEST_TIMEOUT_MS); }
    catch (e) { return undefined; }
}

async function getGoogleAccessToken(fb, fetchFn = globalThis.fetch, now = Date.now()) {
    const cacheKey = fb.clientEmail + '|' + fb.projectId;
    const cached = tokenCache.get(cacheKey);
    if (cached && now < cached.expiresAt - 60 * 1000) return cached.token;

    const issuedAt = Math.floor(now / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claim = Buffer.from(JSON.stringify({
        iss: fb.clientEmail,
        scope: FIRESTORE_SCOPE,
        aud: GOOGLE_TOKEN_URL,
        iat: issuedAt,
        exp: issuedAt + 3600,
    })).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(header + '.' + claim);
    signer.end();
    const signature = signer.sign(fb.privateKey).toString('base64url');

    const response = await fetchFn(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion: `${header}.${claim}.${signature}`,
        }).toString(),
        signal: requestSignal(),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || !data.access_token) {
        const error = new Error('No se pudo autenticar el servidor con Firebase.');
        error.status = 503;
        throw error;
    }
    const expiresIn = Number(data.expires_in) || 3600;
    tokenCache.set(cacheKey, { token: data.access_token, expiresAt: now + expiresIn * 1000 });
    return data.access_token;
}

async function firestoreRequest(fb, method, suffix, body, { fetchFn = globalThis.fetch, now = Date.now(), transaction } = {}) {
    const token = await getGoogleAccessToken(fb, fetchFn, now);
    let url = firestoreUrl(fb, suffix);
    if (transaction) url += (url.includes('?') ? '&' : '?') + 'transaction=' + encodeURIComponent(transaction);
    const response = await fetchFn(url, {
        method,
        headers: {
            authorization: 'Bearer ' + token,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: requestSignal(),
    });
    const text = await response.text().catch(() => '');
    let data = null;
    if (text) {
        try { data = JSON.parse(text); } catch (e) { data = null; }
    }
    if (!response.ok) {
        const error = new Error(data?.error?.message || 'Error de Firestore.');
        error.status = response.status || 502;
        error.code = data?.error?.status || '';
        throw error;
    }
    return data || {};
}

function encodeDocumentPath(relativePath) {
    return String(relativePath)
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/');
}

async function getDocument(fb, relativePath, options = {}) {
    try {
        const data = await firestoreRequest(fb, 'GET', '/' + encodeDocumentPath(relativePath), undefined, options);
        return decodeDocument(data);
    } catch (error) {
        if (error.status === 404 || error.code === 'NOT_FOUND') return null;
        throw error;
    }
}

async function runQuery(fb, parentPath, structuredQuery, options = {}) {
    const suffix = (parentPath ? '/' + encodeDocumentPath(parentPath) : '') + ':runQuery';
    const data = await firestoreRequest(fb, 'POST', suffix, { structuredQuery }, options);
    const rows = Array.isArray(data) ? data : [];
    return rows.map(row => decodeDocument(row?.document)).filter(Boolean);
}

async function commit(fb, writes, options = {}) {
    const body = { writes };
    if (options.transaction) body.transaction = options.transaction;
    return firestoreRequest(fb, 'POST', ':commit', body, options);
}

async function beginTransaction(fb, options = {}) {
    const data = await firestoreRequest(fb, 'POST', ':beginTransaction', { options: { readWrite: {} } }, options);
    if (!data.transaction) {
        const error = new Error('No se pudo iniciar la transacción de Firestore.');
        error.status = 503;
        throw error;
    }
    return data.transaction;
}

async function rollback(fb, transaction, options = {}) {
    try {
        await firestoreRequest(fb, 'POST', ':rollback', { transaction }, options);
    } catch (e) {
        // Best effort: an unclosed transaction expires on its own.
    }
}

function updateWrite(fb, relativePath, fields, { mask, transforms, exists, updateTime } = {}) {
    const write = {
        update: {
            name: documentName(fb, relativePath),
            fields: encodeFields(fields || {}),
        },
    };
    if (Array.isArray(mask) && mask.length) write.updateMask = { fieldPaths: mask };
    if (Array.isArray(transforms) && transforms.length) write.updateTransforms = transforms;
    if (exists !== undefined) write.currentDocument = { exists };
    if (updateTime) write.currentDocument = { ...(write.currentDocument || {}), updateTime };
    return write;
}

function deleteWrite(fb, relativePath) {
    return { delete: documentName(fb, relativePath) };
}

function incrementTransform(fieldPath, delta) {
    return { fieldPath, increment: { integerValue: String(delta) } };
}

function isAlreadyExists(error) {
    return error && (error.code === 'ALREADY_EXISTS' || error.code === 'FAILED_PRECONDITION' || error.status === 409);
}

async function verifyAdmin(idToken, env = process.env, fetchFn = globalThis.fetch) {
    const config = adminConfig(env);
    if (!config) {
        return { ok: false, status: 503, error: 'La sesión de administrador no está configurada en el servidor.' };
    }
    let response;
    try {
        response = await fetchFn(IDENTITY_URL + '?key=' + encodeURIComponent(config.webApiKey), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ idToken }),
            signal: requestSignal(),
        });
    } catch (e) {
        return { ok: false, status: 503, error: 'No se pudo verificar la sesión. Probá de nuevo.' };
    }
    if (!response.ok) {
        return { ok: false, status: 401, error: 'La sesión venció. Volvé a entrar al TPV.' };
    }
    const data = await response.json().catch(() => null);
    const user = data && Array.isArray(data.users) ? data.users[0] : null;
    if (!user || user.localId !== config.adminUid || user.disabled === true) {
        return { ok: false, status: 403, error: 'Esta función es solo para el administrador de Mi Barrio.' };
    }
    return { ok: true, uid: user.localId };
}

function allowedOrigin(req) {
    const origin = req?.headers?.origin || '';
    const host = req?.headers?.['x-forwarded-host'] || req?.headers?.host || '';
    const extra = String(process.env.IA_ALLOWED_ORIGINS || '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
    if (!origin) return '*';
    if (host && (origin === 'https://' + host || origin === 'http://' + host)) return origin;
    if (extra.includes(origin)) return origin;
    return null;
}

function applyCors(req, res) {
    const origin = allowedOrigin(req);
    if (!origin) return false;
    if (typeof res?.setHeader === 'function') {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    }
    return true;
}

function json(res, status, body) {
    if (!res) return;
    res.statusCode = status;
    if (typeof res.setHeader === 'function') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
    }
    if (typeof res.end === 'function') res.end(JSON.stringify(body));
}

// Official YCloud WhatsApp send API. Only the server calls this with the
// server-side YCLOUD_API_KEY; an accepted response only means queued, never
// that the customer received or read the message.
async function enviarWhatsAppTexto({
    to,
    body,
    externalId,
    env = process.env,
    fetchFn = globalThis.fetch,
    nowMs = Date.now(),
} = {}) {
    const apiKey = cleanText(String(env.YCLOUD_API_KEY || ''), 500);
    if (!apiKey) {
        const error = new Error('El envío de WhatsApp no está configurado en el servidor.');
        error.status = 503;
        error.code = 'ycloud_no_configurado';
        error.publicMessage = 'El envío por YCloud no está configurado en el servidor.';
        throw error;
    }
    const fromDigits = normalizePhone(env.YCLOUD_WA_NUMBER || DEFAULT_WA_NUMBER);
    const toDigits = normalizePhone(to);
    const texto = cleanText(String(body == null ? '' : body), 4000);
    if (!/^\d{5,20}$/.test(toDigits) || !texto) {
        const error = new Error('Destinatario o mensaje inválido.');
        error.status = 400;
        error.code = 'envio_invalido';
        error.publicMessage = 'El destinatario o el texto del mensaje no son válidos.';
        throw error;
    }

    const base = cleanText(String(env.YCLOUD_API_BASE || YCLOUD_API_BASE), 200).replace(/\/+$/, '');
    const payload = {
        from: '+' + fromDigits,
        to: '+' + toDigits,
        type: 'text',
        text: { body: texto },
    };
    if (externalId) payload.externalId = cleanText(String(externalId), 200);

    let response;
    try {
        response = await fetchFn(base + '/whatsapp/messages', {
            method: 'POST',
            headers: {
                'X-API-Key': apiKey,
                'content-type': 'application/json',
            },
            body: JSON.stringify(payload),
            signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
                ? AbortSignal.timeout(YCLOUD_SEND_TIMEOUT_MS) : undefined,
        });
    } catch (e) {
        const error = new Error('No se pudo conectar con YCloud para enviar el mensaje.');
        error.status = 502;
        error.code = 'ycloud_red';
        error.publicMessage = 'No se pudo confirmar el envío con YCloud. Revisá WhatsApp antes de reintentar.';
        throw error;
    }

    const data = await response.json().catch(() => null);
    if (response.status >= 500 || (response.ok && !data?.id && !data?.wamid)) {
        const error = new Error('No se pudo confirmar la aceptación del mensaje por YCloud.');
        error.status = 502;
        error.code = 'ycloud_red';
        error.publicMessage = 'Resultado de envío incierto. Revisá YCloud antes de reintentar.';
        throw error;
    }
    if (!response.ok || data?.status === 'failed' || data?.whatsappApiError?.code) {
        const detail = cleanText(String(
            data?.whatsappApiError?.message || data?.errorMessage || data?.error?.message || data?.message || '',
        ), 180);
        const error = new Error('YCloud rechazó el envío' + (detail ? ': ' + detail : ''));
        error.status = response.status === 429 ? 429 : 502;
        error.code = 'ycloud_rechazo';
        error.publicMessage = response.status === 429
            ? 'YCloud está limitando los envíos. Esperá un momento y probá de nuevo.'
            : 'YCloud rechazó el envío de la respuesta. Revisá el texto y volvé a intentar.';
        throw error;
    }
    return {
        id: cleanText(String(data?.id || ''), 200) || null,
        wamid: cleanText(String(data?.wamid || ''), 300) || null,
        status: cleanText(String(data?.status || 'accepted'), 40) || 'accepted',
        at: nowMs,
    };
}

function resetServerCaches() {
    tokenCache.clear();
}

module.exports = {
    DEFAULT_WA_NUMBER,
    CONVERSATIONS,
    MESSAGES,
    CLAIMS,
    isPlainObject,
    cleanText,
    normalizePhone,
    normalizeIsoDate,
    sha256Hex,
    webhookConfig,
    firebaseConfig,
    adminConfig,
    encodeValue,
    encodeFields,
    decodeValue,
    decodeFields,
    decodeDocument,
    documentName,
    getDocument,
    runQuery,
    commit,
    beginTransaction,
    rollback,
    updateWrite,
    deleteWrite,
    incrementTransform,
    isAlreadyExists,
    verifyAdmin,
    allowedOrigin,
    applyCors,
    json,
    enviarWhatsAppTexto,
    resetServerCaches,
    getGoogleAccessToken,
};
