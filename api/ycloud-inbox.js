'use strict';

/**
 * Mi Barrio - authenticated WhatsApp inbox endpoint (Vercel Function, Node.js).
 *
 * The browser never talks to Firestore directly and never receives Firebase
 * service-account credentials. Every action requires the exact TPV admin token.
 *
 * POST body: { accion, ... }
 *   listar    -> recent conversations, including processed ones (pending count retained)
 *   leer      -> chronological message history for one conversation
 *   marcar    -> mark ONLY the listed pending messages as processed (transaction)
 *   reclamar  -> reserve a message set before guardarNuevo() to prevent duplicate orders
 *   liberar   -> release a reservation when guardarNuevo() fails
 *   eliminar  -> delete from Mi Barrio IA every stored message, claim, draft and
 *                suggestion of one customer. WhatsApp is never touched: the next
 *                inbound message starts a brand new conversation.
 *
 * Supervised AI attention (all require the TPV admin token):
 *   atencion_listar            -> config, monthly consumption, suggestions and web orders
 *   atencion_config            -> read/save config/atencion_ia (activa, limiteMensual)
 *   atencion_conversacion      -> persist the opt-in/generation for one customer
 *   atencion_procesar          -> filter pending messages, call AI and create drafts
 *   atencion_enviar            -> approve/send one reply through the official YCloud API
 *   atencion_resumen           -> send the TPV order summary once the order is confirmed
 *   atencion_descartar         -> discard one pending suggestion
 *   atencion_confirmar_pedido  -> record that the TPV already saved the suggested order
 *   atencion_reiniciar         -> discard pending drafts, clear queue, renew generation, mark context closed
 */

const crypto = require('node:crypto');

const atencion = require('../server/atencion-ia.js');
const automatica = require('../server/atencion-automatica.js');
const { COLA } = require('../server/atencion-cola.js');

const {
    CONVERSATIONS,
    MESSAGES,
    CLAIMS,
    isPlainObject,
    cleanText,
    sha256Hex,
    firebaseConfig,
    adminConfig,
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
    applyCors,
    json,
} = require('../server/ycloud.js');

const MAX_BODY_BYTES = 64 * 1024;
const MAX_MESSAGE_IDS = 200;
const CONVERSATION_ID = /^\d{5,20}$/;
const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CLAIM_ID = /^[a-f0-9]{64}$/;

function readBody(req) {
    let body = req ? req.body : null;
    if (body == null) return {};
    if (Buffer.isBuffer(body)) body = body.toString('utf8');
    if (typeof body === 'string') {
        if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
            const error = new Error('El pedido es demasiado grande.');
            error.status = 413;
            throw error;
        }
        try { body = JSON.parse(body); }
        catch (e) {
            const error = new Error('El cuerpo del pedido no es JSON válido.');
            error.status = 400;
            throw error;
        }
    }
    if (!isPlainObject(body)) {
        const error = new Error('El cuerpo del pedido es inválido.');
        error.status = 400;
        throw error;
    }
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_BODY_BYTES) {
        const error = new Error('El pedido es demasiado grande.');
        error.status = 413;
        throw error;
    }
    return body;
}

function conversationId(value) {
    const id = String(value || '').trim();
    return CONVERSATION_ID.test(id) ? id : null;
}

function messageIds(value) {
    if (!Array.isArray(value) || !value.length || value.length > MAX_MESSAGE_IDS) return null;
    const seen = new Set();
    const result = [];
    for (const item of value) {
        const id = String(item || '').trim();
        if (!DOCUMENT_ID.test(id)) return null;
        if (seen.has(id)) continue;
        seen.add(id);
        result.push(id);
    }
    return result.length ? result : null;
}

function claimIdFor(ids) {
    return sha256Hex(ids.slice().sort().join(','));
}

