/**
 * OpenJammer - Node-based music generation tool
 */

import { useState, useEffect, useMemo, lazy, Suspense } from 'react';
import { Toaster } from 'sonner';
import { NodeCanvas } from './components/Canvas/NodeCanvas';
import { LiveAnnouncer } from './a11y/LiveAnnouncer';
import { Topbar } from './components/Shell/Topbar';
import { saveProjectNow } from './components/Shell/saveProjectNow';
import { TransportPillHost } from './components/Shell/TransportPillHost';
import { HelpPanel } from './components/Toolbar/HelpPanel';
import { HintLayer } from '@openjammer/oj-ui';
// The full settings surface (panels, guides, the low-latency walkthrough) is a
// modal opened on demand — never part of first paint. Code-split it behind a
// real dynamic import so its weight stays out of the entry chunk; it is already
// rendered only when `showSettings` is true, so the Suspense fallback is never
// seen on the hot path (it loads the first time the gear is opened).
const SettingsPanel = lazy(() =>
    import('./components/Settings/SettingsPanel').then((m) => ({
        default: m.SettingsPanel,
    })),
);
// Studio (one generator and its pictures, on the core) is its own chunk, loaded
// the first time it is opened: a page that never opens it never downloads it.
const StudioSurface = lazy(() => import('./components/Studio/StudioSurface'));
// The rooms of the dock (timeline, piano roll) are chunks of their own too, but
// rendered from the first frame: React asks for them right after first paint.
// Until then the dock shows its bare ground (`RoomPending`), in the same box.
const ArrangementSurface = lazy(() =>
    import('./components/Arrangement/ArrangementSurface').then((m) => ({ default: m.ArrangementSurface })),
);
const PianoRollSurfaceHost = lazy(() =>
    import('./components/PianoRoll/PianoRollSurfaceHost').then((m) => ({ default: m.PianoRollSurfaceHost })),
);
import { AskHost } from './components/Ask/AskHost';
import { DevLogPanel } from './components/DevLog/DevLogPanel';
import { IssueReporter } from './components/IssueReporter/IssueReporter';
import { AudioHealthPanel } from './components/AudioHealth/AudioHealthPanel';
import { PwaUpdatePrompt } from './components/PwaUpdatePrompt';
import { NativeUpdaterRunner } from './components/NativeUpdaterRunner';
import { Bench } from './components/Bench/Bench';
const PluginsPanel = lazy(() =>
    import('./components/Plugins/PluginsPanel').then((module) => ({
      default: module.PluginsPanel,
    })),
);
import { useCoreUsbLowLatencyDefault } from './hooks/useCoreUsbLowLatencyDefault';
import { useAudioStore } from './store/audioStore';
import { getSavedThemeId } from '@openjammer/oj-tokens';
import { useUiViewStore, type DockRoom, type EditingSurfaceId } from './store/uiViewStore';
import { DockEdge } from './components/Dock/DockEdge';
import { useFollowsDock, useTimelineAddon } from './components/Dock/dockMotion';
import { chromeHidden, showsTransport, useSurfaceMemory } from './components/Shell/surfaceMemory';
import { useBindingSet, useKeymapArbiter } from './keymap/useKeymap';
import { ExportHost } from './components/Export';
import { coreParts } from './core/coreParts';
import { isAddonOn } from './core/addons';
import { getInvoke } from './ai/tauri';
import './styles/global.css';

/**
 * Keep native plugin discovery out of the browser's first-paint bundle. The host
 * catches the first shortcut/command, then hands all later toggles to the mounted
 * panel's existing listeners. Once requested, the panel remains mounted so its
 * scan results and open/closed state survive subsequent toggles.
 */
function PluginsPanelHost() {
  const [requested, setRequested] = useState(false);
  /* The FIRST open happens before the panel exists, so this host is the only thing that hears that event. */
  const [context, setContext] = useState<'browse' | 'pick' | 'insert'>('browse');

  useBindingSet(useMemo(() => ({
    id: 'plugins-panel-toggle',
    scope: 'global' as const,
    entries: [{
      actionId: 'panel.plugins',
      run: () => {
        if (requested) window.dispatchEvent(new CustomEvent('openjammer:toggle-plugins'));
        else setRequested(true);
        return true;
      },
    }],
  }), [requested]));

  useEffect(() => {
    if (requested) return;
    const request = (event: Event) => {
      const detail = (event as CustomEvent<{ context?: 'browse' | 'pick' | 'insert' }>).detail;
      if (detail?.context) setContext(detail.context);
      setRequested(true);
    };
    window.addEventListener('openjammer:toggle-plugins', request);
    window.addEventListener('openjammer:open-browser', request);
    return () => {
      window.removeEventListener('openjammer:toggle-plugins', request);
      window.removeEventListener('openjammer:open-browser', request);
    };
  }, [requested]);

  if (!requested) return null;
  return (
    <Suspense fallback={null}>
      <PluginsPanel initiallyOpen context={context} />
    </Suspense>
  );
}

