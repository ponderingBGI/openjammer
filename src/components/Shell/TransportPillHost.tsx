/**
 * TransportPillHost: the app's one transport, wired to the engine.
 *
 * The pill itself (`oj-ui`) is presentational; this is where it meets the truth:
 *   • its press is `toggleTransport`, the same call Space makes everywhere, so
 *     the key and the button cannot disagree;
 *   • the bar.beat readout is written straight onto the DOM from the app's
 *     shared animation frame, so a rolling transport costs zero renders.
 *
 * Before there is a song it is already the transport of the one that Play, a
 * clip or a take will start: bar 1, 120. What is played is kept without Record,
 * and its light says so while it is.
 */

import { useEffect, useMemo, useRef } from 'react';
import { swingRod, TransportPill, type TransportHints } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';

/** The pill's hover and explain words, from the one place they live. */
const TRANSPORT_WORDS: TransportHints = {
    play: HINTS.transportPlay,
    record: HINTS.transportRecord,
    loop: HINTS.transportLoop,
    click: HINTS.transportClick,
    tempo: HINTS.transportTempo,
    position: HINTS.transportPosition,
};
import { tempoNow, transportAwaitingEngine, useArrangementStore } from '../../store/arrangementStore';
import { useAudioStore } from '../../store/audioStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { DEFAULT_PPQ, inMeterAt, tickToBarBeat, timebase } from '../../song/time';
import { COUNTING_IN } from '../../song/transportFrame';
import type { Arrangement } from '../../song/types';
import { loopFromSelection } from '../../song/editingActions';
import { useInk } from '../../song/ink';
import { closeLoop } from '../../song/loopInk';
import { punchRecordState } from '../../song/recording';
import { writeText } from '../../utils/writeText';
import { registerTimelineFrameWriter } from '../Arrangement/sharedAnimationFrame';
import { useBindingSet } from '../../keymap/useKeymap';
import { parseBarBeat } from './barBeat';
import { useFollowsDock } from '../Dock/dockMotion';
import { beginSong } from '../../song/beginSong';
import { emptySong } from '../../song/emptySong';
import { recordNow } from '../../song/recordNow';
import { meanTempo } from '../../song/tempoSet';
import { handsTick, useHands } from '../../song/hands';
import { releaseChromeFocus } from './chromeFocus';
import { useDevices } from '../../midi/deviceStore';
import { usePressedBy } from './usePressedBy';
import { useCoreLive } from '../../core/coreLiveStore';
import { toggleTransport } from '../../core/toggleTransport';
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

/** The song that is not there yet, for where in it the playhead stands. */
const blank = emptySong('');

/** Bar and beat, and no more: the ticks in a beat would only flicker. */
function readout(arrangement: Arrangement, tick: number): string {
    const { bar, beat } = tickToBarBeat(timebase(arrangement), tick);
    return `${bar}.${beat}`;
}