function summaryConversation(doc) {
    const pendientes = Number.isFinite(Number(doc.pendientes)) ? Number(doc.pendientes) : 0;
    const ultimoFechaMs = Number.isFinite(Number(doc.ultimoFechaMs)) && Number(doc.ultimoFechaMs) > 0
        ? Number(doc.ultimoFechaMs) : null;
    return {
        id: doc.id,
        nombre: cleanText(String(doc.clienteNombre || ''), 120) || null,
        telefono: cleanText(String(doc.clienteTelefono || ''), 30) || ('+' + doc.id),
        pendientes,
        iaActiva: doc.iaActiva === true,
        // Distingue «nunca tocada» (sin campo) de «apagada a mano» (false).
        iaConfigurada: typeof doc.iaActiva === 'boolean',
        iaEstado: cleanText(String(doc.iaEstado || ''), 60),
        iaPedidoListo: /^[a-f0-9]{64}$/.test(doc.iaPedidoListo || '') ? doc.iaPedidoListo : null,
        iaPedidoWebPendiente: doc.iaPedidoWebPendiente === true && pendientes > 0,
        totalMensajes: Number.isFinite(Number(doc.totalMensajes)) ? Number(doc.totalMensajes) : 0,
        ultimoMensaje: cleanText(String(doc.ultimoMensaje || ''), 160),
        ultimoTipo: cleanText(String(doc.ultimoTipo || ''), 40),
        ultimoRol: doc.ultimoRol === 'local' ? 'local' : 'cliente',
        ultimoFecha: ultimoFechaMs ? new Date(ultimoFechaMs).toISOString() : null,
        ultimoFechaMs: ultimoFechaMs || 0,
    };
}

function storedMessage(doc) {
    return {
        id: doc.id,
        wamid: cleanText(String(doc.wamid || ''), 300) || null,
        rol: doc.rol === 'local' ? 'local' : 'cliente',
        direccion: doc.direccion === 'saliente' ? 'saliente' : 'entrante',
        tipo: cleanText(String(doc.tipo || 'text'), 40) || 'text',
        contenido: cleanText(String(doc.contenido || ''), 4096),
        fecha: typeof doc.fecha === 'string' ? doc.fecha : null,
        fechaMs: Number.isFinite(Number(doc.fechaMs)) ? Number(doc.fechaMs) : 0,
        estado: doc.estado === 'pendiente' ? 'pendiente' : cleanText(String(doc.estado || ''), 32),
        ubicacion: isPlainObject(doc.ubicacion) ? doc.ubicacion : null,
        multimedia: isPlainObject(doc.multimedia) ? doc.multimedia : null,
        clienteNombre: cleanText(String(doc.clienteNombre || ''), 120) || null,
    };
}

async function listar(fb, fetchFn) {
    const docs = await runQuery(fb, '', {
        from: [{ collectionId: CONVERSATIONS }],
        orderBy: [{ field: { fieldPath: 'ultimoFechaMs' }, direction: 'DESCENDING' }],
        // El panel muestra 50: pedir 100 era pagar el doble de lecturas por refresco.
        limit: 60,
    }, { fetchFn });
    const conversaciones = docs
        .map(summaryConversation)
        .sort((a, b) => Number(b.iaPedidoWebPendiente) - Number(a.iaPedidoWebPendiente) || b.ultimoFechaMs - a.ultimoFechaMs)
        .slice(0, 50)
        .map(({ ultimoFechaMs, ...item }) => item);
    return { status: 200, body: { ok: true, conversaciones } };
}

