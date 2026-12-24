/**
 * A hand that plays what can be done with the thing under the pointer, on that
 * thing, over and over, until the person's own hand does something. It is drawn
 * over everything and is in nobody's way: no press reaches it.
 *
 * All of its motion is in the stylesheet. A way is a path: the hand goes along
 * it (`offset-path`) and the cable it pulls comes out behind it.
 */

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Kbd } from '@openjammer/oj-ui';
import { pointerNow } from '../../utils/pointer';
import { SHAKES, shownOn, TURN_MS, type Box, type Shown } from './shown';
import './GhostHand.css';

/** The pointer has come to rest on something. */
const REST_MS = 260;

const place = ({ x, y, width, height }: Box): CSSProperties => ({ left: x, top: y, width, height });
/** What a thing has from what it stands in, which its twin does not. */
const GIVEN = ['--track-tint', '--oj-knob-size', '--oj-knob-tick-w'];
/** So many things stand on the picture of the shelf. */
const THINGS = 8;

/** The thing itself, once more, to be moved while it stays where it is. */
function Twin({ of, className, style }: { of: HTMLElement; className: string; style?: CSSProperties }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const twin = of.cloneNode(true) as HTMLElement;
        // Only its looks: nobody who looks for a card, a socket or a clip finds this one.
        for (const one of [twin, ...twin.querySelectorAll('*')]) {
            for (const name of one.getAttributeNames()) if (name === 'id' || name.startsWith('data-')) one.removeAttribute(name);
        }
        const drawn = of.querySelectorAll('canvas');
        twin.querySelectorAll('canvas').forEach((canvas, i) => { if (canvas.width && canvas.height) canvas.getContext('2d')?.drawImage(drawn[i]!, 0, 0); });
        const box = of.getBoundingClientRect();
        const looks = getComputedStyle(of);
        Object.assign(twin.style, { display: looks.display, position: 'relative', left: 0, top: 0, margin: 0, width: `${of.offsetWidth}px`, transformOrigin: '0 0', transform: `scale(${box.width / (of.offsetWidth || 1)})` });
        for (const name of GIVEN) twin.style.setProperty(name, looks.getPropertyValue(name));
        Object.assign(ref.current!.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
        ref.current!.replaceChildren(twin);
    }, [of]);
    return <div ref={ref} className={className} style={style} />;
}

/** How a card is drawn into the room until it covers it. */
function into({ card, room }: NonNullable<Shown['opens']>): CSSProperties {
    const box = card.getBoundingClientRect();
    return {
        '--shown-larger': Math.max(room.width / box.width, room.height / box.height),
        '--shown-x': `${room.x + room.width / 2 - box.x - box.width / 2}px`,
        '--shown-y': `${room.y + room.height / 2 - box.y - box.height / 2}px`,
    } as CSSProperties;
}

