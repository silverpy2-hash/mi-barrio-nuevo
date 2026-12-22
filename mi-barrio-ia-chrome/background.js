// Habilita el panel lateral nativo. No consulta pestañas ni lee páginas.
async function configurePanel() {
    try {
        await chrome.sidePanel.setOptions({ path: 'sidepanel.html', enabled: true });
        await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    } catch {
        console.warn('[Mi Barrio IA] No se pudo configurar el panel lateral.');
    }
}
chrome.runtime.onInstalled.addListener(configurePanel);
chrome.runtime.onStartup.addListener(configurePanel);
configurePanel();
