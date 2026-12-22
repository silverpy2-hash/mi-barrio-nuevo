// Habilita el panel lateral solo en pestañas de WhatsApp Web.
// No inyecta scripts, no lee el DOM, no usa content_scripts ni host_permissions.
async function updatePanelForTab(tabId, url) {
    const isWhatsApp = typeof url === 'string' && url.startsWith('https://web.whatsapp.com');
    try {
        await chrome.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: isWhatsApp });
    } catch {
        console.warn('[Mi Barrio IA] No se pudo actualizar el panel lateral para la pestaña', tabId);
    }
}

async function onTabActivated(activeInfo) {
    const tab = await chrome.tabs.get(activeInfo.tabId).catch(() => null);
    if (tab) await updatePanelForTab(tab.id, tab.url);
}

async function onTabUpdated(tabId, changeInfo, tab) {
    if (changeInfo.url || changeInfo.status === 'complete') {
        await updatePanelForTab(tabId, tab?.url);
    }
}

async function configurePanel() {
    try {
        await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    } catch {
        console.warn('[Mi Barrio IA] No se pudo configurar el comportamiento del panel.');
    }
}

chrome.runtime.onInstalled.addListener(configurePanel);
chrome.runtime.onStartup.addListener(configurePanel);
chrome.tabs.onActivated.addListener(onTabActivated);
chrome.tabs.onUpdated.addListener(onTabUpdated);
configurePanel();