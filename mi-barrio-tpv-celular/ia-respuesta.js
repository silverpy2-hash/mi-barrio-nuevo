// Local customer response: uses ONLY the validated, priced draft. Never calls AI.

// Mismo alias que el checkout web (index.html) y que el asistente (server/atencion-ia.js).
export const TRANSFERENCIA = { alias: '5714284', titular: 'Silver Escobar' };

export function crearRespuestaPedido(draft, menu, minutos) {
    if (!draft?.listo || draft.accion !== 'pedido') return '';
    const gs = n => Number(n || 0).toLocaleString('es-PY') + ' Gs';
    const groups = new Map();
    for (const pizza of draft.pizzas) {
        const key = JSON.stringify([pizza.tamano, pizza.sabores, pizza.borde, pizza.precio]);
        if (groups.has(key)) groups.get(key).cantidad++;
        else groups.set(key, { ...pizza, cantidad: 1 });
    }
    const lines = ['🍕 ¡Perfecto! Así queda tu pedido:'];
    for (const pizza of groups.values()) {
        // Full catalog name preserves included promotions (e.g. free mediana).
        const name = menu?.tamanos?.[pizza.tamano]?.nombre || pizza.tamano;
        lines.push(`• ${pizza.cantidad} × ${name}: ${pizza.sabores.join(' / ')}${pizza.borde ? ' · borde relleno' : ''} — ${gs(pizza.precio * pizza.cantidad)}`);
    }
    for (const extra of draft.extras) lines.push(`• ${extra.cantidad} × ${extra.nombre} — ${gs(extra.precioUnitario * extra.cantidad)}`);
    if (draft.descuento > 0) lines.push(`🎁 Descuento${draft.motivo ? ' (' + draft.motivo + ')' : ''}: −${gs(draft.descuento)}`);
    if (draft.tipo === 'delivery') lines.push('🛵 Delivery: ' + gs(draft.envio));
    lines.push(`*Total: ${gs(draft.total)}*`);
    const pagos = { efectivo: 'Efectivo', transferencia: 'Transferencia', pos: 'POS' };
    if (pagos[draft.pago]) lines.push('Pago: ' + pagos[draft.pago]);
    if (draft.pago === 'transferencia') {
        lines.push('Alias ' + TRANSFERENCIA.alias + ' · ' + TRANSFERENCIA.titular);
    }
    const tiempo = Number(minutos);
    const estimado = Number.isFinite(tiempo) && tiempo > 0 ? Math.round(tiempo) : draft.tipo === 'delivery' ? 25 : 10;
    lines.push(draft.tipo === 'delivery'
        ? `⏱️ Te estaría llegando en aproximadamente ${estimado} minutos. 😊`
        : `⏱️ Podés pasar a retirar en aproximadamente ${estimado} minutos. 😊`);
    return lines.join('\n');
}
