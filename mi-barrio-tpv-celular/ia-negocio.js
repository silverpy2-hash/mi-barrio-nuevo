// Read-only business assistant. No model calls, prices, storage or write APIs.
const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const money = value => Math.round(value || 0).toLocaleString('es-PY') + ' Gs';

export function detectarConsultaNegocio(message, contexto = null) {
    const t = normalize(message);
    const sales = /\b(vendimos|vendido|ventas)\b/.test(t);
    const cash = /\b(como|cuanto|estado|resumen)\b.*\bcaja\b|\bcobros de hoy\b/.test(t);
    const delivery = /\b(falta|faltan|pendiente|pendientes)\b.*\b(entregar|entrega)\b/.test(t);
    const debt = /\bpedidos\b.*\b(sin cobrar|impagos)\b/.test(t);
    const followup = /\b(efectivo|transferencia|pos)\b/.exec(t);
    const isFollowup = followup && /\b(cuanto|cuantos|de eso)\b/.test(t);
    if (!sales && !cash && !delivery && !debt && !isFollowup) return null;
    // Never turn a mixed read/write instruction into either a silent partial read or a write.
    if (/\b(cobrar|cobra|cobrame|cancelar|cancela|cerra|cerrar|marca|marcar|entrega el|entregar pedido)\b/.test(t.replace(/\bsin cobrar\b/g, ''))) return { tipo: 'aclarar' };
    if (/\b(ayer|semana|mes|manana|anteayer)\b|\d{4}-\d{2}-\d{2}/.test(t)) return { tipo: 'periodo' };
    if (sales) return { tipo: 'ventas' };
    if (cash) return { tipo: 'caja' };
    if (delivery) return { tipo: 'entregas' };
    if (debt) return { tipo: 'deuda' };
    return contexto && ['ventas', 'caja'].includes(contexto.tipo)
        ? { tipo: 'efectivo', medio: followup[1] } : { tipo: 'aclarar' };
}

// Injected readers permit deterministic offline tests. All reads must succeed;
// reaching the bound refuses the answer instead of presenting partial totals.
export async function cargarDatosNegocio({ M, leerConfig, leerPagina, menu }) {
    const cfg = await leerConfig();
    if (!cfg || !Number.isInteger(cfg.corte) || cfg.corte < 0 || cfg.corte > 12) throw Error('No se pudo leer la configuración de jornada.');
    const readAll = async name => {
        const rows = []; let cursor = null;
        for (let page = 0; page < 10; page++) {
            const result = await leerPagina(name, cursor);
            rows.push(...result.rows);
            if (!result.more) return rows;
            cursor = result.cursor;
        }
        throw Error('El historial supera el límite de esta consulta. Consultá el informe comercial; no se muestran totales parciales.');
    };
    const [pedidos, ledger] = await Promise.all([readAll('pedidos'), readAll('comercial_pedidos')]);
    const saved = new Map(ledger.map(x => [x.id, x]));
    const records = new Map(ledger.map(x => [x.pedidoId || x.id, x]));
    const advertencias = [];
    for (const p of pedidos) {
        const previous = saved.get(p.id);
        if (p.estado === 'archivado' && !previous?.cierreId) {
            advertencias.push('Hay pedidos archivados antiguos sin detalle comercial: consultá sus cierres originales.');
            records.delete(p.id);
            continue;
        }
        records.set(p.id, M.view(p, previous, cfg, menu));
    }
    return { cfg, records: [...records.values()], pedidos, advertencias: [...new Set(advertencias)] };
}

export async function responderConsultaNegocio(consulta, { M, cargarDatos, now = Date.now(), contexto = null }) {
    if (consulta.tipo === 'aclarar') return { texto: 'Consultá primero ventas de hoy o cómo está la caja. Hacé las consultas y las operaciones por separado.', contexto: null };
    if (consulta.tipo === 'periodo') return { texto: 'Esta primera versión consulta la jornada actual. Para otras fechas usá el informe comercial.', contexto: null };
    const data = await cargarDatos();
    if (!data.cfg || !Number.isInteger(data.cfg.corte)) throw Error('No se pudo leer la configuración de jornada.');
    const jornada = M.day(now, data.cfg.corte);
    const heading = `Jornada ${jornada} · corte ${data.cfg.corte}:00 · ${M.TZ}`;
    const records = data.records;
    const report = M.report(records, [], { desde: jornada, hasta: jornada }, data.cfg);
    const sales = report.registros.filter(p => p.estado === 'entregado');
    const sum = xs => xs.reduce((n, x) => n + x.total, 0);
    let lines = [heading];
    let next = { tipo: consulta.tipo, jornada };
    if (consulta.tipo === 'ventas') {
        lines.push(`Ventas entregadas: ${money(report.netas)} (${report.ventas} pedidos).`,
            `Cobrado de esas ventas: ${money(sum(sales.filter(p => p.pagado)))}`,
            `Pendiente de esas ventas: ${money(sum(sales.filter(p => !p.pagado)))}`,
            'Ventas por jornada de creación del pedido; cobrado no significa que el cobro se haya registrado hoy.');
    } else if (consulta.tipo === 'caja') {
        lines.push(`Cobros registrados: ${money(report.cobrado)}`);
        for (const [key, label] of [['efectivo', 'Efectivo'], ['transferencia', 'Transferencia'], ['pos', 'POS']]) lines.push(`${label}: ${money(report.pagos[key])}`);
        lines.push(`Reembolsos registrados: ${money(report.reembolsos)}`, `Pendiente de pedidos de esta jornada: ${money(report.pendiente)}`,
            'Cobros por fecha de registro, incluidos anticipos. Esto no es un arqueo ni saldo físico: no incluye fondo ni gastos.');
    } else if (consulta.tipo === 'efectivo') {
        if (!contexto || contexto.jornada !== jornada) return { texto: 'Cambió la jornada o falta contexto. Consultá nuevamente ventas de hoy o caja.', contexto: null };
        const medio = consulta.medio || 'efectivo';
        const value = contexto.tipo === 'ventas' ? sum(sales.filter(p => p.pagado && p.pago === medio)) : report.pagos[medio] || 0;
        lines.push(`${medio}: ${money(value)} · ${contexto.tipo === 'ventas' ? 'cobrado de las ventas entregadas de esa jornada' : 'cobros registrados en esa jornada, antes de reembolsos'}.`);
        next = contexto;
    } else {
        const pending = data.pedidos.filter(p => consulta.tipo === 'entregas'
            ? ['nuevo', 'preparacion', 'en_camino'].includes(p.estado)
            : ['nuevo', 'preparacion', 'en_camino', 'entregado'].includes(p.estado) && p.pagado !== true);
        lines.push(`${consulta.tipo === 'entregas' ? 'Pendientes de entregar' : 'Pedidos sin cobrar'}: ${pending.length}. Incluye todas las jornadas abiertas.`,
            `Total: ${money(sum(pending))}`);
        pending.slice(0, 50).forEach(p => lines.push(`#${p.numero || p.id} · ${p.estado} · ${money(p.total)}`));
        if (pending.length > 50) lines.push('Se muestran los primeros 50; el total incluye todos los pedidos pendientes.');
        next = null;
    }
    if (report.cobrosSinFecha) lines.push(`Aviso: ${money(report.cobrosSinFecha)} cobrados sin fecha comprobable; no se asignaron a los cobros de hoy.`);
    lines.push(...data.advertencias);
    return { texto: lines.join('\n'), contexto: next };
}