/** The hands go where they press or where focus lands, so the keys there answer. */
function useHands(): void {
  useEffect(() => {
    const follow = (event: Event) => {
      const root = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-surface-root]') : null;
      const at = root?.dataset.surfaceRoot;
      if (!root || (at !== 'canvas' && at !== 'arrangement' && at !== 'pianoroll')) return;
      useUiViewStore.getState().handsOn(at satisfies EditingSurfaceId);
      // Focus left behind in the other place would keep its keys answering.
      const focused = document.activeElement;
      if (event.type === 'pointerdown' && focused && focused !== document.body && !root.contains(focused) && focused.closest('[data-surface-root]')) {
        root.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', follow, true);
    document.addEventListener('focusin', follow);
    return () => {
      document.removeEventListener('pointerdown', follow, true);
      document.removeEventListener('focusin', follow);
    };
  }, []);
}

/** A file let go where nothing takes it does nothing: the browser would open it in place of the app. */
function useStrayFiles(): void {
  useEffect(() => {
    const keep = (event: DragEvent) => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', keep);
    window.addEventListener('drop', keep);
    return () => {
      window.removeEventListener('dragover', keep);
      window.removeEventListener('drop', keep);
    };
  }, []);
}

/** A room of the dock whose code is still loading: its ground, nothing on it. */
function RoomPending({ room, visible }: { room: DockRoom; visible: boolean }) {
  const follow = useFollowsDock<HTMLDivElement>();
  return <div ref={follow} className="surface-pending" data-surface-root={room} tabIndex={-1} hidden={!visible} aria-hidden="true" />;
}

function App() {
  useKeymapArbiter();
  useHands();
  useStrayFiles();
  const [showSettings, setShowSettings] = useState(false);
  // The core's banner comes with its lazy chunk (`core/coreMode.ts`); `null` until it has loaded.
  const CoreStatusHost = coreParts()?.CoreStatusHost;
  // On the core the engine opens the MIDI devices and keeps the samples: its own browser and library.
  const CoreMIDIHost = coreParts()?.CoreMIDIHost;
  const CoreLibraryHost = coreParts()?.CoreLibraryHost;
  const [toastTheme, setToastTheme] = useState<'light' | 'dark'>(() =>
    getSavedThemeId() === 'dark' ? 'dark' : 'light',
  );
  const surface = useUiViewStore((s) => s.surface);
  const songNodeId = useUiViewStore((s) => s.songNodeId);
  const dockOpen = useUiViewStore((s) => s.dockOpen);
  const dockRoom = useUiViewStore((s) => s.dockRoom);
  const { timeline, dockShown } = useTimelineAddon();
  // Whether the timeline is open, as the address asks or as it was left for the patch.
  useSurfaceMemory();
  // `?chrome=0`: no top bar and no transport pill, for a view that sits inside another product.
  const [chromeless] = useState(() => chromeHidden(window.location.search));
  // Studio mounts the first time it is opened and stays, so its field and takes are as they were.
  const [studioOpened, setStudioOpened] = useState(surface === 'studio');
  if (surface === 'studio' && !studioOpened) setStudioOpened(true);

  // Default Low Latency Mode ON when a USB / pro audio interface is in use — a
  // default, never an override, and never a mid-set restart (see the hook).
  useCoreUsbLowLatencyDefault();

  useEffect(() => {
    const syncToastTheme = () => {
      setToastTheme(getSavedThemeId() === 'dark' ? 'dark' : 'light');
    };
    window.addEventListener('openjammer:theme-change', syncToastTheme);
    window.addEventListener('storage', syncToastTheme);
    return () => {
      window.removeEventListener('openjammer:theme-change', syncToastTheme);
      window.removeEventListener('storage', syncToastTheme);
    };
  }, []);

  // Listen for settings toggle event (custom event)
  useEffect(() => {
    const handleToggleSettings = () => setShowSettings(prev => !prev);
    window.addEventListener('openjammer:toggle-settings', handleToggleSettings);
    return () => window.removeEventListener('openjammer:toggle-settings', handleToggleSettings);
  }, []);

  useBindingSet(useMemo(() => ({
    id: 'app-global',
    scope: 'global' as const,
    entries: [
      {
        actionId: 'file.save',
        run: () => {
          saveProjectNow();
          return true;
        },
      },
      {
        actionId: 'window.focusHost',
        run: () => { void getInvoke()?.('plugin_window_focus_host'); return true; },
      },
      {
        actionId: 'view.toggleArrangement',
        run: () => {
          if (!isAddonOn('timeline')) return false;
          useUiViewStore.getState().toggleDock();
          const hands = useUiViewStore.getState().surface;
          requestAnimationFrame(() => {
            document.querySelector<HTMLElement>(`[data-surface-root="${hands}"]`)?.focus({ preventScroll: true });
          });
          return true;
        },
      },
      ...Array.from({ length: 9 }, (_, index) => ({
        actionId: `mode.${index + 1}`,
        run: () => {
          useAudioStore.getState().setCurrentMode(index + 1);
          return true;
        },
      })),
    ],
  }), []));

  return (
    <>
      {/* The canvas is the whole window, always. Studio alone covers it. */}
      <div
        className="surface-layer"
        data-surface-root="canvas"
        tabIndex={-1}
        inert={surface === 'studio' ? true : undefined}
      >
        <NodeCanvas />
      </div>
      {/* The one polite live region for player verbs (U12), portalled to the body. */}
      <LiveAnnouncer />

      {/* The timeline, docked below the canvas. */}
      {(timeline || dockShown) && (
        <>
          <Suspense fallback={<RoomPending room="arrangement" visible={dockShown && dockRoom === 'arrangement'} />}>
            <ArrangementSurface
              active={dockOpen && dockRoom === 'arrangement'}
              visible={dockShown && dockRoom === 'arrangement'}
              songNodeId={songNodeId}
            />
          </Suspense>
          <Suspense fallback={<RoomPending room="pianoroll" visible={dockShown && dockRoom === 'pianoroll'} />}>
            <PianoRollSurfaceHost
              active={dockOpen && dockRoom === 'pianoroll'}
              visible={dockShown && dockRoom === 'pianoroll'}
            />
          </Suspense>
          <DockEdge />
        </>
      )}

      {studioOpened && (
        <Suspense fallback={null}>
          <StudioSurface
            active={surface === 'studio'}
            visible={surface === 'studio'}
            transition={surface === 'studio' ? 'in' : undefined}
          />
        </Suspense>
      )}

      <div className="sr-only" aria-live="polite">
        {surface === 'studio' ? 'Studio' : !timeline ? '' : dockOpen ? (dockRoom === 'pianoroll' ? 'Piano roll open' : 'Timeline open') : 'Timeline closed'}
      </div>

      {/* The app's few controls, in the top corners, and the one transport, riding on the dock. Neither with `?chrome=0`. */}
      {!chromeless && <Topbar />}
      {/* Studio is pictures, not music: no transport there. */}
      {showsTransport(surface, chromeless) && <TransportPillHost />}

      {/* Settings Panel */}
      {showSettings && (
        <Suspense fallback={null}>
          <SettingsPanel onClose={() => setShowSettings(false)} />
        </Suspense>
      )}

      {/* Asking on the canvas (Ctrl/Cmd+K, or the pebble); what carries an ask out loads on demand. */}
      <AskHost />

      {/* One export surface shared by transport, Ctrl/Cmd+Shift+E, palette, and agent. */}
      <ExportHost />

      {/* DevLog panel (L4) — the on-device structured-log surface; the AI agent
          reads the same store. Toggled via the command palette / openjammer:toggle-devlog. */}
      <DevLogPanel />
      <Bench />

      {/* L5 one-click "report a problem" reporter — captures a redacted log bundle. */}
      <IssueReporter />

      {/* Audio-health readout (§4) — the live diagnostics the AI reads, with fix-it. */}
      <AudioHealthPanel />

      {/* Channel-aware PWA update — applies on idle, never yanks the AudioContext. */}
      <PwaUpdatePrompt />

      {/* Native auto-update lifecycle (desktop): silent background download +
          install-after-close, with no self-reopen. Renders nothing; steals no focus. */}
      <NativeUpdaterRunner />

      {/* Plugins (§3) — discover your installed CLAP/VST3 plugins (desktop host). */}
      <PluginsPanelHost />

      {surface !== 'studio' && <HelpPanel />}

      {/* The engine connection and its refusals, on screen. */}
      {CoreStatusHost && <CoreStatusHost />}

      {/* The MIDI devices the engine opens, and their browser. */}
      {CoreMIDIHost && <CoreMIDIHost />}
      {CoreLibraryHost && <CoreLibraryHost />}

      {/* The one hover bubble every control's hint shows in. */}
      <HintLayer />

      {/* Toast Notifications */}
      <Toaster
        theme={toastTheme}
        position="top-left"
        expand={true}
        visibleToasts={5}
        gap={12}
        offset="80px"
      />
    </>
  );
}

export default App;
