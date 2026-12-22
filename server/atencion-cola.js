'use strict';

const { updateWrite } = require('./ycloud.js');
const COLA = 'atencion_cola';
const CONTROL = 'atencion_control/turno';
const AGRUPAR_MS = 2500;
const LEASE_MS = 5 * 60 * 1000;

function encolarWrite(fb, conversacionId, revision, nowMs) {
    const fields = { conversacionId, revision, pendiente: true };
    // Do not replace other fields: receiving another message invalidates the
    // captured revision, but never resets an in-flight delivery reservation.
    return updateWrite(fb, `${COLA}/${conversacionId}`, fields, {
        mask: Object.keys(fields),
        transforms: [{ fieldPath: 'disponibleEn', maximum: { integerValue: String(nowMs + AGRUPAR_MS) } }],
    });
}

module.exports = { COLA, CONTROL, AGRUPAR_MS, LEASE_MS, encolarWrite };
