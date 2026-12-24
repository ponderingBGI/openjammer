/**
 * The card of `audio.player`: a song that runs into its one button. The wave
 * comes from the right and is heard where it meets the button's line; under
 * it lies the whole song, or, where the head says its name, beside the tempo. A start that waits is a ring that closes on the
 * line it waits for. Pulled to the right while the beat goes, the button
 * brings the song in over as many bars (`BringCurve.tsx`). The wave is dragged as a record is to say where the song
 * begins, and a bar line is pulled onto the beat it missed
 * (`core/songGrid.ts`).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { Hint, NodeFold, useNodeRest } from '@openjammer/oj-ui';
import { nodeName } from '../../../engine/registry';
import type { GraphNode, NodeData } from '../../../engine/types';
import { songCalled } from '../../../core/coreLibrary';
import { parseBlobRef } from '../../../core/coreLive';
import { useCoreLive } from '../../../core/coreLiveStore';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { whenKept } from '../../../core/keptDrag';
import { SOUND_ACCEPT, soundLetGo, type SampleLoad } from '../../../core/coreSamples';
import { useSong } from '../../../core/coreSongs';
import { inWebCore } from '../../../core/coreSwitch';
import { transportRolling, useCoreTransport } from '../../../core/coreTransport';
import { cue as cueCard, phonesIn } from '../../../core/cue';
import { isKept, LENGTHS, lengthAt, rowOf } from '../../../core/decks';
import { bringIn, pressSong } from '../../../core/decksRun';
import { BLOB_DRAG_TYPE, CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { beginsSet, takeTempo } from '../../../core/playerPress';
import { loadSong, setSong } from '../../../core/playerSongs';
import { BAR, barNear, beatAt, COLUMNS, hitNear, lineBeats, PIXELS, Playhead, pulled, songName, tempoText, timeOf, type Grid } from '../../../core/songGrid';
import { useCoreValue } from '../../../core/useCoreValue';
import { useOnScreen } from '../../../core/useCorePicture';
import { HINTS } from '../../../hints';
import { everyLiveInCard } from '../../../motion/live';
import { useGraphStore } from '../../../store/graphStore';
import { useLibraryStore } from '../../../store/libraryStore';
import { EmptyCue } from '../EmptyCue';
import { atOnce, useGestureBracket } from '../nodeControls';
import { useDialled } from '../useDialled';
import { BringCurve } from './BringCurve';
import { useClosing, useColours } from './songHooks';
import { loudest, paintWave, SHARP, SongTiles } from './songTiles';
import './SongDeck.css';

/** The card's drawing: how wide it is, where the line of the button is, and how high the wave and the whole song are. */
const WIDTH = 352;
const LINE = 76;
const HIGH = 116;
const WHOLE = 26;
const AHEAD = WIDTH - LINE;
/** How near a hand takes a bar line, and how near a hit takes the line, in pixels. */
const REACH = 7;
const HIT = 6;
/** So far the button goes before it is pulled and not pressed. */
const SHAKE = 6;
/** So long after a hand moved the song the engine's own words of where it is are old, in milliseconds. */
const OLD = 300;
const LOOPS = [1, 2, 4, 8, 16];
/** `start` for the next bar. */
const BAR_LINE = 2;
/** What the tempo that was found may be off by. */
const SCALE = [['½', 0.5, HINTS.songHalf], ['×2', 2, HINTS.songDouble]] as const;
/** The ring round the button. */
const RING = 31;
const ROUND = 2 * Math.PI * RING;

/** What the drawing reads each frame, kept beside React. */
interface Drawn {
    grid: Grid;
    seconds: number;
    /** Seconds of the song that go by in one. */
    pace: number;
    playing: boolean;
    /** The loop's beats, 0 for none, and the beat it began on. */
    loop: number;
    from: number | null;
    /** The bar line under the hand, and whether it lies on a hit. */
    near: number | null;
    onHit: boolean;
}

