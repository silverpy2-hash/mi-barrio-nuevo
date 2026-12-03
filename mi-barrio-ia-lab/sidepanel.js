const APP_ORIGIN = 'https://pedido-delivery.vercel.app';
const WHATSAPP_ORIGIN = 'https://web.whatsapp.com/*';
const frame = document.getElementById('assistant');
const status = document.getElementById('status');
const readChatBtn = document.getElementById('read-chat');

const labels = {
    login: 'Ingresá como administrador.',
    ready: '',
    unavailable: 'No se pudo abrir el asistente. Recargá o usá «Abrir TPV».',
    reading: 'Leyendo chat de WhatsApp Web…',
    no_whatsapp: 'Abrí WhatsApp Web en una pestaña y abrí la conversación.',
    no_messages: 'No se encontraron mensajes visibles en la conversación.',
    chat_loaded: 'Chat cargado. Enviando al asistente…',
    lab_mode: '', // Internal compatibility status; no permanent notice.
    denied: 'No se concedió el acceso a WhatsApp Web. Probá con el icono de la extensión o Ctrl+Shift+L.',
};

let notified = false;
let frameReady = false;
let readVersion = 0;
let pasteContext = null;
let pasteChannel = null;
let pasteBusy = false;
let summaryPasteChannel = null;

function isReadyStatus(value) {
    return value === 'ready' || value === 'lab_mode';
}

window.addEventListener('message', event => {
    if (event.origin !== APP_ORIGIN || event.source !== frame.contentWindow) return;
    if (event.data?.type === 'mbia-request-paste-channel' && typeof event.data.requestId === 'string') {
        summaryPasteChannel ||= crypto.randomUUID();
        frame.contentWindow.postMessage({ type: 'mbia-summary-paste-channel', channel: summaryPasteChannel,
            requestId: event.data.requestId }, APP_ORIGIN);
        return;
    }
    if (event.data?.type === 'mbia-lab-chat-result') {
        if (event.data.readId !== readVersion) return;
        if (event.data.error) { pasteContext = null; pasteChannel = null; }
        setStatusText(event.data.error || event.data.message || '', event.data.error ? 'error' : 'warn');
        return;
    }
    if (event.data?.type !== 'mbia-side-panel-status' || !Object.hasOwn(labels, event.data.status)) return;
    notified = true;
    if (frameReady && !isReadyStatus(event.data.status)) {
        readVersion++;
        pasteContext = null; pasteChannel = null;
    }
    frameReady = isReadyStatus(event.data.status);
    if (frameReady && globalThis.crypto?.randomUUID) {
        summaryPasteChannel ||= crypto.randomUUID();
        frame.contentWindow.postMessage({ type: 'mbia-summary-paste-channel', channel: summaryPasteChannel }, APP_ORIGIN);
    } else if (!frameReady) summaryPasteChannel = null;
    status.textContent = labels[event.data.status];
    status.hidden = isReadyStatus(event.data.status);
    status.dataset.error = String(event.data.status === 'unavailable');
    status.dataset.warn = 'false';

});

document.getElementById('clear').addEventListener('click', () => {
    pasteContext = null; pasteChannel = null;
    frame.contentWindow.postMessage({ type: 'mbia-side-panel-clear', readId: ++readVersion }, APP_ORIGIN);
});

document.getElementById('reload').addEventListener('click', () => {
    if (!window.confirm('Recargar descarta el borrador sin guardar. ¿Continuar?')) return;
    notified = false;
    frameReady = false;
    summaryPasteChannel = null;
    readVersion++;
    pasteContext = null; pasteChannel = null;
    status.hidden = false;
    status.textContent = 'Cargando Mi Barrio IA 2…';
    status.dataset.error = 'false';
    status.dataset.warn = 'false';
    frame.src = frame.src;
    scheduleLoadNotice();
});

function setStatusText(message, tone) {
    status.hidden = !message;
    status.textContent = message;
    status.dataset.error = String(tone === 'error');
    status.dataset.warn = String(tone === 'warn');
}

// Inject the reader on demand and call it in the page context (max 30 messages).
async function requireActiveWhatsApp(tabId) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== tabId || !/^https:\/\/web\.whatsapp\.com\//.test(tab.url || '')) {
        throw new Error('La pestaña activa cambió. Volvé al chat y pulsá Leer chat.');
    }
}

