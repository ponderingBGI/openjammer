/**
 * OpenJammer - Node-based music generation tool
 */

import { useState, useEffect, useMemo, lazy, Suspense } from 'react';
import { Toaster } from 'sonner';
import { NodeCanvas } from './components/Canvas/NodeCanvas';
import { LiveAnnouncer } from './a11y/LiveAnnouncer';
import { Topbar } from './components/Shell/Topbar';
import { useSteps } from './steps/view';
import { TransportPillHost } from './components/Shell/TransportPillHost';
import { FirstTime } from './components/Show/FirstTime';
import { HelpPanel } from './components/Toolbar/HelpPanel';
import { useSettingsPanel } from './components/Settings/settingsOpen';
import { HintLayer } from '@openjammer/oj-ui';
// The settings are opened on demand and never part of first paint: a chunk of
// their own, loaded the first time they are asked for.
const SettingsPanel = lazy(() =>
    import('./components/Settings/SettingsPanel').then((m) => ({
        default: m.SettingsPanel,
    })),
);
// Studio (one generator and its pictures, on the core) is its own chunk, loaded
// the first time it is opened: a page that never opens it never downloads it.
const ComfyInside = lazy(() => import('./components/ComfyInside/ComfyInside'));
const Words = lazy(() => import('./components/Words/Words'));
/** All the songs, one step back from the open one. */
const Songs = lazy(() => import('./components/Songs/Songs'));
const StudioSurface = lazy(() => import('./components/Studio/StudioSurface'));
// The timeline is a chunk of its own too, but rendered from the first frame:
// React asks for it right after first paint. Until then the dock shows its bare
// ground (`TimelinePending`), in the same box.
const HistoryPanel = lazy(() => import('./components/Steps/HistoryPanel').then((m) => ({ default: m.HistoryPanel })));
const PastBar = lazy(() => import('./components/Steps/HistoryPanel').then((m) => ({ default: m.PastBar })));
const ArrangementSurface = lazy(() =>
    import('./components/Arrangement/ArrangementSurface').then((m) => ({ default: m.ArrangementSurface })),
);
import { AskHost } from './components/Ask/AskHost';
import { DevLogPanel } from './components/DevLog/DevLogPanel';
import { IssueReporter } from './components/IssueReporter/IssueReporter';
import { AudioHealthPanel } from './components/AudioHealth/AudioHealthPanel';
import { PwaUpdatePrompt } from './components/PwaUpdatePrompt';
import { NativeUpdaterRunner } from './components/NativeUpdaterRunner';
import { Bench } from './components/Bench/Bench';
import { useCoreLatency } from './hooks/useCoreLatency';
import { useSetGuard } from './hooks/useSetGuard';
import { getSavedThemeId } from '@openjammer/oj-tokens';
import { coversCanvas, useUiViewStore, type EditingSurfaceId } from './store/uiViewStore';
import { DockEdge } from './components/Dock/DockEdge';
import { useFollowsDock, useTimelineAddon } from './components/Dock/dockMotion';
import { followWords } from './core/wordsStay';
import { chromeHidden, showsTransport, useSurfaceMemory } from './components/Shell/surfaceMemory';
import { useBindingSet, useKeymapArbiter } from './keymap/useKeymap';
import { ExportHost } from './components/Export';
import { attachStage } from './components/Songs/deskFlight';
import { askDesktopProjectOrSay, requestNewProject } from './components/Shell/newProjectDialog';
import { ReportHosts } from './components/Dialogs/ReportHosts';
import { focusSurface } from './utils/focusSurface';
import { inDesktopCore } from './core/coreSwitch';
import { keysNow, setKeysMode } from './core/coreKeys';
import { coreParts } from './core/coreParts';
import { isAddonOn } from './core/addons';
import { silence } from './core/toggleTransport';
import { tapTempo } from './song/tapTempo';
import { getInvoke } from './ai/tauri';
import './styles/global.css';

