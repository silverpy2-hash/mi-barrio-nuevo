// Habilita el panel lateral solo en pestañas de WhatsApp (https://whatsapp.com*).
// No inyecta scripts, no lee el DOM, no usa content_scripts ni host_permissions.
async function updatePanelForTab(tabId, url) {
    const isWhatsApp = typeof url === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)?whatsapp\.com(?:[/?#]|$)/.test(url);
    try {
        await chrome.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: isWhatsApp });
    } catch {
        console.warn('[Mi Barrio IA] No se pudo actualizar el panel lateral para la pestaña', tabId);
    }
}

async function evaluateAllTabs() {
    try {
        const tabs = await chrome.tabs.query({});
        for (const tab of tabs) {
            if (tab.id && tab.url) {
                await updatePanelForTab(tab.id, tab.url);
            }
        }
    } catch {
        console.warn('[Mi Barrio IA] No se pudieron evaluar las pestañas abiertas.');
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

chrome.runtime.onInstalled.addListener(async () => {
    await configurePanel();
    await evaluateAllTabs();
});
chrome.runtime.onStartup.addListener(async () => {
    await configurePanel();
    await evaluateAllTabs();
});
chrome.tabs.onActivated.addListener(onTabActivated);
chrome.tabs.onUpdated.addListener(onTabUpdated);
configurePanel();
evaluateAllTabs();