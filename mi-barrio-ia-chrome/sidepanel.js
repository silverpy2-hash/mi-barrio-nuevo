// Panel lateral: solo controla el iframe propio.
// No lee la pestaña activa, no intercambia mensajes con el sitio ni toca WhatsApp.
const frame = document.getElementById('assistant');
const status = document.getElementById('status');
const reload = document.getElementById('reload');
let loaded = false;

frame.addEventListener('load', () => {
    loaded = true;
    status.hidden = true;
    status.dataset.error = 'false';
});

reload.addEventListener('click', () => {
    if (!window.confirm('Recargar descarta el borrador sin guardar. ¿Continuar?')) return;
    loaded = false;
    status.hidden = false;
    status.textContent = 'Cargando Mi Barrio…';
    status.dataset.error = 'false';
    frame.src = frame.src;
    scheduleLoadNotice();
});

function scheduleLoadNotice() {
    window.setTimeout(() => {
        if (loaded) return;
        status.textContent = 'Si no carga, verificá la conexión o abrí el TPV en una pestaña.';
        status.dataset.error = 'true';
    }, 15000);
}
