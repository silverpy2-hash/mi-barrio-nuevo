# Mi Barrio IA — asistente de pedidos del TPV Celular

Asistente que crea pedidos a partir de una instrucción escrita, dictada o hasta
dos capturas pegadas manualmente con Ctrl+V. Está integrado **solo** en `mi-barrio-tpv-celular/` y
reutiliza el alta manual existente. No modifica caja, estadísticas, inventario,
cocina ni impresión.

## Qué hace

1. El cajero toca el botón flotante **🤖 Mi Barrio IA**.
2. Escribe, dicta (micrófono del teclado / botón 🎤) y/o pega hasta dos capturas
   del pedido con Ctrl+V. Las capturas se reducen y comprimen en el navegador;
   se pueden quitar con la **×** de cada miniatura.
3. La IA interpreta el pedido estructurado (productos, tipo, cliente, pago)
   diferenciando mensajes del cliente de respuestas del local.
4. El TPV **valida contra el menú vivo** y calcula precios, descuentos y delivery
   con las mismas funciones del alta manual.
5. Se muestra el pedido completo y el total. Nada se guarda hasta tocar
   **✅ Confirmar pedido**.
6. Con el pedido validado se genera localmente una **Respuesta al cliente**
   editable: productos, cantidades, sabores, bordes, extras, descuentos,
   delivery, total real y tiempo estimado (10 min retiro, 25 min delivery,
   modificable). **Copiar respuesta** copia el texto; no envía mensajes ni
   consulta de nuevo a Claude.
7. Al confirmar se usa `guardarNuevo()`: numeración, memoria de clientes,
   snapshot comercial y comanda siguen exactamente el flujo actual. Aparece
   **Pedido confirmado** y la respuesta se conserva hasta tocar **Limpiar**.

## Gestión de pedidos (1.0.5)

Desde el mismo campo se pueden ejecutar órdenes sobre pedidos existentes, sin
confirmación adicional cuando la instrucción es clara: cobrar, preparación, en
camino, entregado, entregado y cobrado, cancelar, consultar activos/pendientes/
deuda, ticket y comanda. Ejemplos: «Cobrar mesa 1», «Cobrar pedido 37
transferencia», «Luján cobrar», «Mesa 2 entregar», «Luján en camino»,
«Cancelar pedido 37». **El número del pedido solo también cobra**: «54», «#54»,
«pedido nr 54» o «nro. 54» cobran ese pedido sin diálogo; «54 transferencia»,
«54 en efectivo» o «54 pos» usan el medio indicado. El medio de pago omitido o
escrito con errores («traferencia», «trasferencia», «efetivo») se resuelve
localmente: por defecto efectivo; si se indica transferencia o POS, se usa el
indicado. Solo se pregunta si no se puede identificar el pedido con seguridad.

**Nuevas formas de hablar (resueltas al instante, sin IA):**
- Verbos de mostrador: «cobrales a Luján», «pagalo a Paola», «entregalo a mesa 2»,
  «pasalo a cocina el 26», «mandalo a la calle», «cancelalo».
- Números dictados: «cincuenta y cuatro», «veinticinco transferencia», «pedido veintisiete».
- Número suelto con verbo: «cobrar el 25», «comanda 54», «entregá el 26», «ticket 27».
- Grupos: «cobralos a todos» (cobra todos los locales), «todas las mesas en camino».
- Dos acciones en una frase: «cobra el 25 y manda el 26 a cocina» (cada una resuelve su pedido).
  Si las dos son sobre el mismo pedido («cobrar 25 y entregar 25») se fusionan en `entregado_cobrado`.

Las órdenes simples se resuelven en el navegador (`ia-operaciones.js`) sin
consultar ni consumir tokens. Las ambiguas se envían a Claude con una lista
compacta de hasta 12 pedidos (id, número, cliente, mesa, tipo, estado, pagado y
total; **sin teléfonos ni direcciones**). La ejecución usa las mismas
transacciones y transiciones del TPV: `buildPaymentPlan` revalida el documento
fresco para evitar cobros duplicados y el alta de un cobro deja
`ticketImpreso: false` para que la PC principal reclame e imprima el ticket.
La impresión local sigue desactivada en celular/extensión; las comandas se
piden con `comandaImpresa: false`. La respuesta se muestra en una sola línea
breve, por ejemplo `✅ Mesa 1 cobrada en efectivo.`; si falla, se muestra una
sola vez el motivo. El campo de instrucciones se limpia solo tras una operación
exitosa.

