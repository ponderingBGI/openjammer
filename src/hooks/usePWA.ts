/**
 * PWA Hooks - Progressive Web App functionality
 *
 * Features:
 * - Install prompt detection and triggering
 * - Online/offline status
 * - Service worker update handling
 */

import { useState, useEffect, useCallback } from 'react';
import { isTauri } from '../ai/tauri';

// ============================================================================
// Online Status Hook
// ============================================================================

/**
 * Hook for online/offline status with reactive updates
 */
export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

// ============================================================================
// Service Worker Update Hook
// ============================================================================

interface UseServiceWorkerResult {
  /** Whether a new version is available */
  needRefresh: boolean;
  /** Update to the new version */
  updateServiceWorker: () => void;
}

/** How often a long-open browser session re-checks for a new deployment (~1h). */
const SW_UPDATE_POLL_MS = 60 * 60 * 1000;

/**
 * Whether a new version waits behind the one this browser has. A page that is
 * reloaded while its very first version is still being stored hears of that
 * one as if it were new: nothing is behind it, so there is nothing to update.
 */
async function newVersionWaits(): Promise<boolean> {
  const registration = await navigator.serviceWorker.getRegistration();
  return Boolean(registration?.active && registration.waiting);
}

/**
 * Hook for service worker updates
 * Note: This integrates with vite-plugin-pwa's virtual module
 */
export function useServiceWorker(): UseServiceWorkerResult {
  const [needRefresh, setNeedRefresh] = useState(false);
  const [updateSW, setUpdateSW] = useState<(() => void) | null>(null);
  const native = isTauri();

  useEffect(() => {
    if (native) return;
    let cancelled = false;
    // A long-open session (a live set) may never navigate, so the browser's own
    // SW update checks (navigation + ~24h) can miss a fresh deploy. Poll for one
    // periodically; a found update is surfaced via onNeedRefresh and applied on
    // idle by PwaUpdatePrompt (never reloads under live audio). Cleared on unmount.
    let updatePoll: ReturnType<typeof setInterval> | undefined;
    // Dynamic import to avoid issues during SSR/testing
    import('virtual:pwa-register').then(({ registerSW }) => {
      if (cancelled) return;
      const update = registerSW({
        onNeedRefresh() {
          void newVersionWaits().then((waits) => {
            if (waits && !cancelled) setNeedRefresh(true);
          });
        },
        onRegistered(registration: ServiceWorkerRegistration | undefined) {
          if (!cancelled && registration) {
            updatePoll = setInterval(() => {
              void registration.update();
            }, SW_UPDATE_POLL_MS);
          }
        },
        onRegisterError(error: Error) {
          console.error('[SW] Registration error:', error);
        },
      });
      if (!cancelled) setUpdateSW(() => update);
    }).catch(() => {
      // PWA not available (dev mode or unsupported)
    });
    return () => {
      cancelled = true;
      if (updatePoll) clearInterval(updatePoll);
    };
  }, [native]);

  const updateServiceWorker = useCallback(() => {
    if (updateSW) {
      updateSW();
    }
  }, [updateSW]);

  return { needRefresh, updateServiceWorker };
}
