# Mi Barrio: revisión y mejoras de fiabilidad

**Entrega de auditoría y checkout, autorizada para publicación el 29/11/2026.**
Agrupa las dos etapas descritas abajo y sucede a `6fb83d3`, en
`https://pedido-delivery.vercel.app`. Conserva la arquitectura, los datos existentes
y las reglas de Firestore. La ampliación futura de funciones de IA no forma parte
de esta entrega.

## Qué quedó corregido

| Área | Fallo comprobado | Corrección |
|---|---|---|
| Mesas | Dos terminales podían crear/agregar dos veces una solicitud del camarero | Solicitud, pedido y economía se confirman en la misma transacción; el segundo intento no escribe |
| Cocina | Se imprimía un agregado antes de saber si se había guardado | La comanda sale después del éxito; el mensaje muestra el total fresco |
| Tickets | Reimpresiones o cobros con la PC cerrada podían quedar pendientes para siempre | La PC recupera `ticketImpreso: false` al abrir o activar Auto; los tickets históricos sin solicitud no se repiten |
| Cobro IA | Cancelados se anunciaban como ya cobrados; entregar/cobrar ignoraba pedidos pagados | Revalidación del documento fresco, rechazo honesto y entrega sin volver a cobrar |
| Cobro IA | Pago y solicitud de ticket eran dos escrituras separadas | Se escriben atómicamente; el celular sigue sin imprimir automáticamente |
| Deuda IA | No aparecían entregados sin cobrar; podían mostrarse cancelados como deuda | Se separan deuda real y estado de entrega |
| Parser IA | Negaciones, órdenes contradictorias o un número inexistente podían seleccionar otra operación/persona | No se ejecutan esas órdenes; los pedidos nuevos siguen al borrador |
| Cliente PWA | Un inicio de sesión incompleto llamaba a funciones inexistentes y bloqueaba toda la app | Checkout público como invitado; no se inventa autenticación por celular |
| Cliente PWA | El payload era rechazado y un reintento descartaba tipo/mesa/origen | Contrato público de la web original; QR conserva mesa/origen; no se eliminan datos para sortear reglas |
| Cliente PWA | Se perdían coordenadas, precios históricos de extras y categoría de pizza | Se guardan los valores reales; el autocompletado corresponde a delivery, no al QR |
| Cliente PWA | WhatsApp podía bloquearse como popup después de esperar a Firestore | Navegación en la misma pestaña; email iniciado antes y con `keepalive` |
| PWA | Cliente y camarero borraban cachés de otras aplicaciones del mismo dominio | Prefijos exclusivos; cliente usa rutas de su carpeta y no cachea Firestore/Auth |
| API IA | El esquema estricto de OpenAI tenía una propiedad opcional no incluida en `required` | Esquema enviado con todas las propiedades requeridas, conservando `null` para operaciones no aplicables |
| Tests | Dos pruebas existentes fallaban por una versión fija de SW y un import relativo dentro de un módulo `data:` | Contratos actualizados sin quitar comprobaciones funcionales |

## Segunda etapa: checkout de la PWA cliente

- Selector visible **Delivery / Retiro**; QR conserva su mesa. Retiro no pide
  mapa ni GPS y no guarda dirección/coordenadas de delivery en el pedido.
- Promociones de `config/local.descuentoWeb` y `descuentoWebRetiro`, con los
  porcentajes existentes 10/15/20/25. Se redondea una vez sobre pizzas y bordes;
  extras y delivery no se descuentan. Resumen, documento, WhatsApp y email usan
  los mismos importes. La confirmación abierta se actualiza si cambia la promoción.
- `delivery.cobrar: false` pone el envío en cero sin ampliar la cobertura.
  Cambiar el destino invalida la cotización inmediatamente, antes del debounce;
  respuestas de ruta/GPS antiguas no reemplazan la ubicación nueva. El cálculo
  por ruta conserva la estimación de respaldo cuando el servicio falla.
- Para pedidos nuevos se espera configuración del servidor, no solo caché.
  El listener usa `includeMetadataChanges: true`: una transición caché→servidor
  también debe habilitar el checkout aunque no haya cambiado ningún precio.
- El primer envío reserva un ID y un snapshot temporal en `sessionStorage`
  **antes** de escribir. Los reintentos conservan ID, cliente, productos, precio,
  descuento y pago incluso después de recargar o editar el carrito.
- **Cambio respecto de la primera etapa:** un rechazo o timeout ya no abre
  WhatsApp ni solicita email como fallback. Conserva el intento y muestra
  «Reintentar el mismo pedido», sin afirmar que se guardó o envió.
- Un ACK tardío solo registra el éxito en el intento; nunca envía mensajes por
  sí solo. Si falló abrir WhatsApp después del guardado, reintentar no vuelve a
  escribir el pedido ni solicita otra copia por email.
