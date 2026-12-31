'use strict';

// One bounded server-side turn requested by the open TPV. Firestore retains
// pending work between requests; the browser never receives provider keys.
const crypto = require('node:crypto');
const db = require('./ycloud.js');
const atencion = require('./atencion-ia.js');
const { COLA, CONTROL, LEASE_MS } = require('./atencion-cola.js');
const ai = atencion._worker;
const conversationPath = id => `${db.CONVERSATIONS}/${id}`;
const suggestionPath = id => `${atencion.SUGGESTIONS}/${id}`;
const MAX_MENSAJES = 40;

async function transaction(fb, fetchFn, action) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const tx = await db.beginTransaction(fb, { fetchFn });
        const options = { fetchFn, transaction: tx };
        try {
            const { writes = [], result } = await action(options);
            if (writes.length) await db.commit(fb, writes, options);
            else await db.rollback(fb, tx, { fetchFn });
            return result;
        } catch (error) {
            await db.rollback(fb, tx, { fetchFn });
            if (error.code !== 'ABORTED' || attempt === 2) throw error;
        }
    }
}

function patch(fb, path, fields, extra = {}) {
    return db.updateWrite(fb, path, fields, { mask: Object.keys(fields), ...extra });
}

async function lease(fb, fetchFn, token, now, release = false) {
    return transaction(fb, fetchFn, async options => {
        const current = await db.getDocument(fb, CONTROL, options);
        if (release ? current?.token !== token : current?.venceEn > now()) return { result: false };
        return { result: true, writes: [patch(fb, CONTROL, { token, venceEn: release ? 0 : now() + LEASE_MS })] };
    });
}

async function terminar(fb, fetchFn, job, token, estado, messages = [], fields = {}, generation = null, now = Date.now) {
    return transaction(fb, fetchFn, async options => {
        const [current, control, conv] = await Promise.all([
            db.getDocument(fb, `${COLA}/${job.conversacionId}`, options),
            db.getDocument(fb, CONTROL, options),
            db.getDocument(fb, conversationPath(job.conversacionId), options),
        ]);
        if (control?.token !== token) return { result: false };
        if (generation) {
            const config = ai.normalizarConfigDoc(await db.getDocument(fb, atencion.CONFIG_PATH, options));
            if (current?.revision !== job.revision || control.venceEn <= now() ||
                ai.permisoAutomatico(config, conv, { iaGeneracion: generation }, now())) {
                return { result: false };
            }
        }
        // A newly received message always keeps its queue entry, including when
        // it arrived during an external send or while saving the result.
        const writes = current?.revision === job.revision
            ? [patch(fb, `${COLA}/${job.conversacionId}`, { pendiente: false })] : [];
        const pending = [];
        for (const message of messages) {
            const path = `${conversationPath(job.conversacionId)}/${db.MESSAGES}/${message.id}`;
            const fresh = await db.getDocument(fb, path, options);
            if (fresh?.estado === 'pendiente') {
                pending.push(message.id);
                writes.push(patch(fb, path, { estado: 'procesado', procesadoEn: fields.iaActualizadaEn || Date.now() }));
            }
        }
        if (conv) writes.push(patch(fb, conversationPath(job.conversacionId), { iaEstado: estado, ...fields }, {
            transforms: pending.length ? [db.incrementTransform('pendientes', -pending.length)] : [],
        }));
        return { result: true, writes };
    });
}