async function leer(fb, fetchFn, body) {
    const id = conversationId(body.conversacionId);
    if (!id) return { status: 400, body: { ok: false, error: 'Conversación inválida.' } };
    const conversation = await getDocument(fb, `${CONVERSATIONS}/${id}`, { fetchFn });
    if (!conversation) return { status: 404, body: { ok: false, error: 'No se encontró la conversación.' } };
    const docs = await runQuery(fb, `${CONVERSATIONS}/${id}`, {
        from: [{ collectionId: MESSAGES }],
        // DESCENDING + reverse: en chats largos hay que ver los últimos 200
        // mensajes. Con ASCENDING se mostraban los 200 más viejos y los nuevos
        // desaparecían de la bandeja.
        orderBy: [{ field: { fieldPath: 'fechaMs' }, direction: 'DESCENDING' }],
        limit: 200,
    }, { fetchFn });
    const mensajes = docs.reverse().map(storedMessage);
    return {
        status: 200,
        body: {
            ok: true,
            conversacion: {
                id,
                iaActiva: conversation.iaActiva === true,
                nombre: cleanText(String(conversation.clienteNombre || ''), 120) || null,
                telefono: cleanText(String(conversation.clienteTelefono || ''), 30) || ('+' + id),
                pendientes: Number.isFinite(Number(conversation.pendientes)) ? Number(conversation.pendientes) : 0,
                totalMensajes: mensajes.length,
                mensajes,
            },
        },
    };
}

async function marcar(fb, fetchFn, body) {
    const id = conversationId(body.conversacionId);
    const ids = messageIds(body.mensajeIds);
    if (!id || !ids) return { status: 400, body: { ok: false, error: 'Mensajes a marcar inválidos.' } };

    const transaction = await beginTransaction(fb, { fetchFn });
    try {
        const pending = [];
        for (const messageId of ids) {
            const doc = await getDocument(fb, `${CONVERSATIONS}/${id}/${MESSAGES}/${messageId}`, {
                fetchFn,
                transaction,
            });
            if (doc && doc.estado === 'pendiente') pending.push(messageId);
        }
        if (!pending.length) {
            await rollback(fb, transaction, { fetchFn });
            return { status: 200, body: { ok: true, marcados: 0 } };
        }
        const now = Date.now();
        const conversation = await getDocument(fb, `${CONVERSATIONS}/${id}`, { fetchFn, transaction });
        const clearWeb = conversation?.iaPedidoWebPendiente === true && Number(conversation.pendientes) === pending.length;
        const writes = pending.map(messageId => updateWrite(
            fb,
            `${CONVERSATIONS}/${id}/${MESSAGES}/${messageId}`,
            { estado: 'procesado', procesadoEn: now },
            { mask: ['estado', 'procesadoEn'] },
        ));
        writes.push(updateWrite(
            fb,
            `${CONVERSATIONS}/${id}`,
            { actualizadoEn: now, ...(clearWeb ? { iaPedidoWebPendiente: false } : {}) },
            { mask: ['actualizadoEn', ...(clearWeb ? ['iaPedidoWebPendiente'] : [])], transforms: [incrementTransform('pendientes', -pending.length)] },
        ));
        await commit(fb, writes, { fetchFn, transaction });
        return { status: 200, body: { ok: true, marcados: pending.length } };
    } catch (error) {
        await rollback(fb, transaction, { fetchFn });
        throw error;
    }
}

async function reclamar(fb, fetchFn, body) {
    const id = conversationId(body.conversacionId);
    const ids = messageIds(body.mensajeIds);
    if (!id || !ids) return { status: 400, body: { ok: false, error: 'Mensajes a reclamar inválidos.' } };

    // Only still-pending messages can be reserved for a new order.
    for (const messageId of ids) {
        const doc = await getDocument(fb, `${CONVERSATIONS}/${id}/${MESSAGES}/${messageId}`, { fetchFn });
        if (!doc || doc.estado !== 'pendiente') {
            return {
                status: 409,
                body: {
                    ok: false,
                    code: 'ya_procesado',
                    error: 'Estos mensajes ya no están pendientes; actualizá la bandeja.',
                },
            };
        }
    }

    const claimId = claimIdFor(ids);
    const now = Date.now();
    try {
        await commit(fb, [
            updateWrite(
                fb,
                `${CONVERSATIONS}/${id}/${CLAIMS}/${claimId}`,
                {
                    conversacionId: id,
                    mensajeIds: ids.slice().sort(),
                    creadoEn: now,
                    estado: 'reclamado',
                },
                { exists: false },
            ),
        ], { fetchFn });
        return { status: 200, body: { ok: true, reclamoId: claimId } };
    } catch (error) {
        if (isAlreadyExists(error)) {
            return {
                status: 409,
                body: {
                    ok: false,
                    code: 'ya_reclamado',
                    error: 'Estos mensajes ya fueron confirmados en un pedido. No se crea otro pedido duplicado.',
                },
            };
        }
        throw error;
    }
}

