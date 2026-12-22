// Mi Barrio IA - size interpretation contract tests.
//
// The model interprets the conversation, but these tests pin the pieces the
// TPV controls: the whole current-order conversation reaches the model with
// the real size vocabulary, every catalog size is priced with the live menu,
// and an explicit unavailable size blocks confirmation instead of becoming Grande.

import test from 'node:test';
import assert from 'node:assert/strict';

import { prepararBorrador, construirResumenWhatsApp, buildCatalog } from '../mi-barrio-tpv-celular/ia.js';
import apiHandler from '../api/mi-barrio-ia.js';

const MENU = {
    tamanos: {
        personal: { nombre: 'Pizza Personal (18 cm – 4 porciones)', corto: 'Personal', limite: 1, borde: 5000, precios: { clasico: 20000, especial: 25000, gourmet: 30000 } },
        grande: { nombre: 'Pizza Grande + Mediana muzza gratis', corto: 'Grande', limite: 2, borde: 15000, precios: { clasico: 60000, especial: 75000, gourmet: 90000 } },
        mediano: { nombre: 'Pizza Mediana', corto: 'Mediana', limite: 2, borde: 12000, precios: { clasico: 30000, especial: 40000, gourmet: 50000 } },
        chico: { nombre: 'Pizza Tren Chico', corto: 'Tren Chico', limite: 2, borde: 20000, precios: { clasico: 55000, especial: 65000, gourmet: 75000 } },
        'tren-grande': { nombre: 'Pizza Tren Grande', corto: 'Tren Grande', limite: 3, borde: 30000, precios: { clasico: 75000, especial: 90000, gourmet: 110000 } },
    },
    sabores: {
        clasico: ['Muzza', 'Choclo', 'Palmito', 'Vegetariana', 'Napolitana', 'Jamón', 'Margarita', 'Pollo bbc', 'Ajo & Aceite', 'Queso Paraguay'],
        especial: ['Calabacín', 'Especial', 'Peperonni', 'Carbonara', 'Cuatro Quesos', 'Calabresa', 'Bacon', 'Pollo Cheddar', 'Portuguesa'],
        gourmet: ['Suprema', 'Carnívora', 'Carne Katupiry', 'Pollo Katupiry', 'Mexicana', 'Barbacoa de la Casa', 'Costilla BBC'],
    },
    extras: [],
};

function nuevoCat(sabores) {
    if (sabores.some((flavor) => MENU.sabores.gourmet.includes(flavor))) return 'gourmet';
    if (sabores.some((flavor) => MENU.sabores.especial.includes(flavor))) return 'especial';
    return 'clasico';
}

function nuevoPrecio(tamano, sabores, borde) {
    const size = MENU.tamanos[tamano];
    return size.precios[nuevoCat(sabores)] + (borde ? size.borde : 0);
}

const helpers = {
    nuevoCat, nuevoPrecio,
    waNumero: (value) => String(value || '').replace(/\D/g, ''),
    linkMaps: () => '', coordsDeMaps: () => null, linkDeCoords: () => '', ubicacionCliente: () => '',
};

function rawOrder(overrides = {}) {
    return {
        accion: 'pedido', tipo: 'retiro', mesa: null,
        cliente: { nombre: 'Ana', celular: null, referencia: null, mapa: null, notas: null },
        pizzas: [],
        extras: [], pago: null, entrada: 'nuevo',
        descuento: { tipo: 'ninguno', valor: 0, motivo: null },
        faltantes: [], bloqueantes: [], aclaracion: '',
        ...overrides,
    };
}

function preparar(raw) {
    return prepararBorrador({ raw, menu: MENU, tramos: [], mesas: [], clientes: [], helpers });
}

function chat(messages) {
    let ms = 1000;
    return {
        id: '595981123456',
        mensajes: messages.map(([rol, contenido]) => ({ rol, tipo: 'text', contenido, fechaMs: (ms += 1000) })),
    };
}

test('WhatsApp summary keeps the whole current order and the real size vocabulary', () => {
    const resumen = construirResumenWhatsApp(chat([
        ['cliente', 'Tienen mini pizza?'],
        ['local', 'Sí, la personal es de 1 sabor'],
        ['cliente', '2 quiero'],
        ['cliente', 'Choclo y Napolitana'],
    ]));
    assert.equal(resumen.ok, true);
    const lines = resumen.resumen.split('\n');
    assert.match(lines[0], /mini\/mini pizza\/pizza personal = Personal/);
    assert.match(lines[0], /mediana = Mediana/);
    assert.match(lines[0], /tren chico = Tren Chico/);
    assert.match(lines[0], /tren grande = Tren Grande/);
    assert.match(lines[0], /Analizá toda la conversación del pedido actual/);
    assert.match(lines[0], /C decide productos, cantidades, tamaños y modificaciones; L solo contexto/);
    assert.match(lines[0], /grande por defecto solo si C no mencionó tamaño para ese producto/);
    assert.match(lines[0], /Tamaño explícito inexistente: bloqueante, nunca reemplazar por grande/);
    assert.deepEqual(resumen.resumen.split('\n').slice(1), [
        'C:"Tienen mini pizza?"',
        'L:"Sí, la personal es de 1 sabor"',
        'C:"2 quiero"',
        'C:"Choclo y Napolitana"',
    ]);
    assert.equal(resumen.omitidos, 0);
});

