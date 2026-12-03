// On-demand composer access only. No sending, polling, storage or internal APIs.
(() => {
    let context = null;
    const clean = value => String(value || '').replace(/\r\n/g, '\n').replace(/[\u200b\ufeff]/g, '').trim();
    const title = header => clean(header?.querySelector('[data-testid="conversation-info-header-chat-title"], ._amk4, ._ak8q, span[dir="auto"]')?.textContent);

    function capture() {
        context = null;
        const main = document.querySelector('#main');
        const header = main?.querySelector('header');
        const name = title(header);
        // Retain actual message nodes, not names alone (two contacts can share a name).
        // If WhatsApp recycles/removes all these nodes, fail closed and read again.
        const anchors = Array.from(main?.querySelectorAll('[data-id]') || [])
            .filter(node => !node.closest('header, footer, [data-testid="quoted-message"], [data-testid="quoted-msg"]'))
            .filter(node => node.getAttribute('data-id')).slice(-3)
            .map(node => ({ node, id: node.getAttribute('data-id') }));
        if (!name || !anchors.length) return { error: 'No pude vincular el chat con seguridad. Usá Copiar respuesta.' };
        const token = crypto.randomUUID();
        context = { main, header, name, anchors, token };
        return { token, name };
    }

    function sameChat(token) {
        return context && token === context.token && document.visibilityState === 'visible' &&
            document.querySelector('#main') === context.main && context.main.querySelector('header') === context.header &&
            title(context.header) === context.name && context.anchors.some(({ node, id }) =>
                node.isConnected && context.main.contains(node) && node.getAttribute('data-id') === id);
    }

    function paste(token, text) {
        if (typeof text !== 'string' || !text.trim() || text.length > 12000) return { error: 'La respuesta está vacía o es demasiado larga. Usá Copiar respuesta.' };
        if (!sameChat(token)) return { error: 'El chat cambió o no pude verificarlo. Volvé a Leer chat; no se pegó nada.' };
        const editors = Array.from(context.main.querySelectorAll('footer [contenteditable="true"][role="textbox"]'))
            .filter(node => node.getClientRects().length && !node.closest('[hidden], [aria-hidden="true"]'));
        if (editors.length !== 1 || context.main.querySelector('[role="dialog"], [data-testid="media-preview"]')) {
            return { error: 'No encontré un único cuadro de mensaje disponible. Usá Copiar respuesta.' };
        }
        const editor = editors[0];
        const occupied = () => clean(editor.innerText || editor.textContent) || editor.querySelector('img, video, audio, [data-lexical-decorator]');
        if (occupied()) return { error: 'Ya hay un borrador en WhatsApp. No lo reemplacé.' };
        if (typeof document.execCommand !== 'function') return { error: 'Este navegador no permite insertar el texto. Usá Copiar respuesta.' };
        editor.focus();
        if (!sameChat(token) || occupied()) return { error: 'Cambió el chat o el borrador. No se pegó nada.' };
        const selection = window.getSelection();
        if (!selection) return { error: 'No pude enfocar el mensaje. Usá Copiar respuesta.' };
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
        // Use the browser's editing operation so WhatsApp can process its normal
        // input event and undo stack. Never simulate Enter/click Send or set HTML.
        // Insert explicit soft line breaks: a single multiline insertText can be
        // flattened by WhatsApp's editor. These are editing commands, not Enter.
        for (const [index, line] of text.replace(/\r\n/g, '\n').split('\n').entries()) {
            if (index && !document.execCommand('insertLineBreak', false)) return { error: 'No pude conservar los saltos de línea. Revisá el borrador; no se envió nada.' };
            if (line) document.execCommand('insertText', false, line);
        }
        if (clean(editor.innerText || editor.textContent) !== clean(text)) {
            return { error: 'No pude confirmar el pegado completo. Revisá el borrador; no vuelvas a pegar sin comprobarlo.' };
        }
        return { ok: true, message: 'Texto pegado, sin enviar. Revisalo y enviá vos desde WhatsApp.' };
    }

    window.MBIAWhatsAppComposer = { capture, paste };
})();
