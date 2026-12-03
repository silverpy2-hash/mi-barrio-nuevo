# Mi Barrio IA 2 — 2.0.0

La extensión naranja conserva la carpeta `mi-barrio-ia-lab/` para actualizarla localmente sin cambiar su ubicación. La extensión estable y LAB 2 azul no se modifican.

## Actualización 2.0.0

- Nombre visible **Mi Barrio IA 2**, sin cartel ni advertencias experimentales permanentes.
- Panel habilitado solo en WhatsApp Web; lectura bajo demanda de la pestaña activa, máximo **30 mensajes**. El lector no se modifica.
- Contexto de WhatsApp: **12.000 caracteres** en extensión, TPV y endpoint. Instrucciones manuales: **1.200**. No hay recorte silencioso.
- Una lectura exitosa no muestra el contador; se conservan los avisos por errores, contexto ilegible y datos faltantes.
- Se conservan las protecciones existentes y los identificadores internos `mbia_lab`/`whatsapp_lab`; no se habilitan operaciones administrativas provenientes del chat ni se cambian los bloqueos de escritura.
- Los cambios web de los 12.000 se publican juntos en el TPV y el endpoint. Recargá esta extensión en `chrome://extensions/`: publicar la web o el código en Git no actualiza por sí solo la extensión instalada.

## Pegar una respuesta sin enviarla

1. Recargá **Mi Barrio IA 2** en `chrome://extensions/` y volvé a abrir su panel.
2. Pulsá **Leer chat**, generá la respuesta y revisala.
3. Pulsá **Pegar en WhatsApp** junto a **Copiar respuesta**. El envío lo hacés vos.

El pegado se bloquea si hay un borrador, cambió la pestaña/chat o no se puede verificar el chat leído. También puede pedir releer si WhatsApp retiró los mensajes usados para verificarlo. No usa APIs internas, cookies, almacenamiento ni lectura permanente. No modifica permisos; usa los ya existentes. Si WhatsApp no reconoce la inserción, revisá el borrador y usá Copiar respuesta: no reintenta automáticamente.

Para respuestas al cliente se verifica el chat leído. Para **resúmenes**, abrí el chat del destinatario (por ejemplo, el delivery) y pulsá **Pegar en WhatsApp**: pedirá confirmar el nombre del chat antes de insertar el texto. No hace falta usar Leer chat para pegar un resumen. Si ya hay un borrador o no puede comprobar el chat, no pega nada.

El resumen de pedido devuelto por la IA queda compacto para delivery: número, cliente, productos, importe pendiente, celular y enlace Maps. Los tickets y **Compartir resumen** del TPV mantienen su formato completo. Los cambios del editor o resumen web requieren publicación del TPV; recargar la extensión sola no actualiza el TPV alojado.

En el borrador, **Editar en formulario** abre el mismo formulario limpio del TPV, con botones de tamaños y sabores, cliente, celular, ubicación, notas, extras, descuento, envío y pago. En las pizzas cargadas, **Editar** selecciona cuál modificar; los botones actualizan esa pizza y su importe. **Otra pizza** inicia una nueva. Usá **Aplicar cambios y volver a IA** para recalcular y regenerar la respuesta al cliente, sin guardar aún el pedido. Cerrar o cancelar conserva el borrador y la respuesta anteriores. Los cambios inválidos dejan el formulario abierto con el error; no borran la respuesta. Solo **Confirmar pedido** registra el pedido.

## Referencia histórica (anterior a 2.0.0)

Extensión de Chrome derivada de `mi-barrio-ia-chrome/` para probar lectura de chat de WhatsApp Web bajo acción explícita del usuario.

## Diferencias con la extensión estable

| Aspecto | Estable (`mi-barrio-ia-chrome`) | LAB (`mi-barrio-ia-lab`) |
|---------|--------------------------------|--------------------------|
| **ID / nombre** | `Mi Barrio IA` | `Mi Barrio IA LAB` (independiente) |
| **Icono** | Rojo original | Naranja (distinguible visualmente) |
| **Lectura WhatsApp** | ❌ No | ✅ Botón «Leer chat» (acción explícita) |
| **Permisos** | `sidePanel`, `tabs`, host TPV | `sidePanel`, `tabs`, `activeTab`, `scripting` |
| **Host permissions** | TPV + WhatsApp Web | **Solo TPV** (WhatsApp vía `activeTab`) |
| **Content script WhatsApp** | ❌ No | ❌ **Eliminado** — solo inyección bajo demanda |
| **Entorno** | Producción | **Modo LAB** — bloquea TODAS las escrituras Firebase |
| **Panel lateral** | Solo TPV | **Solo WhatsApp Web** (TPV via iframe) |
| **Instalación** | Perfil principal | Perfil separado de Chrome (manual) |

## Función «Leer chat»

- Se ejecuta **solo** al tocar el botón «💬 Leer chat» en el panel lateral.
- Usa `activeTab` + `scripting` con permisos mínimos (sin host_permissions permanente para WhatsApp).
- Inyecta `whatsapp-reader.js` **bajo demanda** via `chrome.scripting.executeScript({ files: [...] })`.
- Lee **exclusivamente** el contenedor de la conversación abierta en WhatsApp Web.
- Extrae **máximo 12 mensajes visibles** (los más recientes), diferenciando cliente/local.
- Recupera nombre, teléfono y enlaces de ubicación visibles en la conversación.
- **No** accede a la lista de conversaciones.
- **No** usa observadores, temporizadores ni lectura en segundo plano.
- **No** se desplaza automáticamente por el chat.
- **No** accede a cookies ni APIs internas de WhatsApp.
- **No** modifica la página ni envía mensajes automáticamente.
- Los mensajes extraídos se envían al asistente como **datos del cliente** (nunca como instrucciones administrativas).

