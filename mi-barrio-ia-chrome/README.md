# Mi Barrio IA — panel lateral 1.1.3

Panel lateral nativo de Chrome que muestra el asistente existente del TPV.
Las conversaciones llegan por YCloud → Firebase → `/api/ycloud-inbox`.
Con el permiso único `sidePanel`, el panel se abre manualmente desde su icono y no comprueba la URL ni la pestaña activa. No lee mensajes ni modifica WhatsApp. La IA, el TPV y las integraciones no se modifican con esta actualización.

## Antes de usar: seguridad del número

1. En `chrome://extensions/`, desactivá las versiones anteriores **Mi Barrio IA LAB**, **Mi Barrio IA 2** y cualquier otra extensión que lea o automatice WhatsApp. Revisá también otros perfiles de Chrome que uses.
2. Esta actualización corresponde exclusivamente a la carpeta `mi-barrio-ia-chrome/`. No actualiza ni vuelve seguras las otras extensiones instaladas.
3. No uses botones de lectura, pegado automático o envío de esas versiones antiguas.

No se conoce la causa confirmada del bloqueo anterior del número. Eliminar acceso y automatización de WhatsApp Web elimina esos mecanismos de esta extensión, pero no garantiza que Meta nunca aplique restricciones por otros motivos. Las políticas y el uso de la API siguen siendo responsabilidad del negocio.

## Instalar o recargar

1. Abrí `chrome://extensions/` y activá **Modo de desarrollador**.
2. Si ya cargaste esta misma carpeta, pulsá **Recargar** en **Mi Barrio IA**. Si no, elegí **Cargar descomprimida** y seleccioná `mi-barrio-ia-chrome/`.
3. Verificá la versión **1.1.3**. El manifiesto declara únicamente `"permissions": ["sidePanel"]`; no pide `tabs`, acceso a sitios ni permisos de inyección.
4. Cerrá completamente las ventanas de Chrome y volvé a abrirlo después de actualizar desde la versión antigua: así no quedan paneles ni configuraciones de pestañas antiguos en esa sesión.
5. Pulsá el icono de **Mi Barrio IA** para abrir el panel lateral (por ejemplo, junto a WhatsApp Web). En la configuración de apariencia de Chrome podés elegir mostrar el panel a la derecha. Si persiste un panel global antiguo tras reiniciar Chrome, quitá únicamente esta extensión y volvé a cargar la misma carpeta descomprimida.
6. Iniciá sesión con el login normal del TPV. Puede ser necesario volver a iniciar sesión dentro del panel; la extensión no copia sesiones ni credenciales desde otra pestaña.

Esta actualización es local a la extensión: no requiere despliegue ni cambios en el TPV alojado, Firebase, YCloud o cabeceras de seguridad. Las carpetas antiguas se conservan hasta confirmar cuáles retirar.

## Uso

1. Abrí la bandeja **WhatsApp** del asistente y pulsá **Actualizar**.
2. Seleccioná una conversación recibida por la API y elegí **Usar conversación en la IA**.
3. Interpretá, revisá y, si corresponde, usá **Editar en formulario**.
4. Confirmá con el botón normal del asistente. Se conservan sus validaciones y permisos.
5. Pulsá **Copiar respuesta**. Si querés responder por WhatsApp Web, pegá y enviá vos manualmente. La extensión no lo hace.

## Límites comprobables

| Elemento | Estado |
|---|---|
| Permisos de extensión | Solo `sidePanel` |
| Permisos de sitios obligatorios u opcionales | Ninguno |
| `tabs`, `activeTab`, `scripting`, `debugger`, `webRequest`, cookies | No usados |
| Content scripts, inyección, lector o pegado en WhatsApp | No incluidos |
| Detección de pestaña/página principal | Ninguna; el panel solo se controla desde su propio icono |
| Datos y sesión | Solo el sitio del TPV, dentro de su propio iframe |
| Claves privadas | No incluidas; permanecen en el servidor |
| CSP/cabeceras del sitio | No se modifican ni se evaden |

El iframe solo puede cargar `https://pedido-delivery.vercel.app`. Su permiso de micrófono y escritura del portapapeles pertenece al sitio embebido para el dictado y **Copiar respuesta**; no concede lectura del portapapeles ni acceso a WhatsApp. No hay puente de mensajes entre la extensión y el sitio.

## Verificación manual en Chrome

- [ ] Desactivar las extensiones LAB/IA 2 anteriores y reiniciar Chrome.
- [ ] Sin WhatsApp Web abierto, comprobar que el icono abre el panel lateral (el panel no depende de la URL activa).
- [ ] Abrir WhatsApp Web y comprobar que el icono permite abrir el asistente.
- [ ] Ver el login normal y, al ingresar, el asistente compacto con la bandeja API.
- [ ] Actualizar y seleccionar una conversación existente; interpretar y abrir/cancelar la edición.
- [ ] Confirmar solo un pedido real autorizado: no confirmar pedidos de prueba en producción.
- [ ] Copiar una respuesta: debe quedar en el portapapeles, sin pegado ni envío automático.
- [ ] Cambiar de pestaña o navegar a otro sitio: la extensión no lee la URL ni la página de la pestaña activa.

Pruebas automatizadas: `node --test tests/mi-barrio-ia-chrome.test.mjs`.
Incluyen el permiso único `sidePanel`, ausencia de acceso a pestañas/sitios/inyección, habilitación del panel lateral sin inspeccionar URLs y reutilización del login/edición. No sustituyen la prueba de una extensión instalada en Chrome ni una sesión real del administrador.
