import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { DesktopAuthBridge } from './components/DesktopAuthBridge';
import './index.css';

const params = new URLSearchParams(window.location.search);
let desktopAuthState = params.get('desktopAuthState');
let desktopPort = params.get('desktopPort');
let desktopScope = params.get('scope');

if (!desktopAuthState) {
  try {
    const saved = sessionStorage.getItem('mr_shop_desktop_bridge_ctx');
    if (saved) {
      const parsed = JSON.parse(saved) as { state?: string; port?: string; scope?: string };
      if (parsed.state) {
        desktopAuthState = parsed.state;
        desktopPort = parsed.port ?? null;
        desktopScope = parsed.scope ?? null;
      }
    }
  } catch {
    // Ignore malformed sessionStorage
  }
}

if ('serviceWorker' in navigator && !desktopAuthState) {
  window.addEventListener('load', () => {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;
    let lastUpdateCheck = 0;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || refreshing) return;
      refreshing = true;
      window.location.reload();
    });

    const baseUrl = import.meta.env.BASE_URL;
    navigator.serviceWorker
      .register(`${baseUrl}sw.js`, { scope: baseUrl, updateViaCache: 'none' })
      .then((reg) => {
        const triggerUpdate = () => {
          const now = Date.now();
          if (now - lastUpdateCheck < 30_000) return;
          lastUpdateCheck = now;
          reg.update().catch(() => undefined);
        };

        if (reg.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        }

        reg.addEventListener('updatefound', () => {
          const next = reg.installing;
          if (!next) return;
          next.addEventListener('statechange', () => {
            if (next.state === 'installed' && navigator.serviceWorker.controller) {
              next.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });

        triggerUpdate();
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            triggerUpdate();
          }
        });
      })
      .catch(() => undefined);
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {desktopAuthState ? (
      <DesktopAuthBridge
        authState={desktopAuthState}
        desktopPort={desktopPort}
        includeDriveScope={desktopScope === 'drive'}
      />
    ) : (
      <App />
    )}
  </StrictMode>
);