export function SongDeck({ node }: { node: GraphNode }) {
    const hub = useCoreRuntime((state) => state.hub);
    const binding = useCoreRuntime((state) => state.binding);
    const session = binding?.session;
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const { begin, end } = useGestureBracket();
    const data = node.data as Record<string, unknown>;
    const driven = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const number = (port: string, none: number) => (typeof data[port] === 'number' ? data[port] : none);

    const ref = parseBlobRef(String(data.song ?? ''));
    // As the shelf calls it.
    const called = useLibraryStore((state) => (ref ? songCalled(state.items, ref) : ''));
    // The head says it already: then the whole song has the line, and the card is lower.
    const alike = nodeName(node) === called;
    const missing = useCoreLive((state) => Boolean(ref && state.missing.has(ref.hash)));
    const read = useSong(session, ref?.hash, !missing);
    const song = read && !('why' in read) ? read : null;
    const [load, setLoad] = useState<SampleLoad | null>(null);

    const root = useRef<HTMLDivElement>(null);
    const seen = useOnScreen(root);
    const colours = useColours(root);
    const { open } = useNodeRest();

    // On a row of a Decks it is heard when that row is, and both cards say the same.
    const cables = useGraphStore((state) => state.connections);
    const place = useMemo(() => (session && cables ? rowOf(session.patch, node.id) : null), [session, cables, node.id]);
    const rowIs = (port: string) => useCoreValue(place && `${place.decks}.${port}`) === String(place?.row); // eslint-disable-line react-hooks/rules-of-hooks -- always the same three
    const [front, coming, next] = [rowIs('front'), rowIs('coming'), rowIs('waiting')];
    const heard = !place || front || coming;
    // The headphones are at the top of the patch, as this card must be then.
    const phones = useMemo(() => Boolean(session && cables && !inWebCore() && session.patch.nodes.has(node.id) && phonesIn(session.patch)), [session, cables, node.id]);
    const listens = Number(useCoreValue(phones ? `${node.id}.listening` : null) ?? 0) >= 0.5;
    const goes = Number(useCoreValue(`${node.id}.playing`) ?? 0) >= 0.5;
    const waiting = Number(useCoreValue(`${node.id}.waiting`) ?? 0) >= 0.5;
    const playing = goes && heard;
    const waits = next || (waiting && heard);
    const said = Number(useCoreValue(`${node.id}.rate`) ?? 0);
    const bpm = useDialled(node.id, 'bpm', driven.bpm, number('bpm', 0)).value || song?.bpm || 0;
    const given = useDialled(node.id, 'first', driven.first, number('first', -1)).value;
    const first = given >= 0 ? given : (song?.first ?? 0);
    const cue = useDialled(node.id, 'cue', driven.cue, number('cue', -1)).value;
    const loop = useDialled(node.id, 'loop', driven.loop, number('loop', 0));
    const set = useDialled(node.id, 'start', driven.start, number('start', 2)).value;
    // What runs already, and a loop in place of what it was kept from, are cut in on the bar.
    const start = place && (goes || (session && isKept(session.patch, node.id))) ? BAR_LINE : set;
    const follow = useDialled(node.id, 'follow', driven.follow, number('follow', 1)).value >= 0.5;
    const speed = useDialled(node.id, 'speed', driven.speed, number('speed', 1)).value;
    const begins = cue >= 0 ? cue : bpm > 0 ? first : 0;
    const now = said > 0 ? said : bpm * speed;

    const transport = useCoreTransport((state) => state.node);
    const perBar = useCoreTransport((state) => state.status?.meter[0] ?? 4);

    const head = useRef(new Playhead());
    const drawn = useRef<Drawn>({ grid: { bpm: 0, first: 0 }, seconds: 0, pace: 0, playing: false, loop: 0, from: null, near: null, onHit: false });
    const from = useRef(begins);
    useEffect(() => { from.current = begins; });
    const pull = useRef<{ bar: number; x: number; at: number; grid: Grid } | null>(null);
    const drag = useRef<{ x: number; at: number } | null>(null);
    /** The hand moved something: letting go is no press on the card, which would open it. */
    const turned = useRef(false);
    const moved = useRef(-Infinity);
    const waveRef = useRef<HTMLCanvasElement>(null);
    const wholeRef = useRef<HTMLCanvasElement>(null);
    const placeRef = useRef<HTMLSpanElement>(null);
    const loopRef = useRef<HTMLSpanElement>(null);
    const ringRef = useRef<SVGCircleElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const [over, setOver] = useState(false);
    const [hand, setHand] = useState<'line' | 'record' | null>(null);
    /** Pressed before the song was read: it begins the set once its tempo is known. */
    const [asked, setAsked] = useState(false);

    const tiles = useMemo(() => (song && colours ? new SongTiles(song.bands, HIGH * SHARP, colours.wave) : null), [song, colours]);

    const paint = useCallback(() => {
        const to = waveRef.current?.getContext('2d');
        if (!to || !colours) return;
        const { grid, seconds, loop: long, from, near, onHit } = drawn.current;
        const at = head.current.at;
        const xOf = (time: number) => Math.round((time - at) * COLUMNS);
        const [right, tall] = [AHEAD * SHARP, HIGH * SHARP];
        to.clearRect(0, 0, right, tall);
        if (!tiles) return;
        const round = long > 0 && from !== null && grid.bpm > 0 ? [timeOf(grid, from), timeOf(grid, from + long)] as const : null;
        if (round) {
            to.globalAlpha = 0.16;
            to.fillStyle = colours.sound;
            to.fillRect(xOf(round[0]), 0, xOf(round[1]) - xOf(round[0]), tall);
            to.globalAlpha = 1;
        }
        tiles.draw(to, at * COLUMNS, 0, right);
        if (round && xOf(round[1]) < right) {
            // What comes after the loop is not what is heard next.
            to.globalAlpha = 0.72;
            to.fillStyle = colours.ground;
            to.fillRect(xOf(round[1]), 0, right, tall);
            to.globalAlpha = 1;
        }
        if (grid.bpm > 0) {
            to.fillStyle = colours.ink;
            for (let beat = Math.ceil(beatAt(grid, at) - 0.05); ; beat++) {
                const time = timeOf(grid, beat);
                const x = xOf(time);
                if (x > right || time > seconds) break;
                if (time < -1e-3) continue;
                const bar = beat % BAR === 0;
                const held = bar && near === beat / BAR;
                to.globalAlpha = held ? 1 : bar ? 0.6 : 0.16;
                to.fillStyle = held && onHit ? colours.sound : colours.ink;
                const wide = held ? 4 : bar ? 3 : 2;
                to.fillRect(x - (wide >> 1), 0, wide, tall);
                if (!bar) continue;
                // What a hand takes it by.
                const cap = held ? 9 : 6;
                to.beginPath();
                to.moveTo(x - cap, 0);
                to.lineTo(x + cap, 0);
                to.lineTo(x, cap * 1.5);
                to.fill();
            }
            to.globalAlpha = 1;
        }
        const along = seconds > 0 ? Math.min(1, Math.max(0, at / seconds)) : 0;
        placeRef.current?.style.setProperty('transform', `translateX(${(along * 100).toFixed(3)}%)`);
        if (loopRef.current) {
            loopRef.current.hidden = !round;
            if (round) loopRef.current.style.cssText = `left:${((round[0] / seconds) * 100).toFixed(2)}%;width:max(2px, ${(((round[1] - round[0]) / seconds) * 100).toFixed(2)}%)`;
        }
    }, [colours, tiles]);

    /** One frame: everything goes on by itself, and is drawn. Whether it rests now. */
    const going = useRef<(() => void) | null>(null);
    const step = useCallback((seconds: number): boolean => {
        const state = drawn.current;
        if (state.playing) {
            const held = pull.current?.grid ?? state.grid;
            if (state.loop > 0 && state.from === null && held.bpm > 0) state.from = Math.floor(beatAt(held, head.current.at) + 0.02);
            const round = state.loop > 0 && state.from !== null && held.bpm > 0 ? { from: timeOf(held, state.from), to: timeOf(held, state.from + state.loop) } : null;
            head.current.go(seconds, state.pace, round);
        } else head.current.go(seconds, 0, null);
        paint();
        return !state.playing && head.current.still;
    }, [paint]);
    const go = useCallback(() => {
        going.current ??= everyLiveInCard((seconds) => {
            const rests = step(Math.min(0.1, seconds));
            if (rests) going.current = null;
            return rests;
        });
    }, [step]);
    useEffect(() => {
        if (!seen) return undefined;
        go();
        return () => { going.current?.(); going.current = null; };
    }, [seen, go]);

    // What the patch says, for the next frame.
    useEffect(() => {
        const state = drawn.current;
        if (loop.value !== state.loop && state.loop === 0) state.from = null;
        if (goes && !state.playing) state.from = null;
        Object.assign(state, { grid: { bpm, first }, seconds: song?.seconds ?? 0, pace: bpm > 0 && now > 0 ? now / bpm : speed, playing: goes, loop: loop.value });
        if (seen) go();
    }, [bpm, first, song, now, speed, goes, loop.value, seen, go]);

    // Where it stands: where it begins from.
    useEffect(() => {
        if (goes || drag.current || pull.current) return;
        if (Math.abs(head.current.at - begins) > 0.002) head.current.ease(begins);
        if (seen) go();
    }, [begins, goes, song, seen, go]);
    useEffect(() => {
        if (!hub || !seen || !goes) return undefined;
        const port = `${node.id}.position`;
        let last = NaN;
        return hub.subscribe(port, (value) => {
            const at = Number(value);
            if (!Number.isFinite(at) || performance.now() - moved.current < OLD) return;
            const state = drawn.current;
            // It went round: that says where the loop begins, for a page that came later.
            if (state.loop > 0 && state.grid.bpm > 0 && last - at > (state.loop * 30) / state.grid.bpm) state.from = Math.floor(beatAt(state.grid, at) + 0.02);
            last = at;
            head.current.hear(at);
        });
    }, [hub, node.id, goes, seen]);

    // The whole song, once for each song and its colours.
    useEffect(() => {
        const to = wholeRef.current?.getContext('2d');
        if (!to) return;
        to.clearRect(0, 0, WIDTH * SHARP, WHOLE * SHARP);
        if (song && colours) paintWave(to, song.bands, 0, WIDTH * SHARP, song.bands.length / 3 / (WIDTH * SHARP), WHOLE * SHARP, loudest(song.bands), colours.wave);
    }, [song, colours, alike]);

    // The ring closes with the transport.
    useClosing(seen && waits, lineBeats(start, perBar), useCallback((share: number) => ringRef.current?.style.setProperty('stroke-dashoffset', (ROUND * (1 - share)).toFixed(2)), []));

    const [refused, setRefused] = useState('');
    const press = useCallback(async () => {
        if (!binding || !ref) return;
        setRefused('');
        if (asked) return setAsked(false);
        const on = playing || waits;
        // Its tempo is not known yet: it begins the set as soon as it is.
        if (!on && !read && beginsSet(follow)) return setAsked(true);
        const answer = await pressSong(binding, node.id, { bpm, on, follow });
        if (!answer.ok && !answer.gone) setRefused(answer.reasons.join('; '));
    }, [binding, ref, asked, playing, waits, read, follow, node.id, bpm]);
    useEffect(() => {
        if (!asked || !read || !binding) return;
        setAsked(false); // eslint-disable-line react-hooks/set-state-in-effect -- the wait is over
        if (song) void pressSong(binding, node.id, { bpm, on: false, follow });
    }, [asked, read, song, binding, node.id, bpm, follow]);

    // ── The button, pulled ──────────────────────────────────────────────────
    const rolls = useCoreTransport(transportRolling);
    const canBring = Boolean(song) && bpm > 0 && rolls && follow && !playing && !waits;
    /** The bars that are chosen, 0 at the button; null while nothing is pulled. */
    const [bars, showBars] = useState<number | null>(null);
    // As of the last move: a quick release comes before that move is drawn, and would play the song at once.
    const barsNow = useRef<number | null>(null);
    const setBars = (next: number | null) => {
        barsNow.current = next;
        showBars(next);
    };
    const taken = useRef<number | null>(null);
    const bring = async (over: number) => {
        setBars(null);
        if (!binding || !over) return;
        setRefused('');
        const answer = await bringIn(binding, node.id, over);
        if (!answer.ok && !answer.gone) setRefused(answer.reasons.join('; '));
    };
    const xOn = (event: PointerEvent<HTMLElement>) => {
        const wave = event.currentTarget.parentElement!.getBoundingClientRect();
        return ((event.clientX - wave.left) / Math.max(1, wave.width)) * WIDTH;
    };
    const held = {
        onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
            if (event.button !== 0) return;
            taken.current = xOn(event);
            event.currentTarget.setPointerCapture(event.pointerId);
        },
        onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
            if (taken.current === null) return;
            const x = xOn(event);
            if (barsNow.current !== null || x - taken.current > SHAKE) setBars(lengthAt((x - LINE) / AHEAD));
        },
        onPointerUp: () => {
            if (taken.current === null) return;
            taken.current = null;
            if (barsNow.current === null) void press();
            else void bring(barsNow.current);
        },
        onPointerCancel: () => { taken.current = null; setBars(null); },
        onClick: (event: MouseEvent<HTMLButtonElement>) => {
            if (event.detail) return event.currentTarget.blur();
            if (bars) void bring(bars);
            else void press();
        },
        onBlur: () => setBars(null),
        onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
            const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
            if (event.key === 'Escape' && bars !== null) setBars(null);
            else if (by) setBars([0, ...LENGTHS][Math.min(LENGTHS.length, Math.max(0, [0, ...LENGTHS].indexOf(bars ?? 0) + by))]! || null);
            else return;
            event.preventDefault();
            event.stopPropagation();
        },
    };

    // ── Files ───────────────────────────────────────────────────────────────
    const take = (file: File | undefined) => {
        if (!file || !binding) return;
        setLoad({ stage: 'reading', name: file.name });
        void loadSong(binding, node.id, file, setLoad);
    };
    const drop = (event: DragEvent) => {
        setOver(false);
        const sound = soundLetGo(event.dataTransfer);
        if (!sound) return;
        event.preventDefault();
        event.stopPropagation();
        if ('file' in sound) return void sound.file().then(take, () => undefined);
        if (binding) whenKept(sound.constant, (constant) => void setSong(binding, node.id, constant).then((ok) => ok && setLoad(null)));
    };
    const choose = () => fileRef.current?.click();

    // ── Hands on the wave ───────────────────────────────────────────────────
    const grid = useMemo(() => ({ bpm, first }), [bpm, first]);
    const fixed = Boolean(driven.bpm || driven.first);
    const xIn = (event: PointerEvent<HTMLElement>) => (event.clientX - event.currentTarget.getBoundingClientRect().left) * (event.currentTarget.offsetWidth / Math.max(1, event.currentTarget.getBoundingClientRect().width));
    const lineAt = (x: number) => (song && !fixed ? barNear(grid, head.current.at + x / PIXELS, REACH / PIXELS, song.seconds) : null);
    const show = (near: number | null, onHit = false) => {
        if (drawn.current.near === near && drawn.current.onHit === onHit) return;
        Object.assign(drawn.current, { near, onHit });
        if (!going.current) paint();
    };
    const down = (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0 || !song) return;
        const x = xIn(event);
        const bar = lineAt(x);
        turned.current = false;
        if (bar !== null) pull.current = { bar, x, at: timeOf(grid, bar * BAR), grid };
        else if (!goes && !waits && !driven.cue) drag.current = { x, at: head.current.at };
        else return;
        event.currentTarget.setPointerCapture(event.pointerId);
        show(bar);
        setHand(bar !== null ? 'line' : 'record');
    };
    const move = (event: PointerEvent<HTMLElement>) => {
        const x = xIn(event);
        if (pull.current && song) {
            const { bar, x: taken, at, grid: was } = pull.current;
            if (x === taken) return;
            const to = at + (x - taken) / PIXELS;
            const hit = hitNear(song.bands, to, HIT / PIXELS);
            const next = pulled(was, bar, hit);
            turned.current = true;
            begin();
            // The whole grid moved, or only its tempo: the other stays as it is.
            updateNodeData<NodeData>(node.id, next.first === was.first ? { bpm: next.bpm } : { first: next.first });
            show(bar, hit !== to);
        } else if (drag.current && song) {
            if (x === drag.current.x) return;
            turned.current = true;
            const at = Math.min(song.seconds, Math.max(0, drag.current.at - (x - drag.current.x) / PIXELS));
            begin();
            head.current.put(at);
            moved.current = performance.now();
            updateNodeData<NodeData>(node.id, { cue: Number(at.toFixed(4)) });
            paint();
        } else {
            const bar = lineAt(x);
            show(bar);
            setHand(bar !== null ? 'line' : null);
        }
    };
    const up = () => {
        const line = pull.current;
        [pull.current, drag.current] = [null, null];
        end();
        show(null);
        setHand(null);
        // The song stood still under the hand: it goes to where it begins now.
        if (line && !goes) {
            head.current.ease(from.current);
            go();
        }
    };

    // ── The whole song ──────────────────────────────────────────────────────
    const goTo = (seconds: number) => {
        if (!song) return;
        const at = Math.min(song.seconds, Math.max(0, seconds));
        moved.current = performance.now();
        if (goes) {
            head.current.put(at);
            drawn.current.from = null;
            void session?.fire(`${node.id}.seek`, Number(at.toFixed(3)));
        } else if (!driven.cue) {
            head.current.put(at);
            updateNodeData<NodeData>(node.id, { cue: Number(at.toFixed(4)) });
        }
        paint();
    };
    const seekDown = (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0 || !song) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        begin();
        goTo((xIn(event) / event.currentTarget.offsetWidth) * song.seconds);
    };
    const seekMove = (event: PointerEvent<HTMLElement>) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId) || !song) return;
        // Heard at most ten times a second: each is a jump.
        if (goes && performance.now() - moved.current < 100) return;
        goTo((xIn(event) / event.currentTarget.offsetWidth) * song.seconds);
    };

    const problem = load?.stage === 'refused' ? load.reason : read && 'why' in read ? read.why : refused;
    const on = playing || waits || asked;
    const says = playing ? HINTS.songStop : on ? HINTS.songWaits : canBring ? HINTS.songBring : HINTS.songPlay;
    const own = bpm > 0 && Math.abs(now - bpm) >= 0.05;
    const empty = !ref || missing;
    const keepKeys = (event: KeyboardEvent) => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation(); };
    const canvases = { width: AHEAD * SHARP, height: HIGH * SHARP };

    const whole = <div
        className="song-deck__whole"
        role="slider"
        tabIndex={0}
        aria-label={`${node.id}: ${HINTS.songPlace.hint}`}
        aria-valuemin={0}
        aria-valuemax={Math.round(song?.seconds ?? 0)}
        aria-valuenow={Math.round(begins)}
        onPointerDown={seekDown}
        onPointerMove={seekMove}
        onPointerUp={() => { moved.current = performance.now() - OLD / 2; end(); }}
        onPointerCancel={end}
        onKeyDown={(event) => {
            const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
            if (!by) return;
            event.preventDefault();
            event.stopPropagation();
            goTo(head.current.at + by * (bpm > 0 ? (60 * BAR) / bpm : 2));
        }}
    >
        <canvas ref={wholeRef} width={WIDTH * SHARP} height={WHOLE * SHARP} aria-hidden="true" />
        <span ref={loopRef} className="song-deck__round" hidden />
        <span ref={placeRef} className="song-deck__place" />
    </div>;

    return <div
        ref={root}
        className={`song-deck${over ? ' is-drop-target' : ''}${empty ? ' is-empty' : ''}`}
        data-core-live-panel="audio.player"
        data-player-state={playing ? 'playing' : waits || asked ? 'waiting' : song ? 'ready' : empty ? 'empty' : read ? 'refused' : 'reading'}
        style={{ '--ahead': `${LINE}px` } as CSSProperties}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={keepKeys}
        onKeyUp={keepKeys}
        onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.types.includes(BLOB_DRAG_TYPE)) return;
            event.preventDefault();
            event.stopPropagation();
            setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
    >
        {!empty && <div className="song-deck__top">
            {alike ? whole : <span className="song-deck__name" title={called}>{called}</span>}
            {open && bpm > 0 && !fixed && <span className="song-deck__scale">
                {SCALE.map(([label, by, hint]) => <Hint key={label} {...hint}><button type="button" aria-label={`${node.id}: ${hint.hint}`} onClick={() => updateNodeData<NodeData>(node.id, { bpm: Number((bpm * by).toFixed(3)) })}>{label}</button></Hint>)}
            </span>}
            {own && <Hint {...HINTS.songTempo}><button type="button" className="song-deck__own" aria-label={`${node.id}: ${HINTS.songTempo.hint}`} disabled={!transport} onClick={(event) => { event.currentTarget.blur(); if (binding) void takeTempo(binding, bpm, { byHand: true }); }}><Tempo bpm={bpm} /></button></Hint>}
            {phones && <Hint {...HINTS.songListen}><button type="button" className="song-deck__listen" aria-label={`${node.id}: ${HINTS.songListen.hint}`} aria-pressed={listens} disabled={!song} {...atOnce(() => { if (binding) void cueCard(binding, node); })}>
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M4 15v-3a8 8 0 0 1 16 0v3M4 14.5h2.5v6H5.5A1.5 1.5 0 0 1 4 19zM20 14.5h-2.5v6h1A1.5 1.5 0 0 0 20 19z" /></svg>
            </button></Hint>}
            {now > 0 && <output className="song-deck__now" aria-label={`${node.id} tempo`}><Tempo bpm={now} /></output>}
        </div>}
        <div className="song-deck__wave">
            {empty
                ? <button type="button" className="song-deck__empty" aria-label={`${node.id}: ${missing ? HINTS.songSupply.hint : HINTS.emptySong.hint}`} onClick={choose}>
                    {missing ? <EmptyCue glyph="⤓" words={HINTS.songSupply} withControl>{songName(ref!.name)}</EmptyCue> : <EmptyCue glyph="⤓" words={HINTS.emptySong} withControl>Drop a song</EmptyCue>}
                </button>
                : <>
                    <div className={`song-deck__ahead${hand ? ` is-${hand}` : ''}${song && !playing && !waits ? ' is-loose' : ''}`} onClick={(event) => { if (turned.current) event.stopPropagation(); }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { if (!pull.current && !drag.current) { show(null); setHand(null); } }}>
                        <canvas ref={waveRef} {...canvases} aria-hidden="true" />
                    </div>
                    {bars !== null && song && colours && <BringCurve song={song} bpm={bpm} begins={begins} bars={bars} width={AHEAD} height={HIGH} colours={colours} />}
                    <span className="song-deck__line" />
                    <Hint {...says}>
                        <button type="button" className={`song-deck__press${playing ? ' is-playing' : on ? ' is-waiting' : ''}`} aria-label={`${node.id}: ${says.hint}`} aria-pressed={on} disabled={Boolean(read && 'why' in read)} data-player-press="" {...(canBring ? held : atOnce(() => void press()))}>
                            <svg viewBox="0 0 68 68" width="68" height="68" aria-hidden="true" focusable="false">
                                <circle className="song-deck__disc" cx="34" cy="34" r="27" />
                                {on && !playing && <><circle className="song-deck__track" cx="34" cy="34" r={RING} /><circle ref={ringRef} className="song-deck__ring" cx="34" cy="34" r={RING} strokeDasharray={ROUND} strokeDashoffset={ROUND} transform="rotate(-90 34 34)" /></>}
                                {playing ? <rect className="song-deck__mark" x="25" y="25" width="18" height="18" rx="3" /> : <path className="song-deck__mark" d="M28 23.5 45 34 28 44.5Z" />}
                            </svg>
                        </button>
                    </Hint>
                </>}
        </div>
        {!empty && !alike && whole}
        {!empty && bpm > 0 && <NodeFold><div className="song-deck__loops" role="group" aria-label={`${node.id} loop`}>
            {LOOPS.map((beats) => <Hint key={beats} hint={`${HINTS.songLoop.hint}, ${beats} ${beats === 1 ? 'beat' : 'beats'}`} explain={HINTS.songLoop.explain}><button
                type="button"
                aria-label={`${node.id}: loop ${beats}`}
                aria-pressed={loop.value === beats}
                disabled={loop.driven}
                onClick={(event) => {
                    if (event.detail) event.currentTarget.blur();
                    updateNodeData<NodeData>(node.id, { loop: loop.value === beats ? 0 : beats });
                }}
            >{beats}</button></Hint>)}
        </div></NodeFold>}
        <input ref={fileRef} type="file" accept={SOUND_ACCEPT} hidden data-core-song-input={node.id} onChange={(event) => { take(event.target.files?.[0]); event.target.value = ''; }} />
        {problem && <p className="song-deck__problem" role="alert">{problem}</p>}
    </div>;
}

function Tempo({ bpm }: { bpm: number }) {
    const { whole, tenths } = tempoText(bpm);
    return <>{whole}{tenths && <small>{tenths}</small>}</>;
}
