// Local customer response: uses ONLY the validated, priced draft. Never calls AI.
export function crearRespuestaPedido(draft, menu, minutos) {
    if (!draft?.listo || draft.accion !== 'pedido') return '';
    const gs = n => Number(n || 0).toLocaleString('es-PY') + ' Gs';
    const groups = new Map();
    for (const pizza of draft.pizzas) {
        const key = JSON.stringify([pizza.tamano, pizza.sabores, pizza.borde, pizza.precio]);
        if (groups.has(key)) groups.get(key).cantidad++;
        else groups.set(key, { ...pizza, cantidad: 1 });
    }
    const lines = ['Tu pedido:'];
    for (const pizza of groups.values()) {
        // Full catalog name preserves included promotions (e.g. free mediana).
        const name = menu?.tamanos?.[pizza.tamano]?.nombre || pizza.tamano;
        lines.push(`• ${pizza.cantidad} × ${name}: ${pizza.sabores.join(' / ')}${pizza.borde ? ' · borde relleno' : ''} — ${gs(pizza.precio * pizza.cantidad)}`);
    }
    for (const extra of draft.extras) lines.push(`• ${extra.cantidad} × ${extra.nombre} — ${gs(extra.precioUnitario * extra.cantidad)}`);
    lines.push('', draft.tipo === 'delivery' ? 'Modalidad: Delivery' : draft.tipo === 'local' ? `Modalidad: Local${draft.mesa ? ' · Mesa ' + draft.mesa : ''}` : 'Modalidad: Retiro');
    lines.push('Subtotal: ' + gs(draft.sub));
    if (draft.descuento > 0) lines.push(`Descuento${draft.motivo ? ' (' + draft.motivo + ')' : ''}: −${gs(draft.descuento)}`);
    if (draft.tipo === 'delivery') lines.push('Delivery: ' + gs(draft.envio));
    lines.push('Total: ' + gs(draft.total));
    const pagos = { efectivo: 'Efectivo', transferencia: 'Transferencia', pos: 'POS' };
    lines.push('Pago: ' + (pagos[draft.pago] || 'Pendiente de cobro'));
    const tiempo = Number(minutos);
    if (Number.isFinite(tiempo) && tiempo > 0) lines.push(`Tiempo estimado: aproximadamente ${Math.round(tiempo)} minutos.`);
    if (draft.cliente?.notas) lines.push('Observaciones: ' + draft.cliente.notas);
    return lines.join('\n');
}
