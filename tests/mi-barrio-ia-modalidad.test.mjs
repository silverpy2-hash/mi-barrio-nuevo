import test from 'node:test';
import assert from 'node:assert/strict';
import { corregirRetiroConUbicacion, completarClienteWhatsapp, prepararBorrador } from '../mi-barrio-tpv-celular/ia.js';

const mapa = 'https://maps.google.com/?q=-25.4702226,-56.0218926';
const raw = () => ({ accion: 'pedido', tipo: 'retiro', cliente: { nombre: 'Cliente', mapa },
    pizzas: [{ tamano: 'grande', sabores: ['Muzza'], cantidad: 1 }], extras: [], entrada: 'nuevo' });
const chat = (...messages) => messages.map(text => 'C:' + JSON.stringify(text)).join('\n') + '\nÚltima ubicación C: ' + mapa;

test('customer delivery request and shared location correct pickup and use existing delivery calculation', async () => {
    const source = raw();
    source.cliente.mapa = null; // also restore the actual customer pin if model omitted it
    const fixed = corregirRetiroConUbicacion(source, chat('Será que me pueden mandar esta pizza grande con borde por favor'));
    assert.equal(fixed.tipo, 'delivery');
    assert.equal(fixed.cliente.mapa, mapa);
    assert.equal(source.tipo, 'retiro', 'does not mutate the source');
    let calls = 0;
    const draft = await prepararBorrador({ raw: fixed,
        menu: { tamanos: { grande: { limite: 2 } }, sabores: { clasico: ['Muzza'] }, extras: [] },
        clientes: [], mesas: [], tramos: [],
        helpers: { nuevoCat: () => 'clasico', nuevoPrecio: () => 60000,
            waNumero: () => '', linkMaps: value => value, ubicacionCliente: () => '',
            coordsDeMaps: () => ({ lat: -25.4702226, lng: -56.0218926 }),
            calcularDelivery: async () => { calls++; return { km: 2, costo: 7000, fuera: false }; } },
    });
    assert.equal(calls, 1);
    assert.equal(draft.tipo, 'delivery');
    assert.equal(draft.envio, 7000);
    assert.equal(draft.total, 67000);
    assert.equal(draft.listo, true);
});

test('business rule: customer pin always means delivery, even when model returned pickup/local', () => {
    for (const text of ['Mejor retiro yo', 'Voy a retirar', 'Paso a buscar', 'Pasamos a buscar',
        'Voy a buscar', 'Para llevar', 'Comemos en el local', 'Sin delivery', 'No quiero delivery']) {
        const source = raw();
        assert.equal(corregirRetiroConUbicacion(source, chat(text)).tipo, 'delivery', text);
    }
    const source = { ...raw(), tipo: 'local' };
    assert.equal(corregirRetiroConUbicacion(source, chat('Mi ubicación')).tipo, 'delivery');
});

test('saved map, local messages, manual requests and invalid map never trigger the correction', () => {
    for (const text of ['Quiero una pizza', 'C:"Quiero una pizza"',
        'L:"Ubicación: ' + mapa + '"', 'C:"Una pizza"\nÚltima ubicación C: https://evil.example/']) {
        const source = raw();
        assert.equal(corregirRetiroConUbicacion(source, text), source);
    }
});

test('a local offer of pickup does not override the customer pin', () => {
    assert.equal(corregirRetiroConUbicacion(raw(), 'L:"Puede retirar en el local"\n' + chat('Me pueden mandar una pizza')).tipo, 'delivery');
});

test('missing phone/name are filled from the selected API conversation, not invented by the model', () => {
    const source = { ...raw(), cliente: { nombre: 'Cliente', celular: null } };
    const result = completarClienteWhatsapp(source, { clienteNombre: 'Contacto API', clienteTelefono: '+595981123456' });
    assert.equal(result.cliente.nombre, 'Contacto API');
    assert.equal(result.cliente.celular, '+595981123456');
    assert.equal(source.cliente.celular, null);
    const explicit = { ...raw(), cliente: { nombre: 'Destinatario', celular: '0981999999' } };
    assert.deepEqual(completarClienteWhatsapp(explicit, { clienteNombre: 'Contacto API', clienteTelefono: '+595981123456' }).cliente, explicit.cliente);
    assert.equal(completarClienteWhatsapp(source, null), source);
});

test('API participant phone reaches the existing local customer lookup and restores the saved customer details', async () => {
    const source = completarClienteWhatsapp({ ...raw(), cliente: { nombre: null, celular: null, mapa: null } },
        { clienteTelefono: '+595981123456' });
    let lookedUp;
    const draft = await prepararBorrador({ raw: source,
        menu: { tamanos: { grande: { limite: 2 } }, sabores: { clasico: ['Muzza'] }, extras: [] },
        clientes: [], mesas: [], tramos: [],
        helpers: { waNumero: value => String(value || '').replace(/\D/g, ''),
            nuevoCat: () => 'clasico', nuevoPrecio: () => 60000,
            linkMaps: value => value || '', coordsDeMaps: () => null,
            buscarFichaCliente: async cliente => {
                lookedUp = cliente.celular;
                return { id: 'ficha', nombre: 'Cliente registrado', celular: '595981123456', direccion: 'Casa conocida' };
            } },
    });
    assert.equal(lookedUp, '+595981123456');
    assert.equal(draft.cliente.nombre, 'Cliente registrado');
    assert.equal(draft.cliente.celular, '595981123456');
    assert.equal(draft.tipo, 'retiro', 'saved contact details never force delivery');
});
