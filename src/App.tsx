/**
 * OpenJammer - Node-based music generation tool
 */

import { useState, useEffect, useLayoutEffect, useRef, useMemo, lazy, Suspense } from 'react';
import { Toaster } from 'sonner';
import { NodeCanvas } from './components/Canvas/NodeCanvas';
import { CanvasActivity } from './components/Canvas/CanvasActivity';
import { LiveAnnouncer } from './a11y/LiveAnnouncer';
import { Topbar } from './components/Shell/Topbar';
import { saveProjectNow } from './components/Shell/saveProjectNow';
import { TransportPillHost } from './components/Shell/TransportPillHost';
import { HintBubble } from './components/Shell/HintBubble';
import { StepGrid } from './components/Shell/StepGrid';
import { OnboardingHost } from './components/Onboarding/OnboardingHost';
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
// The ruled surfaces (arrangement, piano roll) are chunks of their own too, but
// rendered from the first frame: React asks for them right after first paint, so
// they are there by the time the player turns to them. Until then a surface the
// page opens on shows its bare ground (`SurfacePending`), in the same box.
const ArrangementSurface = lazy(() =>
    import('./components/Arrangement/ArrangementSurface').then((m) => ({ default: m.ArrangementSurface })),
);
const PianoRollSurfaceHost = lazy(() =>
    import('./components/PianoRoll/PianoRollSurfaceHost').then((m) => ({ default: m.PianoRollSurfaceHost })),
);
import { CommandBarHost } from './components/CommandBar/CommandBarHost';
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
import { nextSurface, useUiViewStore, type SurfaceId } from './store/uiViewStore';
import { chromeHidden, showsTransport, useSurfaceMemory } from './components/Shell/surfaceMemory';
import { useOnboardingStore } from './store/onboardingStore';
import { useBindingSet, useKeymapArbiter, useModalKeymap } from './keymap/useKeymap';
import { ExportHost } from './components/Export';
import { coreParts } from './core/coreParts';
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

/** A ruled surface whose code is still loading: its ground, nothing on it. */
function SurfacePending({ surface, visible }: { surface: 'arrangement' | 'pianoroll'; visible: boolean }) {
  return <div className="surface-pending" data-surface-root={surface} tabIndex={-1} hidden={!visible} aria-hidden="true" />;
}

/**
 * Whether the first run may open: the engine is live and the patch it serves
 * is empty. False until that is known.
 */
function useCoreFirstRun(unanswered: boolean): boolean {
  const [empty, setEmpty] = useState(false);
  useEffect(() => {
    // A new unanswered period starts hidden: an earlier "empty" says nothing about the patch now.
    setEmpty(false);
    if (!unanswered) return;
    let live = true;
    void import('./core/coreOnboarding')
      .then(async ({ liveBinding, patchIsEmpty }) => {
        const binding = await liveBinding();
        if (live && binding) setEmpty(patchIsEmpty(binding));
      })
      .catch(() => {});
    return () => { live = false; };
  }, [unanswered]);
  return unanswered && empty;
}