export function TransportPillHost() {
    const surface = useUiViewStore((state) => state.surface);
    const arrangement = useArrangementStore((state) => state.arrangement);
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    const isRecording = useArrangementStore((state) => state.isRecording);
    const armed = useArrangementStore((state) => state.armedTrackIds.length > 0);
    /** What is played is kept: that is a recording, and looks like one. */
    const handsPlay = useHands((state) => state.playing);
    const byHand = useHands((state) => state.clock !== null);
    const transportPending = useArrangementStore((state) => state.transportPending);
    const transportError = useArrangementStore((state) => state.transportError);
    const playheadTick = useArrangementStore((state) => state.playheadTick);
    const loopEnabled = useArrangementStore((state) => state.loopEnabled);
    const punchEnabled = useArrangementStore((state) => state.punchEnabled);
    const clickEnabled = useArrangementStore((state) => state.clickEnabled);
    const countInBars = useArrangementStore((state) => state.countInBars);
    const currentMode = useAudioStore((state) => state.currentMode);

    /**
     * On a served patch the sound is the engine's, not this page's: Start and
     * Hold unmute and mute its card (`audio unmute|mute`), and the pill shows
     * what the engine says, so two canvases on one engine agree.
     */
    const coreAudio = useCoreLive((state) => state.audio);
    const coreAudioKnown = useCoreLive((state) => state.audioKnown);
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

    // Each of its buttons is there to be given a pad, also those that nothing calls for yet.
    const learning = useDevices((state) => state.learning);
    // The pad that presses a button is named with its key.
    const by = usePressedBy();
    const words = useMemo(() => Object.fromEntries(Object.entries(TRANSPORT_WORDS).map(([part, hint]) => {
        const keys = [hint?.keys, by[part === 'tempo' ? 'tap' : part]].filter(Boolean).join(' · ');
        return [part, keys ? { ...hint, keys } : hint];
    })), [by]);

    const attach = useFollowsDock<HTMLDivElement>();

    // The readout. While the transport is still we write once; while it rolls we
    // ride the shared frame. Either way React never sees the number.
    useEffect(() => {
        if (!arrangement && !byHand) return;
        const write = () => {
            const state = useArrangementStore.getState();
            const text = readout(state.arrangement ?? blank, handsTick() ?? state.currentTick());
            writeText(positionRef.current, text);
            // At rest and in the song its name is React's.
            if (byHand) positionRef.current?.setAttribute('aria-label', `Playhead at ${text}`);
        };
        if (byHand) {
            const stop = registerTimelineFrameWriter(write);
            // Back where the song stands, which nobody else says again.
            return () => { stop(); if (!useArrangementStore.getState().isPlaying) queueMicrotask(write); };
        }
        if (!isPlaying) {
            write();
            return;
        }
        return registerTimelineFrameWriter(write);
    }, [arrangement, isPlaying, byHand, playheadTick]);

    // The metronome's rod swings with the beat that is heard. A count-in is heard with the metronome off too; the song stands still in it, so the time is counted.
    const rodRef = useRef<SVGGElement>(null);
    const countsIn = useArrangementStore((s) => s.transportMotion === COUNTING_IN);
    const ticking = isPlaying && (clickEnabled || countsIn) && arrangement !== null;
    useEffect(() => {
        if (!ticking || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const rod = rodRef.current;
        let counts: number | null = null;
        const stop = registerTimelineFrameWriter((now) => {
            const { arrangement: song, currentTick, transportMotion } = useArrangementStore.getState();
            if (!song) return;
            counts = transportMotion === COUNTING_IN ? counts ?? now : null;
            const tick = currentTick();
            const { ticksPerBeat } = inMeterAt(timebase(song), tick);
            const ticksPerMs = ((tempoNow() ?? 120) * (song.ppq ?? DEFAULT_PPQ)) / 60_000;
            swingRod(rod, (counts === null ? tick : (now - counts) * ticksPerMs) / ticksPerBeat);
        });
        return () => { stop(); swingRod(rod, null); };
    }, [ticking]);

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
     * Is it ACTUALLY rolling? What the engine says, never what was asked: its
     * transport's clock.
     */
    const awaitingEngine = useArrangementStore((state) => transportAwaitingEngine(state));
    const rolling = coreClock?.rolling ?? false;

    /**
     * Why the transport does not do what it was told is said here, on the
     * button that waits: a ring round it, the sentence in its hint and its
     * accessible description, with the key that always stops. It is announced
     * once, politely.
     */
    // A transport keeps time without a card, so it does not make this untrue.
    const coreFault = coreAudioKnown && !coreAudio
        ? 'The engine plays nothing: it was started without a sound card. Start it again with oj serve --play.'
        : undefined;
    const faultReason = coreFault ?? (transportError
        ? (awaitingEngine ? `${transportError} Press Esc to stop.` : transportError)
        : undefined);

    /** A patch that sounds by itself, with no song or transport, is held and given back; else Play plays. */
    const holdsSound = !coreClock && !arrangement && (alone || coreAudio?.muted === true);

    /** On the canvas, modes 2 to 9 give Space to the sustain pedal. */
    const spaceHint = surface !== 'canvas' || currentMode === 1 ? 'space' : undefined;

    /*
     * Record asks the engine to record, then to play; the engine
     * takes notes into the take only once its transport rolls. Until it says
     * so the button is not yet Stop recording, so no one plays into a take
     * that is not listening, and a press then does nothing: the start is on
     * its way (Escape still stops it).
     */
    const recordStarting = isRecording && transportPending === 'play';
    const takes = handsPlay && !isRecording;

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
    const tempo = coreClock?.tempo ?? songTempo ?? (holdsSound ? undefined : { value: 120, onCommit: (bpm: number) => { beginSong(); useArrangementStore.getState().setTempo(bpm); } });

    const songPosition = useMemo(
        () =>
            arrangement
                ? {
                      display: readout(arrangement, playheadTick),
                      pending: transportPending !== null,
                      onSeek: (text: string) => {
                          const state = useArrangementStore.getState();
                          if (!state.arrangement) return;
                          const tick = parseBarBeat(text, timebase(state.arrangement));
                          if (tick !== null) state.seek(tick);
                      },
                  }
                : undefined,
        [arrangement, playheadTick, transportPending],
    );
    // By name (`songCommands.ts`): the tempo said, or its number opened to be typed.
    const openTempo = useRef<(() => void) | null>(null);
    const commitTempo = tempo?.onCommit;
    // Said, typed or tapped, it is meant, also where it is the one the song goes at anyway.
    const setTempo = useMemo(() => commitTempo && ((bpm: number) => { commitTempo(bpm); meanTempo(); }), [commitTempo]);
    const shownTempo = tempo?.value;
    useEffect(() => {
        const heard = (event: Event) => {
            const bpm = (event as CustomEvent<number | undefined>).detail;
            if (bpm) setTempo?.(bpm);
            else openTempo.current?.();
        };
        // Tapped (`tapTempo.ts`): the number beats with the hand, and is the tempo once the taps say one.
        const tapped = (event: Event) => {
            const bpm = (event as CustomEvent<number | undefined>).detail;
            if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
                document.querySelector('.oj-transport-host .oj-transport__tempo')?.animate([{ transform: 'scale(1.25)' }, { transform: 'none' }], { duration: 160, easing: 'ease-out' });
            }
            if (!bpm) return;
            if (Math.round(shownTempo ?? 0) !== bpm) setTempo?.(bpm);
            else meanTempo();
        };
        window.addEventListener('openjammer:tempo', heard);
        window.addEventListener('openjammer:tap', tapped);
        return () => {
            window.removeEventListener('openjammer:tempo', heard);
            window.removeEventListener('openjammer:tap', tapped);
        };
    }, [setTempo, shownTempo]);
    // Put somewhere while nothing plays, it is there: the engine's own number follows when it answers.
    const placed = useArrangementStore((state) => !state.isPlaying && (state.transportPending ?? state.transportAwaitedCommand) === 'seek');
    // A place typed here is put there by hand, so it is the song's: Stop returns to it.
    const position = (coreClock?.position && songPosition ? { ...coreClock.position, ...(placed && { display: songPosition.display }), onSeek: songPosition.onSeek } : coreClock?.position ?? songPosition) ?? (holdsSound ? undefined : { display: readout(blank, playheadTick) });
    const looped = arrangement?.locations?.some((location) => location.kind === 'loop' && location.endTick !== undefined);
    // There is something to go round: in the song, or played just now.
    const played = useInk((state) => state.phrases.some((phrase) => !phrase.kept && !phrase.wiped && !phrase.looped));
    const loops = looped || played || arrangement?.tracks.some((track) => track.clips.length > 0);
    // The beat ends where the finger goes down, not where it comes up again.
    const pressedAt = useRef(-Infinity);
    const toggleLoop = () => {
        const now = performance.now();
        const at = now - pressedAt.current < 500 ? pressedAt.current : now;
        if (closeLoop(at)) return;
        if (looped) useArrangementStore.getState().setLoopEnabled(!loopEnabled);
        else loopFromSelection(at);
    };

    return (
        <div
            className="oj-transport-host"
            ref={attach}
            data-transport-fault={faultReason ? 'true' : undefined}
            onPointerDownCapture={(event) => { pressedAt.current = event.timeStamp; }}
            onClick={releaseChromeFocus}
        >
            <TransportPill
                playing={takes || (holdsSound ? Boolean(coreAudio && !coreAudio.muted) : rolling)}
                hints={words}
                faultReason={faultReason}
                onPlayToggle={toggleTransport}
                playLabel={holdsSound ? 'Start sound' : 'Play'}
                stopLabel={takes ? 'Stop' : holdsSound ? 'Hold all sound' : arrangement ? 'Stop' : 'Pause'}
                record={isRecording || armed || learning ? {
                    recording: isRecording && !recordStarting,
                    outsidePunch,
                    onToggle: () => {
                        // A press that comes while its start is on its way would end the take before it began.
                        if (!recordStarting) recordNow();
                    },
                } : undefined}
                position={position}
                positionRef={positionRef}
                tempo={tempo && { ...tempo, ...(setTempo && { onCommit: setTempo }), onConfirm: meanTempo, openRef: openTempo }}
                loop={loops || learning ? { on: loopEnabled, onToggle: toggleLoop } : undefined}
                metronome={
                    arrangement || learning
                        ? {
                              on: clickEnabled,
                              countInBars,
                              rodRef,
                              swings: ticking,
                              onToggle: () => useArrangementStore.getState().setClick(!clickEnabled),
                              onCountIn: (bars) => useArrangementStore.getState().setCountIn(bars),
                          }
                        : undefined
                }
                hint={[spaceHint, by.play].filter(Boolean).join(' · ') || undefined}
            />
            {/* Empty, not absent, at rest, so the region is there before it has anything to say. */}
            <span className="oj-transport-host__reason" role="status" aria-live="polite">
                {coreFault ?? transportError ?? ''}
            </span>
        </div>
    );
}
