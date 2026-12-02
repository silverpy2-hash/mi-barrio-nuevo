// WhatsApp Web content script for Mi Barrio IA LAB
// Only executes when explicitly invoked via chrome.scripting.executeScript
// from the sidepanel. No observers, no background reading, no auto-scroll.

function extractWhatsAppChat(maxMessages = 30) {
    // Find the conversation panel messages container
    const container = document.querySelector('#main [data-testid="conversation-panel-messages"]') ||
                      document.querySelector('#main div[role="application"]') ||
                      document.querySelector('#main ._akbu') ||
                      document.querySelector('#main ._ak8o') ||
                      document.querySelector('#main .copyable-area');

    if (!container) {
        return { messages: [], client: {}, error: 'No se encontró el contenedor de mensajes. Asegurate de tener una conversación abierta.' };
    }

    // Try multiple selectors for message elements
    let messageElements = container.querySelectorAll('[data-testid="msg-container"], .message-in, .message-out, ._akbu > div, ._ak8o > div, ._ak9s');

    // Fallback: look for any div with message-like structure
    if (!messageElements.length) {
        messageElements = container.querySelectorAll('div[data-testid*="msg"], div[class*="message"], .copyable-text');
    }

    if (!messageElements.length) {
        return { messages: [], client: {}, error: 'No se encontraron elementos de mensaje en la conversación abierta.' };
    }

    const messages = [];
    let clientName = '';
    let clientPhone = '';
    let clientMapLink = '';

    // Extract client name from header
    const headerNameEl = document.querySelector('#main header [data-testid="conversation-info-header-chat-title"], #main header ._amk4, #main header ._ak8q, #main header span[dir="auto"]');
    if (headerNameEl) clientName = headerNameEl.textContent?.trim() || '';

    // Extract client phone from header
    const headerPhoneEl = document.querySelector('#main header [data-testid="conversation-info-header-phone"], #main header ._ak8r');
    if (headerPhoneEl) clientPhone = headerPhoneEl.textContent?.trim() || '';

    // Canonical message bubbles, not overlapping wrappers. Keep the original
    // selectors above; no viewport check, scrolling or extra history loading.
    const nodes = new Set();
    for (const el of messageElements) {
        if (el.closest('[data-testid="quoted-message"], [data-testid="quoted-msg"], [data-icon], [data-testid*="reaction"], button, [role="button"], svg')) continue;
        const parent = el.closest('.message-in, .message-out');
        if (parent && container.contains(parent)) {
            nodes.add(parent);
            continue;
        }
        const children = el.querySelectorAll('.message-in, .message-out');
        if (children.length) {
            children.forEach(child => nodes.add(child));
            continue;
        }
        const holder = el.closest('[data-id]');
        const id = holder?.getAttribute('data-id') || '';
        if (el.matches('[data-testid="msg-container"]') || /^(?:true|false)_/.test(id) ||
            el.matches('[data-pre-plain-text]') || el.querySelector('[data-pre-plain-text]')) {
            nodes.add(el);
        }
    }
    const messageArray = Array.from(nodes).filter(el =>
        !Array.from(nodes).some(other => other !== el && el.contains(other))
    ).sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1);
    const seen = new Set();
    let malformed = false;
    for (const el of messageArray) {
        try {
            const msgData = extractMessageData(el);
            if (!msgData || (!msgData.text && !msgData.mapLink && !msgData.unreadable)) continue;
            const holder = el.closest('[data-id]');
            const id = holder?.getAttribute('data-id');
            if (id) {
                const key = JSON.stringify([id, msgData.text, msgData.mapLink]);
                if (seen.has(key)) continue;
                seen.add(key);
            }
            messages.push(msgData);
        } catch {
            malformed = true;
        }
    }

    // A visible header number is contact data. Never obtain it from message
    // text, hidden attributes, @lid identifiers or contact profiles.
    const visiblePhone = value => {
        const phone = String(value || '').replace(/[\u200b\u200e\u200f]/g, '').trim();
        const digits = phone.replace(/\D/g, '');
        return /^[+\d\s().-]+$/.test(phone) && digits.length >= 7 && digits.length <= 15 ? phone : '';
    };
    clientPhone = visiblePhone(clientPhone) || visiblePhone(clientName);
    if (visiblePhone(clientName)) clientName = '';
    const limit = Math.max(1, Math.min(30, Number(maxMessages) || 30));

    return {
        messages: messages.slice(-limit), // DOM order: oldest to newest
        client: {
            name: clientName,
            phone: clientPhone,
            mapLink: clientMapLink
        },
        source: 'whatsapp_web',
        contextLimited: messages.length > limit,
        incomplete: malformed || messages.slice(-limit).some(message => message.unreadable),
        recoveredCount: Math.min(messages.length, limit),
        loadedCount: messages.length,
        extractedAt: new Date().toISOString()
    };
}

