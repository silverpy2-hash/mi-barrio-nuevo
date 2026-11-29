// Local-first interpretation for Mi Barrio IA management commands.
// Never reads WhatsApp, never executes anything: it only produces validated intents.
export const TIPOS_OPERACION = Object.freeze([
    'cobrar', 'preparacion', 'en_camino', 'entregado', 'entregado_cobrado',
    'cancelar', 'ticket', 'comanda', 'consultar_activos', 'consultar_pendientes', 'consultar_deuda',
]);
export const METODOS_PAGO = Object.freeze(['efectivo', 'transferencia', 'pos']);

export function normalizar(texto) {
    return String(texto || '').toLowerCase().normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim()
        .replace(/\bcobra\b|\bcobrar\b|\bcobrado\b|\bcobral\b/g, 'cobrar')
        .replace(/\bpaga\b|\bpagar\b|\bpagado\b/g, 'pagar')
        .replace(/\bcanselar\b|\banular\b/g, 'cancelar')
        .replace(/\bpreparasion\b/g, 'preparacion')
        .replace(/\btransferensia\b|\btraferencia\b|\btrasferencia\b/g, 'transferencia')
        .replace(/\befectibo\b|\befetivo\b/g, 'efectivo')
        .replace(/\btiket\b|\btiquet\b/g, 'ticket')
        .replace(/\brecivo\b|\bfactura\b/g, 'ticket')
        .replace(/\bentregue\b|\bentregar\b|\bentregui\b/g, 'entregado');
}

const estado = p => String(p?.estado || 'nuevo');
const tipo = p => String(p?.tipo || '').toLowerCase();
const mesa = p => Number(p?.mesa) > 0 ? Number(p.mesa) : null;
const numero = p => Number(p?.numero) > 0 ? Number(p.numero) : null;
const nombre = p => String(p?.cliente?.nombre || p?.cliente || '');
const unicos = values => [...new Set(values.filter(Boolean))];

// "pedido 54", "pedido nr 54", "pedid nro. 54", "n° 54", "#54".
const REF_NUMERO = /(?:pedidos?|pedid[oa]?|orden|ord\.?|n[°º]|nro\.?|nr\.?|numero|num\.?)\s*#?\s*(\d+)|#\s*(\d+)/g;

export function resolverIds(texto, pedidos = []) {
    const t = normalizar(texto);
    const lista = (Array.isArray(pedidos) ? pedidos : []).filter(p => p?.id && estado(p) !== 'archivado');
    const match = (ids) => unicos(ids);

    const numeros = unicos([...t.matchAll(REF_NUMERO)]
        .map(m => Number(m[1] || m[2])).filter(Boolean));
    if (numeros.length) {
        const ids = match(lista.filter(p => numeros.includes(numero(p))).map(p => p.id));
        // An explicit missing/ambiguous number must not fall back to a table/name.
        return numeros.every(n => lista.filter(p => numero(p) === n).length === 1) ? ids : [];
    }

    const mesas = unicos([...t.matchAll(/mesa\s*(\d+)/g)].map(m => Number(m[1])).filter(Boolean));
    if (mesas.length) {
        const ids = match(lista.filter(p => mesas.includes(mesa(p))).map(p => p.id));
        return mesas.every(n => lista.some(p => mesa(p) === n)) ? ids : [];
    }

    if (/todas las mesas|todos las mesas|todos los pedidos locales/.test(t)) {
        return match(lista.filter(p => tipo(p) === 'local' || mesa(p)).map(p => p.id));
    }
    if (/todos los deliverys|todos los delivery|todos delivery|todos los deliveries/.test(t)) {
        return match(lista.filter(p => tipo(p) === 'delivery').map(p => p.id));
    }

    const telefono = (t.match(/\d{6,}/) || [])[0];
    if (telefono) {
        const ids = match(lista.filter(p => String(p.cliente?.celular || '').replace(/\D/g, '').includes(telefono)).map(p => p.id));
        return ids;
    }

    const porNombre = lista.filter(p => {
        const n = normalizar(nombre(p));
        return n.length >= 3 && (' ' + t.replace(/[^a-z0-9 ]/g, ' ') + ' ').includes(' ' + n + ' ');
    });
    // Distinct names matching the same phrase are ambiguous: let Claude ask.
    if (new Set(porNombre.map(p => normalizar(nombre(p)))).size > 1) return [];
    return match(porNombre.map(p => p.id));
}

