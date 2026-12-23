/**
 * TransportPillHost — the app's one transport, wired to the real engine.
 *
 * The pill itself (`oj-ui`) is presentational; this is where it meets the truth:
 *   • the gesture goes through `transportStore.toggleGlobalPause()`, the SAME
 *     call Space makes on the canvas, so the key and the button can never
 *     disagree about what just happened;
 *   • on the browser tier it also unlocks audio, synchronously, because a click
 *     on the play button IS the user gesture the autoplay policy is waiting for;
 *   • the bar.beat readout and the meter are written straight onto the DOM from
 *     the app's shared animation frame — never through React state, so a rolling
 *     transport costs zero renders.
 *
 * Zones appear only when they are TRUE. Without a Song there is no timeline, so
 * there is no position, no loop, no click and no record — and the tempo says why
 * it is inert rather than pretending to be a number you can change.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Meter, TransportPill, type MeterHandle, type TransportHints } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';

/** The pill's hover and explain words, from the one place they live. */
const TRANSPORT_WORDS: TransportHints = {
    play: HINTS.transportPlay,
    record: HINTS.transportRecord,
    returnToStart: HINTS.transportReturn,
    loop: HINTS.transportLoop,
    click: HINTS.transportClick,
    tempo: HINTS.transportTempo,
    position: HINTS.transportPosition,
};
import { stopReturnsToOrigin, transportAwaitingEngine, useArrangementStore } from '../../store/arrangementStore';
import { useAudioStore } from '../../store/audioStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { formatBarBeat, timebase } from '../../song/time';
import { punchRecordState } from '../../song/recording';
import { registerTimelineFrameWriter } from '../Arrangement/sharedAnimationFrame';
import { useBindingSet } from '../../keymap/useKeymap';
import { subscribeMasterSignal } from './masterSignal';
import { parseBarBeat } from './barBeat';
import { useFollowsDock } from '../Dock/dockMotion';
import { recordNow } from '../../song/recordNow';
import { releaseChromeFocus } from './chromeFocus';
import { toggleCoreSound, useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { coreParts } from '../../core/coreParts';
import type { PillTransport } from '../../core/coreTransport';
import './TransportPillHost.css';

/** The core's transport where there is none: when its chunk did not come. */
function useNoTransport(): PillTransport | null {
    return null;
}

/** Until the core's chunk has loaded nothing says the patch plays by itself, so its sound can be held. */
function useAlone(): boolean {
    return true;
}

export function TransportPillHost() {
    const surface = useUiViewStore((state) => state.surface);
    const arrangement = useArrangementStore((state) => state.arrangement);
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    const isRecording = useArrangementStore((state) => state.isRecording);
    const transportPending = useArrangementStore((state) => state.transportPending);
    const transportError = useArrangementStore((state) => state.transportError);
    const playheadTick = useArrangementStore((state) => state.playheadTick);
    const loopEnabled = useArrangementStore((state) => state.loopEnabled);
    const punchEnabled = useArrangementStore((state) => state.punchEnabled);
    const clickEnabled = useArrangementStore((state) => state.clickEnabled);
    const countInBars = useArrangementStore((state) => state.countInBars);
    /**
     * Spec §7's second Stop. `stopReturnsToOrigin` is the SAME predicate
     * `transportStore.toggleGlobalPause` consults before it decides what this
     * button's click means, read here through the fields it depends on so the
     * glyph re-renders the instant the arm changes. The pill may not show a play
     * triangle over a press that will rewind instead.
     */
    const returnArmed = useArrangementStore((state) => stopReturnsToOrigin(state));

    const currentMode = useAudioStore((state) => state.currentMode);

    /**
     * On a served patch the sound is the engine's, not this page's: Start and
     * Hold unmute and mute its card (`audio unmute|mute`), and the pill shows
     * what the engine says, so two canvases on one engine agree.
     */
    const coreAudio = useCoreLive((state) => state.audio);
    const coreAudioKnown = useCoreLive((state) => state.audioKnown);
    const coreSession = useCoreRuntime((state) => state.binding?.session ?? null);
    /**
     * A served patch with a `ctl.transport` has a clock: the pill plays and
     * pauses it, shows its bar and beat and sets its tempo (`coreTransport.ts`).
     * Without one, the pill holds and gives back the sound, as above. That
     * code comes with the core's lazy chunk (`coreParts()`); the choice never
     * changes while the page lives, so the hook called is always the same one.
     */
    const clockParts = coreParts()?.transport ?? null;
    const usePillTransport = clockParts?.usePillTransport ?? useNoTransport;
    const positionRef = useRef<HTMLSpanElement>(null);
    const coreClock = usePillTransport(positionRef);
    const usePatchAlone = clockParts?.usePatchAlone ?? useAlone;
    const alone = usePatchAlone();

    const meterRef = useRef<MeterHandle>(null);
    const hostRef = useRef<HTMLDivElement | null>(null);
    const follow = useFollowsDock<HTMLDivElement>();
    const attach = useCallback((element: HTMLDivElement | null) => {
        hostRef.current = element;
        follow(element);
    }, [follow]);

    // The meter: ONE subscription, the app's ONE frame, one style write.
    useEffect(() => subscribeMasterSignal((level) => meterRef.current?.setSignal(level)), []);

    /**
     * The pill PUBLISHES ITS WIDTH, because the ruled surfaces have to reserve a
     * lane for it and it is the only thing that knows how wide it is.
     *
     * The pill is `position: fixed; left: 50%` — centred on the window, not on
     * any column — so the arrangement's sky band reserves its middle
     * symmetrically. That reserve used to be a literal 432px copied off a
     * measurement, which meant adding a zone here would slide the pill back over
     * the armed edit-mode control with every test still green (W4-TBb §12.2).
     * Now `--arrangement-sky-pill-reserve` is `calc(this + 4px)`, so the
     * geometric promise is a coupling rather than a coincidence.
     *
     * ONE observer, and a write only when the number actually changes: this
     * fires during a transport zone appearing or disappearing, and a custom
     * property written on `documentElement` invalidates style for the whole
     * document — not something to do on every animation frame of a resize.
     */
    useEffect(() => {
        const element = hostRef.current;
        if (!element || typeof ResizeObserver === 'undefined') return;
        let published = -1;
        const publish = () => {
            const width = element.getBoundingClientRect().width;
            if (width <= 0 || Math.abs(width - published) < 0.5) return;
            published = width;
            document.documentElement.style.setProperty('--oj-transport-pill-width', `${width}px`);
        };
        publish();
        const observer = new ResizeObserver(publish);
        observer.observe(element);
        return () => {
            observer.disconnect();
            // Back to the stylesheet's declared fallback rather than a stale width.
            document.documentElement.style.removeProperty('--oj-transport-pill-width');
        };
    }, []);

    // The readout. While the transport is still we write once; while it rolls we
    // ride the shared frame. Either way React never sees the number.
    useEffect(() => {
        if (!arrangement) return;
        const write = () => {
            const state = useArrangementStore.getState();
            if (!state.arrangement || !positionRef.current) return;
            positionRef.current.textContent = formatBarBeat(timebase(state.arrangement), state.currentTick());
        };
        if (!isPlaying) {
            write();
            return;
        }
        return registerTimelineFrameWriter(write);
    }, [arrangement, isPlaying, playheadTick]);

    /**
     * THE PANIC PATH.
     *
     * While a start is unconfirmed the pill shows Play and its press asks again
     * — which is right, and leaves a performer with no gesture that ends a song
     * the engine may well be sounding. Escape is that gesture. It calls `stop()`
     * unconditionally: whatever the transport is waiting for, the stop command
     * goes out and the pill reads stopped.
     *
     * It claims the key ONLY in that wedged state (returning `false` otherwise
     * leaves Escape to everything else that wants it), and it is routed through
     * the keymap rather than a bare window listener so an open modal still wins.
     * The reason on the button names it, because a gesture nothing on screen
     * mentions is a gesture only its author knows.
     */
    useBindingSet(useMemo(() => ({
        id: 'transport-stop-anyway',
        scope: 'global' as const,
        entries: [{
            actionId: 'transport.stopAnyway',
            defaultBinding: { key: 'Escape' },
            run: () => {
                if (!transportAwaitingEngine(useArrangementStore.getState())) return false;
                useArrangementStore.getState().stop();
                return true;
            },
        }],
    }), []));

    /**
     * The transport gesture. On a served patch the sound is the engine's: with
     * a `ctl.transport` the pill plays and pauses its clock, without one it
     * holds and gives back the sound (`audio mute|unmute`).
     */
    const onPlayToggle = useCallback(() => {
        if (clockParts) clockParts.toggleCoreTransport(coreSession);
        else toggleCoreSound(coreSession);
    }, [clockParts, coreSession]);

    /**
     * Is it ACTUALLY rolling? What the engine says, never what was asked: its
     * transport's clock when the patch has one, else whether its sound is on.
     */
    const awaitingEngine = useArrangementStore((state) => transportAwaitingEngine(state));
    const rolling = coreClock ? coreClock.rolling : Boolean(coreAudio && !coreAudio.muted);

    /**
     * WHERE the transport is reported, and it is here.
     *
     * `transportError` used to render on the arrangement's sky band and nowhere
     * else — a surface the player is not looking at while they press Play, on the
     * canvas, on the roll (HA-03). The pill is documented as the one place a
     * performer is told about the transport, so the reason rides the pill: a
     * `--warning-ink` ring round the button that is waiting, the sentence in the
     * PLAY BUTTON's `title`, and the same sentence as that button's accessible
     * description (`TransportPill`'s `faultReason`). On the group they were
     * unreachable: hovering the button that wears the ring showed "Play (space)",
     * and a keyboard user landing on it heard "Play, button" and nothing else.
     *
     * The sky band still mirrors it — a second view of one truth, not a second
     * truth. But the sky band lives INSIDE the arrangement surface, which is
     * `inert` and `aria-hidden` whenever the canvas is active, so it cannot be
     * the one announcement for a player pressing Play on the canvas. The pill's
     * own region takes that duty exactly when the arrangement cannot: `polite`,
     * because a report must never steal the moment.
     */
    const announceHere = surface !== 'arrangement';
    /*
     * The sentence the button carries, plus the way out of the state it is
     * reporting. Escape is the only gesture that always means stop while a start
     * is unconfirmed, so the tooltip that explains the ring also names it — a
     * hidden gesture with no visible twin is a secret.
     */
    // A transport keeps time without a card, so it does not make this untrue.
    const coreFault = coreAudioKnown && !coreAudio
        ? 'The engine plays nothing: it was started without a sound card. Start it again with oj serve --play.'
        : undefined;
    const faultReason = coreFault ?? (transportError
        ? (awaitingEngine ? `${transportError} Press Esc to stop.` : transportError)
        : undefined);

    /** The sound is on, there is no song or transport, and only hands make the patch sound: nothing to start, nothing to hold. */
    const nothingToPlay = !coreClock && !arrangement && !alone && Boolean(coreAudio && !coreAudio.muted);

    /**
     * Space only carries the transport where it is actually bound: on the canvas
     * that is config mode (modes 2–9 give Space to the sustain pedal), and on the
     * piano roll it is not bound at all. An advertised key that does nothing is
     * worse than no hint.
     */
    const spaceHint =
        surface === 'arrangement' || (surface === 'canvas' && currentMode === 1) ? 'space' : undefined;

    /*
     * Record asks the engine to record, then to play; the engine
     * takes notes into the take only once its transport rolls. Until it says
     * so the button is not yet Stop recording, so no one plays into a take
     * that is not listening, and a press then does nothing: the start is on
     * its way (Escape still stops it).
     */
    const recordStarting = isRecording && transportPending === 'play';

    const punch = arrangement?.locations?.find((location) => location.kind === 'punch' && location.endTick !== undefined);
    const outsidePunch = punchRecordState(punchEnabled, punch, playheadTick) === 'outside';

    const songTempo = useMemo(
        () =>
            arrangement
                ? {
                      value: arrangement.tempoBpm,
                      onCommit: (bpm: number) => useArrangementStore.getState().setTempo(bpm),
                  }
                : undefined,
        [arrangement],
    );
    const tempo = coreClock?.tempo ?? songTempo;

    const songPosition = useMemo(
        () =>
            arrangement
                ? {
                      display: formatBarBeat(timebase(arrangement), playheadTick),
                      pending: transportPending !== null,
                      onSeek: (text: string) => {
                          const state = useArrangementStore.getState();
                          if (!state.arrangement) return;
                          const tb = timebase(state.arrangement);
                          const tick = parseBarBeat(text, tb.ticksPerBar, tb.ticksPerBeat);
                          if (tick !== null) state.seek(tick);
                      },
                  }
                : undefined,
        [arrangement, playheadTick, transportPending],
    );
    const position = coreClock?.position ?? songPosition;

    return (
        <div
            className="oj-transport-host"
            ref={attach}
            data-transport-fault={faultReason ? 'true' : undefined}
            onClick={releaseChromeFocus}
        >
            <TransportPill
                playing={rolling}
                hints={TRANSPORT_WORDS}
                faultReason={faultReason}
                onPlayToggle={nothingToPlay ? undefined : onPlayToggle}
                playLabel={arrangement || coreClock ? 'Play' : 'Start sound'}
                stopLabel={coreClock ? 'Pause' : arrangement ? 'Stop' : 'Hold all sound'}
                returnArmed={returnArmed}
                onReturnToStart={coreClock ? coreClock.onReturnToStart : arrangement ? () => useArrangementStore.getState().returnToStart() : undefined}
                record={{
                    recording: isRecording && !recordStarting,
                    outsidePunch,
                    onToggle: () => {
                        if (!recordStarting) recordNow();
                    },
                }}
                position={position}
                positionRef={positionRef}
                tempo={tempo}
                loop={
                    arrangement
                        ? { on: loopEnabled, onToggle: () => useArrangementStore.getState().setLoopEnabled(!loopEnabled) }
                        : undefined
                }
                metronome={
                    arrangement
                        ? {
                              on: clickEnabled,
                              countInBars,
                              onToggle: () => useArrangementStore.getState().setClick(!clickEnabled),
                              onCountIn: (bars) => useArrangementStore.getState().setCountIn(bars),
                          }
                        : undefined
                }
                // Before there is a song the speaker's own meter says it.
                meter={arrangement ? <Meter ref={meterRef} label="Master output level" /> : undefined}
                hint={spaceHint}
            />
            {/*
              * The ONE live announcement, and only where the sky band's cannot
              * reach: on the canvas and the roll. Empty (not absent) at rest, so
              * the region exists before it has anything to say.
              */}
            <span className="oj-transport-host__reason" role="status" aria-live="polite">
                {announceHere && (coreFault ?? transportError) ? (coreFault ?? transportError) : ''}
            </span>
        </div>
    );
}
