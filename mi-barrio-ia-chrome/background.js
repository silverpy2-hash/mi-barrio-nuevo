// El panel lateral existe SOLO en pestañas de WhatsApp (https://whatsapp.com*).
// No inyecta scripts, no lee el DOM, no usa content_scripts ni host_permissions:
// únicamente compara la URL de la pestaña y habilita/deshabilita el panel y el icono.
const PANEL_PATH = 'sidepanel.html';

function isWhatsAppUrl(url) {
    return typeof url === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)?whatsapp\.com(?:[/?#]|$)/.test(url);
}

async function applyTab(tabId, url) {
    if (!tabId) return;
    const onWhatsApp = isWhatsAppUrl(url);
    try {
        // Al deshabilitar no se envía path: la pestaña queda sin panel disponible.
        await chrome.sidePanel.setOptions(onWhatsApp
            ? { tabId, path: PANEL_PATH, enabled: true }
            : { tabId, enabled: false });
        if (chrome.action) {
            if (onWhatsApp) await chrome.action.enable(tabId);
            else await chrome.action.disable(tabId);
        }
        // Chrome 141+: si el panel quedó abierto, se cierra al entrar a otra web.
        if (!onWhatsApp && typeof chrome.sidePanel.close === 'function') {
            await chrome.sidePanel.close({ tabId }).catch(() => {});
        }
    } catch {
        console.warn('[Mi Barrio IA] No se pudo actualizar el panel lateral para la pestaña', tabId);
    }
}

async function evaluateAllTabs() {
    try {
        const tabs = await chrome.tabs.query({});
        await Promise.all(tabs.map(tab => applyTab(tab.id, tab.url)));
    } catch {
        console.warn('[Mi Barrio IA] No se pudieron evaluar las pestañas abiertas.');
    }
}

async function configurePanel() {
    try {
        // Sin opciones por pestaña, el panel queda apagado en todas partes.
        // Cada pestaña de WhatsApp lo habilita explícitamente después.
        await chrome.sidePanel.setOptions({ enabled: false });
        await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    } catch {
        console.warn('[Mi Barrio IA] No se pudo configurar el comportamiento del panel.');
    }
}

async function prepare() {
    await configurePanel();
    await evaluateAllTabs();
}

chrome.runtime.onInstalled.addListener(prepare);
chrome.runtime.onStartup.addListener(prepare);
chrome.tabs.onActivated.addListener(async activeInfo => {
    const tab = await chrome.tabs.get(activeInfo.tabId).catch(() => null);
    if (tab) await applyTab(tab.id, tab.url);
});
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (changeInfo.url || changeInfo.status === 'complete' || !tab) {
        await applyTab(tabId, tab?.url);
    }
});
chrome.tabs.onCreated.addListener(tab => applyTab(tab.id, tab.url));
chrome.tabs.onReplaced?.addListener(async (addedTabId, removedTabId) => {
    const tab = await chrome.tabs.get(addedTabId).catch(() => null);
    await applyTab(addedTabId, tab?.url);
    await applyTab(removedTabId, '');
});
prepare().catch(() => {});