async function extractFromTab(tabId) {
    await requireActiveWhatsApp(tabId);
    await chrome.scripting.executeScript({
        target: { tabId },
        files: ['whatsapp-reader.js', 'whatsapp-compose.js'],
    });
    await requireActiveWhatsApp(tabId);
    const callResults = await chrome.scripting.executeScript({
        target: { tabId },
        func: (maxMessages) => {
            const data = window.extractWhatsAppChat(maxMessages);
            if (data?.messages?.length) {
                const binding = window.MBIAWhatsAppComposer.capture();
                data.composerToken = binding.token;
                data.pasteWarning = binding.error;
            }
            return data;
        },
        args: [30],
    });
    return callResults[0]?.result;
}

// Explicitly request the optional host permission (no prompt if already granted).
async function requestWhatsAppAccess() {
    try {
        return await chrome.permissions.request({ origins: [WHATSAPP_ORIGIN] });
    } catch (e) {
        return false;
    }
}

// The existing Limpiar must run synchronously in the iframe before extraction.
// This timeout is in the extension panel, never injected into WhatsApp.
function clearBeforeRead(readId) {
    return new Promise((resolve, reject) => {
        const finish = error => {
            window.removeEventListener('message', onMessage);
            window.clearTimeout(timer);
            if (error) reject(new Error(error));
            else resolve();
        };
        const onMessage = event => {
            if (event.origin !== APP_ORIGIN || event.source !== frame.contentWindow) return;
            if (event.data?.type !== 'mbia-lab-clear-result' || event.data.readId !== readId) return;
            finish(event.data.error);
        };
        const timer = window.setTimeout(() => finish('No se confirmó la limpieza. Volvé a pulsar Leer chat.'), 5000);
        window.addEventListener('message', onMessage);
        frame.contentWindow.postMessage({ type: 'mbia-side-panel-clear', readId }, APP_ORIGIN);
    });
}

document.getElementById('read-chat').addEventListener('click', async () => {
    if (readChatBtn.disabled) return;
    const readId = ++readVersion;
    pasteContext = null; pasteChannel = null;
    readChatBtn.disabled = true;
    readChatBtn.textContent = '⏳ Leyendo…';
    setStatusText(labels.reading, 'warn');

    try {
        if (!frameReady) throw new Error('Ingresá al asistente antes de leer un chat.');
        await clearBeforeRead(readId);
        if (readId !== readVersion) return;
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const tab = tabs[0];
        if (!tab || !/^https:\/\/web\.whatsapp\.com\//.test(tab.url || '')) {
            setStatusText(labels.no_whatsapp, 'error');
            return;
        }

        let data;
        try {
            // 1) Try temporary access granted by the icon click or keyboard shortcut.
            data = await extractFromTab(tab.id);
        } catch (accessError) {
            // 2) Only if that fails, request the optional host permission explicitly.
            const granted = await requestWhatsAppAccess();
            if (!granted) {
                setStatusText(labels.denied, 'error');
                return;
            }
            data = await extractFromTab(tab.id);
        }

        if (readId !== readVersion) return;
        await requireActiveWhatsApp(tab.id);
        if (readId !== readVersion) return;
        if (!data || !data.messages?.length) {
            setStatusText('0 mensajes reales recuperados. ' + (data?.error || 'No se encontraron mensajes del chat abierto.'), 'error');
            return;
        }

        setStatusText(labels.chat_loaded, 'warn');
        if (data.composerToken) {
            pasteContext = { tabId: tab.id, token: data.composerToken, readId };
            pasteChannel = crypto.randomUUID();
        }
        sendChatToAssistant(data, readId);
    } catch (e) {
        if (readId !== readVersion) return;
        setStatusText('Error al leer el chat: ' + (e?.message || 'desconocido'), 'error');
    } finally {
        readChatBtn.disabled = false;
        readChatBtn.textContent = '💬 Leer chat';
    }
});

function sendChatToAssistant(data, readId) {
    const { composerToken, pasteWarning, ...chat } = data;
    frame.contentWindow.postMessage({
        type: 'mbia-lab-chat-data',
        data: chat,
        readId,
        pasteChannel,
        pasteWarning,
    }, APP_ORIGIN);
}

