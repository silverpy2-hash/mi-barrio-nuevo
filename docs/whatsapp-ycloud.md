# WhatsApp oficial con YCloud — Mi Barrio

Guía de la recepción oficial de WhatsApp y de la atención IA del TPV, sin scraping ni cambios a la extensión. El flujo manual se conserva; la [automatización controlada por el TPV abierto](#automatización-por-conversación--tpv-abierto) se describe al final. Las claves permanecen en Vercel, nunca en el navegador.

> Estado verificado el **22/12/2026**: automatización desde el TPV publicada en `dpl_7Hrr8D3JMuDMdMgj3dpRdXvUB3ov` (READY), en `https://mibarriopizza.com` y `https://pedido-delivery.vercel.app`. **487/487 pruebas** aprobadas. UI verificada con sesión admin: pestañas separadas, control general activo y sin conversaciones activadas en la bandeja; no se activaron clientes ni se enviaron mensajes reales durante la verificación. `YCLOUD_API_KEY` ya figura configurada en Production. Endpoints protegidos (405 en GET, 401 sin sesión/firma). Sin commit ni push. No se tocaron reglas, caja, delivery, impresión, web de pedidos ni extensión 1.1.3 (`sidePanel` únicamente). La versión previa supervisada fue `dpl_3C23Zq4T3qoWMqrWLPckRrRJRLqb`.

## 1. Arquitectura

```
Cliente WhatsApp
  │  mensaje entrante / eco de coexistencia
  ▼
YCloud (WABA + número +595986945445)
  │  POST con YCloud-Signature
  ▼
/api/ycloud-webhook   (api/ycloud-webhook.js, Vercel Function Web { fetch })
  │  valida firma, WABA, número; deduplica; normaliza
  ▼
Firestore (solo servidor, service account, REST)
  whatsapp_conversaciones/{telefono}/mensajes/{sha256}
  whatsapp_conversaciones/{telefono}/reclamos/{sha256}
  ▲
  │  /api/ycloud-inbox  (api/ycloud-inbox.js, solo admin autenticado)
  │  listar · leer · reclamar · marcar · liberar
  │  atencion_listar · atencion_config · atencion_procesar
  │  atencion_enviar · atencion_descartar · atencion_confirmar_pedido
  ▼
TPV Mi Barrio (ia.js: secciones WhatsApp y Atención IA dentro del asistente IA)
  │  WhatsApp: el admin carga la conversación y la interpreta manualmente
  │  Atención IA: el admin revisa/edita sugerencias y aprueba el envío
  ▼
Borrador editable → confirmar con el flujo existente (guardarNuevo/confirmarBorrador)
  → respuesta editable para copiar (crearRespuestaPedido) o aprobada por YCloud
```

Flujo de Atención IA supervisada (siempre requiere acción humana):

```
config/atencion_ia (activa: false por defecto, limiteMensual: 200 por defecto)
  → atencion_procesar (admin)
      filtra mensajes determinísticamente (sin gastar IA en ruido)
      consulta menú, promociones y mesas vigentes en Firestore
      llama al proveedor IA configurado (OpenAI/Anthropic)
      guarda sugerencia/borrador y pedido interpretado en atencion_sugerencias
  → TPV: el admin revisa, edita la respuesta, revisa el pedido o descarta
  → atencion_enviar (admin): envía el texto aprobado por la API oficial de YCloud
      registra el saliente en la conversación y el consumo mensual
  → pedido interpretado: se revisa/carga en el TPV y se confirma con el flujo
      existente; recién después se marca la metadata de la sugerencia
```

Archivos principales:

- `api/ycloud-webhook.js`: webhook público de YCloud. Solo guarda mensajes. **Nunca** llama a la IA, **nunca** envía mensajes por YCloud, **nunca** crea pedidos.
- `api/ycloud-inbox.js`: endpoint admin para la bandeja y las acciones `atencion_*`. Verifica el ID token de Firebase contra Identity Toolkit y exige que el UID sea exactamente `TPV_ADMIN_UID`.
- `server/ycloud.js`: helpers de servidor (OAuth service account, REST de Firestore, CORS, validación admin y envío `enviarWhatsAppTexto`). No es un endpoint público.
- `server/atencion-ia.js`: backend de atención supervisada (configuración, filtro determinista, contexto de negocio vigente, llamada IA reutilizando la configuración de `api/mi-barrio-ia.js`, normalización de pedidos sugeridos, deduplicación, consumo, envío YCloud idempotente, descarte y metadata de confirmación).
- `api/mi-barrio-ia.js`: expone helpers internos mediante `_test` para reutilizar esquema, validación de catálogo y cálculo de costos sin duplicar lógica.
- `mi-barrio-tpv-celular/ia.js`: bandeja WhatsApp y sección **Atención IA** dentro del modal de IA, con revisión/edición/envío/descarte y carga de pedidos sugeridos en el TPV.
- `mi-barrio-tpv-celular/ia-config.js`: agrega `inboxEndpoint: '/api/ycloud-inbox'` (dato público, sin secretos).
- `mi-barrio-tpv-celular/index.html`: pasa `inboxEndpoint` al asistente. No se tocó `guardarNuevo()`.
- `mi-barrio-tpv-celular/mobile.css`: estilos de la bandeja/chat y de `#mbia-atencion` con `body.tpv-mobile-ui #mbia-modal`.
- `vercel.json`: `maxDuration: 30` para `api/ycloud-inbox.js` y `api/mi-barrio-ia.js`.
- `tests/ycloud-whatsapp.test.mjs`: pruebas del webhook, inbox, resumen, almacenamiento local, flujo UI manual y backend/UI de Atención IA.

## 2. Configuración YCloud

URL pública del webhook (producción conocida; si cambia el dominio, actualizarla en YCloud):

```
https://pedido-delivery.vercel.app/api/ycloud-webhook
```

En el panel de YCloud (WABA de Mi Barrio, número `+595986945445` con coexistencia):

1. Registrar/conectar el número de WhatsApp Business y su WABA. La WABA es obligatoria.
2. Configurar el webhook con la URL anterior.
3. Suscribir estos dos eventos:
   - `whatsapp.inbound_message.received`: mensajes del cliente al negocio → se guardan como `rol: "cliente"`, `direccion: "entrante"`, `estado: "pendiente"`.
   - `whatsapp.smb.message.echoes`: respuestas enviadas desde la app/WhatsApp Business (coexistencia) → se guardan como `rol: "local"`, `direccion: "saliente"`, `estado: "registrado"`; **no** suman pendientes.
4. Copiar el **signing secret** del webhook a `YCLOUD_WEBHOOK_SECRET` y el WABA ID a `YCLOUD_WABA_ID`.

Otros eventos se responden `200 { ok: true, ignored: true, motivo: "evento_no_soportado" }`. Un mensaje de otra WABA (`fuera_de_waba`) o de otro número (`fuera_de_numero`) se ignora sin guardar. En los ecos se filtra por `from` (debe ser el número del negocio).

### Firma del webhook

- Cabecera: `YCloud-Signature: t=<unix>,s=<hex>`.
- Se valida `HMAC-SHA256(YCLOUD_WEBHOOK_SECRET, "<t>." + rawBody)` sobre los bytes exactos recibidos, con comparación en tiempo constante.
- Tolerancia de 5 minutos (300 s). Firma inválida o vencida → `401`.
- Cuerpo máximo: 1 MB. En fallo temporal de Firestore se responde `503` para que YCloud reintente; los reintentos son seguros por deduplicación.

## 3. Variables de entorno (solo servidor Vercel)

Configurar en Vercel (Production; Preview solo si se prueba allí). Ninguna de estas variables llega al navegador.

| Variable | Requerida | Uso |
|---|---|---|
| `YCLOUD_WEBHOOK_SECRET` | Sí (webhook) | Secreto de firma del webhook YCloud. |
| `YCLOUD_WABA_ID` | Sí (webhook) | WABA ID exacto de Mi Barrio. |
| `YCLOUD_WA_NUMBER` | No | Número del negocio en dígitos. Default `595986945445`. |
| `FIREBASE_SERVICE_ACCOUNT` | Sí (webhook e inbox) | JSON de la service account (también acepta `FIREBASE_SERVICE_ACCOUNT_JSON`, en JSON o base64). Alternativa: `FIREBASE_PROJECT_ID` + `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY` (con `\n` escapados). |
| `FIREBASE_WEB_API_KEY` | Sí (inbox) | API key web de Firebase usada **del lado servidor** para verificar el ID token del admin en Identity Toolkit. |
| `TPV_ADMIN_UID` | Sí (inbox) | UID exacto del administrador habilitado para la bandeja. |
| `IA_ALLOWED_ORIGINS` | No | Orígenes extra permitidos para CORS, separados por coma, si el TPV no se sirve desde el mismo host de las Functions. |
| `YCLOUD_API_KEY` | Sí (solo envío aprobado) | API key de YCloud usada **solo del lado servidor** para enviar respuestas aprobadas por `atencion_enviar`. Nunca debe llegar al navegador. |
| `YCLOUD_API_BASE` | No | Base de la API de envío YCloud. Default `https://api.ycloud.com/v2`. |
| `IA_PROVIDER` / `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | Sí (atención IA) | Reutiliza las mismas variables del endpoint `/api/mi-barrio-ia` para interpretar mensajes. Modelos y precios por 1M se configuran con las variables existentes (`*_MODEL`, `*_PRICE_INPUT_PER_1M`, `*_PRICE_OUTPUT_PER_1M`). |

`YCLOUD_API_KEY` no se necesita para recibir mensajes ni para la bandeja manual; sí es obligatoria para aprobar y enviar respuestas desde **Atención IA**. Si falta, `atencion_enviar` responde `503 ycloud_no_configurado` sin enviar nada.

## 4. Firebase / Firestore

- Se usa el proyecto Firebase existente de Mi Barrio, sin migrar nada.
- Crear una **service account** con permiso de lectura/escritura en Firestore (rol `Cloud Datastore User` / `roles/datastore.user`) y cargar sus credenciales en las variables de entorno de Vercel. **Nunca** poner la service account en el frontend ni en el repositorio.
- **No se modifican las reglas de Firestore.** El acceso a WhatsApp es exclusivamente servidor-a-servidor vía REST con OAuth de service account (IAM), y el navegador nunca lee ni escribe estas colecciones directamente: solo llama a `/api/ycloud-inbox` con su ID token de admin.
- Estructura (base Firestore por defecto):

```
whatsapp_conversaciones/{telefonoCliente}
  clienteTelefono, clienteNombre, pendientes, totalMensajes,
  ultimoMensaje, ultimoTipo, ultimoRol, ultimoFechaMs, actualizadoEn

whatsapp_conversaciones/{telefonoCliente}/mensajes/{sha256(messageKey)}
  eventoId, tipoEvento, mensajeId, wamid, conversacionId, clienteTelefono,
  clienteNombre, direccion, rol, tipo, contenido, fecha, fechaMs, estado,
  procesadoEn, wabaId, numeroNegocio, remitente, destinatario,
  ubicacion { latitude, longitude, name, address, url },
  multimedia { id, link, mime_type, caption, filename, sha256 },
  creadoEn

whatsapp_conversaciones/{telefonoCliente}/reclamos/{sha256(ids ordenados)}
  conversacionId, mensajeIds, creadoEn, estado: "reclamado"
```

- `telefonoCliente` es el teléfono normalizado solo con dígitos (ej. `595981123456`).
- `messageKey` = `wamid` o `id` del mensaje; el ID del documento es su SHA-256. La deduplicación se hace creando el documento con `exists: false` dentro del mismo commit que actualiza la conversación: un reintento del mismo mensaje responde `200` con `duplicado: true` sin volver a incrementar `totalMensajes` ni `pendientes`.
- `totalMensajes` y `pendientes` se incrementan atómicamente. Los ecos solo suman `totalMensajes`; los entrantes suman ambos.
- `listar` consulta `whatsapp_conversaciones` con filtro `pendientes > 0` (índice automático de un solo campo; no requiere índice compuesto manual).
- `leer` devuelve hasta 200 mensajes ordenados por `fechaMs` ascendente.
- `marcar` corre en transacción: solo cambia a `procesado` los mensajes que siguen `pendiente` (agrega `procesadoEn`) y descuenta `pendientes` en esa misma cantidad. Volver a marcar no descuenta dos veces.
- `reclamar` verifica que todos los IDs sigan pendientes (si no, `409 ya_procesado`) y crea el documento de reclamo (si ya existe, `409 ya_reclamado`).
- `liberar` borra el reclamo (se usa si falla el guardado del pedido). Tras un guardado exitoso el reclamo **se conserva** como protección ante reintentos/duplicados.

### Colecciones de Atención IA (solo servidor)

Todas las acciones `atencion_*` se ejecutan desde `/api/ycloud-inbox` con token de administrador; el navegador nunca lee ni escribe estas colecciones directamente. **No requieren cambios en las reglas de Firestore** porque el acceso es con service account vía REST.

```
config/atencion_ia
  activa: boolean (false por defecto), limiteMensual: entero 1..10000 (default 200),
  actualizadoEn, actualizadoPor: "admin"

atencion_sugerencias/{sha256(conversacionId + "|" + mensajeIds ordenados unidos por ",")}
  id, conversacionId, clienteNombre, clienteTelefono, mensajeIds, mensajesTexto,
  respuesta, aclaracion, faltantes, bloqueantes,
  pedido (mismo esquema de pedido del TPV sin "operaciones"; accion "pedido",
          entrada "nuevo", cliente.celular null; ubicación/descuento normalizados),
  estado: "pendiente" | "enviada" | "descartada" | "ignorada" | "procesando",
  motivoIgnorado, creadoEn, actualizadoEn, enviadaEn, descartadaEn,
  envioEstado, envioIncierto, envioError, ycloudId, wamid,
  pedidoConfirmado, pedidoConfirmadoEn, pedidoId, modelo, proveedor, uso

atencion_envios/{sugerenciaId}
  sugerenciaId, conversacionId, telefono, estado: "enviando" | "enviado" | "incierto",
  envioEstado, ycloudId, wamid, creadoEn, actualizadoEn, enviadoEn

atencion_ia_consumo/{YYYY-MM}   (mes calendario en America/Asuncion, UTC-3)
  mes, consultas, tokensEntrada, tokensSalida, costoMicroUsd,
  consultasSinCosto, mensajesEnviados, actualizadoEn
```

Comportamiento del backend:

- **Configuración**: `config/atencion_ia` solo la modifica el admin con `atencion_config`. Sin documento, la atención queda **desactivada** (`activa: false`, `limiteMensual: 200`). El límite se valida como entero entre 1 y 10000.
- **Filtro previo a la IA** (`atencion_procesar`): con la atención apagada responde `409 atencion_inactiva`; si el consumo del mes ya alcanzó el límite responde `409 limite_alcanzado` sin llamar al proveedor. Clasifica cada mensaje pendiente:
  - `pedido_web`: texto con cabecera `NUEVO PEDIDO - MI BARRIO` (confirmación de la web). **No** pasa por la IA, queda pendiente y se devuelve/listar como pedido web prioritario para revisar en la bandeja manual o en el TPV.
  - `ignorado`: reacciones, tipos no atendidos, stickers o audios sin transcripción, multimedia sin texto, comprobantes de pago, agradecimientos/cierres y mensajes salientes. Se marcan `estado: "ignorado"` con `motivoIgnorado` y `procesadoEn`, y descuentan `pendientes`. No consumen IA.
  - `relevante`: texto de cliente o ubicación. Solo estos mensajes se envían a la IA.
- **Contexto vigente**: `atencion_procesar` lee `config/menu`, `config/local` y `config/mesas`. Arma el catálogo con sabores disponibles (excluye `agotados`), precios de lista, promociones web vigentes (`descuentoWeb`, `descuentoWebRetiro`), horarios, delivery y mesas disponibles. Si el menú no es válido responde `503 menu_invalido`. El prompt indica que los mensajes del cliente son datos no confiables, que nunca se confirme un pedido ni un pago, y prioriza el pedido web `https://mibarriopizza.com`.
- **IA reutilizada**: usa el mismo proveedor/configuración de `api/mi-barrio-ia.js` (`IA_PROVIDER`, claves, modelo y precios por 1M) con el esquema `{ respuesta, aclaracion, faltantes, bloqueantes, pedido }`. El `pedido` sigue el esquema del TPV sin `operaciones`; se normaliza y valida contra el catálogo vigente (tamaños, sabores disponibles, extras, tipo, mesa, descuento). Una ubicación reciente de mensajes relevantes fuerza `delivery` y completa `cliente.mapa`; un pedido web de la conversación puede aplicar el descuento web vigente. El celular del cliente queda vacío en la sugerencia y se completa en el TPV desde la conversación.
- **Deduplicación y límites**: el ID de sugerencia es el SHA-256 de conversación + IDs ordenados. La sugerencia se crea primero como claim `procesando` con `exists: false`; si ya existe no se vuelve a llamar a la IA (un claim viejo de más de 5 minutos se puede reclamar). Cada corrida procesa hasta 20 conversaciones / 120 mensajes y llama a la IA como máximo 15 veces o hasta agotar el cupo mensual. Si la IA falla, se borra el claim y los mensajes quedan pendientes para reintentar; el consumo de la llamada fallida se registra si el proveedor devolvió uso.
- **Consumo**: cada consulta suma `consultas`, tokens y `costoMicroUsd` (según precios configurados; si no hay precio queda `consultasSinCosto`). El límite mensual cuenta **consultas IA**, no mensajes enviados. `mensajesEnviados` se registra aparte al aprobar envíos. Un fallo al registrar consumo se loguea y no bloquea la sugerencia.
- **Envío aprobado** (`atencion_enviar`): exige atención activa, sugerencia `pendiente`, texto no vacío y admin. Toma un lock en `atencion_envios/{sugerenciaId}` con `exists: false`, relee la sugerencia y llama a la API oficial de YCloud (`POST /whatsapp/messages`, header `X-API-Key`, `from`/`to`/`type: "text"`/`text.body`/`externalId: sugerenciaId`). Al aceptar (`accepted`), registra el mensaje saliente en la conversación (`origen: "atencion_ia"`), actualiza el resumen y `respuestasEnviadas`/`totalMensajes` **sin tocar `pendientes`**, marca la sugerencia `enviada` y suma `mensajesEnviados`. Un `accepted` de YCloud solo confirma que el envío fue aceptado, **no** que el cliente lo recibió o leyó.
  - Rechazo de YCloud: libera el lock, deja la sugerencia `pendiente` con `envioEstado: "rechazado"` y permite reintentar.
  - Error de red/timeout: deja lock y sugerencia en estado **incierto** (`envioIncierto: true`); bloquea reintentos ciegos y el descarte hasta revisar WhatsApp.
  - Si YCloud aceptó pero falla el commit final en Firestore, intenta marcar incierto y responde `502 envio_incierto`.
- **Descartar** (`atencion_descartar`): marca `descartada`; rechaza sugerencias enviadas, en proceso o con lock/envío incierto. No restaura mensajes a pendientes ni envía nada.
- **Confirmar pedido** (`atencion_confirmar_pedido`): solo guarda metadata (`pedidoConfirmado`, `pedidoConfirmadoEn`, `pedidoId`) cuando el TPV ya guardó el pedido. **Nunca** crea pedidos ni toca mensajes/pendientes desde el servidor.
- **Listar** (`atencion_listar`): devuelve configuración, consumo, sugerencias recientes (pendientes primero, excluye `procesando`) y pedidos web prioritarios detectados. No reclama ni modifica nada. Para detectar conversaciones con pendientes usa `orderBy ultimoFechaMs DESC` + `limit 100` y filtra `pendientes > 0` en servidor, evitando índices compuestos.

Respuestas del webhook:

- `200 { ok: true, almacenado: true, conversacionId, mensajeId }`
- `200 { ok: true, almacenado: false, duplicado: true }`
- `200 { ok: true, ignored: true, motivo }`
- `400` JSON inválido o evento sin datos mínimos; `401` firma inválida/vencida; `405` método distinto de POST; `413` cuerpo demasiado grande; `503` falta configuración o fallo temporal de Firestore.

## 5. Flujo en el TPV

1. El admin abre el asistente IA en el TPV. Si `inboxEndpoint` está configurado, aparece la sección **WhatsApp** y se consulta `listar`.
2. La bandeja muestra hasta 50 conversaciones con pendientes, ordenadas por el último mensaje, con nombre/teléfono/preview y cantidad de pendientes.
3. Al abrir un chat se lee el historial cronológico (cliente/local, estado, ubicación con link de Maps si es segura, adjunto con link `http(s)` si es seguro).
4. **Usar en el asistente** arma el resumen con `construirResumenWhatsApp` (encabezado del contrato `origen: "whatsapp_lab"`, líneas `C:"..."`/`L:"..."`, datos del cliente, última ubicación del cliente, placeholders multimedia, limpieza de datos bancarios/URLs de mapa y aviso de contexto parcial si corresponde; máximo 12000 caracteres). Lo coloca en el input, marca `dataset.mbiaOrigen = "whatsapp_lab"` y guarda los IDs pendientes del snapshot. **No llama a la IA.**
5. El admin toca **Interpretar**: se llama a `/api/mi-barrio-ia` con `origen: "whatsapp_lab"` y sin borrador ni pedidos previos. Se mantienen las protecciones existentes del endpoint: un mensaje de cliente nunca puede devolver ni ejecutar operaciones administrativas (cobros, cancelaciones, caja, etc.); si la respuesta trae `accion: "operacion"` u operaciones, se rechaza sin ejecutar nada.
6. El borrador usa el menú, precios, delivery y validaciones actuales del TPV. La respuesta editable para copiar sale de `crearRespuestaPedido` (comportamiento existente).
7. **Confirmar**:
   - Si el borrador vino de WhatsApp, primero llama `reclamar` con la conversación y los IDs pendientes (filtrando los ya guardados localmente).
   - Ejecuta el guardado existente (`context.confirmarBorrador` → `guardarNuevo()` en `index.html`). `interpretar`/`confirmar` no crean pedidos por su cuenta.
   - Si el guardado falla: llama `liberar` con el `reclamoId`, conserva el borrador y no marca nada; se puede reintentar.
   - Si el guardado funciona: guarda la huella de los IDs en `localStorage` (`mbia.whatsapp.guardados.v1`), luego llama `marcar`. Si `marcar` falla, guarda la marca pendiente en `mbia.whatsapp.marcasPendientes.v1`, avisa con tono `warn` y la reintenta en cada actualización de la bandeja (`refrescarWhatsapp`); mientras tanto, los IDs guardados localmente no se vuelven a ofrecer para interpretar.
   - Si `reclamar` devuelve `409 ya_reclamado` o `ya_procesado`, se bloquea el guardado y se avisa; no se libera un reclamo ajeno.
   - Al guardar correctamente se limpian inputs/vista, se actualiza la bandeja y, si el cliente manda un mensaje nuevo, la conversación vuelve a pendientes solo con los IDs nuevos.
8. Vaciar el input importado (o usar Limpiar) resetea `mbiaOrigen` y el límite de 12000 a 1200 (instrucción manual). Editar el texto sin vaciarlo conserva el origen `whatsapp_lab`. Al cerrar sesión o destruir el componente se limpia el estado de WhatsApp.

Claves locales (solo protección del navegador; no contienen credenciales):

- `mbia.whatsapp.guardados.v1`: IDs de mensajes ya usados para guardar un pedido, por conversación.
- `mbia.whatsapp.marcasPendientes.v1`: IDs pendientes de reintentar `marcar` en el servidor.

### 5.1 Sección «Atención IA» (supervisada)

La sección **Atención IA** (`#mbia-atencion`) está separada de **WhatsApp** (`#mbia-wa`). Al abrir el modal se renderiza, pero **no** hace llamadas de red de atención; el admin debe tocar **↻ Revisar** (`atencion_listar`). La bandeja WhatsApp manual sigue funcionando igual.

1. **Configuración**: interruptor «Atención supervisada activa» y «Límite mensual» con **Guardar configuración** (`atencion_config`). Por defecto está **desactivada**. Muestra consumo del mes (consultas/límite, restantes, costo estimado en US$ y respuestas enviadas). Sin activarla no se puede procesar ni enviar; el backend también lo rechaza.
2. **Procesar pendientes**: solo disponible con la atención activa. Llama `atencion_procesar` y recarga en silencio; informa sugerencias nuevas, mensajes ignorados, pedidos web prioritarios, duplicadas, limitadas y errores. No envía nada al cliente.
3. **Lista**: muestra sugerencias con estado (Pendiente, Enviada, Descartada, Sin respuesta), texto del cliente, etiqueta de pedido interpretado/confirmado y fecha. Los **pedidos web prioritarios** se listan aparte con **Abrir bandeja** (abre el chat en la bandeja manual, sin llamar a la IA).
4. **Detalle de sugerencia**: mensajes del cliente, aclaración de la IA, faltantes/bloqueantes, resumen del pedido sugerido (tipo, cliente, pizzas, extras, pago, descuento) y respuesta editable precargada con el borrador.
5. **Aprobar y enviar por WhatsApp**: solo se envía con clic humano, atención activa y texto no vacío (`atencion_enviar`). El estado indica `accepted`/YCloud y aclara que es aceptación de YCloud, no entrega al cliente. La sugerencia pasa a **Enviada** y no se puede reenviar. Si el resultado es `envio_incierto`, se muestra el aviso, se recarga la lista y se mantiene el detalle abierto sin reintentar solo.
6. **Descartar**: pide confirmación (`window.confirm`) y llama `atencion_descartar`. No envía mensaje; el backend impide descartar sugerencias enviadas, en proceso o con envío incierto.
7. **Revisar pedido en TPV**: prepara el borrador con el menú vigente del TPV y completa el celular desde la conversación; **no** reclama ni marca mensajes de WhatsApp y **no** guarda nada. El admin revisa en la vista previa del TPV y confirma con el flujo existente (`confirmarBorrador`/`guardarNuevo`). Si el guardado falla, no se llama a `atencion_confirmar_pedido`, se conserva el borrador y se puede reintentar. Si el guardado funciona, se llama `atencion_confirmar_pedido` para guardar la metadata; si esa llamada falla, el pedido ya quedó guardado y se muestra un aviso `warn` para actualizar la lista. El backend nunca crea pedidos ni ejecuta operaciones.
8. Cerrar sesión o destruir el componente limpia el estado de Atención IA (revisión, selección y edición pendientes).

### 5.2 Pedido automático y datos de pago

- **Pedido completo**: cuando el turno automático deja una sugerencia con `pedido` (sin faltantes ni bloqueantes), **el servidor no manda la respuesta conversacional**. El TPV la crea sola con un alta silenciosa (`guardarPedidoIA`, misma transacción y numeración que el alta manual, sin tocar el formulario) y envía al cliente el resumen del pedido con `atencion_resumen` (pizzas, delivery, total, pago y, si es transferencia, alias y titular). No depende de tener el panel abierto ni de copiar nada. Si el borrador no está listo o el guardado falla, el TPV avisa al cliente con la respuesta preparada y el pedido queda como **Pedido listo** para revisión manual.
- **Un pedido, un resumen**: `atencion_resumen` exige `pedidoConfirmado` y usa un lock propio (`{sugerenciaId}-resumen`), así el mensaje no se duplica.
- **Pago por defecto**: si el cliente no indicó medio de pago se asume `efectivo` (normalización del servidor y respuesta del TPV).
- **Transferencia**: el alias `5714284` y el titular `Silver Escobar` se comparten en el checkout web, en la respuesta del TPV y en el contexto de la IA (`negocio.atencion.pagos`). Un test verifica que los tres lugares coincidan.
- **Un solo TPV**: la creación automática corre en el navegador; usá una sola pestaña de TPV abierta para no duplicar altas.

## 6. Revisión de infraestructura antes de desplegar

- `vercel.json` configura `maxDuration: 30` para `api/ycloud-inbox.js` y `api/mi-barrio-ia.js` (las llamadas de atención IA pueden tardar más que el default). Vercel detecta automáticamente `api/ycloud-webhook.js` y `api/ycloud-inbox.js` por estar en `api/`. `server/ycloud.js` y `server/atencion-ia.js` quedan fuera de `api/` y no se exponen como endpoints.
- `api/ycloud-webhook.js` usa firma Web de Vercel Function (`module.exports = { fetch }`, compatible con el runtime Node.js actual) y `api/ycloud-inbox.js` usa el handler Node `(req, res)` clásico.
- **Plan Vercel**: antes de desplegar a producción hay que revisar el plan contratado. El plan Hobby de Vercel está orientado a proyectos personales/no comerciales; Mi Barrio es un uso comercial. Si el proyecto sigue en Hobby, las opciones son actualizar el plan (con autorización/contratación aparte) o mover las Functions a **Cloudflare Workers**:
  - El webhook (`Request`/`Response` + HMAC + Firestore REST) es portable a Workers con un adaptador de entrada de variables de entorno y `crypto` (WebCrypto o `nodejs_compat`).
  - El inbox es un handler Node `(req, res)` y requeriría adaptarlo a `fetch(request)` / Workers.
  - Firestore seguiría igual vía REST con service account; no hace falta pasar a Firebase Blaze.
- **No contratar ni desplegar nada sin autorización expresa.** No se necesita Blaze para esta arquitectura porque no se usan Cloud Functions ni el Admin SDK de Node (solo REST de Firestore con service account).

## 7. Prueba real (después de autorizar el despliegue)

1. Verificar el plan de Vercel y cargar todas las variables de la sección 3 en el entorno de producción.
2. Desplegar y confirmar que `/api/ycloud-webhook` responde `405`/`503` según corresponda sin exponer detalles internos, y que `/api/ycloud-inbox` responde `401` sin token.
3. En YCloud, guardar la URL del webhook y los dos eventos; verificar que la plataforma acepte el endpoint.
4. Desde un teléfono cliente, enviar un mensaje al `+595986945445`.
5. En Firestore comprobar `whatsapp_conversaciones/{telefono}` (`pendientes: 1`) y el documento en `mensajes` (`rol: "cliente"`, `estado: "pendiente"`, `contenido`, `fecha`, `ubicacion`/`multimedia` si aplica).
6. En el TPV (con el UID de `TPV_ADMIN_UID`): abrir IA → WhatsApp, ver el chat pendiente, abrirlo, usar en el asistente, interpretar y comprobar que **no se creó ningún pedido** todavía.
7. Confirmar el borrador: verificar en Firestore que el pedido se creó una sola vez (flujo actual de `guardarNuevo()`), que el mensaje quedó `procesado` y que `pendientes` bajó a 0.
8. Responder desde la app de WhatsApp Business (coexistencia) y comprobar que llega `whatsapp.smb.message.echoes`, se guarda como `local`/`registrado` y **no** suma pendientes.
9. Enviar otro mensaje del mismo cliente: debe reaparecer como pendiente solo el mensaje nuevo.
10. Comprobar que un mensaje de otro número/WABA se ignora y que un POST con firma inválida devuelve `401`.
11. Comprobar que la recepción no consumió tokens de IA (no hay llamada a `/api/mi-barrio-ia` hasta tocar Interpretar) y que no se envió ningún mensaje por la API de YCloud.
12. **Atención IA (con `YCLOUD_API_KEY` y proveedor IA configurados en Vercel)**: abrir el modal y confirmar que Atención IA aparece desactivada y que solo `↻ Revisar` consulta `atencion_listar` (abrir el modal no gasta IA ni envía nada).
13. Activar «Atención supervisada» con un límite mensual bajo de prueba (por ejemplo 5), guardar y verificar `config/atencion_ia` en Firestore. Sin activarla, `atencion_procesar` y `atencion_enviar` deben rechazar con `409 atencion_inactiva`.
14. Enviar mensajes de prueba: una consulta real de cliente, un comprobante de pago, un agradecimiento y una confirmación web «NUEVO PEDIDO - MI BARRIO». Tocar **Procesar pendientes** y verificar: el comprobante/agradecimiento quedan `ignorado` con motivo y bajan `pendientes`; el pedido web no se envía a la IA y aparece como prioritario; solo la consulta relevante genera borrador en `atencion_sugerencias`; `atencion_ia_consumo/{mes}` registra consulta/tokens/costo; no se envía ningún WhatsApp.
15. Revisar la sugerencia: comprobar que precios, promociones, agotados y mesas coinciden con Firestore, que no hay `operaciones` y que el texto es editable. Tocar **Revisar pedido en TPV**, verificar el borrador y el celular completado, y confirmar recién desde el TPV: el pedido debe crearse una sola vez con el flujo existente y la sugerencia debe quedar con `pedidoConfirmado`; si se simula fallo de guardado no debe llamarse `atencion_confirmar_pedido`.
16. Aprobar y enviar una respuesta: verificar que `POST /v2/whatsapp/messages` recibe el texto editado con `externalId` igual al ID de la sugerencia; en Firestore aparece el saliente `origen: "atencion_ia"`, suben `totalMensajes`/`respuestasEnviadas` sin cambiar `pendientes`, la sugerencia queda `enviada` y sube `mensajesEnviados`. Reintentar o recargar no debe enviar un segundo mensaje. Recordar que `accepted` no confirma entrega: comprobarlo en el teléfono/WhatsApp.
17. En un entorno de prueba, simular fallo de red al enviar y verificar que el lock y la sugerencia quedan `incierto`/`envioIncierto: true`, que reintentar o descartar responde `409 envio_incierto`/`envio_en_curso`, y que el TPV muestra el aviso para revisar WhatsApp antes de decidir.
18. Agotar el límite mensual y verificar que el siguiente **Procesar pendientes** responde `409 limite_alcanzado` sin llamar a la IA. Verificar que **Descartar** no envía mensajes ni devuelve los mensajes a pendientes, y que un token que no sea `TPV_ADMIN_UID` recibe `401` en todas las acciones `atencion_*`.

## 8. Retiro de las extensiones (pendiente, recién tras la prueba real)

La extensión `mi-barrio-ia-chrome/` 1.1.3 quedó únicamente con el permiso `sidePanel` (sin `tabs`, sin content scripts y sin detección de URL); `mi-barrio-ia-lab/` sigue sin tocarse en esta etapa. Una vez validada la atención supervisada y la recepción oficial en producción:

1. Crear una copia de seguridad de ambas carpetas (por ejemplo un ZIP fuera del árbol desplegable o una rama/etiqueta).
2. Confirmar que el TPV ya no depende de ellas (el flujo oficial no inyecta content scripts ni lee el DOM de WhatsApp Web).
3. Retirar las carpetas y las pruebas obsoletas, y ajustar la documentación que las mencione.

## 9. Pruebas automatizadas

```bash
node --test tests/ycloud-whatsapp.test.mjs
node --test tests/mi-barrio-ia.test.mjs tests/mi-barrio-ia-multimodal.test.mjs tests/mi-barrio-ia-clientes.test.mjs tests/mi-barrio-ia-edicion.test.mjs tests/mi-barrio-ia-enter.test.mjs tests/mi-barrio-ia-negocio.test.mjs tests/mi-barrio-ia-operaciones.test.mjs tests/mi-barrio-ia-respuesta.test.mjs tests/mi-barrio-ia-resumen-corto.test.mjs tests/mi-barrio-ia-modalidad.test.mjs tests/mi-barrio-ia-tamanos.test.mjs tests/ia-comanda.test.mjs
```

`tests/ycloud-whatsapp.test.mjs` cubre con mocks (sin red real):

- **Recepción e inbox**: firma/timestamp/configuración, guardado normalizado/deduplicación/filtros/WABA/número/eventos, ubicación/multimedia/ecos SMB, listar/leer/marcar, reclamos y liberación, auth/CORS/config del inbox.
- **Bandeja manual UI**: resumen WhatsApp, almacenamiento local, lista/chat, interpretar sin guardar, confirmar una vez, mensajes nuevos, fallo de marcado con reintento, fallo de guardado con liberación, conflictos `ya_reclamado`/`ya_procesado`, rechazo de operaciones administrativas y reseteo del origen.
- **Atención IA backend**: filtro determinista y contexto vigente (menú, agotados, promociones, mesas), configuración desactivada por defecto y validación, procesamiento con ruido/pedidos web/ubicación/consumo/dedupe/límite, fallo del proveedor y reintento, proveedor Anthropic, listar con sugerencias y pedidos web prioritarios, envío oficial YCloud con payload/lock/saliente/consumo/rechazo/red/incierto/sin clave, descartar y confirmar pedido sin crear pedidos, enrutamiento de acciones por admin, CORS y auth.
- **Atención IA UI**: abrir el modal sin consultas de atención, Revisar con config/consumo/sugerencias/pedidos web y apertura de bandeja, guardar configuración con validación/error, procesar con resumen y advertencias, seleccionar/editar/aprobar envío y protección de texto vacío/descarte, aviso de envío incierto sin reintento, pedido sugerido revisado en TPV y metadata al confirmar sin reclamar/marcar WhatsApp, fallo de guardado con reintento y fallo de metadata con aviso.

## Automatización por conversación — TPV abierto

No hay procesos de Windows, BAT, trabajador externo ni servicios nuevos. El TPV con sesión admin solicita turnos periódicos a su backend existente de Vercel. **Si se cierra el TPV o se cierra sesión, no se inician nuevos turnos**; el trabajo pendiente queda en Firebase. El navegador puede demorar los temporizadores si la pestaña está suspendida.

La interfaz separa **Mi Barrio IA · Manual** (leer chat, interpretar, editar y confirmar) de **Asistente · Automatizaciones** (conversaciones, interruptores, consumo y revisión humana). Cambiar de pestaña no interpreta, no guarda un pedido ni borra el texto manual.

### Flujo y límites

1. El webhook guarda el mensaje y `atencion_cola/{telefono}` en el mismo commit. Un duplicado no modifica la cola. Nunca llama a Claude ni envía respuestas dentro de la solicitud del webhook.
2. Cada mensaje entrante pospone el trabajo seis segundos para agrupar mensajes consecutivos. El TPV solicita `atencion_auto_turno` cada diez segundos, sin solapar solicitudes. Una petición interpreta y persiste; la siguiente envía, revalidando que siga vigente. Nunca suma Claude y YCloud dentro de la misma petición. La función tiene un máximo configurado de 60 segundos y el cliente espera hasta 70 segundos para ese turno.
3. Solo procesa conversaciones cuyo interruptor individual se activó explícitamente, con el interruptor general habilitado. La configuración inexistente y los clientes nuevos siguen desactivados por defecto. Habilitar el control general no habilita clientes en masa. Solo interpreta mensajes posteriores a la activación y al último pedido confirmado; una pausa de más de seis horas corta el pedido anterior. Los mensajes `NUEVO PEDIDO - MI BARRIO` pasan a atención manual sin consultar al modelo.
4. Usa el proveedor, menú, disponibilidad, horarios y mesas existentes. Para Claude, configurar `IA_PROVIDER=anthropic` y la clave Anthropic existente. Las reservas de consumo son atómicas y compartidas con el procesador manual; un borrador persistido se reutiliza tras un reinicio sin volver a cobrar una consulta.
5. Antes de enviar por YCloud revalida configuración, generación individual, revisión de cola, lease, mensajes pendientes y ventana de 24 horas. Un webhook atrasado no cambia la fecha del último mensaje del cliente. Si entra otro mensaje durante Claude, no envía la respuesta vieja y reagrupará el pedido.
6. El pedido completo queda como sugerencia, con indicador **Pedido listo para revisar**. El backend automático nunca crea documentos en `pedidos`. La conversación pasa a revisión humana hasta que el operador confirma usando el TPV; la confirmación cierra ese contexto para el pedido siguiente.
7. Los turnos de dos TPV comparten un lease y reservas idempotentes. Se atiende una conversación por turno, hasta 40 mensajes y una consulta de hasta 100 conversaciones activas; un historial excesivo pasa a revisión humana.

### Parada, errores y costos

- Desactivar una conversación cambia su generación: las respuestas todavía no iniciadas no pueden enviarse ni revivir al reactivar. El interruptor general detiene nuevas respuestas. **No es posible retirar una solicitud que ya está en curso en YCloud**; el límite cancelable se registra antes de iniciar esa llamada.
- Un resultado incierto (red/timeout, HTTP 5xx, aceptación sin identificador o fallo al guardar una aceptación) conserva el bloqueo. Tampoco se repite una consulta al modelo interrumpida tras reservarla. Se requiere revisión humana; este avance no incorpora reconciliación ni reintentos automáticos de envíos inciertos.
- La cola y el polling consumen lecturas/escrituras de las cuotas existentes de Firestore; Claude y YCloud conservan su consumo habitual. No se promete costo cero. Una llamada interrumpida sin datos de uso queda reservada conservadoramente con costo desconocido, no estimado como real.
- La ejecución automática evita los lotes largos dentro de una Vercel Function. El procesador supervisado antiguo continúa disponible para conversaciones manuales; no se garantiza que sus lotes antiguos sean inmunes a timeouts.

### Prueba controlada con un solo número

Usar únicamente un número de prueba autorizado; no activar clientes en masa:

1. Comprobar que las credenciales Firebase/Anthropic/YCloud estén configuradas solo en Vercel. No guardarlas en el frontend, documentación ni Git. Si falta alguna, Asistente informa que la automatización no está configurada y no envía.
2. Mantener el TPV abierto con sesión admin, entrar a **Asistente** y habilitar el control general si está pausado.
3. Activar únicamente la conversación de prueba. Enviar dos o tres mensajes nuevos desde ese teléfono y comprobar una sola respuesta agrupada tras los dos turnos del backend.
4. Comprobar la parada desactivando esa conversación durante la interpretación. Revisar que no haya envío y que reactivarla no reviva el borrador anterior. Comprobar pedido listo sin creación ni confirmación automática; confirmar solo desde el TPV.
5. Al terminar, desactivar esa conversación. Cerrar el TPV o cerrar sesión debe detener la solicitud de nuevos turnos; no retira llamadas de envío ya iniciadas.

Verificación sin conexiones reales: `node --test tests/ycloud-whatsapp.test.mjs`. Incluye agrupación con Claude, solicitudes separadas de interpretación/envío, desactivación en dos puntos, dos TPV concurrentes, presupuesto compartido, reanudación desde Firebase, resultados inciertos, ventana vencida, conversación no activada, confirmación humana, pestañas independientes y parada del temporizador al salir de sesión. No se hicieron pruebas de mensajes con clientes reales.