- La recuperación muestra el resumen original aunque el carrito esté vacío.
  El almacenamiento bloqueado/lleno o un intento corrupto impiden iniciar una
  escritura nueva: no se pierde el identificador para intentar sortear el error.

Archivos de esta etapa: `app-cliente/index.html`, `app-cliente/js/cart.js`,
`app-cliente/js/config-listener.js`, `app-cliente/js/delivery.js`,
`app-cliente/js/order.js`, `app-cliente/js/ui.js` y `app-cliente/sw.js` (caché v12).
Pruebas: `tests/app-cliente-checkout.test.mjs` y actualización de
`tests/app-cliente-integridad.test.mjs`.

### Límite honesto de los reintentos

El cliente público no puede leer pedidos ni actualizar uno existente. Repetir
`setDoc` con el mismo ID no crea un segundo documento, pero si el primer ACK se
perdió y el siguiente intento devuelve `permission-denied`, **no se puede
deducir que el pedido exista**. El resultado queda sin confirmar para revisar
con el local; no se abren permisos de lectura ni se genera otro ID automáticamente.
El ID pendiente dura en esa sesión/pestaña; no es una garantía entre dispositivos
ni una cola offline. Tampoco es un comprobante de pago ni una confirmación de
recepción por WhatsApp/email.

## Comparación aplicada

Referencias oficiales consultadas el 29/11/2026:

- [Square: cuentas abiertas](https://squareup.com/help/us/en/article/5337-use-open-tickets-with-square):
  mantener una cuenta, agregar ítems y cobrar después, compartida entre terminales.
  En Mi Barrio se reforzó su integridad concurrente, no se copió otra arquitectura.
- [Square: impresión duplicada](https://squareup.com/help/article/8281):
  una terminal responsable de enrutar la impresión evita duplicados entre equipos.
  Se conserva la PC principal y el reclamo transaccional; se recuperan solicitudes pendientes.
- [Toast: cancelación y devolución](https://doc.toasttab.com/doc/platformguide/adminVoidingOrders.html):
  cancelar un pedido no equivale a devolver un pago. Mi Barrio conserva el cobro
  original y la contabilidad de reembolsos existente; no se simulan devoluciones bancarias.

## Alcance y límites

**Resultado local:** 331 tests aprobados, 0 fallos; sintaxis comprobada en
35 archivos JavaScript y 8 scripts inline. Para repetir la suite desde PowerShell:

```powershell
$tests = @(git ls-files '*test.mjs' | Where-Object { Test-Path -LiteralPath $_ })
node --test @($tests | Sort-Object -Unique)
```

Se revisaron los puntos críticos de web original, app cliente, ambos TPV,
camarero, repartidor, motor/persistencia comercial, extensión Chrome, API IA,
backend push y reglas. La revisión no certifica que cada ruta de negocio esté
libre de errores ni sustituye una prueba real de toda la operación.

- Tests locales y simulaciones ejercitan concurrencia, transacciones, importes,
  roles y contratos. No equivalen al motor real de reglas de Firestore.
- Se comprobó el arranque de las seis pantallas en navegador local sin iniciar
  sesión ni crear pedidos reales. El fallo de arranque del cliente se reprodujo
  y después se verificó su inicialización completa sin errores de consola.
- No se probaron una impresora física, cobros reales, devoluciones bancarias,
  credenciales de otros roles ni un despliegue nuevo del backend push.
- Segunda etapa: arranque de PWA v12 verificado en navegador local, sin errores;
  lectura real de configuración pública confirmada. El local estaba cerrado y
  se respetó el bloqueo, sin modificar esa configuración ni enviar pedidos reales.
- La cola impresa sigue siendo *best effort*: el navegador puede confirmar el
  envío a impresión, pero no verificar que salió papel. No hay garantía física
  de impresión exactamente una vez.

## Siguientes mejoras, sin migraciones improvisadas

1. Reglas en emulador y matriz de permisos real antes de cambiar autorización.
   El rol delivery todavía depende del email; no se cambió para no bloquear cuentas existentes.
2. Autoridad de precios en servidor: las reglas actuales aceptan precios del
   cliente. Esto es un límite conocido, no una protección contra manipulación.
3. Verificar promociones, retiro/delivery y recuperación con el motor real de
   reglas antes de publicar. La paridad local del checkout de la PWA ya se
   implementó; la recuperación confirmada ante pérdida definitiva del ACK requiere
   una solución autenticada/específica, no lectura pública de todos los pedidos.
4. Pagos parciales/mixtos, división y traslado de cuentas: requieren un diseño
   de saldos, cierres y devoluciones compatible con datos antiguos; no se añadieron
   campos aislados que pudieran descuadrar caja.

No se borraron registros ni se modificaron archivos ajenos. Las reglas y la
propuesta de backend continúan sin cambios.