function detectarMetodo(t) {
    if (/\bpos\b|terminal|tarjeta/.test(t)) return 'pos';
    if (/transferencia/.test(t)) return 'transferencia';
    // Cash is the default: never ask again when the method was not dictated.
    return 'efectivo';
}

// Un número solo es una orden de cobro directa: "54", "#54", "pedido nr 54",
// "54 transferencia", "nro 54 en efectivo". El medio omitido es efectivo.
const COBRO_NUMERO = /^(?:(?:pedidos?|pedid[oa]?|orden|ord\.?)\s*)?(?:(?:n[°º]|nro\.?|nr\.?|numero|num\.?)\s*)?#?\s*(\d{1,6})\.?(?:\s+(.*))?$/;
const METODO_SUELTO = /^(?:en\s+|por\s+)?(?:efectivo|transferencia|pos|tarjeta|terminal)$/;

function cobroPorNumero(t) {
    const limpio = String(t).replace(/[,;]+/g, ' ').replace(/\s+/g, ' ').trim();
    const m = limpio.match(COBRO_NUMERO);
    if (!m) return null;
    const resto = String(m[2] || '').trim();
    if (resto && !METODO_SUELTO.test(resto)) return null;
    return { numero: Number(m[1]), metodo: detectarMetodo(resto) };
}