El cobro mueve el pedido directamente a `entregado`, sea cual sea su tipo
(`delivery`, `retiro`, `local`) y su estado abierto previo (`nuevo`,
`preparacion`, `en_camino` o `entregado`). Cancelados, archivados, ya cobrados o
cerrados en caja se rechazan sin escribir. La transacción del pago escribe solo
las claves del cobro manual (`pago`, `pagado`, `recibido`, `vuelto`, `estado`,
`cobradoEn`). La marca `ticketImpreso: false`
para la impresión remota se escribe **después** y best-effort, igual que el
cobro manual: si las reglas no aceptan ese campo, el cobro ya quedó registrado y
la PC principal puede reimprimirlo desde el panel. `reglas_firestore (2).txt`
incluye la regla explícita `esAdminCobro()` (solo administrador, pedido abierto,
medio de pago válido, estado que no retrocede y claves acotadas) que cubre pago
y marca de ticket; hay que publicarla en la consola de Firebase para que aplique.
Si aparece `Missing or insufficient permissions`, se informa en una sola línea y
no se escribió el cobro.

Las nuevas altas IA dejan `comandaImpresa: false` explícito. El panel principal
con **Auto ON** recupera esa comanda pendiente incluso al abrirse o al activar
Auto, y reclama `comandaImpresa: true` con la transacción existente antes de
imprimir. No se cambia `origen: panel` ni se activa impresión local en el TPV
celular/extensión. No se vuelven a imprimir pedidos históricos sin esa marca.

Si la IA falla, el botón no aparece o el endpoint no responde, el alta manual
sigue funcionando igual. `ia.js` se carga con `import()` diferido.

## Privacidad y seguridad

- Las claves de OpenAI y Anthropic **nunca** llegan al navegador: viven en
  variables de entorno de Vercel.
- Cada consulta exige un **ID token de Firebase** y el endpoint verifica con
  Identity Toolkit que `localId === TPV_ADMIN_UID`.
- Solo se aceptan peticiones del mismo origen (o de `IA_ALLOWED_ORIGINS`).
- El navegador envía únicamente:
  - el catálogo compacto (ids, nombres, límites; **sin precios**),
  - el borrador actual (**sin el teléfono guardado del cliente**),
  - la última instrucción, las mesas disponibles, hasta 12 pedidos compactos
    (sin teléfonos ni direcciones) y hasta dos imágenes JPEG comprimidas
    (máx. 600 KB cada una), que no se guardan en el servidor.
- **Nunca** se envía la base de clientes ni el historial de conversación. Las
  capturas las pega manualmente el cajero; no se accede a WhatsApp ni al
  portapapeles sin una acción explícita.
- El servidor registra en logs de Vercel el uid, proveedor, modelo, tokens y
  costo; no registra el texto del pedido, datos del cliente ni imágenes.
- Hay límite de tamaño de cuerpo (2 MB), de instrucción (1200 caracteres), de
  dos imágenes por consulta y de consultas por minuto (20 por administrador, en
  memoria del proceso). **Limpiar** descarta texto, capturas, borrador y
  contexto de interpretación sin borrar pedidos registrados ni el contador de
  consumo.

## Configuración en Vercel

Variables obligatorias (comunes):

| Variable | Valor |
|----------|-------|
| `FIREBASE_WEB_API_KEY` | la misma `apiKey` pública del proyecto Firebase (`AIza...`) |
| `TPV_ADMIN_UID` | `e8czOfuF82VqPwNUZjMpOSMHUQo2` |

Variables de proveedor (elegí uno):

### OpenAI

| Variable | Valor |
|----------|-------|
| `IA_PROVIDER` | `openai` (default) |
| `OPENAI_API_KEY` | clave secreta de OpenAI |

### Anthropic (Claude)

| Variable | Valor |
|----------|-------|
| `IA_PROVIDER` | `anthropic` |
| `ANTHROPIC_API_KEY` | clave secreta de Anthropic |

Variables opcionales (ambas):

| Variable | Default OpenAI | Default Anthropic | Uso |
|----------|----------------|-------------------|-----|
| `OPENAI_MODEL` | `gpt-4o-mini` | — | modelo OpenAI |
| `ANTHROPIC_MODEL` | — | `claude-haiku-5-5` | modelo Anthropic |
| `OPENAI_PRICE_INPUT_PER_1M` | tabla interna | — | USD por 1M tokens entrada |
| `OPENAI_PRICE_OUTPUT_PER_1M` | tabla interna | — | USD por 1M tokens salida |
| `ANTHROPIC_PRICE_INPUT_PER_1M` | — | tabla interna | USD por 1M tokens entrada |
| `ANTHROPIC_PRICE_OUTPUT_PER_1M` | — | tabla interna | USD por 1M tokens salida |
| `OPENAI_MAX_OUTPUT_TOKENS` | `700` | — | tope respuesta OpenAI |
| `ANTHROPIC_MAX_OUTPUT_TOKENS` | — | `4096` | tope respuesta Anthropic |
| `IA_ALLOWED_ORIGINS` | vacío | vacío | orígenes extra separados por coma |

