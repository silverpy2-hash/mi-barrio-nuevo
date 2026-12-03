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
        .replace(/\bcobra\b|\bcobrar\b|\bcobrado\b|\bcobral\b|\bcobral[ea]s?\b|\bcobralo\b|\bcobralos\b/g, 'cobrar')
        .replace(/\bpaga\b|\bpagar\b|\bpagado\b|\bpagal[ea]s?\b|\bpagalo\b/g, 'pagar')
        .replace(/\bcanselar\b|\banular\b|\bcancela\b|\bcancelal[oa]s?\b/g, 'cancelar')
        .replace(/\bpreparasion\b|\bpasal[oa]s?\b/g, 'preparacion')
        .replace(/\bmandal[oa]s?\b/g, 'en camino')
        .replace(/\btransferensia\b|\btraferencia\b|\btrasferencia\b/g, 'transferencia')
        .replace(/\befectibo\b|\befetivo\b/g, 'efectivo')
        .replace(/\btiket\b|\btiquet\b/g, 'ticket')
        .replace(/\brecivo\b|\bfactura\b/g, 'ticket')
        .replace(/\bentregue\b|\bentregar\b|\bentregui\b|\bentrega\b|\bentregal[oa]s?\b/g, 'entregado');
}

const estado = p => String(p?.estado || 'nuevo');
const tipo = p => String(p?.tipo || '').toLowerCase();
const mesa = p => Number(p?.mesa) > 0 ? Number(p.mesa) : null;
const numero = p => Number(p?.numero) > 0 ? Number(p.numero) : null;
const nombre = p => String(p?.cliente?.nombre || p?.cliente || '');
const unicos = values => [...new Set(values.filter(Boolean))];