test('case 1: "Tienen mini pizza?", "2 quiero", "Choclo y Napolitana" = 2 Personal (one flavor each)', async () => {
    const draft = await preparar(rawOrder({
        pizzas: [
            { tamano: 'personal', sabores: ['Choclo'], borde: false, cantidad: 1 },
            { tamano: 'personal', sabores: ['Napolitana'], borde: false, cantidad: 1 },
        ],
    }));
    assert.equal(draft.listo, true);
    assert.deepEqual(draft.pizzas.map((p) => [p.tamano, p.sabores, p.precio]), [
        ['personal', ['Choclo'], 20000],
        ['personal', ['Napolitana'], 20000],
    ]);
    assert.equal(draft.total, 40000);
});

test('case 2: "Quiero una pepperoni" = 1 Grande Peperonni', async () => {
    const draft = await preparar(rawOrder({
        pizzas: [{ tamano: 'grande', sabores: ['Peperonni'], borde: false, cantidad: 1 }],
    }));
    assert.equal(draft.listo, true);
    assert.deepEqual(draft.pizzas.map((p) => [p.tamano, p.sabores, p.precio]), [
        ['grande', ['Peperonni'], 75000],
    ]);
});

test('case 3: "Una mediana", "De jamón" = 1 Mediana Jamón', async () => {
    const draft = await preparar(rawOrder({
        pizzas: [{ tamano: 'mediano', sabores: ['Jamón'], borde: false, cantidad: 1 }],
    }));
    assert.equal(draft.listo, true);
    assert.deepEqual(draft.pizzas.map((p) => [p.tamano, p.sabores, p.precio]), [
        ['mediano', ['Jamón'], 30000],
    ]);
});

test('case 4: "Una grande de choclo", "Mejor mediana" = 1 Mediana Choclo', async () => {
    const resumen = construirResumenWhatsApp(chat([
        ['cliente', 'Una grande de choclo'],
        ['cliente', 'Mejor mediana'],
    ]));
    assert.equal(resumen.ok, true);
    assert.match(resumen.resumen, /C:"Una grande de choclo"/);
    assert.match(resumen.resumen, /C:"Mejor mediana"/);
    const draft = await preparar(rawOrder({
        pizzas: [{ tamano: 'mediano', sabores: ['Choclo'], borde: false, cantidad: 1 }],
    }));
    assert.equal(draft.listo, true);
    assert.deepEqual(draft.pizzas.map((p) => [p.tamano, p.sabores, p.precio]), [
        ['mediano', ['Choclo'], 30000],
    ]);
});

test('case 5: "Una personal de jamón y una grande de pepperoni" keeps each size', async () => {
    const draft = await preparar(rawOrder({
        pizzas: [
            { tamano: 'personal', sabores: ['Jamón'], borde: false, cantidad: 1 },
            { tamano: 'grande', sabores: ['Peperonni'], borde: false, cantidad: 1 },
        ],
    }));
    assert.equal(draft.listo, true);
    assert.deepEqual(draft.pizzas.map((p) => [p.tamano, p.sabores, p.precio]), [
        ['personal', ['Jamón'], 20000],
        ['grande', ['Peperonni'], 75000],
    ]);
    assert.equal(draft.total, 95000);
});

test('every catalog size id is valid in the live schema and an unavailable explicit size blocks confirmation', async () => {
    const catalog = buildCatalog(MENU);
    const schema = apiHandler._test.buildSchema(catalog);
    assert.deepEqual(schema.properties.pizzas.items.properties.tamano.enum, ['personal', 'grande', 'mediano', 'chico', 'tren-grande']);
    assert.ok(schema.required.includes('bloqueantes'));
    assert.deepEqual(schema.properties.bloqueantes, { type: 'array', maxItems: 20, items: { type: 'string' } });

    const missing = "Tamaño 'familiar' no existe en el catálogo";
    const raw = rawOrder({
        pizzas: [{ tamano: 'grande', sabores: ['Muzza'], borde: false, cantidad: 1 }],
        bloqueantes: [missing],
    });
    assert.equal(apiHandler._test.validarRespuestaIA(rawOrder({
        pizzas: [], bloqueantes: [missing],
    }), schema), true);
    assert.equal(apiHandler._test.validarRespuestaIA(rawOrder({
        pizzas: [], faltantes: [],
    }), schema), true);

    const draft = await preparar(rawOrder({ bloqueantes: [missing] }));
    assert.equal(draft.listo, false);
    assert.ok(draft.errores.includes(missing));
});

test('tren chico and tren grande keep their own ids and prices', async () => {
    const draft = await preparar(rawOrder({
        pizzas: [
            { tamano: 'chico', sabores: ['Muzza', 'Choclo'], borde: false, cantidad: 1 },
            { tamano: 'tren-grande', sabores: ['Muzza', 'Choclo', 'Jamón'], borde: false, cantidad: 1 },
        ],
    }));
    assert.equal(draft.listo, true);
    assert.deepEqual(draft.pizzas.map((p) => [p.tamano, p.precio]), [
        ['chico', 55000],
        ['tren-grande', 75000],
    ]);
});