async function reservarConsulta(fb, fetchFn, job, conv, id, token, now) {
    return transaction(fb, fetchFn, async options => {
        const month = ai.mesActual(now());
        const path = `${atencion.CONSUMO}/${month}`;
        const [configDoc, current, control, conversation, usage, cached] = await Promise.all([
            db.getDocument(fb, atencion.CONFIG_PATH, options),
            db.getDocument(fb, `${COLA}/${job.conversacionId}`, options),
            db.getDocument(fb, CONTROL, options),
            db.getDocument(fb, conversationPath(job.conversacionId), options),
            db.getDocument(fb, path, options),
            db.getDocument(fb, suggestionPath(id), options),
        ]);
        const config = ai.normalizarConfigDoc(configDoc);
        const denied = ai.permisoAutomatico(config, conversation, { iaGeneracion: conv.iaGeneracion }, now());
        if (denied || current?.revision !== job.revision || current.disponibleEn > now() ||
            control?.token !== token || control.venceEn <= now() || conversation.iaEnvioPendiente ||
            (Number(conversation.iaPedidoCerradoEn) || 0) !== (Number(conv.iaPedidoCerradoEn) || 0) ||
            (Number(conversation.iaReiniciadoEn) || 0) !== (Number(conv.iaReiniciadoEn) || 0)) {
            return { result: { code: denied || 'trabajo_obsoleto' } };
        }
        if (cached) return { result: { cached } };
        if (Number(usage?.consultas || 0) >= config.limiteMensual) return { result: { code: 'limite_alcanzado' } };
        return { result: { reserved: true, month }, writes: [
            db.updateWrite(fb, suggestionPath(id), {
                conversacionId: job.conversacionId, automatica: true,
                iaGeneracion: conv.iaGeneracion, estado: 'procesando', creadoEn: now(),
            }, { exists: false }),
            patch(fb, path, { mes: month, actualizadoEn: now() }, { transforms: [
                db.incrementTransform('consultas', 1), db.incrementTransform('consultasSinCosto', 1),
            ] }),
        ] };
    });
}

async function guardarResultado(fb, fetchFn, id, result, month, now) {
    if (result.automatica === true) {
        const [config, conv] = await Promise.all([
            atencion.leerConfig(fb, fetchFn),
            db.getDocument(fb, conversationPath(result.conversacionId), { fetchFn }),
        ]);
        const denied = ai.permisoAutomatico(config, conv, result, now());
        if (denied) result = { ...result, estado: 'cancelada', pedido: null };
    }
    const delta = ai.consumoSegunResultado(result.uso);
    const writes = [patch(fb, suggestionPath(id), result)];
    // Reservation already counted the call. Token/cost detail and the draft are
    // committed together so restarting cannot double-count or repeat Claude.
    if (month) writes.push(patch(fb, `${atencion.CONSUMO}/${month}`, { actualizadoEn: now() }, { transforms: [
        db.incrementTransform('tokensEntrada', delta.tokensEntrada),
        db.incrementTransform('tokensSalida', delta.tokensSalida),
        db.incrementTransform('costoMicroUsd', delta.costoMicroUsd),
        db.incrementTransform('consultasSinCosto', delta.consultasSinCosto ? 0 : -1),
    ] }));
    await db.commit(fb, writes, { fetchFn });
    return result.estado;
}

async function liberarBorradorAnterior(fb, fetchFn, job, conv, contexto, now) {
    if (!conv.iaPedidoListo) return true;
    const path = suggestionPath(conv.iaPedidoListo);
    return transaction(fb, fetchFn, async options => {
        const [current, ready, cola] = await Promise.all([
            db.getDocument(fb, conversationPath(job.conversacionId), options),
            db.getDocument(fb, path, options),
            db.getDocument(fb, `${COLA}/${job.conversacionId}`, options),
        ]);
        if (current?.iaPedidoListo !== conv.iaPedidoListo || current.iaEnvioPendiente || cola?.revision !== job.revision) return { result: false };
        const expired = !ready || (ready.diaAtencion || ai.diaAtencion(ready.creadoEn)) !== contexto.dia;
        const restart = contexto.reinicio && !(ready?.mensajeIds || []).includes(contexto.reinicio.id) &&
            contexto.reinicio.creadoEn >= Number(ready?.creadoEn || 0);
        if (!expired && !restart) return { result: false };
        const writes = [patch(fb, conversationPath(job.conversacionId), { iaPedidoListo: null })];
        if (ready) writes.push(patch(fb, path, { pedidoVencido: true, pedidoVencidoEn: now() }));
        return { result: true, writes };
    });
}

