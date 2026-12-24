/**
 * Sounds as pads to hit (`pads.ts`): each shows its own wave, goes in under the
 * hand, louder in the middle, and its wave fills as the sound is heard. What the
 * keys, the song or a cable plays is seen on the same pads. A sound let go on a
 * pad takes its place.
 *
 * After them lies an empty one, with the wave of the last phrase that was heard:
 * a press takes it. Held, it fills with what sounds until it is let go. Where
 * nothing was heard yet there is nothing to take, and a press asks for a sound
 * from the library.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent, type SyntheticEvent } from 'react';
import { pressKey, releaseKey } from '../../../core/coreKeys';
import { soundLetGo, type SampleInfo, type SoundLetGo } from '../../../core/coreSamples';
import { parseBlobRef } from '../../../core/coreLive';
import type { Zone } from '../../../core/coreSampler';
import { useHeard } from '../../../core/useHeard';
import { useStruckBy } from '../../../core/keysOnDrums';
import { useStruck } from '../../../core/useStruck';
import { everyLiveInCard } from '../../../motion/live';
import { prefersReducedMotion } from '../../../motion/spring';
import type { HeardWhat } from '../../../core/CoreSession';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { heldSounds } from '../../../utils/droppedFiles';
import { Letter } from './Letter';
import { padAt, padsLaid, PADS_WIDTH, PadsMotion, wavePath, type Pad } from './pads';
import { placeOn, useHands } from './useHands';
import './SamplePads.css';

interface SamplePadsProps {
    node: string;
    zones: readonly Zone[];
    infos: ReadonlyMap<string, SampleInfo>;
    transpose: number;
    /** The output wired into the notes, if one is. */
    from: string | undefined;
    /** The zone a key plays. */
    zoneOf: (key: number) => number | null;
    /** Whether a drag carries a sound. */
    carries: (event: DragEvent) => boolean;
    onSound: (zone: number, sound: SoundLetGo) => void;
    /** The speaker whose sound an empty pad takes, or none when there is no room for one more. */
    speaker: string | null;
    /** Keep what was heard on a new pad; answers when it is there. */
    onKeep: (what: HeardWhat) => Promise<boolean>;
    onNew: (sound: SoundLetGo) => void;
    /** Ask for a sound from the library. */
    onAsk: () => void;
    /** The library is open for it. */
    waits: boolean;
}

/** Held longer than this, a pad takes what sounds while it is held, in milliseconds. */
const HELD = 280;
/** A peak of 255, rounded up: the tail of a sound that fades is no more, and nobody played it (`QUIET` in `past.rs`). */
const QUIET = 1;

