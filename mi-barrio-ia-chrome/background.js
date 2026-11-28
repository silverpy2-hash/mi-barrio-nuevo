// Read ONLY the tab URL to enable the native panel on WhatsApp Web.
// No content scripts/host permissions for WhatsApp, cookies or DOM access.
function isWhatsApp(url) {
    try { return new URL(url).origin === 'https://web.whatsapp.com'; }
    catch { return false; }
}
async function configureTab(tabId, url) {
    try {
        await chrome.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: isWhatsApp(url) });
    } catch { /* A closed/replaced tab needs no further action. */ }
}
async function configurePanel() {
    try {
        // Fail closed globally; explicitly enable only matching tabs.
        await chrome.sidePanel.setOptions({ enabled: false });
        await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
        const tabs = await chrome.tabs.query({});
        await Promise.all(tabs.map(tab => configureTab(tab.id, tab.url)));
    } catch { console.warn('[Mi Barrio IA] No se pudo configurar el panel lateral.'); }
}
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url !== undefined || change.status) configureTab(tabId, change.url || tab.url);
});
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
    try { const tab = await chrome.tabs.get(tabId); await configureTab(tabId, tab.url); }
    catch { /* Tab closed during activation. */ }
});
chrome.runtime.onInstalled.addListener(configurePanel);
chrome.runtime.onStartup.addListener(configurePanel);
configurePanel();
