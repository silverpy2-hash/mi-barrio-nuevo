# Mi Barrio IA — extensión privada de Chrome

Panel lateral con el **asistente ya publicado**, su acceso Firebase, clientes,
delivery, vista previa y confirmación mediante el alta existente. No modifica
archivos del TPV ni necesita otro despliegue. Requiere Chrome 116+ de escritorio.

## Instalar localmente

1. Abrí `chrome://extensions` y activá **Modo de desarrollador**.
2. Elegí **Cargar descomprimida** y seleccioná esta carpeta:
   `F:\proyecto nuevo mi barrrio\mi-barrio-ia-chrome` (la que contiene `manifest.json`).
3. Fijá **Mi Barrio IA** con la chincheta del menú de extensiones.
4. Tocá su icono: se abre el panel lateral. Ingresá con el administrador del TPV
   si aún no hay sesión. Nunca pegues claves de Anthropic/Firebase en la extensión.
5. Abrí `https://web.whatsapp.com/`: el panel está habilitado **solo allí**;
   en otras páginas se deshabilita. Copiá y pegá manualmente el pedido, usá
   **🎤 Dictar** o pegá hasta dos capturas con Ctrl+V. Revisá el total y la
   respuesta antes de confirmar.

No requiere Chrome Web Store, ZIP, instalación de Node ni compilar archivos.
Conservá la carpeta instalada; para actualizar archivos usá **Recargar** en
`chrome://extensions`. El botón ↻ del panel **Actualizar** recarga la página.
**Limpiar** descarta texto, capturas, borrador y respuesta sin tocar pedidos ni
el contador de consumo. Versión 1.0.4: desde el mismo campo podés cobrar, cambiar
estados, cancelar, consultar deudas y solicitar tickets/comandas. Chrome puede
solicitar el permiso de pestañas solo para habilitar el panel según la URL, nunca
para leer conversaciones.

## Acceso, dictado y privacidad

| Tema | Comportamiento |
|------|----------------|
| Sesión | El iframe abre `https://pedido-delivery.vercel.app/mi-barrio-tpv-celular/index.html`. Firebase verifica el mismo administrador. Chrome puede compartir la sesión de ese dominio gracias al permiso de host; si no, iniciá sesión dentro del panel. El endpoint se resuelve en ese mismo dominio: `https://pedido-delivery.vercel.app/api/mi-barrio-ia`. |
| Pedidos | Son pedidos reales. Usa `ia.js`, el endpoint de Claude y `guardarNuevo()` ya existentes; no hay otro motor de precios ni otra escritura de pedidos. |
| Credenciales | Las claves privadas siguen exclusivamente en Vercel. La extensión no extrae ni guarda contraseñas o tokens. **Cerrar sesión de Mi Barrio** delega en el botón de salida existente y puede cerrar también la sesión compartida del TPV en este navegador. |
| Permisos | `sidePanel`, `tabs` (solo para comprobar la URL de la pestaña) y el dominio de Mi Barrio. No lee títulos ni almacena URLs; no solicita cookies, `activeTab`, `scripting`, capturas, lectura del portapapeles ni permisos de host para WhatsApp. Las capturas se pegan manualmente en el campo; **Copiar respuesta** solo escribe texto previa pulsación del botón. |
| Adaptador | El único script de contenido está limitado a la URL del TPV y solo se activa dentro del iframe de esta extensión con `mbia_side_panel=1`. Oculta la navegación y abre el asistente; no cambia Firebase ni lee campos. El TPV normal permanece intacto. |
| Voz | Reutiliza el reconocimiento de voz del TPV; se inicia únicamente al tocar Dictar. El iframe permite solicitar micrófono, pero la disponibilidad/permiso depende de Chrome y del equipo. Si se bloquea, autorizá el micrófono en **Abrir TPV** o usá dictado del sistema (Windows: `Win+H`) sobre el campo de texto. No graba conversaciones ni captura audio de pestañas. |

La extensión no lee conversaciones, no detecta contactos de WhatsApp, no toma
capturas por sí misma y no envía mensajes. La página activa nunca se entrega al
asistente. El texto que pegues/dictes y las capturas que pegues manualmente se
procesan por el endpoint existente al tocar **Interpretar**; las imágenes se
comprimen en el navegador, se envían como máximo dos por consulta y no se
guardan. Cerrar el panel puede descartar su borrador; no crea un pedido.

## Comprobar en Chrome (manual)

- [ ] En WhatsApp Web abrir el panel e iniciar sesión; al cambiar a otra página debe deshabilitarse.
- [ ] Escribir/dictar un pedido y seleccionar un cliente si hay coincidencias.
- [ ] Pegar hasta dos capturas con Ctrl+V, quitar una con **×** y rechazar la tercera.
- [ ] Revisar ubicación, delivery, pago pendiente, total y tiempo estimado.
- [ ] Probar **Copiar respuesta**, editar minutos y confirmar; debe decir **Pedido confirmado** y conservar la respuesta.
- [ ] Tocar **Limpiar** y verificar que no borre pedidos ni el contador de consumo.
- [ ] Probar **Editar en formulario** y volver al asistente al cerrar el formulario.
- [ ] Confirmar solo un pedido de prueba autorizado; comprobarlo en el TPV.
- [ ] Abrir el TPV normal y comprobar que conserva su interfaz habitual.

Si el sitio no carga, revisá conexión, acceso al dominio en los permisos de la
extensión y posibles restricciones de iframe de Vercel. Usá **Abrir TPV** como
alternativa; no desactives protecciones ni publiques claves para solucionarlo.

Verificación local sin Firebase/Claude: `node --test tests/mi-barrio-ia-chrome.test.mjs`
desde la raíz del repositorio. La instalación real, sesión y micrófono requieren
comprobación en Chrome; los tests simulados no sustituyen esa prueba.
