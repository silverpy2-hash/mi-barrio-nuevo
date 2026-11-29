# Mi Barrio - TPV Celular

Administración completa de Mi Barrio desde el celular, como PWA instalable, **exclusiva del administrador** y sin tocar `panel_nuevo.html`. Push preparado pero **desactivado por defecto**. Sin APK todavía: la APK vendrá como contenedor de esta misma web.

La interfaz móvil usa una cabecera compacta y navegación inferior; el escritorio (≥ 900 px) conserva el panel clásico sin cambios.

## Quick path

1. Serví esta carpeta por HTTPS (o `localhost` en tu PC): `python -m http.server` dentro de `mi-barrio-tpv-celular/`.
2. Entrá con el correo del **administrador** (el uid `e8czOfuF82VqPwNUZjMpOSMHUQo2`, igual que las reglas de Firestore).
3. En el celular (Android/iPhone), instalala desde el navegador: menú → *Agregar a pantalla de inicio*.

## Qué incluye (paridad con el panel completo)

Pedidos en vivo, alta manual y venta rápida, cocina, cobro con vuelto, cierres de caja y reportes, menú/agotados/local, clientes, gastos, respaldo, configuración, temas (Clásico/Simple/Moderno/Avanzado) y confirmaciones destructivas. Se reutilizó el panel completo adaptado a móvil; no hay iframe ni framework.

**Diferencias explícitas con el panel:**

| Tema | TPV Celular |
|------|-------------|
| Acceso | Solo admin (uid de las reglas). Cualquier otro uid se desloguea y **no inicia listeners**. El frontend complementa las reglas; no las reemplaza. |
| Cobro de pedidos | Al confirmar cobro, **cualquier** pedido (`delivery`, `retiro` o `local`) pasa a `en_camino` — invariante del proyecto: un pedido cobrado entra al flujo del repartidor, desde cualquier etapa. Una **sola** transacción atómica escribe pago+estado leyendo el dato fresco del servidor (si ya estaba cobrado, o cancelado/archivado, no se escribe nada). Retiro/local conservan `tipo`/`origen`; no se reinterpreta el invariante. |
| Reglas de Firestore | Las reglas actuales **aún no publicadas** rechazan el pase directo a `en_camino` desde etapas como `nuevo`. El cobro depende de `tpv-push-backend/firestore.rules.proposed.txt` (solo seis campos de pago: `pago`, `pagado`, `cobradoEn`, `recibido`, `vuelto`, `estado`; admin exacto; `pagado: true`; servidor timestamp; método válido; previo sin pagar; sin cambio de `tipo`). Hasta aplicarla tras autorización y verificación en emulador, confirmar cobro puede ser **rechazado**: no hay toast de éxito, no se marca pagado y se informa honestamente. |
| Impresión automática | Desactivada: los snapshots nunca imprimen en el celular. La impresión explícita (🖨️ Ticket / Comanda) sigue disponible. |
| Camarero/delivery en esta app | No. El rol camarero y el modo repartidor viven en sus propias apps. |

## Mi Barrio IA (asistente de pedidos)

Botón flotante **🤖 Mi Barrio IA**: crea pedidos desde texto, dictado o capturas de WhatsApp y muestra el pedido completo con el total antes de confirmar. Reutiliza `guardarNuevo()` y las mismas funciones de precio/delivery; no toca caja, estadísticas, inventario ni impresión.

Soporta **OpenAI** y **Anthropic (Claude)**; se elige con `IA_PROVIDER` en Vercel.
- OpenAI: requiere `OPENAI_API_KEY` (default `gpt-4o-mini`).
- Anthropic: requiere `ANTHROPIC_API_KEY` (default `claude-3-5-haiku-20241022`).

Comunes: `FIREBASE_WEB_API_KEY`, `TPV_ADMIN_UID`. Si falta o falla, el alta manual sigue igual. Detalle: `docs/mi-barrio-ia.md`.

## Navegación y diseño móvil

La capa visual nueva vive en `mobile.css` y se carga **al final** de la app. Solo actúa cuando el controlador agrega `body.tpv-mobile-ui` y, después de montar la interfaz, `.tpv-mobile-ready`; si el JavaScript falla, queda la barra de herramientas original operativa. En escritorio (≥ 900 px) no se aplica: el panel clásico sigue igual, sin navegación fija ni bloqueo de scroll.

