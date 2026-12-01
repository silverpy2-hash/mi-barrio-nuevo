// Read-only sharing adapter. Ticket content and recorded amounts remain authoritative.
export function resumenDesdeTicket(p, html, Parser = globalThis.DOMParser) {
    const doc = new Parser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script, style, .sm').forEach(node => node.remove());
    doc.querySelectorAll('.item .t').forEach((node, index) => {
        const cantidad = Number(p.pizzas?.[index]?.cantidad) || 1;
        node.textContent = `${cantidad}× ${node.textContent.trim()}`;
    });
    const blocks = new Set(['DIV', 'P', 'H1', 'H2', 'LI', 'HR', 'BR']);
    const plain = node => {
        if (node.nodeType === 3) return node.textContent.replace(/\s+/g, ' ');
        const content = Array.from(node.childNodes).map(plain).join('');
        return blocks.has(node.nodeName) ? '\n' + content + '\n' : content;
    };
    const ticket = plain(doc.body).split('\n').map(line => line.trim()).filter(Boolean).join('\n');
    const lines = ['RESUMEN DEL PEDIDO', ticket, '', 'Cobro: ' + (p.pagado ? 'Cobrado' : 'Pendiente de cobro')];
    const estados = { nuevo: 'Nuevo', preparacion: 'En preparación', en_camino: 'En camino', entregado: 'Entregado', cancelado: 'Cancelado', archivado: 'Archivado' };
    lines.push('Estado: ' + (estados[p.estado] || p.estado || 'Nuevo'));
    if (!p.pago) lines.push('Método de pago: Sin definir');
    else if (!ticket.includes('Pago:')) lines.push('Método de pago: ' + p.pago);
    if (p.mesa) lines.push('Mesa: ' + p.mesa);
    if (p.motivoDescuento && Number(p.descuento) > 0) lines.push('Motivo del descuento: ' + p.motivoDescuento);
    const c = p.cliente || {};
    if (p.tipo !== 'retiro' && p.tipo !== 'local') {
        if (!c.direccion) lines.push('Dirección: Sin dirección registrada');
        if (!c.celular) lines.push('Teléfono: Sin teléfono registrado');
        const lat = Number(c.lat), lng = Number(c.lng);
        const enMensaje = (String(p.mensaje || '').match(/https?:\/\/(?:maps\.google\.com|www\.google\.com\/maps|maps\.app\.goo\.gl|goo\.gl\/maps)[^\s*]*/i) || [])[0];
        const mapa = /^https?:\/\//i.test(c.mapa || '') ? c.mapa
            : (Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng) ? `https://maps.google.com/?q=${lat},${lng}` : enMensaje);
        if (mapa) lines.push('Ubicación: ' + mapa);
        if (!Number(p.costoDelivery)) lines.push('Costo de envío: 0 Gs');
        if (c.referencia && c.referencia !== c.direccion) lines.push('Referencia: ' + c.referencia);
    }
    if (p.observaciones && p.observaciones !== c.notas) lines.push('Observaciones: ' + p.observaciones);
    return lines.join('\n');
}

export function esDispositivoMovil(nav = globalThis.navigator) {
    return nav.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod/i.test(nav.userAgent || '') ||
        (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
}

export async function compartirTextoResumen(texto, { nav = globalThis.navigator, win = globalThis.window, doc = globalThis.document } = {}) {
    if (esDispositivoMovil(nav)) {
        if (typeof nav.share === 'function') {
            try {
                await nav.share({ text: texto });
                return 'compartido';
            } catch (error) {
                if (error?.name === 'AbortError') return 'cancelado';
            }
        }
        // No recipient and no automatic send. Same-tab navigation avoids popup blockers.
        win.location.assign('https://wa.me/?text=' + encodeURIComponent(texto));
        return 'whatsapp';
    }
    try {
        await nav.clipboard.writeText(texto);
        return 'copiado';
    } catch {
        // Older browsers or denied clipboard permission: offer manual copy, never a new tab.
        const active = doc.activeElement;
        const input = doc.createElement('textarea');
        input.value = texto;
        input.readOnly = true;
        input.style.cssText = 'position:fixed;left:-9999px;top:0';
        doc.body.appendChild(input);
        let copied = false;
        try { input.select(); copied = doc.execCommand('copy'); } catch { /* Manual copy below. */ }
        finally { input.remove(); active?.focus(); }
        if (copied) return 'copiado';
        win.prompt('Copiá el resumen del pedido con Ctrl+C:', texto);
        return 'manual';
    }
}
