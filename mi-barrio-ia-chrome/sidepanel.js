const APP_ORIGIN = 'https://pedido-delivery.vercel.app';
const frame = document.getElementById('assistant');
const status = document.getElementById('status');
const labels = {
    login: 'Ingresá como administrador.',
    ready: '',
    unavailable: 'No se pudo abrir el asistente. Recargá o usá «Abrir TPV».',
};
let notified = false;
window.addEventListener('message', event => {
    // Only status enums from our OWN frame. Never accept commands, tokens,
    // customer data or messages from the website in the active browser tab.
    if (event.origin !== APP_ORIGIN || event.source !== frame.contentWindow) return;
    if (event.data?.type !== 'mbia-side-panel-status' || !Object.hasOwn(labels, event.data.status)) return;
    notified = true;
    status.textContent = labels[event.data.status];
    status.hidden = event.data.status === 'ready';
    status.dataset.error = String(event.data.status === 'unavailable');
});
document.getElementById('clear').addEventListener('click', () => {
    frame.contentWindow.postMessage({ type: 'mbia-side-panel-clear' }, APP_ORIGIN);
});
document.getElementById('reload').addEventListener('click', () => {
    if (!window.confirm('Recargar descarta el borrador sin guardar. ¿Continuar?')) return;
    notified = false;
    status.hidden = false;
    status.textContent = 'Cargando Mi Barrio…';
    status.dataset.error = 'false';
    frame.src = frame.src;
    scheduleLoadNotice();
});
function scheduleLoadNotice() {
    window.setTimeout(() => {
        if (notified) return;
        status.textContent = 'Si no carga, verificá conexión/permisos de la extensión o usá «Abrir TPV».';
        status.dataset.error = 'true';
    }, 15000);
}
scheduleLoadNotice();
