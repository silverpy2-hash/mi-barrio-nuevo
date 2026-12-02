// Mi Barrio IA 2 - Background service worker
// Enables the side panel ONLY on WhatsApp Web tabs.
// The TPV runs inside the panel iframe; no permanent access to WhatsApp pages.

function isWhatsApp(url) {
    try { return new URL(url).origin === 'https://web.whatsapp.com'; }
    catch { return false; }
}

// Per-tab enable/disable (official side panel pattern):
// the panel is enabled only on WhatsApp Web tabs.
async function configureTab(tabId, url) {
    if (!Number.isInteger(tabId)) return;
    try {
        await chrome.sidePanel.setOptions({
            tabId,
            path: 'sidepanel.html',
            enabled: isWhatsApp(url),
        });
    } catch (e) {
        // A closed/replaced tab needs no further action.
    }
}

async function configureAllTabs() {
    try {
        // New/unconfigured tabs must never inherit an enabled global panel.
        await chrome.sidePanel.setOptions({ enabled: false });
        const tabs = await chrome.tabs.query({});
        await Promise.all(tabs.map(tab => configureTab(tab.id, tab.url)));
    } catch (e) {
        console.warn('[Mi Barrio IA 2] No se pudo configurar las pestañas:', e);
    }
}

// Toolbar click opens the panel. Set once, at the top level of the worker, so it
// always applies even if any tab configuration fails later.
try {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => {
        console.warn('[Mi Barrio IA 2] No se pudo activar la apertura por clic:', e);
    });
} catch (e) {
    console.warn('[Mi Barrio IA 2] sidePanel no disponible:', e);
}

// Direct fallback: when openPanelOnActionClick is honored this listener does not
// fire; if it is not, the click still opens the panel for the current tab.
chrome.action.onClicked.addListener((tab) => {
    if (tab && tab.active && Number.isInteger(tab.id) && isWhatsApp(tab.url)) {
        chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
    }
});

// Keyboard shortcut: the command gesture grants activeTab for the current tab,
// then opens the panel so «Leer chat» can read it with temporary access.
chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'leer-chat-whatsapp') return;
    if (!tab || !tab.active || !Number.isInteger(tab.id) || !isWhatsApp(tab.url)) return;
    // Call open() directly in the gesture (no await before it).
    chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url !== undefined || change.status === 'complete') {
        configureTab(tabId, change.url || (tab && tab.url));
    }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
    try {
        const tab = await chrome.tabs.get(tabId);
        await configureTab(tabId, tab.url);
    } catch (e) { /* Tab closed during activation. */ }
});

chrome.runtime.onInstalled.addListener(configureAllTabs);
chrome.runtime.onStartup.addListener(configureAllTabs);
configureAllTabs();