async function liberar(fb, fetchFn, body) {
    const id = conversationId(body.conversacionId);
    if (!id) return { status: 400, body: { ok: false, error: 'Conversación inválida.' } };
    let claimId = body.reclamoId ? String(body.reclamoId).trim() : '';
    if (!CLAIM_ID.test(claimId)) {
        const ids = messageIds(body.mensajeIds);
        if (!ids) return { status: 400, body: { ok: false, error: 'Reclamo inválido.' } };
        claimId = claimIdFor(ids);
    }
    try {
        await commit(fb, [deleteWrite(fb, `${CONVERSATIONS}/${id}/${CLAIMS}/${claimId}`)], { fetchFn });
    } catch (error) {
        if (!error || (error.code !== 'NOT_FOUND' && error.status !== 404)) throw error;
    }
    return { status: 200, body: { ok: true } };
}

const DELETE_BATCH = 250;
const DELETE_ROUNDS = 24;
// Un procesamiento o un envío recién iniciado se respeta unos minutos; pasado
// ese margen se considera abandonado y se puede borrar el chat.
const TRABAJO_VIVO_MS = 2 * 60 * 1000;

// Firestore commits are capped, so a conversation with a long history is
// purged in pages until the subcollection is empty.
async function purgarColeccion(fb, fetchFn, parentPath, collectionId) {
    let total = 0;
    for (let round = 0; round < DELETE_ROUNDS; round++) {
        const docs = await runQuery(fb, parentPath, {
            from: [{ collectionId }],
            limit: DELETE_BATCH,
        }, { fetchFn });
        if (!docs.length) break;
        await commit(fb, docs.map(doc => deleteWrite(fb, `${parentPath}/${collectionId}/${doc.id}`)), { fetchFn });
        total += docs.length;
        if (docs.length < DELETE_BATCH) break;
    }
    return total;
}