function extractMessageData(element) {
    // _akbu is a text/layout class, not evidence that a message is outgoing.
    const id = element.closest('[data-id]')?.getAttribute('data-id') || '';
    // Determine sender via main message bubble, not via quote wrapper.
    // Quoted replies may interfere with .message-in/.message-out classes or ID prefixes.
    const hasSendStatus = Array.from(element.querySelectorAll('[data-icon="msg-time"], [data-icon="msg-check"], [data-icon="msg-dblcheck"], [data-icon="msg-check-ack"], [data-icon="msg-dblcheck-ack"]'))
        .some(icon => !icon.closest('[data-testid="quoted-message"], [data-testid="quoted-msg"]'));
    const outgoing = !!element.closest('.message-out') || id.startsWith('true_') || hasSendStatus;
    const incoming = !!element.closest('.message-in') || id.startsWith('false_');
    // In a one-to-one chat, no outgoing signal means customer; only conflicts are unknown.
    const role = outgoing && incoming ? 'desconocido' : outgoing ? 'local' : 'cliente';
    // Ignore visual/catalog content, not a customer's caption or a Maps link.
    const visualContent = 'img, picture, [data-testid*="catalog"], [data-testid*="product"]';
    const captionText = '[data-testid="msg-text"], .selectable-text';
    const messageText = node => {
        if (node.matches(visualContent)) return '';
        if (node.closest('[data-testid="msg-image"]') && !node.closest(captionText) && !node.querySelector(captionText)) return '';
        const copy = node.cloneNode(true);
        copy.querySelectorAll(visualContent).forEach(child => child.remove());
        copy.querySelectorAll('[data-testid="msg-image"]').forEach(image => {
            if (!image.querySelector(captionText)) image.remove();
        });
        copy.querySelectorAll('[data-testid="msg-meta"], [data-testid="msg-time"], ._ak8l, time, [data-testid="quoted-message"], [data-testid="quoted-msg"], button, [role="button"], [data-icon], [data-testid*="reaction"], [data-testid*="tail"], svg, [aria-hidden="true"]').forEach(child => child.remove());
        return (copy.textContent || '').trim();
    };

    // Extract text content
    const textSelectors = [
        '[data-testid="msg-text"]',
        '.selectable-text',
        '._akbu span',
        '._ak8o span',
        '._ak9s span',
        '.copyable-text',
        '[data-testid="msg-container"] ._ao3e'
    ];

    let text = '';
    for (const selector of textSelectors) {
        const textEls = element.matches(selector) ? [element] : Array.from(element.querySelectorAll(selector));
        const parts = textEls.filter(node =>
            !node.closest(visualContent) &&
            !node.closest('[data-testid="quoted-message"], [data-testid="quoted-msg"], [data-testid="msg-meta"], [data-testid="msg-time"], ._ak8l, time, [data-icon], button, [role="button"], [data-testid*="reaction"], [data-testid*="tail"], svg, [aria-hidden="true"]') &&
            !textEls.some(other => other !== node && other.contains(node))
        ).map(messageText).filter(Boolean);
        if (parts.length) {
        text = parts.join('\n');
            break;
        }
    }

    // Fallback: get all text content and clean it
    if (!text) {
        text = messageText(element);
    }
    // Some SVG/icon titles are exposed as literal text by WhatsApp variants.
    // Remove standalone internal icon names, not words in a customer's request.
    text = text.split('\n').filter(line => !/^\s*(?:tail-[\w-]+|[\w-]*fast-forward[\w-]*)\s*$/.test(line)).join('\n').trim();
    // Exclude quoted/reply content but conserve client's own text written underneath.
    // WhatsApp Web inserts "Tú escribiste: " when user replies with quoted message;
    // remove such prefix to conserve only the client's new request/text.
    const quotedReplyMatch = text.match(/^\s*(Tú escribiste:|Usted escribió:|Client.*escribió:)\s*/i);
    if (quotedReplyMatch) {
        text = text.slice(quotedReplyMatch[0].length).trim();
    }

    // Extract timestamp
    const timeSelectors = [
        '[data-testid="msg-time"]',
        '._ak8l',
        '._akbu time',
        'time',
        '[data-testid="msg-meta"] time'
    ];

    let time = '';
    for (const selector of timeSelectors) {
        const timeEl = element.querySelector(selector);
        if (timeEl && timeEl.textContent?.trim()) {
            time = timeEl.textContent.trim();
            break;
        }
    }

    // Extract map links
    let mapLink = '';
    const linkEls = element.querySelectorAll('a[href*="maps.google"], a[href*="google.com/maps"], a[href*="maps.app.goo.gl"], a[href*="goo.gl/maps"]');
    for (const link of linkEls) {
        if (!link.closest('[data-testid="quoted-message"], [data-testid="quoted-msg"]') && validWhatsAppMapLink(link.href)) {
            mapLink = link.href;
        }
    }

    // Also check for location message elements
    if (!mapLink) {
        const locationEl = element.querySelector('[data-testid="msg-location"], ._ak8m, [data-icon="location"]');
        if (locationEl) {
            const link = locationEl.querySelector('a[href]');
            if (link && validWhatsAppMapLink(link.href)) mapLink = link.href;
        }
    }

    // Images/catalogs with no remaining text are skipped before the 30-message limit.
    // Keep warnings for audio/video: those may contain a customer's actual order.
    const unreadable = !text && !mapLink && !!element.querySelector('video, audio, [data-testid="msg-video"], [data-testid="msg-audio"]');
    return {
        role,
        text: text || (mapLink ? '[Ubicación compartida]' : unreadable ? '[Mensaje multimedia sin texto legible]' : ''),
        time,
        mapLink: mapLink || null,
        unreadable
    };
}

function validWhatsAppMapLink(value) {
    try {
        const url = new URL(value);
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return false;
        return ['maps.google.com', 'maps.app.goo.gl'].includes(url.hostname) ||
            (['google.com', 'www.google.com', 'goo.gl'].includes(url.hostname) && /^\/maps(?:[/?]|$)/.test(url.pathname));
    } catch {
        return false;
    }
}

// Export for chrome.scripting.executeScript (runs in page context, so attach to window)
if (typeof window !== 'undefined') {
    window.extractWhatsAppChat = extractWhatsAppChat;
}
if (typeof module !== 'undefined') {
    module.exports = { extractWhatsAppChat };
}