function App() {
  useKeymapArbiter();
  const [showSettings, setShowSettings] = useState(false);
  // The three-step first run is the ONLY thing that opens over the studio, and
  // only when no answers have ever been stored. The page opens a patch the
  // engine serves: the first run adds its rig to that patch, so it opens only
  // while the patch is empty, once the engine has said what the patch holds.
  const onboardingAnswers = useOnboardingStore((s) => s.answers);
  const coreFirstRun = useCoreFirstRun(onboardingAnswers === null);
  // Studio is for pictures: the music first run waits until the canvas or the arrangement is opened.
  const inStudio = useUiViewStore((s) => s.surface === 'studio');
  const showOnboarding = coreFirstRun && !inStudio;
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
  const previousSurface = useRef<SurfaceId>(surface);
  // On the core: the surface the address asks for, else the one kept for the patch.
  useSurfaceMemory();
  // `?chrome=0`: no top bar and no transport pill, for a view that sits inside another product.
  const [chromeless] = useState(() => chromeHidden(window.location.search));
  // Studio mounts the first time it is opened and stays, so its field and takes are as they were.
  const [studioOpened, setStudioOpened] = useState(surface === 'studio');
  if (surface === 'studio' && !studioOpened) setStudioOpened(true);
  const [exitingSurface, setExitingSurface] = useState<SurfaceId | null>(null);

  useLayoutEffect(() => {
    if (previousSurface.current === surface) return;
    const outgoing = previousSurface.current;
    previousSurface.current = surface;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setExitingSurface(null);
      return;
    }
    setExitingSurface(outgoing);
    const timer = window.setTimeout(() => setExitingSurface(null), 120);
    return () => window.clearTimeout(timer);
  }, [surface]);

  // Default Low Latency Mode ON when a USB / pro audio interface is in use — a
  // default, never an override, and never a mid-set restart (see the hook).
  useCoreUsbLowLatencyDefault();

  useModalKeymap('welcome', showOnboarding);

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
          const current = useUiViewStore.getState().surface;
          const next = current === 'pianoroll' ? 'arrangement' : nextSurface(current);
          if (current === 'pianoroll') useUiViewStore.getState().closePianoRoll();
          else useUiViewStore.getState().toggle();
          requestAnimationFrame(() => {
            document.querySelector<HTMLElement>(`[data-surface-root="${next}"]`)?.focus({ preventScroll: true });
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
      {/* The first run: three taps over the REAL studio, blurred behind it. */}
      {showOnboarding && <OnboardingHost />}

      <div
        className={`surface-layer ${surface === 'canvas' ? 'surface-transition-in' : exitingSurface === 'canvas' ? 'surface-transition-out' : ''}`}
        data-surface-root="canvas"
        tabIndex={-1}
        hidden={surface !== 'canvas' && exitingSurface !== 'canvas'}
        inert={surface !== 'canvas' ? true : undefined}
        aria-hidden={surface !== 'canvas'}
      >
        <CanvasActivity shown={surface === 'canvas' || exitingSurface === 'canvas'}>
          <NodeCanvas />
        </CanvasActivity>
      </div>
      {/* The one polite live region for player verbs (U12), portalled to the
          body. Outside the canvas, whose effects go while it is hidden: an
          undo on the arrangement is spoken too. */}
      <LiveAnnouncer />

      <Suspense fallback={<SurfacePending surface="arrangement" visible={surface === 'arrangement'} />}>
        <ArrangementSurface
          active={surface === 'arrangement'}
          visible={surface === 'arrangement' || exitingSurface === 'arrangement'}
          transition={surface === 'arrangement' ? 'in' : exitingSurface === 'arrangement' ? 'out' : undefined}
          songNodeId={songNodeId}
          onOpenSettings={() => setShowSettings(true)}
        />
      </Suspense>
      <Suspense fallback={<SurfacePending surface="pianoroll" visible={surface === 'pianoroll'} />}>
        <PianoRollSurfaceHost
          active={surface === 'pianoroll'}
          visible={surface === 'pianoroll' || exitingSurface === 'pianoroll'}
          transition={surface === 'pianoroll' ? 'in' : exitingSurface === 'pianoroll' ? 'out' : undefined}
        />
      </Suspense>

      {studioOpened && (
        <Suspense fallback={null}>
          <StudioSurface
            active={surface === 'studio'}
            visible={surface === 'studio' || exitingSurface === 'studio'}
            transition={surface === 'studio' ? 'in' : exitingSurface === 'studio' ? 'out' : undefined}
          />
        </Suspense>
      )}

      <div className="sr-only" aria-live="polite">
        {surface === 'canvas' ? 'Canvas surface active' : surface === 'pianoroll' ? 'Piano roll surface active' : surface === 'studio' ? 'Studio surface active' : 'Arrangement surface active'}
      </div>

      {/* The app shell: one rule at the top, one transport floating under it. Neither with `?chrome=0`. */}
      {!chromeless && <Topbar />}
      {/* Studio is pictures, not music: no transport there. */}
      {showsTransport(surface, chromeless) && <TransportPillHost />}

      {/* Settings Panel */}
      {showSettings && (
        <Suspense fallback={null}>
          <SettingsPanel onClose={() => setShowSettings(false)} />
        </Suspense>
      )}

      {/* Command Bar (Ctrl/Cmd+K) - host stays eager; heavy palette UI loads on demand. */}
      <CommandBarHost />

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

      {/* Canvas companions: the beginner's one sentence, the beat rig's groove,
          and the shortcut card whose default follows the persona. */}
      {surface === 'canvas' && !showOnboarding && <HintBubble />}
      {surface === 'canvas' && <StepGrid />}
      {surface === 'canvas' && <HelpPanel />}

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