// 0.8 similarity tolerates one wrong letter in a 5-letter name ("merio" → "mario").
function parentesco(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let diag = prev[0];
        prev[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const temp = prev[j];
            prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
            diag = temp;
        }
    }
    return 1 - prev[b.length] / Math.max(a.length, b.length) >= 0.8;
}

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
    // "a todos", "todos" (sin delivery) → todas las mesas/locales.
    if (/a todos\b|^todos\b/.test(t) && !/delivery/.test(t)) {
        return match(lista.filter(p => tipo(p) === 'local' || mesa(p)).map(p => p.id));
    }
    if (/todos los deliverys|todos los delivery|todos delivery|todos los deliveries/.test(t)) {
        return match(lista.filter(p => tipo(p) === 'delivery').map(p => p.id));
    }

    // Phone references must precede loose order numbers (0981 123456 is not order 981).
    const telefonoCompleto = (t.match(/\+?\d[\d\s().-]{5,}\d/) || [])[0]?.replace(/\D/g, '');
    if (telefonoCompleto && telefonoCompleto.length >= 7 && telefonoCompleto.length <= 15) {
        const normal = value => String(value || '').replace(/\D/g, '').replace(/^595/, '').replace(/^0/, '');
        return match(lista.filter(p => normal(p.cliente?.celular) === normal(telefonoCompleto) ||
            String(p.cliente?.celular || '').replace(/\D/g, '').includes(telefonoCompleto)).map(p => p.id));
    }

    // Número suelto con verbo: "cobrar el 25", "comanda 54", "entregá el 26".
    // Solo 1-4 dígitos: los importes y los teléfonos quedan afuera.
    const sueltos = unicos([...t.matchAll(/(?:^|[\s#])(\d{1,4})(?=\s|$|\.)/g)]
        .map(m => Number(m[1])).filter(Boolean));
    if (sueltos.length) {
        const ids = match(lista.filter(p => sueltos.includes(numero(p))).map(p => p.id));
        return sueltos.every(n => lista.filter(p => numero(p) === n).length === 1) ? ids : [];
    }

    const telefono = (t.match(/\d{6,}/) || [])[0];
    if (telefono) {
        const ids = match(lista.filter(p => String(p.cliente?.celular || '').replace(/\D/g, '').includes(telefono)).map(p => p.id));
        return ids;
    }

    // Saved names may carry the order number ("Mario 34"). Ignore digits on both
    // sides so "mario" and "mario34" find that client; digits are never an order
    // reference here, the number/phone checks already ran above. Typos are
    // accepted at 80% similarity, as requested for dictated names.
    const soloNombre = value => normalizar(value).replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim();
    const tNombre = ' ' + t.replace(/[^a-z0-9 ]/g, ' ').replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
    const palabras = tNombre.trim().split(' ').filter(Boolean);
    const porNombre = lista.filter(p => {
        const partes = soloNombre(nombre(p)).split(' ').filter(Boolean);
        const clave = partes.join('');
        if (clave.length < 3) return false;
        if (tNombre.includes(' ' + partes.join(' ') + ' ')) return true;
        for (let i = 0; i + partes.length <= palabras.length; i++) {
            if (parentesco(palabras.slice(i, i + partes.length).join(''), clave)) return true;
        }
        return false;
    });
    // Distinct names matching the same phrase are ambiguous: let Claude ask.
    if (new Set(porNombre.map(p => soloNombre(nombre(p)))).size > 1) return [];
    return match(porNombre.map(p => p.id));
}

function detectarMetodo(t) {
    if (/\bpos\b|terminal|tarjeta|debito|credito/.test(t)) return 'pos';
    if (/transferencia/.test(t)) return 'transferencia';
    // Cash is the default: never ask again when the method was not dictated.
    return 'efectivo';
}

// Un número solo es una orden de cobro directa: "54", "#54", "pedido nr 54",
// "54 transferencia", "nro 54 en efectivo". El medio omitido es efectivo.
const COBRO_NUMERO = /^(?:(?:pedidos?|pedid[oa]?|orden|ord\.?)\s*)?(?:(?:n[°º]|nro\.?|nr\.?|numero|num\.?)\s*)?#?\s*(\d{1,6})\.?(?:\s+(.*))?$/;
const METODO_SUELTO = /^(?:en\s+|por\s+|con\s+)?(?:efectivo|transferencia|pos|tarjeta|terminal|debito|credito)$/;
const METODO_FINAL = /(?:\s+(?:en|por|con)\s+(?:efectivo|transferencia|pos|tarjeta|terminal|debito|credito)|\s+(?:efectivo|transferencia|pos|tarjeta|terminal|debito|credito))$/;

// Dictado por palabras: "cincuenta y cuatro" → 54. Solo se usa cuando el mensaje
// completo es un número (con o sin medio de pago), nunca dentro de otra frase.
const PALABRAS_UNIDAD = {
    cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6,
    siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14,
    quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20,
    veintiuno: 21, veintiun: 21, veintiuna: 21, veintidos: 22, veintitres: 23,
    veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27, veintiocho: 28,
    veintinueve: 29,
};
const PALABRAS_DECENA = {
    treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
};
const PALABRAS_CENTENA = {
    cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300,
    cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600,
    seiscientas: 600, setecientos: 700, setecientas: 700, ochocientos: 800, ochocientas: 800,
    novecientos: 900, novecientas: 900,
};

function numeroEnPalabras(texto) {
    const palabras = String(texto || '').split(/\s+/).filter(w => w && w !== 'y');
    if (!palabras.length || palabras.length > 4) return null;
    let total = 0;
    for (const palabra of palabras) {
        const valor = PALABRAS_CENTENA[palabra] ?? PALABRAS_DECENA[palabra] ?? PALABRAS_UNIDAD[palabra];
        if (valor === undefined) return null;
        total += valor;
    }
    return total > 0 && total <= 999 ? total : null;
}

function cobroPorNumero(t) {
    const limpio = String(t).replace(/[,;]+/g, ' ').replace(/\s+/g, ' ').trim();
    const m = limpio.match(COBRO_NUMERO);
    if (m) {
        const resto = String(m[2] || '').trim();
        if (resto && !METODO_SUELTO.test(resto)) return null;
        return { numero: Number(m[1]), metodo: detectarMetodo(resto) };
    }
    // "cincuenta y cuatro", "pedido cincuenta y cuatro transferencia".
    let base = limpio.replace(/^(?:pedidos?|pedid[oa]?|orden|ord\.?|n[°º]|nro\.?|nr\.?|numero|num\.?)\s+/, '');
    let metodo = '';
    const final = base.match(METODO_FINAL);
    if (final) { metodo = final[0]; base = base.slice(0, final.index).trim(); }
    const numero = numeroEnPalabras(base);
    return numero ? { numero, metodo: detectarMetodo(metodo) } : null;
}

const UNA_SOLA = 'Indicá una sola operación por instrucción.';

// Core: one instruction → one intent. The exported wrapper may split two
// explicit actions; this function never does.
function parseLocal(mensaje, pedidos = []) {
    const t = normalizar(mensaje);
    if (!t) return null;
    // Product/new-order instructions belong to the draft flow, not existing-order mutations.
    if (/\b(?:pizza|pizzas|bebidas|nuevo pedido|crear pedido)\b/.test(t)) return null;
    // Negated instructions are never permission to change an order, locally or via fallback.
    if (/\b(?:no|nunca|sin)\b.*\b(?:cobrar|pagar|cancelar|entregado|preparacion|camino|imprimir|cocina|ticket|comanda)\b/.test(t) && !/\bsin cobrar\b/.test(t)) {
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
    const pendientes = /pendientes?|por cobrar|sin cobrar|falta cobrar|a cobrar/.test(t);
    const activos = /\bactivos?\b|pedidos en curso|que pedidos tengo/.test(t);
    const imprimir = /imprim/.test(t);
    // "comanda 54" / "ticket 54" ya imprimen sin decir "imprimir" cuando hay objetivo.
    const ticket = /ticket/.test(t) && (imprimir || ids.length > 0);
    const comanda = /comanda/.test(t) && (imprimir || ids.length > 0);
    const cobrar = /\bcobrar\b|\bpagar\b|\bya (?:lo |les |me )?pag|\bya esta pag/.test(t);
    const entregado = /\bentregado\b/.test(t);
    const preparacion = /preparacion|\bcocina\b/.test(t);
    const enCamino = /en camino|\bcamino\b|despach|en la calle/.test(t);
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
        return { pregunta: UNA_SOLA };
    }
    // "cobrar el 25 y entregar el 26" son dos acciones: nunca un entregado_cobrado
    // sobre los dos pedidos. El divisor las separa; si no puede, se pregunta.
    const partesCobro = dividirInstrucciones(t);
    if (cobrar && entregado && ids.length > 1 && partesCobro.length > 1
        && partesCobro.every(parte => resolverIds(parte, pedidos).length)) {
        return { pregunta: UNA_SOLA };
    }
    if (!ids.length) {
        return (cobrar || cancelar || preparacion || enCamino || entregado)
            ? { pregunta: '¿De qué pedido, mesa o cliente?' }
            : null;
    }
    if (estados > (cobrar && entregado ? 1 : cobrar ? 0 : 1)) {
        return { pregunta: UNA_SOLA };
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

// Connectors that join two different actions: "y", ",", ";". The lookahead keeps
// "cobrar el 25 y el 26" (same action, two orders) in one piece.
function dividirInstrucciones(mensaje) {
    return String(mensaje || '')
        .split(/\s*(?:[,;]|\by\b(?=\s+(?:tambien\s+)?(?:cobr|pag|cancel|prepar|entreg|mand|pas|pon|marc|despach|cocina|en\s+camino|imprim|ticket|comanda)))\s*/i)
        .map(parte => parte.trim())
        .filter(Boolean);
}

// Returns { operaciones } for direct execution, { pregunta } only when the
// target order cannot be identified, or null when Claude must interpret it.
export function parseOperacionesLocal(mensaje, pedidos = []) {
    const t = normalizar(mensaje);
    const resumen = /\b(?:ticket resumido|(?:sacar|saca|sacame)\s+(?:el\s+)?resumen|resumen|copiar (?:el )?pedido|pasar (?:el )?pedido)\b/;
    if (resumen.test(t)) {
        // Summary commands stay local even if ambiguous or invalid. No Claude fallback.
        if (/\b(?:no|nunca|sin)\b/.test(t)) return { pregunta: 'No ejecuté cambios: la instrucción contiene una negación.' };
        const ids = resolverIds(t, pedidos);
        if (ids.length !== 1) return { pregunta: ids.length > 1
            ? 'Hay varios pedidos coincidentes. Indicá el número del pedido.'
            : '¿De qué pedido, nombre, teléfono o mesa querés el resumen?' };
        const resto = t.replace(resumen, ' ').trim();
        const acciones = /\b(?:cobrar|pagar|entregado|camino|preparacion|cancelar|ticket|comanda|imprimir)\b/.test(resto);
        if (acciones) {
            const previa = parseLocal(resto, pedidos);
            if (!previa?.operaciones?.length || previa.operaciones.some(op =>
                !['cobrar', 'entregado', 'entregado_cobrado', 'en_camino'].includes(op.tipo) ||
                op.ids.length !== 1 || op.ids[0] !== ids[0])) {
                return { pregunta: previa?.pregunta || 'Indicá cobrar, entregar o en camino junto al número del pedido y resumen.' };
            }
            return { operaciones: [...previa.operaciones, { tipo: 'resumen', ids }] };
        }
        return { operaciones: [{ tipo: 'resumen', ids }] };
    }
    const directo = parseLocal(mensaje, pedidos);
    if (!directo || directo.pregunta !== UNA_SOLA) return directo;
    // Dos acciones explícitas en una frase: "cobra el 25 y manda el 26 a cocina".
    // Solo se ejecuta si CADA parte se resuelve sola; si no, queda la pregunta.
    const partes = dividirInstrucciones(mensaje);
    if (partes.length < 2 || partes.length > 3) return directo;
    const operaciones = [];
    for (const parte of partes) {
        const r = parseLocal(parte, pedidos);
        if (!r || !Array.isArray(r.operaciones) || !r.operaciones.length) return directo;
        for (const op of r.operaciones) {
            if (!operaciones.some(o => o.tipo === op.tipo && o.ids.join() === op.ids.join())) operaciones.push(op);
        }
    }
    return operaciones.length ? { operaciones } : directo;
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