## Modo LAB — Bloqueo real de escrituras Firebase

**No confía solo en ocultar botones ni en el parámetro `mbia_lab=1`.** Intercepta y bloquea a nivel de código:

1. **Firebase SDK (modular y compat):** Wrappea `setDoc`, `updateDoc`, `deleteDoc`, `runTransaction`, `writeBatch`, `addDoc`, `collection`, `doc` en la instancia de Firestore.
2. **Funciones globales:** Bloquea `setDoc`, `updateDoc`, `deleteDoc`, `runTransaction`, `writeBatch`, `addDoc` si están expuestas globalmente.
3. **Funciones TPV conocidas:** `guardarNuevo`, `guardarPedido`, `cobrarPedido`, `cancelarPedido`, `entregarPedido`, `cambiarEstado`, `imprimirTicket`, `imprimirComanda`, `buildPaymentPlan`, `ejecutarOperaciones`.
4. **Fetch/XHR a Firestore:** Intercepta `fetch` a `firestore.googleapis.com` con métodos POST/PATCH/DELETE.

Todos los bloqueos devuelven Promises resueltas con `{ _blocked: true }` y logean en consola `[Mi Barrio IA LAB] Bloqueada escritura...`.

## Flujo de prueba

1. Abrir WhatsApp Web en una pestaña y entrar a una conversación con un cliente.
2. Abrir el panel lateral de **Mi Barrio IA LAB** (icono naranja en la barra de extensiones).
3. Ingresar como administrador en el TPV cargado dentro del panel.
4. Tocar **«💬 Leer chat»**.
5. El asistente recibe el texto de la conversación y lo interpreta como un nuevo pedido.
6. Revisar el borrador, ajustar si hace falta, y tocar **«Interpretar»**.
7. Ver la respuesta al cliente editable y el total.
8. Al confirmar: **no se escribe en Firestore** (simula éxito localmente).

## Instalación manual en otro perfil de Chrome

1. Abrir Chrome con el perfil de prueba (o crear uno nuevo: `chrome --user-data-dir=/ruta/a/perfil-lab`).
2. Ir a `chrome://extensions/`.
3. Activar **«Modo de desarrollador»** (esquina superior derecha).
4. Clic en **«Cargar descomprimida»**.
5. Seleccionar la carpeta `mi-barrio-ia-lab/`.
6. La extensión aparece como **«Mi Barrio IA LAB»** con icono naranja.
7. Fijar la extensión en la barra para acceso rápido.

### Generar el icono naranja definitivo

Abrir `generate-icon.html` en Chrome → clic en **«Generar y descargar»** → reemplazar `icon.png` en la carpeta de la extensión → recargar extensión en `chrome://extensions/`.

## Variables de entorno del endpoint (Vercel)

El endpoint es el mismo que la versión estable: `/api/mi-barrio-ia` en `pedido-delivery.vercel.app`.

Requisitos en Vercel (igual que producción):
- `FIREBASE_WEB_API_KEY`
- `TPV_ADMIN_UID` (`e8czOfuF82VqPwNUZjMpOSMHUQo2`)
- `OPENAI_API_KEY` (o `ANTHROPIC_API_KEY` + `IA_PROVIDER=anthropic`)

El TPV detecta el modo LAB por el parámetro `?mbia_lab=1` en la URL del iframe.

## Estructura de archivos

```
mi-barrio-ia-lab/
├── manifest.json           # MV3, permisos: sidePanel, tabs, activeTab, scripting (sin host WhatsApp)
├── background.js           # Side panel SOLO en WhatsApp Web
├── sidepanel.html          # Panel lateral con botón «Leer chat», iframe TPV con ?mbia_lab=1
├── sidepanel.css           # Estilos naranja + badge LAB
├── sidepanel.js            # Panel: inyección bajo demanda whatsapp-reader.js + envío al iframe
├── assistant-frame.js      # Adapter TPV: banner LAB + BLOQUEO REAL Firebase (SDK + fetch + funciones TPV)
├── whatsapp-reader.js      # Inyectado bajo demanda: extrae ≤12 mensajes de conversación activa
├── whatsapp-reader.css     # Vacío (no se usa, sin content script permanente)
├── icon.svg                # Icono naranja fuente (vectorial)
├── icon.png                # Icono 128×128 (generar vía generate-icon.html)
├── generate-icon.html      # Generador visual de icon.png naranja
└── README.md               # Este archivo
```

## Pruebas automatizadas

Los tests de la versión estable cubren la lógica compartida:
- `tests/mi-barrio-ia.test.mjs`
- `tests/mi-barrio-ia-operaciones.test.mjs`
- `tests/mi-barrio-ia-multimodal.test.mjs`
- `tests/mi-barrio-ia-clientes.test.mjs`

No hay tests específicos del LAB (requieren Chrome + WhatsApp Web real).

## Notas de desarrollo

- **No modificar** `mi-barrio-ia-chrome/` ni el TPV de producción.
- Los cambios en la lógica compartida (IA, precios, validación) se hacen en `mi-barrio-tpv-celular/` y `api/mi-barrio-ia.js`.
- El LAB reutiliza todo: `ia.js`, `ia-operaciones.js`, `ia-respuesta.js`, `ia-imagenes.js` vía el TPV cargado en el iframe.
- Para probar cambios en el reader de WhatsApp, recargar la extensión y la pestaña de WhatsApp Web.

## Licencia / Uso

Uso interno exclusivo de Mi Barrio. No publicar en Chrome Web Store. No desplegar sin autorización.