/** The hands go where they press or where focus lands, so the keys there answer. */
function useHands(): void {
  useEffect(() => {
    const follow = (event: Event) => {
      const root = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-surface-root]') : null;
      const at = root?.dataset.surfaceRoot;
      if (!root || (at !== 'canvas' && at !== 'arrangement')) return;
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

/** The timeline while its code is still loading: its ground, nothing on it. */
function TimelinePending({ visible }: { visible: boolean }) {
  const follow = useFollowsDock<HTMLDivElement>();
  return <div ref={follow} className="surface-pending" data-surface-root="arrangement" tabIndex={-1} hidden={!visible} aria-hidden="true" />;
}

function App() {
  useKeymapArbiter();
  useHands();
  useStrayFiles();
  // The tab Settings opens on, or null while it is shut.
  const settingsOpen = useSettingsPanel((state) => state.open);
  // The core's banner comes with its lazy chunk (`core/coreMode.ts`); `null` until it has loaded.
  const CoreStatusHost = coreParts()?.CoreStatusHost;
  // On the core the engine keeps the samples: its own library.
  const CoreLibraryHost = coreParts()?.CoreLibraryHost;
  const stepsOpen = useSteps((s) => s.open && s.keeper !== null);
  const past = useSteps((s) => s.turn >= 0 && s.keeper !== null && s.keeper.recipe.at !== null);
  const toasts = useFollowsDock<HTMLDivElement>();
  const [toastTheme, setToastTheme] = useState<'light' | 'dark'>(() =>
    getSavedThemeId() === 'dark' ? 'dark' : 'light',
  );
  const surface = useUiViewStore((s) => s.surface);
  const songNodeId = useUiViewStore((s) => s.songNodeId);
  const dockOpen = useUiViewStore((s) => s.dockOpen);
  const { timeline, dockShown } = useTimelineAddon();
  // Whether the timeline is open, as the address asks or as it was left for the patch.
  useSurfaceMemory();
  // `?chrome=0`: no top bar and no transport pill, for a view that sits inside another product.
  const [chromeless] = useState(() => chromeHidden(window.location.search));
  // Studio mounts the first time it is opened and stays, so its field and takes are as they were.
  const [studioOpened, setStudioOpened] = useState(surface === 'studio');
  if (surface === 'studio' && !studioOpened) setStudioOpened(true);
  // So does ComfyUI's page: what is not saved there is still there on the way back in.
  const [comfyOpened, setComfyOpened] = useState(false);
  if (surface === 'comfyui' && !comfyOpened) setComfyOpened(true);
  // The songs stay until the way back into this one is done.
  const [songsOut, setSongsOut] = useState(false);
  if (surface === 'songs' && !songsOut) setSongsOut(true);

  // The words of the song stay open from one song to the next.
  useEffect(followWords, []);

  // Every sound card begins at Low latency and goes longer only when it drops
  // out; what the player chose is never touched (see the hook).
  useCoreLatency();
  // The computer stays awake and the window open while something plays.
  useSetGuard();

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

  // Everything is kept as it is made, so Ctrl/Cmd+S has nothing to do. Hands
  // press it all the same: the browser's own "save this page" stays shut.
  useEffect(() => {
    const swallowSave = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') event.preventDefault();
    };
    window.addEventListener('keydown', swallowSave, true);
    return () => window.removeEventListener('keydown', swallowSave, true);
  }, []);

  useBindingSet(useMemo(() => ({
    id: 'app-global',
    scope: 'global' as const,
    entries: [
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
            focusSurface(hands);
          });
          return true;
        },
      },
      ...(inDesktopCore() ? [
        { actionId: 'file.new', run: () => { void requestNewProject(); return true; } },
        { actionId: 'file.open', run: () => { askDesktopProjectOrSay(); return true; } },
      ] : []),
      { actionId: 'transport.tap', guard: (event: KeyboardEvent) => !event.repeat, run: (event: KeyboardEvent) => { tapTempo(event.timeStamp); return true; } },
      { actionId: 'panel.steps', guard: (event: KeyboardEvent) => !event.repeat, run: () => { if (!useSteps.getState().keeper) return false; useSteps.getState().toggle(); return true; } },
      { actionId: 'transport.silence', run: () => { silence(); return true; } },
      { actionId: 'heard.pad', guard: (event: KeyboardEvent) => !event.repeat, run: () => { void coreParts()?.keepLast(0); return true; } },
      ...[1, 2, 4, 8].map((bars) => ({
        actionId: `heard.bars${bars}`,
        guard: (event: KeyboardEvent) => !event.repeat,
        run: () => { void coreParts()?.keepLast(bars); return true; },
      })),
      ...Array.from({ length: 9 }, (_, index) => ({
        actionId: `mode.${index + 1}`,
        run: () => {
          setKeysMode(index + 1);
          return true;
        },
      })),
    ],
  }), []));

  return (
    <>
      {songsOut && (
        <Suspense fallback={null}>
          <Songs open={surface === 'songs'} onGone={() => { setSongsOut(false); focusSurface('canvas'); }} />
        </Suspense>
      )}
      {/* What a song is seen and played on. From among the songs it is a sheet there, and goes on playing. */}
      <div ref={attachStage} className="stage" inert={surface === 'songs' ? true : undefined}>
      {/* The canvas is the whole window, always. Only Studio and ComfyUI's page cover it. */}
      <div
        className="surface-layer"
        data-surface-root="canvas"
        tabIndex={-1}
        inert={coversCanvas(surface) ? true : undefined}
      >
        <NodeCanvas />
      </div>

      {/* The timeline, docked below the canvas. */}
      {(timeline || dockShown) && (
        <>
          <Suspense fallback={<TimelinePending visible={dockShown} />}>
            <ArrangementSurface active={dockOpen} visible={dockShown} songNodeId={songNodeId} />
          </Suspense>
          <DockEdge />
        </>
      )}

      {/* The app's few controls, in the top corners, and the one transport, riding on the dock. Neither with `?chrome=0`. */}
      {!chromeless && <Topbar />}
      {!chromeless && stepsOpen && !coversCanvas(surface) && (
        <Suspense fallback={null}>
          <HistoryPanel />
        </Suspense>
      )}
      {!chromeless && past && !coversCanvas(surface) && (
        <Suspense fallback={null}>
          <PastBar />
        </Suspense>
      )}
      {/* Studio is pictures, not music: no transport there. */}
      {showsTransport(surface, chromeless) && <TransportPillHost />}
      </div>
      {/* The one polite live region for player verbs (U12), portalled to the body. */}
      <LiveAnnouncer />

      {studioOpened && (
        <Suspense fallback={null}>
          <StudioSurface
            active={surface === 'studio'}
            visible={surface === 'studio'}
            transition={surface === 'studio' ? 'in' : undefined}
          />
        </Suspense>
      )}

      {comfyOpened && (
        <Suspense fallback={null}>
          <ComfyInside />
        </Suspense>
      )}

      {surface === 'words' && (
        <Suspense fallback={null}>
          <Words />
        </Suspense>
      )}

      <div className="sr-only" aria-live="polite">
        {surface === 'studio' ? 'Studio' : surface === 'comfyui' ? 'ComfyUI' : surface === 'words' ? 'Words' : surface === 'songs' ? 'Songs' : !timeline ? '' : dockOpen ? 'Timeline open' : 'Timeline closed'}
      </div>

      <ReportHosts />

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsPanel />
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


      {!coversCanvas(surface) && <HelpPanel />}
      {!coversCanvas(surface) && <FirstTime />}

      {/* The engine connection and its refusals, on screen. */}
      {CoreStatusHost && <CoreStatusHost />}

      {CoreLibraryHost && <CoreLibraryHost />}

      {/* The one hover bubble every control's hint shows in. */}
      <HintLayer keysNow={keysNow} />

      {/* Short messages, over the dock's right end (`global.css`): never on a track or under the hand. */}
      <div ref={toasts} className="oj-toasts">
        <Toaster
          theme={toastTheme}
          position="bottom-right"
          expand={true}
          visibleToasts={5}
          gap={12}
          offset={{ bottom: 'var(--toast-foot)', right: 'var(--toast-right)' }}
          mobileOffset={{ bottom: 'calc(var(--toast-foot) + 60px)' }}
        />
      </div>
    </>
  );
}

export default App;