export function SamplePads({ node, zones, infos, transpose, from, zoneOf, carries, onSound, speaker, onKeep, onNew, onAsk, waits }: SamplePadsProps) {
    const count = zones.length + (speaker ? 1 : 0);
    const { pads, height } = useMemo(() => padsLaid(count), [count]);
    const fill = useFill(speaker, onKeep, onAsk, waits);
    const sounds = zones.map(({ constant }) => {
        const ref = parseBlobRef(constant);
        return { name: ref?.name.replace(/\.[^.]*$/, '') ?? '', shape: ref ? infos.get(ref.hash)?.shape : undefined };
    });
    const keyOf = (pad: number) => Math.round(zones[pad]!.root) - transpose;
    const letters = useStruckBy(node);
    const svgRef = useRef<SVGSVGElement>(null);
    const motion = useRef(new PadsMotion());
    const stop = useRef<(() => void) | null>(null);
    useEffect(() => () => stop.current?.(), []);

    const seconds = useRef<readonly number[]>([]);
    useEffect(() => { seconds.current = sounds.map(({ shape }) => shape?.seconds ?? 0); });
    const strike = useCallback((pad: number, velocity: number) => {
        motion.current.hit(pad, velocity, seconds.current[pad] ?? 0);
        draw(svgRef.current, motion.current);
        stop.current ??= everyLiveInCard((passed) => {
            const moving = motion.current.step(passed);
            draw(svgRef.current, motion.current);
            if (!moving) stop.current = null;
            return !moving;
        });
    }, []);
    useStruck(node, from, useCallback((key: number, velocity: number) => {
        const zone = zoneOf(key);
        const pad = zones.findIndex(({ n }) => n === zone);
        if (pad >= 0) strike(pad, velocity);
    }, [strike, zoneOf, zones]));

    const [over, setOver] = useState<number | null>(null);
    const { near, on } = useHands<{ pad: number; velocity: number }>({
        width: PADS_WIDTH, height,
        same: (a, b) => a.pad === b.pad,
        under: (at) => padAt(pads, ...at),
        // The empty one makes no sound: it takes its press itself.
        land: ({ pad }, _, velocity) => {
            if (pad >= zones.length) return;
            // Another finger may hold it: a pad that is hit again starts again.
            releaseKey(node, keyOf(pad));
            pressKey(node, keyOf(pad), velocity);
            strike(pad, velocity);
        },
        lift: ({ pad }) => { if (pad < zones.length) releaseKey(node, keyOf(pad)); },
    });
    const under = (event: DragEvent) => padAt(pads, ...placeOn(event, PADS_WIDTH, height));
    if (!count) return null;

    return <svg
        ref={svgRef}
        className="pads"
        viewBox={`0 0 ${PADS_WIDTH} ${height}`}
        width={PADS_WIDTH}
        height={height}
        role="group"
        aria-label={`${node} pads`}
        {...on}
        onDragOver={(event) => {
            const several = [...event.dataTransfer.items].filter(({ kind }) => kind === 'file').length > 1 || heldSounds(event.dataTransfer).length > 1;
            const on = carries(event) && !several ? under(event) : null;
            setOver(on?.pad ?? null);
            if (!on) return;
            event.preventDefault();
            event.stopPropagation();
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(event) => {
            const on = under(event);
            setOver(null);
            // Several are more pads, which the canvas makes (`dropFiles.ts`).
            const sound = on && soundLetGo(event.dataTransfer);
            if (!on || !sound) return;
            event.preventDefault();
            event.stopPropagation();
            if (on.pad < zones.length) onSound(zones[on.pad]!.n, sound);
            else onNew(sound);
        }}
    >
        {pads.slice(0, zones.length).map((pad, i) => {
            const { name, shape } = sounds[i]!;
            const wave = wavePath(shape?.peaks ?? [], pad);
            const clip = `${node.replaceAll('/', '-')}-pad-${i}`;
            const letter = letters?.get(keyOf(i));
            return <g
                key={zones[i]!.n}
                data-pad={i + 1}
                role="button"
                aria-label={name}
                className={`pads__pad${near?.pad === i ? ' is-near' : ''}${over === i ? ' is-drop-target' : ''}${shape ? '' : ' is-empty'}`}
                style={{ transformOrigin: `${pad.x + pad.width / 2}px ${pad.y + pad.height / 2}px` }}
            >
                <title>{name}</title>
                <clipPath id={clip}><rect data-part="heard" x={pad.x} y={pad.y} width={pad.width} height={pad.height} /></clipPath>
                <rect className="pads__face" x={pad.x + 0.75} y={pad.y + 0.75} width={pad.width - 1.5} height={pad.height - 1.5} rx="9" />
                <rect className="pads__lit" x={pad.x + 0.75} y={pad.y + 0.75} width={pad.width - 1.5} height={pad.height - 1.5} rx="9" />
                <path className="pads__wave" d={wave} />
                <path className="pads__heard" d={wave} clipPath={`url(#${clip})`} />
                {letter !== undefined && <Letter letter={letter} at={i} x={pad.x + 13} y={pad.y + 13} />}
            </g>;
        })}
        {speaker && <EmptyPad pad={pads[zones.length]!} fill={fill} near={near?.pad === zones.length} over={waits || over === zones.length} />}
    </svg>;
}

/** An empty pad as it is filled: pressed or held by a finger, or its sound on the way. */
function useFill(speaker: string | null, onKeep: (what: HeardWhat) => Promise<boolean>, onAsk: () => void, waits: boolean) {
    const heard = useHeard(speaker);
    const session = useCoreRuntime((state) => state.binding?.session);
    const finger = useRef<{ pointer: number; at: number; from: Promise<number | null> } | null>(null);
    const [filling, setFilling] = useState<{ since: number; until: number | null } | null>(null);
    /** The frame that is made now: asked for, as the last answer is up to half a second old. */
    const frame = async () => (session && speaker ? (await session.past(speaker, heard.to))?.to ?? null : null);
    const press = (pointer: number) => {
        if (filling) return;
        finger.current = { pointer, at: performance.now(), from: frame() };
        setFilling({ since: heard.frameAt(performance.now()), until: null });
    };
    const release = (pointer: number, meant: boolean) => {
        const by = finger.current;
        if (by?.pointer !== pointer) return;
        finger.current = null;
        if (!meant) return setFilling(null);
        const held = performance.now() - by.at > HELD;
        setFilling((was) => (held && was ? { ...was, until: heard.frameAt(performance.now()) } : { since: 0, until: 0 }));
        void (async () => {
            const from = held ? await by.from : null;
            const since = from !== null && session && speaker ? await session.past(speaker, from) : null;
            // Held while nothing sounded, it was only a slow press.
            const live = since && since.to > from! && since.peaks.some((peak) => peak > QUIET);
            const kept = await onKeep(live ? { from: from!, to: since.to } : 'phrase');
            // With nothing to take it asks once, however often it is pressed; one that has its sound asks for none.
            if (kept ? waits : !waits && !live && !heard.phrase) onAsk();
        })().finally(() => setFilling(null));
    };
    return { heard, filling, press, release };
}

/** How wide a pad is that has been held for `seconds`, 0 to 1: it is never quite full. */
const filled = (seconds: number) => seconds / (seconds + 1.5);

function EmptyPad({ pad, fill: { heard, filling, press, release }, near, over }: { pad: Pad; fill: ReturnType<typeof useFill>; near: boolean; over: boolean }) {
    const wave = useRef<SVGPathElement>(null);
    const held = filling?.until === null ? filling.since : null;
    // What is heard while it is held is drawn as it comes.
    useEffect(() => held === null ? undefined : everyLiveInCard(() => {
        const to = heard.frameAt(performance.now());
        const seconds = (to - held) / heard.rate;
        const width = 18 + (pad.width - 18) * filled(Math.max(0, seconds));
        if (seconds * 1000 > HELD) wave.current?.setAttribute('d', wavePath(heard.peaksOf(held, to, Math.max(2, Math.round(width / 3))), { ...pad, width }));
        return false;
    }), [heard, held, pad]);
    const stretch = filling?.until ? [filling.since, filling.until] as const : heard.phrase;
    const shape = held === null && stretch ? wavePath(heard.peaksOf(stretch[0], stretch[1], 48), pad) : '';
    // The finger is this pad's until it is up, wherever it slides: what is played live is not lost to a hand that moves.
    const keep = (event: SyntheticEvent) => event.stopPropagation();
    const down = (event: PointerEvent<SVGGElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        press(event.pointerId);
    };
    const up = (event: PointerEvent<SVGGElement>) => release(event.pointerId, event.type === 'pointerup');
    return <g
        data-empty-pad={held !== null ? 'held' : filling ? 'filling' : ''}
        role="button"
        aria-label={heard.phrase ? 'Keep what was just heard on this pad' : 'Choose a sound for this pad'}
        className={`pads__pad is-empty${near ? ' is-near' : ''}${over ? ' is-drop-target' : ''}${held !== null ? ' is-held' : filling ? ' is-filling' : ''}`}
        onPointerDown={down}
        onPointerUp={up}
        onPointerCancel={up}
        onLostPointerCapture={up}
        onMouseDown={keep}
        onClick={keep}
        onDoubleClick={keep}
    >
        <rect className="pads__face" x={pad.x + 0.75} y={pad.y + 0.75} width={pad.width - 1.5} height={pad.height - 1.5} rx="9" />
        <path ref={wave} className="pads__wave" d={shape} />
    </g>;
}

/** Put the pads on the screen as they are now. */
function draw(svg: SVGSVGElement | null, motion: PadsMotion): void {
    if (!svg) return;
    const still = prefersReducedMotion();
    svg.querySelectorAll<SVGGElement>('[data-pad]').forEach((group, i) => {
        const { push, lit, heard } = motion.pads[i]!;
        group.style.setProperty('--lit', lit.toFixed(3));
        group.style.setProperty('--ringing', heard < 1 ? '1' : '0');
        group.style.transform = still || !push ? '' : `scale(${(1 - push).toFixed(4)})`;
        const clip = group.querySelector<SVGRectElement>('[data-part="heard"]');
        if (clip) clip.style.transform = `scaleX(${heard.toFixed(4)})`;
    });
}