// Unlike read-only UI notifications, composer writes use extension messaging.
// Website scripts cannot forge a trusted content-script runtime sender.
globalThis.chrome?.runtime?.onMessage?.addListener((message, sender, sendResponse) => {
    if (message?.type !== 'mbia-paste-response') return;
    const channel = message.summary === true ? summaryPasteChannel : pasteChannel;
    if (!channel || message.channel !== channel) return;
    let url;
    try { url = new URL(sender.url); } catch { return; }
    if (sender.id !== chrome.runtime.id || url.origin !== APP_ORIGIN ||
        url.pathname !== '/mi-barrio-tpv-celular/index.html' ||
        url.searchParams.get('mbia_side_panel') !== '1' || url.searchParams.get('mbia_lab') !== '1') return;
    pasteResponse(message).then(sendResponse, () => sendResponse({ error: 'No se pudo pegar. Usá Copiar respuesta y revisá el chat.' }));
    return true;
});

async function pasteResponse(message) {
    if (message.summary === true) return pasteSummary(message);
    const target = pasteContext;
    if (pasteBusy || !frameReady || !target || target.readId !== readVersion || message.readId !== readVersion) {
        return { error: 'Primero leé el chat actual y generá su respuesta.' };
    }
    if (typeof message.text !== 'string' || !message.text.trim() || message.text.length > 12000) {
        return { error: 'La respuesta está vacía o es demasiado larga.' };
    }
    pasteBusy = true;
    try {
        await requireActiveWhatsApp(target.tabId);
        if (pasteContext !== target || message.channel !== pasteChannel) return { error: 'La lectura cambió. Volvé a Leer chat.' };
        const results = await chrome.scripting.executeScript({
            target: { tabId: target.tabId },
            func: (token, text) => window.MBIAWhatsAppComposer?.paste(token, text) || { error: 'El chat se recargó. Volvé a Leer chat.' },
            args: [target.token, message.text],
        });
        return results[0]?.result || { error: 'No pude confirmar el pegado. Revisá el chat antes de intentar otra vez.' };
    } catch {
        return { error: 'No pude acceder al chat leído. Volvé a Leer chat o usá Copiar respuesta.' };
    } finally { pasteBusy = false; }
}

async function pasteSummary(message) {
    if (pasteBusy || !frameReady || message.channel !== summaryPasteChannel) return { error: 'El asistente cambió. Volvé a abrirlo.' };
    if (typeof message.text !== 'string' || !message.text.trim() || message.text.length > 12000) return { error: 'El texto está vacío o es demasiado largo.' };
    pasteBusy = true;
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || !/^https:\/\/web\.whatsapp\.com\//.test(tab.url || '')) return { error: 'Abrí el chat del destinatario en WhatsApp Web.' };
        await requireActiveWhatsApp(tab.id);
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['whatsapp-compose.js'] });
        await requireActiveWhatsApp(tab.id);
        const captures = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.MBIAWhatsAppComposer.capture() });
        const binding = captures[0]?.result;
        if (!binding?.token || !binding.name) return { error: binding?.error || 'No pude verificar al destinatario. Usá Copiar.' };
        await requireActiveWhatsApp(tab.id);
        if (!frameReady || message.channel !== summaryPasteChannel) return { error: 'El asistente cambió; no se pegó nada.' };
        const results = await chrome.scripting.executeScript({ target: { tabId: tab.id },
            func: (token, text) => window.MBIAWhatsAppComposer?.paste(token, text) || { error: 'El chat se recargó. No se pegó nada.' },
            args: [binding.token, message.text] });
        return results[0]?.result || { error: 'Revisá el chat antes de intentar pegar otra vez.' };
    } catch { return { error: 'No pude pegar el texto. Usá Copiar; no se envió nada.' }; }
    finally { pasteBusy = false; }
}

function scheduleLoadNotice() {
    window.setTimeout(() => {
        if (notified) return;
        status.textContent = 'Si no carga, verificá conexión/permisos de la extensión o usá «Abrir TPV».';
        status.dataset.error = 'true';
    }, 15000);
}
