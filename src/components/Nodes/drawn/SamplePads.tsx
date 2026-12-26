/**
 * Sounds as pads to hit (`pads.ts`): each shows its own wave, goes in under the
 * hand, louder in the middle, and its wave fills as the sound is heard. What the
 * keys, the song or a cable plays is seen on the same pads. A sound let go on a
 * pad takes its place.
 *
 * After them lies an empty one (`EmptyPad.tsx`).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { pressKey, releaseKey } from '../../../core/coreKeys';
import { soundLetGo, type SampleInfo, type SoundLetGo } from '../../../core/coreSamples';
import { parseBlobRef } from '../../../core/coreLive';
import type { Zone } from '../../../core/coreSampler';
import { useStruckBy } from '../../../core/keysOnDrums';
import { useStruck } from '../../../core/useStruck';
import { everyLiveInCard } from '../../../motion/live';
import { prefersReducedMotion } from '../../../motion/spring';
import type { HeardWhat } from '../../../core/CoreSession';
import { heldSounds } from '../../../utils/droppedFiles';
import { EmptyPad } from './EmptyPad';
import { Letter } from './Letter';
import { padAt, padsLaid, PADS_WIDTH, PadsMotion, wavePath } from './pads';
import { putStyle } from './put';
import { useFill } from './useFill';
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
    /** Whether there is room for one more. */
    room: boolean;
    /** The speaker whose sound an empty pad takes. */
    speaker: string | null;
    /** Keep what was heard on a new pad; answers when it is there. */
    onKeep: (what: HeardWhat) => Promise<boolean>;
    onNew: (sound: SoundLetGo) => void;
    /** Ask for a sound from the library. */
    onAsk: () => void;
    /** The library is open for it. */
    waits: boolean;
}

export function SamplePads({ node, zones, infos, transpose, from, zoneOf, carries, onSound, room, speaker, onKeep, onNew, onAsk, waits }: SamplePadsProps) {
    const count = zones.length + (room ? 1 : 0);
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
        {room && <EmptyPad pad={pads[zones.length]!} fill={fill} near={near?.pad === zones.length} over={waits || over === zones.length} />}
    </svg>;
}

/** Put the pads on the screen as they are now. */
function draw(svg: SVGSVGElement | null, motion: PadsMotion): void {
    if (!svg) return;
    const still = prefersReducedMotion();
    svg.querySelectorAll<SVGGElement>('[data-pad]').forEach((group, i) => {
        const { push, lit, heard } = motion.pads[i]!;
        putStyle(group, '--lit', lit.toFixed(3));
        putStyle(group, '--ringing', heard < 1 ? '1' : '0');
        group.style.transform = still || !push ? '' : `scale(${(1 - push).toFixed(4)})`;
        const clip = group.querySelector<SVGRectElement>('[data-part="heard"]');
        if (clip) clip.style.transform = `scaleX(${heard.toFixed(4)})`;
    });
}