async function eliminar(fb, fetchFn, body) {
    const id = conversationId(body.conversacionId);
    if (!id) return { status: 400, body: { ok: false, error: 'Conversación inválida.' } };

    const conversation = await getDocument(fb, `${CONVERSATIONS}/${id}`, { fetchFn });
    const sugerencias = await runQuery(fb, '', {
        from: [{ collectionId: atencion.SUGGESTIONS }],
        where: { fieldFilter: { field: { fieldPath: 'conversacionId' }, op: 'EQUAL', value: { stringValue: id } } },
    }, { fetchFn });
    // Solo un trabajo realmente vivo frena el borrado. Los envíos ya cerrados
    // (estado enviado) o inciertos dejan su documento de lock para siempre: se
    // limpian con el chat en lugar de bloquear al operador.
    const ahora = Date.now();
    const selloDe = item => Number(item && (item.actualizadoEn || item.creadoEn)) || 0;
    if (sugerencias.some(item => item.estado === 'procesando' && ahora - selloDe(item) < TRABAJO_VIVO_MS)) {
        return {
            status: 409,
            body: {
                ok: false,
                code: 'sugerencia_procesando',
                error: 'El asistente está procesando este chat. Esperá unos segundos y volvé a intentar.',
            },
        };
    }
    const envios = [];
    for (const item of sugerencias) {
        const lock = await getDocument(fb, `${atencion.ENVIOS}/${item.id}`, { fetchFn });
        if (!lock) continue;
        if (lock.estado === 'enviando' && ahora - selloDe(lock) < TRABAJO_VIVO_MS) {
            return {
                status: 409,
                body: {
                    ok: false,
                    code: 'envio_en_curso',
                    error: 'Hay un envío recién iniciado en este chat. Esperá unos segundos y volvé a intentar.',
                },
            };
        }
        envios.push(item.id);
    }

    const mensajes = await purgarColeccion(fb, fetchFn, `${CONVERSATIONS}/${id}`, MESSAGES);
    await purgarColeccion(fb, fetchFn, `${CONVERSATIONS}/${id}`, CLAIMS);
    for (let i = 0; i < envios.length; i += DELETE_BATCH) {
        await commit(fb, envios
            .slice(i, i + DELETE_BATCH)
            .map(sugerenciaId => deleteWrite(fb, `${atencion.ENVIOS}/${sugerenciaId}`)), { fetchFn });
    }
    for (let i = 0; i < sugerencias.length; i += DELETE_BATCH) {
        await commit(fb, sugerencias
            .slice(i, i + DELETE_BATCH)
            .map(item => deleteWrite(fb, `${atencion.SUGGESTIONS}/${item.id}`)), { fetchFn });
    }
    await commit(fb, [
        deleteWrite(fb, `${CONVERSATIONS}/${id}`),
        deleteWrite(fb, `${COLA}/${id}`),
    ], { fetchFn });

    // Si el cliente tenía el asistente activado se conserva SOLO ese interruptor,
    // con contexto nuevo: el chat no aparece en las pestañas (sin ultimoFechaMs)
    // y el próximo mensaje se atiende como pedido nuevo, sin historial anterior.
    const asistenteActivo = !!(conversation && conversation.iaActiva === true);
    if (asistenteActivo) {
        const sello = Date.now();
        const campos = {
            clienteTelefono: cleanText(String(conversation.clienteTelefono || ''), 30) || ('+' + id),
            ...(cleanText(String(conversation.clienteNombre || ''), 120)
                ? { clienteNombre: cleanText(String(conversation.clienteNombre), 120) } : {}),
            iaActiva: true,
            iaGeneracion: crypto.randomUUID(),
            iaDesde: sello,
            iaReiniciadoEn: sello,
            iaActualizadaEn: sello,
            iaEstado: 'reiniciado',
        };
        await commit(fb, [
            updateWrite(fb, `${CONVERSATIONS}/${id}`, campos, { mask: Object.keys(campos) }),
            updateWrite(fb, `${COLA}/${id}`, { activa: true, pendiente: false }, { mask: ['activa', 'pendiente'] }),
        ], { fetchFn });
    }

    return {
        status: 200,
        body: {
            ok: true,
            conversacionId: id,
            mensajes,
            sugerencias: sugerencias.length,
            iaActiva: asistenteActivo,
        },
    };
}