async function procesarTrabajo(fb, { fetchFn, env, now }, job, token) {
    const id = job.conversacionId;
    const conv = await db.getDocument(fb, conversationPath(id), { fetchFn });
    const config = await atencion.leerConfig(fb, fetchFn);
    const denied = ai.permisoAutomatico(config, conv, { iaGeneracion: conv?.iaGeneracion }, now());
    if (denied) {
        await terminar(fb, fetchFn, job, token, denied);
        return denied;
    }
    if (conv.iaEnvioPendiente) {
        await terminar(fb, fetchFn, job, token, 'revision_humana');
        return 'revision_humana';
    }
    const messages = await ai.leerMensajesConversacion(fb, fetchFn, id);
    const contextoChat = ai.contextoAutomatico(messages, conv, now());
    const active = contextoChat.mensajes;
    if (!await liberarBorradorAnterior(fb, fetchFn, job, conv, contextoChat, now)) {
        await terminar(fb, fetchFn, job, token, 'revision_humana');
        return 'revision_humana';
    }
    if (active.some(m => m.estado === 'pendiente' && ai.clasificarMensaje(m).tipo === 'pedido_web')) {
        await terminar(fb, fetchFn, job, token, 'pedido_web', [], { iaPedidoWebPendiente: true });
        return 'pedido_web';
    }
    if (conv.iaPedidoWebPendiente) {
        if (active.length === ai.MAX_MENSAJES_CONTEXTO) {
            await terminar(fb, fetchFn, job, token, 'revision_humana');
            return 'revision_humana';
        }
        const cleared = await transaction(fb, fetchFn, async options => {
            const current = await db.getDocument(fb, `${COLA}/${id}`, options);
            if (current?.revision !== job.revision) return { result: false };
            return { result: true, writes: [patch(fb, conversationPath(id), { iaPedidoWebPendiente: false })] };
        });
        if (!cleared) return 'mensajes_nuevos';
    }
    const pending = active.filter(m => m.estado === 'pendiente' && m.rol === 'cliente');
    // Consulta inicial: saludo ("hola", "buenas", "buen día") o pedido de
    // carta/menú. Respuesta fija y local con los DOS enlaces oficiales, sin
    // llamar al modelo y sin consumir cupo. La bienvenida solo va en el primer
    // contacto (o si es un saludo); con conversación previa, solo los enlaces.
    // Nunca toca pedidos ni pedido_web.
    const tipoConsulta = ai.clasificarConsultaInicial(pending);
    if (tipoConsulta) {
        const localDoc = await db.getDocument(fb, ai.LOCAL_PATH, { fetchFn });
        const conBienvenida = tipoConsulta === 'saludo' || !ai.hayConversacionPrevia(active, pending);
        const saludoId = ai.sugerenciaIdPara(id, [conv.iaGeneracion, ...pending.map(m => m.id)]);
        const saludo = {
            conversacionId: id,
            clienteNombre: conv.clienteNombre || null,
            clienteTelefono: conv.clienteTelefono,
            mensajeIds: pending.map(m => m.id),
            mensajesTexto: pending.map(m => db.cleanText(m.contenido, 500)),
            respuesta: ai.respuestaConsultaInicial({ localDoc, conBienvenida }),
            aclaracion: conBienvenida
                ? 'Consulta inicial (saludo o carta): se respondió con los enlaces oficiales.'
                : 'La conversación ya estaba en curso: se enviaron los enlaces sin repetir la bienvenida.',
            faltantes: [],
            bloqueantes: [],
            pedido: null,
            estado: 'pendiente',
            automatica: true,
            diaAtencion: contextoChat.dia,
            contextoCerradoEn: Number(conv.iaPedidoCerradoEn) || 0,
            iaGeneracion: conv.iaGeneracion,
            creadoEn: now(),
            actualizadoEn: now(),
            modelo: 'saludo-local',
            proveedor: 'local',
            uso: null,
        };
        const estadoSaludo = await guardarResultado(fb, fetchFn, saludoId, saludo, null, now);
        if (estadoSaludo === 'cancelada') {
            await terminar(fb, fetchFn, job, token, 'respuesta_cancelada');
            return 'respuesta_cancelada';
        }
        return 'respuesta_preparada';
    }
    const relevant = pending.filter(m => ai.clasificarMensaje(m).tipo === 'relevante');
    if (!relevant.length) {
        await terminar(fb, fetchFn, job, token, 'sin_respuesta', pending);
        return 'sin_respuesta';
    }
    if (pending.length > MAX_MENSAJES || (active.length === ai.MAX_MENSAJES_CONTEXTO && active[0].estado === 'pendiente')) {
        await terminar(fb, fetchFn, job, token, 'historial_extenso');
        return 'historial_extenso';
    }
    const sugerenciaId = ai.sugerenciaIdPara(id, [conv.iaGeneracion, ...relevant.map(m => m.id)]);
    const [menu, local, mesas] = await Promise.all(['menu', 'local', 'mesas'].map(name =>
        db.getDocument(fb, `config/${name}`, { fetchFn })));
    const contexto = ai.construirContextoNegocio(menu, local, mesas, now());
    if (!contexto.ok) {
        await terminar(fb, fetchFn, job, token, 'menu_invalido');
        return 'menu_invalido';
    }
    const reserved = await reservarConsulta(fb, fetchFn, job, conv, sugerenciaId, token, now);
    if (reserved.code) {
        // Keep newer work intact. A limit needs operator intervention, not an
        // unbounded retry loop that keeps hitting the provider.
        if (reserved.code !== 'trabajo_obsoleto') await terminar(fb, fetchFn, job, token, reserved.code);
        return reserved.code;
    }
    let suggestion = reserved.cached;
    if (suggestion && suggestion.estado !== 'pendiente') {
        const estado = suggestion.estado === 'enviada' ? (suggestion.pedido ? 'pedido_listo' : 'respondida') : 'revision_humana';
        await terminar(fb, fetchFn, job, token, estado, suggestion.estado === 'enviada' ? pending : [],
            suggestion.estado === 'enviada' && suggestion.pedido ? { iaPedidoListo: sugerenciaId } : {});
        return estado;
    }
    if (!suggestion) {
        try {
            const result = await ai.llamarIA({ contexto, mensajesNuevos: relevant,
                transcripcion: ai.construirTranscripcion(active), env, fetchFn, nowMs: now() });
            const pedido = ai.normalizarPedidoSugerido(result.pedido, {
                catalogo: contexto.catalogo, mesas: contexto.mesas,
                ubicacionMapa: ai.ultimaUbicacionCliente(active), descuentoWeb: null,
            });
            const listo = pedido && !result.faltantes.length && !result.bloqueantes.length &&
                !pedido.faltantes?.length && !pedido.bloqueantes?.length;
            suggestion = {
                conversacionId: id, clienteNombre: conv.clienteNombre || null,
                clienteTelefono: conv.clienteTelefono, mensajeIds: relevant.map(m => m.id),
                mensajesTexto: relevant.map(m => db.cleanText(m.contenido, 500)),
                respuesta: result.respuesta, aclaracion: result.aclaracion,
                faltantes: result.faltantes, bloqueantes: result.bloqueantes,
                pedido: listo ? pedido : null, estado: 'pendiente', automatica: true,
                diaAtencion: contextoChat.dia,
                contextoCerradoEn: Number(conv.iaPedidoCerradoEn) || 0,
                iaGeneracion: conv.iaGeneracion, creadoEn: now(), actualizadoEn: now(),
                modelo: result.modelo, proveedor: result.provider, uso: result.uso,
            };
            const estado = await guardarResultado(fb, fetchFn, sugerenciaId, suggestion, reserved.month, now);
            if (estado === 'cancelada') {
                await terminar(fb, fetchFn, job, token, 'respuesta_cancelada');
                return 'respuesta_cancelada';
            }
            // Do not combine the model's latency and YCloud's latency in one
            // Vercel request. A following TPV turn sends this persisted reply.
            return 'respuesta_preparada';
        } catch (error) {
            // An interrupted/uncertain model call remains charged conservatively.
            // No automatic retry; a crash after a reservation is also fail-closed.
            await guardarResultado(fb, fetchFn, sugerenciaId, { estado: 'error', uso: error.uso || null }, reserved.month, now);
            await terminar(fb, fetchFn, job, token, 'error_ia');
            return 'error_ia';
        }
    }
    // Cached pending replies survive a process restart without another AI call.
    await db.commit(fb, [patch(fb, suggestionPath(sugerenciaId), { workerToken: token, colaRevision: job.revision })], { fetchFn });
    // Pedido completo: la respuesta final la manda el TPV con el resumen ya
    // cotizado (total, pago y alias). El servidor solo lo deja listo y no envía
    // la respuesta conversacional, así el cliente no recibe dos mensajes.
    if (suggestion.pedido) {
        const listo = await terminar(fb, fetchFn, job, token, 'pedido_listo', pending, {
            iaPedidoWebPendiente: false, iaActualizadaEn: now(), iaPedidoListo: sugerenciaId,
        }, conv.iaGeneracion, now);
        return listo ? 'pedido_listo' : 'respuesta_cancelada';
    }
    const sent = suggestion.respuesta
        ? await atencion.enviar(fb, fetchFn, { sugerenciaId }, env, now())
        : { status: 200 };
    if (sent.status !== 200) {
        if (sent.body.code === 'mensajes_nuevos') return 'mensajes_nuevos';
        if (['atencion_inactiva', 'ia_conversacion_inactiva', 'respuesta_cancelada', 'contexto_vencido', 'ventana_cerrada', 'mensajes_procesados'].includes(sent.body.code)) {
            await db.commit(fb, [patch(fb, suggestionPath(sugerenciaId), { estado: 'cancelada', pedido: null })], { fetchFn });
        }
        await terminar(fb, fetchFn, job, token, sent.body.code || 'error_envio');
        return sent.body.code || 'error_envio';
    }
    const finished = await terminar(fb, fetchFn, job, token, suggestion.pedido ? 'pedido_listo' : 'respondida', pending, {
        iaPedidoWebPendiente: false, iaActualizadaEn: now(),
        ...(suggestion.pedido ? { iaPedidoListo: sugerenciaId } : {}),
    }, suggestion.respuesta ? null : conv.iaGeneracion, now);
    if (!finished) return 'respuesta_cancelada';
    return suggestion.pedido ? 'pedido_listo' : 'respondida';
}