/** One gesture, once. */
function Drawing({ shown }: { shown: Shown }) {
    const { at, to, key, press, opens, turns, brings, loose } = shown;
    const way = shown.way ?? (at && `M ${at.x} ${at.y} L ${to?.x ?? at.x} ${to?.y ?? at.y}`);
    const by = { '--shown-time': `${TURN_MS}ms`, '--shown-x': `${at && to ? to.x - at.x : 0}px`, '--shown-y': `${at && to ? to.y - at.y : 0}px` } as CSSProperties;
    return (
        <div className="oj-shown__play" data-shown={shown.says} data-press={press} data-at={at && `${at.x} ${at.y}`} data-to={to && `${to.x} ${to.y}`} style={by}>
            {opens && (
                <div className="oj-shown__room" style={{ clipPath: `inset(${opens.room.y}px ${window.innerWidth - opens.room.x - opens.room.width}px ${window.innerHeight - opens.room.y - opens.room.height}px ${opens.room.x}px)` }}>
                    <Twin of={opens.card} className="oj-shown__opens" style={into(opens)} />
                </div>
            )}
            {shown.widens && <div className="oj-shown__widens" style={place(shown.widens)} />}
            {shown.carries && <Twin of={shown.carries} className="oj-shown__carries" style={press === 'shake' ? { offsetPath: `path("M 0 0 ${SHAKES}")` } : undefined} />}
            {turns && <Twin of={turns.dial} className="oj-shown__turns" style={{ '--shown-by': `${turns.by * 60}deg` } as CSSProperties} />}
            {brings && <div className="oj-shown__brings" style={{ left: brings.x, top: brings.y }}>{Array.from({ length: THINGS }, (_, i) => <span key={i} />)}</div>}
            {shown.cable && <svg><path className={`oj-shown__cable oj-cable oj-cable--${shown.cable}`} d={way} pathLength={1} /></svg>}
            {loose && (
                <svg><path
                    className={`oj-shown__loose oj-cable oj-cable--${loose.cable}`}
                    d={loose.pulled}
                    style={{ '--shown-plugged': `path("${loose.plugged}")`, '--shown-taken': `path("${loose.taken}")`, '--shown-pulled': `path("${loose.pulled}")` } as CSSProperties}
                /></svg>
            )}
            {key && <Kbd className="oj-shown__key" style={{ left: key.on.x + key.on.width / 2, top: key.on.y + key.on.height / 2 }}>{key.cap}</Kbd>}
            {at && (
                <div className="oj-shown__hand" style={{ offsetPath: `path("${way}")` }}>
                    <span className="oj-shown__touch" />
                    <svg width="26" height="30" viewBox="0 0 22 25">
                        <path d="M6.6 3.6a2 2 0 0 1 4 0v6a1.9 1.9 0 0 1 3.7.5a1.9 1.9 0 0 1 3.5.8a1.8 1.8 0 0 1 3 1.4v3.8a7 7 0 0 1-7 7h-1.9a7 7 0 0 1-5.3-2.4l-4.2-4.9a1.9 1.9 0 0 1 2.7-2.7l1.5 1.3z" />
                    </svg>
                </div>
            )}
        </div>
    );
}

/** The hand, at its `turn`th gesture. */
export function Hand({ shown, turn }: { shown: Shown; turn: number }) {
    return <div className="oj-shown" aria-hidden="true"><Drawing key={turn} shown={shown} /></div>;
}

/** The hand of explain mode: what can be done with the thing under the pointer. */
export function GhostHand({ onShow }: { onShow: (shown: Shown | null) => void }) {
    const [now, setNow] = useState<{ shown: Shown; turn: number } | null>(null);
    /** What the pointer is on, and how many times something was shown there. */
    const on = useRef<{ thing: Element | null; turn: number }>({ thing: null, turn: 0 });

    const show = () => {
        const pointer = pointerNow();
        const found = pointer && shownOn(document.elementFromPoint(pointer.x, pointer.y), pointer);
        // Something else has come to be under a pointer that rests.
        if ((found?.thing ?? null) !== on.current.thing) on.current = { thing: found?.thing ?? null, turn: 0 };
        const shown = found?.shows[on.current.turn % found.shows.length];
        setNow(shown ? { shown, turn: on.current.turn++ } : null);
        onShow(shown ?? null);
    };
    const showNow = useRef(show);
    useEffect(() => { showNow.current = show; });
    useEffect(() => {
        if (!now) return;
        const next = setTimeout(() => showNow.current(), TURN_MS);
        return () => clearTimeout(next);
    }, [now]);

    useEffect(() => {
        // The pointer may rest on something already.
        let resting = setTimeout(() => showNow.current(), REST_MS);
        const stop = (thing: Element | null) => {
            clearTimeout(resting);
            on.current = { thing, turn: 0 };
            setNow(null);
            onShow(null);
        };
        const move = (event: PointerEvent) => {
            if (event.pointerType === 'touch' || event.buttons) return;
            const thing = shownOn(event.target as Element, { x: event.clientX, y: event.clientY })?.thing ?? null;
            if (thing === on.current.thing) return;
            stop(thing);
            if (thing) resting = setTimeout(() => showNow.current(), REST_MS);
        };
        // The person's own hand: the other one steps back until the pointer is on something else.
        const act = () => stop(on.current.thing);
        window.addEventListener('pointermove', move, { passive: true });
        window.addEventListener('pointerdown', act, true);
        window.addEventListener('keydown', act, true);
        window.addEventListener('wheel', act, { passive: true, capture: true });
        return () => {
            clearTimeout(resting);
            onShow(null);
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerdown', act, true);
            window.removeEventListener('keydown', act, true);
            window.removeEventListener('wheel', act, true);
        };
    }, [onShow]);

    return now && <Hand {...now} />;
}
