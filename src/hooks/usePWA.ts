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
// Types
// ============================================================================

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
  interface WindowEventMap {
    beforeinstallprompt: BeforeInstallPromptEvent;
  }
}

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

export interface UseServiceWorkerResult {
  /** Whether the app is ready for offline use */
  offlineReady: boolean;
  /** Whether a new version is available */
  needRefresh: boolean;
  /** Update to the new version */
  updateServiceWorker: () => void;
  /** Dismiss the update notification */
  dismissUpdate: () => void;
}

/** How often a long-open browser session re-checks for a new deployment (~1h). */
const SW_UPDATE_POLL_MS = 60 * 60 * 1000;

/**
 * Hook for service worker updates
 * Note: This integrates with vite-plugin-pwa's virtual module
 */
export function useServiceWorker(): UseServiceWorkerResult {
  const [offlineReady, setOfflineReady] = useState(false);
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
          if (cancelled) return;
          setNeedRefresh(true);
        },
        onOfflineReady() {
          if (cancelled) return;
          setOfflineReady(true);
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

  const dismissUpdate = useCallback(() => {
    setOfflineReady(false);
    setNeedRefresh(false);
  }, []);

  return {
    offlineReady,
    needRefresh,
    updateServiceWorker,
    dismissUpdate,
  };
}