async function tick(fb, { fetchFn = globalThis.fetch, env = process.env, now = Date.now } = {}) {
    const key = String(env.IA_PROVIDER || 'openai').toLowerCase() === 'anthropic' ? env.ANTHROPIC_API_KEY : env.OPENAI_API_KEY;
    if (!env.YCLOUD_API_KEY || !key) return { estado: 'automatizacion_no_configurada' };
    if (!(await atencion.leerConfig(fb, fetchFn)).activa) return { estado: 'atencion_inactiva' };
    const jobs = (await db.runQuery(fb, '', {
        from: [{ collectionId: COLA }],
        // Filtra por trabajo pendiente: en reposo la consulta no devuelve nada y
        // no se paga una lectura por cada conversación con IA activa.
        where: { fieldFilter: { field: { fieldPath: 'pendiente' }, op: 'EQUAL', value: { booleanValue: true } } },
        limit: 100,
    }, { fetchFn }))
        .filter(job => job && job.activa === true && job.disponibleEn <= now())
        .sort((a, b) => a.disponibleEn - b.disponibleEn);
    if (!jobs.length) return { estado: 'sin_trabajo' };
    const token = crypto.randomUUID();
    if (!await lease(fb, fetchFn, token, now)) return { estado: 'worker_ocupado' };
    try {
        return { estado: await procesarTrabajo(fb, { fetchFn, env, now }, jobs[0], token) };
    } finally {
        await lease(fb, fetchFn, token, now, true);
    }
}

module.exports = { tick };