| Pieza | Comportamiento |
|-------|----------------|
| Cabecera | Compacta (≤ 90 px): marca Mi Barrio, subtítulo de administración y el estado real del panel. No inventa un estado de conexión. |
| Navegación inferior | Cuatro destinos: **Pedidos**, **Nuevo**, **Caja** y **Más**. `Nuevo` es la acción primaria. Los botones delegan en los controles originales y respetan sus permisos. |
| Panel «Más» | Hoja inferior desplazable con cierre accesible y controles secundarios en grilla; respeta el área segura y no queda debajo de la barra inferior. |
| Filtros | Chips táctiles en una franja con scroll propio: es el único scroll horizontal intencional. La página no se recorta ni se bloquea. |
| Pedidos | Tarjetas blancas con número, cliente, tipo, estado, total y acciones. La acción principal (cobrar o avanzar) ocupa la fila completa y los nombres largos se envuelven. |
| Estados vacíos | Mensaje claro con llamada a crear pedido. Avisos y *toast* aparecen por encima de la barra inferior y del área segura. |
| Modales | Ancho con márgenes, altura máxima de la pantalla, scroll interno y campos de 16 px para evitar el zoom automático de iOS. |
| Accesibilidad | Objetivos táctiles de 44 px o más (52 px en acciones primarias), foco visible, respeto de `prefers-reduced-motion` y uso de `env(safe-area-inset-*)`. |

Paleta: marfil cálido `#f7f5f0`, tarjetas blancas, borgoña `#8d2838` como color primario, dorado contenido y verde apagado para estados. Sin degradados, sin fuentes externas y sin frameworks nuevos.

## Notificaciones push (estado actual: DESACTIVADO)

- `push-config.js` trae `enabled: false` y `vapidKey: ''` (solo datos públicos; ningún secreto).
- El botón **🔔 Notif.** muestra "Notif.: falta configurar" y **nunca pide permiso** hasta que completes la configuración.
- Flujo al activar: botón 🔔 → permiso → token FCM → callable `registerTpvDevice({token})` (región `us-central1`, mismo proyecto Firebase) → queda "Notif. activas". Si el backend no responde, se revierte y **no** se afirma "activas".
- Desactivar: mismo botón. **Salir** revoca el token en el servidor **antes** de borrar el token del navegador y **antes** de cerrar sesión. Si la revocación falla, la sesión NO se cierra (no hay logout silencioso con suscripción activa).
- El service worker (`sw.js`, alcance acotado a esta carpeta) muestra una notificación genérica ("Nuevo pedido recibido", sin datos del cliente) con tag estable `tpv-new-order-<id>` para acotar duplicados visuales (mismo namespace que el backend). Tags ajenos/hostiles se rechazan y se derivan del orderId. No hay entrega garantizada ni "exactly-once": el sistema no lo promete y esta app tampoco.
- Nunca se cachean respuestas de Firebase ni se encolan escrituras de dinero/pedidos sin conexión. La caché offline es solo del shell estático.

### Para activar push (cuando decidas)

1. Desplegar el backend (unidad T2 `tpv-push-backend/`): callables `registerTpvDevice` / `unregisterTpvDevice` con autorización exacta por `TPV_ADMIN_UID`, y el trigger `notifyTpvNewOrder` (mensaje genérico, sin PII, tag por pedido). Colección `tpvPushDevices` solo servidor.
2. Firebase Console → Cloud Messaging → Web → generar el par de claves VAPID. Copiar la **clave pública** en `push-config.js` (`vapidKey`) y poner `enabled: true`.
3. Servir por **HTTPS** (GitHub Pages, Firebase Hosting, etc.). En iPhone hace falta iOS 16.4+ e instalar la app desde Safari; las notificaciones web en iOS en segundo plano dependen del sistema.
4. Verificar en un teléfono real: pedido de prueba → notificación con la app cerrada → clic abre la app. Sin esa prueba, no afirmar que funciona cerrada.

### Coste y honestidad operativa

- FCM es gratuito; el coste posible está en **Cloud Functions** (plan Blaze, datos salientes y ejecuciones; Google da una capa gratuita generosa). Nada se activa sin tu cuenta y tu despliegue explícito.
- Esta preparación **no** activa servicios remotos, no despliega, no crea cuentas ni factura nada. No se puede garantizar entrega con la app cerrada ni tras *force-stop* en Android; nadie puede.

## Futura APK