El endpoint es `api/mi-barrio-ia.js` y se publica con el resto del sitio en
Vercel. `vercel.json` le da 30 segundos de ejecución. Si el proyecto se sirve
desde otro dominio, cambiá `endpoint` en `mi-barrio-tpv-celular/ia-config.js`.

### Desactivar sin tocar código

En `mi-barrio-tpv-celular/ia-config.js`:

```js
window.MBIA_CONFIG = Object.freeze({ endpoint: '/api/mi-barrio-ia', enabled: false });
```

El botón no se crea y el TPV sigue igual.

## Costo

Cada respuesta incluye `uso.tokensEntrada`, `uso.tokensSalida` y `uso.costoUsd`.
El celular acumula consultas, tokens y costo en `localStorage` y los muestra al
pie del asistente. Si el modelo no está en la tabla de precios, muestra
"costo no configurado" en vez de inventar un número.

El catálogo se envía en cada consulta porque es la fuente de verdad del menú
vigente; es pequeño (tamaños, sabores y extras) y no incluye precios.

### Precios de referencia (USD por 1M tokens)

**OpenAI** (actualizados 2025):
- gpt-4o-mini: entrada 0.15 / salida 0.60
- gpt-4.1-mini: entrada 0.40 / salida 1.60
- gpt-4.1-nano: entrada 0.10 / salida 0.40

**Anthropic** (actualizados 2025):
- claude-haiku-5-5: entrada 0.10 / salida 0.50 (producción)
- claude-3-5-haiku-20241022: entrada 0.25 / salida 1.25
- claude-3-5-sonnet-20241022: entrada 3.00 / salida 15.00
- claude-3-7-sonnet-20250219: entrada 3.00 / salida 15.00
- claude-3-opus-20240229: entrada 15.00 / salida 75.00

## Prueba manual (cuando se autorice publicar)

1. Publicar el sitio con las variables de Vercel cargadas.
2. Entrar al TPV con el correo del administrador.
3. Tocar **🤖 Mi Barrio IA** y probar, en este orden:
   - retiro simple: *"una muzza grande, retiro, efectivo"*;
   - local: *"dos calabresa medianas para la mesa 2"*;
   - delivery con link largo de Google Maps;
   - un sabor inexistente (debe avisar, no inventar);
   - un pedido ya cobrado sin medio de pago (debe pedirlo);
   - una captura pegada con Ctrl+V (y otra; la tercera debe ser rechazada).
4. Verificar que el total del asistente coincide con el del formulario manual y
   que la respuesta editable use ese total y el tiempo estimado correcto.
5. Probar **Copiar respuesta**, cambiar los minutos y confirmar: debe decir
   **Pedido confirmado**, conservar la respuesta y limpiar texto/capturas.
6. Tocar **Limpiar**: debe borrar respuesta, borrador y miniaturas, sin borrar
   pedidos ni reiniciar el contador de consumo.
7. Confirmar un pedido de prueba y comprobar numeración, comanda y cobro normal.
8. Revisar en los logs de Vercel el evento `mi_barrio_ia` con proveedor,
   modelo, tokens y costo.

No se hicieron pedidos reales, llamadas a IA, despliegues ni cambios de
reglas de Firestore durante la implementación.

## Archivos

- `mi-barrio-tpv-celular/ia.js` — UI, catálogo compacto, validación y cotización.
- `mi-barrio-tpv-celular/ia-imagenes.js` — Ctrl+V, redimensionado y compresión temporales.
- `mi-barrio-tpv-celular/ia-respuesta.js` — plantilla local de respuesta al cliente.
- `mi-barrio-tpv-celular/ia-config.js` — endpoint público y switch.
- `mi-barrio-tpv-celular/index.html` — botón flotante, adaptadores y llamada a `guardarNuevo`.
- `mi-barrio-tpv-celular/mobile.css` — estilos `mbia-*` acotados al TPV.
- `api/mi-barrio-ia.js` — endpoint Vercel (auth, OpenAI/Anthropic, imágenes, esquema, costo).
- `tests/mi-barrio-ia.test.mjs` — pruebas sin red ni Firebase.
- `tests/mi-barrio-ia-multimodal.test.mjs` — pruebas de imágenes, Limpiar y respuesta local.

## Límites

- Crea pedidos y, desde la versión 1.0.4, también gestiona pedidos existentes
  (cobro, estados, cancelación, consultas e impresión) con las mismas
  transacciones del TPV.
- No aplica promociones web automáticamente: igual que el alta manual, solo
  acepta un descuento explícito con motivo.
- El dictado depende del navegador; si no hay reconocimiento de voz, se usa el
  micrófono del teclado.
- La calidad de interpretación depende del modelo elegido; el TPV siempre
  revalida productos, sabores, mesa, pago y delivery antes de mostrar el total.