// Returns { operaciones } for direct execution, { pregunta } only when the
// target order cannot be identified, or null when Claude must interpret it.
export function parseOperacionesLocal(mensaje, pedidos = []) {
    const t = normalizar(mensaje);
    if (!t) return null;
    // Product/new-order instructions belong to the draft flow, not existing-order mutations.
    if (/\b(?:pizza|pizzas|bebidas|nuevo pedido|crear pedido)\b/.test(t)) return null;
    // Negated instructions are never permission to change an order, locally or via fallback.
    if (/\b(?:no|nunca|sin)\b.*\b(?:cobrar|pagar|cancelar|entregado|preparacion|camino|imprimir)\b/.test(t) && !/\bsin cobrar\b/.test(t)) {
        return { pregunta: 'No ejecuté cambios: la instrucción contiene una negación.' };
    }
    // El número solo (con o sin medio de pago) cobra ese pedido, sin diálogo.
    const porNumero = cobroPorNumero(t);
    if (porNumero) {
        const idsNumero = resolverIds('pedido ' + porNumero.numero, pedidos);
        return idsNumero.length
            ? { operaciones: [{ tipo: 'cobrar', ids: idsNumero, metodo: porNumero.metodo }] }
            : { pregunta: 'No encontré un pedido activo con el número ' + porNumero.numero + '.' };
    }
    const ids = resolverIds(t, pedidos);
    const deuda = /cuanto debe|deuda|debe la mesa|debe el cliente/.test(t);
    const pendientes = /pendientes|por cobrar|sin cobrar|falta cobrar/.test(t);
    const activos = /\bactivos\b|pedidos en curso|que pedidos tengo/.test(t);
    const imprimir = /imprimir|imprimime|imprime|reimprim/.test(t);
    const ticket = imprimir && /ticket|recibo|factura/.test(t);
    const comanda = imprimir && /comanda/.test(t);
    const cobrar = /\bcobrar\b|\bpagar\b/.test(t);
    const entregado = /\bentregado\b/.test(t);
    const preparacion = /preparacion/.test(t);
    const enCamino = /en camino|\bcamino\b/.test(t);
    const cancelar = /\bcancelar\b/.test(t);

    if (deuda) {
        return ids.length
            ? { operaciones: [{ tipo: 'consultar_deuda', ids }] }
            : { pregunta: '¿De qué mesa o cliente querés saber la deuda?' };
    }
    if (pendientes) return { operaciones: [{ tipo: 'consultar_pendientes', ids: [] }] };
    if (activos) return { operaciones: [{ tipo: 'consultar_activos', ids: [] }] };
    if (ticket || comanda) {
        return ids.length
            ? { operaciones: [{ tipo: ticket ? 'ticket' : 'comanda', ids }] }
            : { pregunta: '¿De qué pedido, mesa o cliente?' };
    }

    const estados = [entregado, preparacion, enCamino, cancelar].filter(Boolean).length;
    if (cobrar && entregado && [...t.matchAll(/(?:mesa|pedido|orden)\s*#?\d+/g)].length > 1) {
        return { pregunta: 'Indicá una sola operación por instrucción.' };
    }
    if (!ids.length) {
        return (cobrar || cancelar || preparacion || enCamino || entregado)
            ? { pregunta: '¿De qué pedido, mesa o cliente?' }
            : null;
    }
    if (estados > (cobrar && entregado ? 1 : cobrar ? 0 : 1)) {
        return { pregunta: 'Indicá una sola operación por instrucción.' };
    }

    const metodo = detectarMetodo(t);
    if (cobrar && entregado) {
        return { operaciones: [{ tipo: 'entregado_cobrado', ids, metodo }] };
    }
    if (cobrar) {
        return { operaciones: [{ tipo: 'cobrar', ids, metodo }] };
    }
    if (cancelar) return { operaciones: [{ tipo: 'cancelar', ids }] };
    if (preparacion) return { operaciones: [{ tipo: 'preparacion', ids }] };
    if (enCamino) return { operaciones: [{ tipo: 'en_camino', ids }] };
    if (entregado) return { operaciones: [{ tipo: 'entregado', ids }] };
    return null;
}

// Only a compact, non-PII candidate list ever leaves the browser for Claude.
export function candidatosParaIA(mensaje, pedidos = []) {
    const t = normalizar(mensaje);
    const lista = (Array.isArray(pedidos) ? pedidos : []).filter(p => p?.id && estado(p) !== 'archivado');
    return lista.map(p => {
        let puntos = estado(p) === 'nuevo' || estado(p) === 'preparacion' || estado(p) === 'en_camino' ? 1 : 0;
        if (numero(p) && t.includes('#' + numero(p))) puntos += 6;
        if (mesa(p) && new RegExp('mesa\\s*' + mesa(p) + '\\b').test(t)) puntos += 5;
        const n = normalizar(nombre(p));
        if (n.length >= 3 && t.includes(n)) puntos += 4;
        return { p, puntos };
    }).sort((a, b) => b.puntos - a.puntos).slice(0, 12).map(({ p }) => ({
        id: String(p.id),
        numero: numero(p),
        cliente: nombre(p).slice(0, 80) || null,
        mesa: mesa(p),
        tipo: tipo(p) || null,
        estado: estado(p),
        pagado: p.pagado === true,
        total: Number(p.total) || 0,
    }));
}

export function validarOperacionesIA(operaciones, pedidos = []) {
    if (!Array.isArray(operaciones) || !operaciones.length) return [];
    const idsValidos = new Set(unicos([
        ...pedidos.map(p => p?.id),
        ...pedidos.map(p => p?.numero).filter(Boolean).map(n => String(n)),
    ]));
    const salida = [];
    for (const op of operaciones.slice(0, 25)) {
        if (!op || !TIPOS_OPERACION.includes(op.tipo)) return [];
        const metodo = op.metodo == null
            ? (['cobrar', 'entregado_cobrado'].includes(op.tipo) ? 'efectivo' : null)
            : String(op.metodo);
        if (metodo && !METODOS_PAGO.includes(metodo)) return [];
        const ids = unicos((Array.isArray(op.ids) ? op.ids : [])
            .map(id => String(id || '').replace(/^numero:/, '')).filter(Boolean));
        if (ids.length && !ids.every(id => idsValidos.has(id))) return [];
        salida.push({ tipo: op.tipo, ids, metodo });
    }
    return salida;
}