La instalable Android/iOS se derivará de esta misma carpeta (p. ej. contenedor WebView sobre Firebase Hosting, o "TWA"). **No se generó APK en esta unidad.** Para TWA hará falta dominio HTTPS, `assetlinks.json` y PWA con id estable.

## Verificación local

```
node --test mi-barrio-tpv-celular/test.mjs
node --test mi-barrio-tpv-celular/mobile-styles.test.mjs
node --test tests/mi-barrio-ia.test.mjs
```

La primera suite cubre: compuerta de admin, plan de cobro transaccional (`en_camino` para todo tipo; cancelado/archivado/ya cobrado = sin escritura), parser del service worker contra envelopes FCM anidados (tests VM), orquestación de push en orden (revoca-servidor → token-navegador → signOut; logout aborta ante fallo), config/permiso/estados UI de push, registro y revocación, y huellas SHA256 de `panel_nuevo.html` (`940A51D4…`), `index.html` (`9E9A2D29…`) y reglas. Cero llamadas de red en los tests.

La segunda suite es un contrato de estilos: lee `mobile.css` y comprueba cabecera compacta, navegación de cuatro columnas, hoja de herramientas, filtros con scroll interno, modales dentro del viewport, objetivos táctiles, foco visible, movimiento reducido, semántica de `hidden` y que el escritorio no herede la navegación fija. Tampoco usa navegador ni Firebase.

### Vista previa del diseño

1. Serví esta carpeta: `python -m http.server` dentro de `mi-barrio-tpv-celular/`.
2. Abrí `http://localhost:8000` y usá el modo dispositivo del navegador (320×568, 390×844 y 768×1024) para revisar la franja móvil; en ≥ 900 px debe verse el panel original.
3. La app real pide Firebase y credenciales de administrador. Para inspeccionar solo la capa visual hace falta un fixture aislado que bloquee scripts externos y agregue `body.tpv-mobile-ui.tpv-mobile-ready`; ese fixture pertenece a la unidad de interacción, no a esta hoja.

La prueba visual en navegador queda pendiente hasta integrar ambas unidades. Esta unidad no generó capturas, no midió el render real y no ejecutó Firebase.

## Archivos

`index.html` (app completa) · `ia.js` / `ia-config.js` (asistente IA) · `mobile.css` (capa visual móvil, se carga última) · `push-helpers.js` (lógica testeable) · `push-config.js` (settings públicas, disabled) · `sw.js` · `manifest.json` · `icon*.svg|png` (regenerar: `node mi-barrio-tpv-celular/tools/generate-icons.mjs`) · `test.mjs` · `mobile-styles.test.mjs` (contrato de estilos) · `tools/` (generador y vista previa de iconos).

## Límites honestos

- No desplegado, no probado en teléfono real, no probado contra Firebase en vivo (los tests usan mocks).
- La prueba visual de `mobile.css` en navegador sigue pendiente hasta unir la hoja con la unidad de interacción; esta unidad solo verificó el contrato de estilos por texto.
- La impresión en móvil depende del sistema de impresión del teléfono; por eso está desactivada la automática.
- El cobro ya no fuerza `en_camino`: un pedido entregado queda entregado, retiro y local conservan su estado, y delivery avanza solo al siguiente paso permitido (`nuevo → preparacion`, `preparacion → en_camino`, `en_camino` se mantiene). La escritura del pago usa las mismas claves que el cobro manual (`pago`, `pagado`, `recibido`, `vuelto`, `estado`, `cobradoEn`); la marca `ticketImpreso: false` se hace en una escritura aparte y best-effort, igual que el cobro manual, para que un rechazo de ese campo no anule el cobro. `reglas_firestore (2).txt` incluye además la regla explícita `esAdminCobro()` (solo administrador, pedido abierto, pago válido y estado que no retrocede).

**Parser local ampliado (1.0.5):** además de lo anterior, ahora resuelve al instante frases de mostrador sin llamar a la IA: verbos con objeto («cobrales a Luján», «pagalo a Paola», «entregalo a mesa 2», «pasalo a cocina el 26», «mandalo a la calle», «cancelalo»), números en palabras («cincuenta y cuatro», «veinticinco transferencia»), número suelto con verbo («cobrar el 25», «comanda 54», «entregá el 26», «ticket 27»), grupos («cobralos a todos», «todas las mesas en camino») y dos acciones distintas en una frase («cobra el 25 y manda el 26 a cocina»; si ambas son el mismo pedido → `entregado_cobrado`). Todo testeado y sin coste de tokens.