async function handler(req, res) {
    if (req && req.method === 'OPTIONS') {
        if (!applyCors(req, res)) return json(res, 403, { ok: false, error: 'Origen no permitido.' });
        res.statusCode = 204;
        if (typeof res.end === 'function') res.end();
        return;
    }
    if (!req || req.method !== 'POST') {
        return json(res, 405, { ok: false, error: 'Método no permitido.' });
    }
    if (!applyCors(req, res)) {
        return json(res, 403, { ok: false, error: 'Origen no permitido.' });
    }

    const fb = firebaseConfig(process.env);
    const admin = adminConfig(process.env);
    if (!fb || !admin) {
        return json(res, 503, { ok: false, error: 'La bandeja de WhatsApp no está configurada en el servidor.' });
    }

    const authorization = String((req.headers && req.headers.authorization) || '');
    const tokenMatch = /^Bearer\s+(.+)$/i.exec(authorization);
    if (!tokenMatch) {
        return json(res, 401, { ok: false, error: 'Falta la sesión de administrador.' });
    }

    let authResult;
    try { authResult = await verifyAdmin(tokenMatch[1], process.env, globalThis.fetch); }
    catch (e) { authResult = { ok: false, status: 503, error: 'No se pudo verificar la sesión. Probá de nuevo.' }; }
    if (!authResult.ok) return json(res, authResult.status, { ok: false, error: authResult.error });

    let body;
    try { body = readBody(req); }
    catch (e) { return json(res, e.status || 400, { ok: false, error: e.message }); }

    const accion = String(body.accion || '').trim();
    const fetchFn = globalThis.fetch;
    try {
        let result;
        if (accion === 'listar') result = await listar(fb, fetchFn);
        else if (accion === 'leer') result = await leer(fb, fetchFn, body);
        else if (accion === 'marcar') result = await marcar(fb, fetchFn, body);
        else if (accion === 'reclamar') result = await reclamar(fb, fetchFn, body);
        else if (accion === 'liberar') result = await liberar(fb, fetchFn, body);
        else if (accion === 'eliminar') result = await eliminar(fb, fetchFn, body);
        else if (accion === 'atencion_listar') result = await atencion.listar(fb, fetchFn);
        else if (accion === 'atencion_conversacion') result = await atencion.guardarConversacionIA(fb, fetchFn, body);
        else if (accion === 'atencion_auto_turno') result = { status: 200, body: { ok: true,
            ...await automatica.tick(fb, { fetchFn, env: process.env }),
        } };
        else if (accion === 'atencion_config') result = body.activa === undefined && body.limiteMensual === undefined
            ? { status: 200, body: { ok: true, config: await atencion.leerConfig(fb, fetchFn) } }
            : await atencion.guardarConfig(fb, fetchFn, body);
        else if (accion === 'atencion_procesar') result = await atencion.procesar(fb, fetchFn, body, process.env, Date.now());
        else if (accion === 'atencion_enviar') result = await atencion.enviar(fb, fetchFn, body, process.env, Date.now());
        else if (accion === 'atencion_resumen') result = await atencion.enviarResumen(fb, fetchFn, body, process.env, Date.now());
        else if (accion === 'atencion_descartar') result = await atencion.descartar(fb, fetchFn, body, Date.now());
        else if (accion === 'atencion_confirmar_pedido') result = await atencion.confirmarPedido(fb, fetchFn, body, Date.now());
        else if (accion === 'atencion_reiniciar') result = await atencion.reiniciar(fb, fetchFn, body, Date.now());
        else return json(res, 400, { ok: false, error: 'Acción inválida.' });
        return json(res, result.status, result.body);
    } catch (error) {
        // Cuota de Firestore agotada: decirlo claro en vez del mensaje genérico.
        const sinCuota = !!error && (error.code === 'RESOURCE_EXHAUSTED' || error.status === 429);
        console.error('[ycloud-inbox]', error.status || 502, error.code || error.message || 'error');
        return json(res, sinCuota ? 429 : (error.status >= 400 && error.status < 600 ? error.status : 503), {
            ok: false,
            ...(error.code ? { code: error.code } : {}),
            error: sinCuota
                ? 'Se agotó la cuota diaria de Firestore. Se restablece cerca de las 05:00 (hora de Paraguay). ' +
                    'Evitá abrir y actualizar el Asistente hasta entonces.'
                : (error.publicMessage || 'No se pudo completar la operación con WhatsApp. Probá de nuevo.'),
        });
    }
}

module.exports = handler;
module.exports._test = {
    ...atencion,
    readBody,
    conversationId,
    messageIds,
    claimIdFor,
    listar,
    leer,
    marcar,
    reclamar,
    liberar,
    eliminar,
    summaryConversation,
    storedMessage,
    atencion,
    atencionListar: atencion.listar,
    atencionConfig: atencion.guardarConfig,
    atencionProcesar: atencion.procesar,
    atencionEnviar: atencion.enviar,
    atencionDescartar: atencion.descartar,
    atencionConfirmarPedido: atencion.confirmarPedido,
    atencionReiniciar: atencion.reiniciar,
};
