// Presentation adapter ONLY for the TPV iframe inside this extension.
// Never runs on WhatsApp, reads field values, or touches Firebase/fetch.
(() => {
    const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/, '');
    if (window.parent === window || location.ancestorOrigins[0] !== extensionOrigin ||
        new URL(location.href).searchParams.get('mbia_side_panel') !== '1') return;
    const style = document.createElement('style');
    style.textContent = `
        html, body.tpv-mobile-ui { min-width: 0 !important; background: #f7f5f0; }
        body.tpv-mobile-ui { padding: 0 !important; }
        #panel > :not(#mbia-modal), #mbia-fab { display: none !important; }
        #login { min-height: calc(100dvh - 48px) !important; }
        #login > div { width: 100%; max-width: 420px; }
        body.tpv-mobile-ui #mbia-modal {
            padding: 0; background: #f7f5f0; bottom: 42px; align-items: stretch;
        }
        body.tpv-mobile-ui #mbia-modal .mbia-sheet {
            max-width: none; max-height: none; height: 100%; border-radius: 0; box-shadow: none;
        }
        body.tpv-mobile-ui #mbia-modal .mbia-head,
        body.tpv-mobile-ui #mbia-modal .mbia-close { display: none; }
        body.tpv-mobile-ui #mbia-modal .mbia-body { flex: 1; padding: 10px; }
        body.tpv-mobile-ui #mbia-modal .mbia-chip { min-height: 40px; }
        #mbia-extension-session {
            position: fixed; bottom: 0; left: 0; right: 0; z-index: 100;
            padding: 5px 10px; border-top: 1px solid #e4ddd2; background: #f7f5f0;
            font: 12px system-ui; text-align: right;
        }
        #mbia-extension-session[hidden] { display: none; }
        #mbia-extension-session button {
            min-height: 30px; border: 1px solid #d6ccbd; border-radius: 8px;
            padding: 3px 10px; color: #8d2838; background: white; cursor: pointer;
        }
    `;
    document.head.appendChild(style);
    const session = document.createElement('div');
    session.id = 'mbia-extension-session';
    session.hidden = true;
    const logout = document.createElement('button');
    logout.type = 'button';
    logout.textContent = 'Cerrar sesión de Mi Barrio';
    logout.addEventListener('click', () => document.getElementById('btn-salir')?.click());
    session.appendChild(logout);
    document.body.appendChild(session);
    window.addEventListener('message', event => {
        // The only parent command is an explicit user click on Limpiar.
        // Never accept save, network, clipboard or arbitrary DOM commands.
        if (event.source !== window.parent || event.origin !== extensionOrigin ||
            event.data?.type !== 'mbia-side-panel-clear') return;
        document.getElementById('mbia-clear')?.click();
    });

    const visible = node => node && !node.classList.contains('hidden');
    let lastStatus = '';
    let expired = false;
    function notify(status) {
        if (lastStatus === status) return;
        lastStatus = status;
        window.parent.postMessage({ type: 'mbia-side-panel-status', status }, extensionOrigin);
    }
    function sync() {
        const panel = document.getElementById('panel');
        const loggedIn = !!visible(panel);
        const manualOpen = !!visible(document.getElementById('modal-nuevo'));
        const showSession = loggedIn && !manualOpen;
        if (session.hidden === showSession) session.hidden = !showSession;
        if (!loggedIn) { notify('login'); return; }
        const fab = document.getElementById('mbia-fab');
        const modal = document.getElementById('mbia-modal');
        if (!fab || !modal) { if (expired) notify('unavailable'); return; }
        // Preserve the assistant's existing "Edit in form" and save paths.
        // Reopen the assistant only after the manual form has been dismissed.
        if (!visible(modal) && !manualOpen) fab.click();
        notify('ready');
    }
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    sync();
    window.setTimeout(() => { expired = true; sync(); }, 15000);
    window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
})();
