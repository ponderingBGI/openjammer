/**
 * The computer's own keyboard, drawn. The keys that do something stand out;
 * hold Ctrl, Alt or Shift, on it or on the real one, and others do. Pointing at
 * a key says what it does (`onPoint`), in a place of its own so that no bubble
 * lies over the keys around it, and pressing it picks it. A key pressed on the
 * real keyboard goes down here too, and does what it always does.
 *
 * What a key does is pulled off it and let go on another (`onMove`), with
 * other keys held there if one likes. What was there flies over to the first.
 *
 * Beside a list it shows what the list is about: the key of the shortcut that
 * is looked at, with what is held for it (`picked`), and only the keys of
 * those that are listed stand up (`among`).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { capOf, useKeyCaps } from '../../core/keyCaps';
import { keyComboToString, useKeybindingsStore, type KeyCombo } from '../../store/keybindingsStore';
import { carry, flyOver, land, takeOff, way } from './keyFlight';
import { actionsOn, comboOn, isPicked, KEYBOARD, nameOf, NONE_HELD, type Held, type Layer, type Picked } from './keyboardKeys';
import './KeyboardPicture.css';

/** At most this many things are said of one key at once. */
const SAID = 3;
/** A hand that presses a key moves less than this. */
const PULLED = 5;

interface KeyboardPictureProps {
    /** The key whose shortcuts are being looked at. While nothing is held, it shows what is held for it. */
    picked: Picked | null;
    /** The shortcuts looked among: a key with none of them stands back. All without it. */
    among?: ReadonlySet<string>;
    onPick: (key: string, held: Layer) => void;
    /** What the key under the pointer does, and nothing once there is none. */
    onPoint: (does: string | null) => void;
    /** What one key does was let go on another. */
    onMove: (actionIds: readonly string[], to: KeyCombo) => void;
}

export function KeyboardPicture({ picked, among, onPick, onPoint, onMove }: KeyboardPictureProps) {
    const caps = useKeyCaps((state) => state.caps);
    const custom = useKeybindingsStore((state) => state.customBindings);
    const getBinding = useKeybindingsStore((state) => state.getBinding);
    const [down, setDown] = useState<ReadonlySet<string>>(() => new Set());
    /** What was pressed to be held, for as long as the same key is looked at. */
    const [pressed, setPressed] = useState<{ at: string; held: Layer } | null>(null);
    const lookedAt = picked ? `${picked.key} ${Object.values(picked.held).join()}` : '';
    const latched = pressed && (pressed.at === lookedAt || !picked) ? pressed.held : picked?.held ?? NONE_HELD;

    useEffect(() => {
        const press = (event: KeyboardEvent) => setDown((now) => (now.has(event.code) ? now : new Set(now).add(event.code)));
        const release = (event: KeyboardEvent) => setDown((now) => {
            if (!now.has(event.code)) return now;
            const next = new Set(now);
            next.delete(event.code);
            return next;
        });
        // A key let go in another window is never heard of here.
        const gone = () => setDown(new Set());
        window.addEventListener('keydown', press, true);
        window.addEventListener('keyup', release, true);
        window.addEventListener('blur', gone);
        return () => {
            window.removeEventListener('keydown', press, true);
            window.removeEventListener('keyup', release, true);
            window.removeEventListener('blur', gone);
        };
    }, []);

    const { ctrl, alt, shift } = useMemo(() => {
        const has = (held: Held, ...codes: string[]) => latched[held] || codes.some((code) => down.has(code));
        return {
            ctrl: has('ctrl', 'ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight'),
            alt: has('alt', 'AltLeft', 'AltRight'),
            shift: has('shift', 'ShiftLeft', 'ShiftRight'),
        };
    }, [down, latched]);
    // `custom` is what the bindings are read from: another one changes what the keys do.
    const keys = useMemo(() => {
        const held = { ctrl, alt, shift };
        return KEYBOARD.map((row) => row.map((drawn) => ({ drawn, does: drawn.holds ? [] : actionsOn(nameOf(drawn, caps), held, getBinding), own: custom })));
    }, [ctrl, alt, shift, caps, getBinding, custom]);
    const held: Layer = { ctrl, alt, shift };

    const air = useRef<HTMLDivElement>(null);
    /** The key whose doing is in the hand, and the one it would go to. */
    const [taken, setTaken] = useState<{ from: string; over: string | null } | null>(null);
    // Keys can be held after it was taken: they count where it is let go.
    const now = useRef({ held, onMove });
    useLayoutEffect(() => { now.current = { held, onMove }; });
    const letGo = useRef<string | null>(null);
    const before = useRef(custom);
    useLayoutEffect(() => {
        if (before.current !== custom) flyOver(air.current!, before.current, custom, letGo.current);
        before.current = custom;
        letGo.current = null;
    }, [custom]);

    const stop = useRef<() => void>(undefined);
    useEffect(() => () => stop.current?.(), []);
    const take = (event: ReactPointerEvent, name: string, does: readonly { id: string; label: string }[]) => {
        if (event.button !== 0 || comboOn(name, held) === null) return;
        const start = { x: event.clientX, y: event.clientY };
        let flying: HTMLElement | null = null;
        let over: string | null = null;
        const inAir = ({ clientX, clientY }: PointerEvent) => {
            const { x, y } = air.current!.getBoundingClientRect();
            return { x: clientX - x, y: clientY - y };
        };
        const move = (at: PointerEvent) => {
            if (!flying) {
                if (Math.hypot(at.clientX - start.x, at.clientY - start.y) < PULLED) return;
                flying = takeOff(air.current!, does[0]!.label, inAir(at));
            }
            carry(flying, inAir(at));
            const key = document.elementFromPoint(at.clientX, at.clientY)?.closest<HTMLElement>('.keyboard-picture [data-key]')?.dataset.key ?? null;
            over = key !== null && comboOn(key, now.current.held) ? key : null;
            setTaken((was) => (was?.over === over && was ? was : { from: name, over }));
        };
        const end = (goal: string | null, at?: PointerEvent) => {
            stop.current?.();
            if (!flying) return;
            const to = goal === null ? null : comboOn(goal, now.current.held);
            const from = at ? inAir(at) : null;
            if (from) land(air.current!, flying, from, to ? goal! : name);
            else flying.remove();
            if (!to) return;
            letGo.current = way(name, goal!);
            now.current.onMove(does.map(({ id }) => id), to);
        };
        const up = (at: PointerEvent) => end(over, at);
        const cancel = () => end(null);
        const leave = (key: KeyboardEvent) => {
            if (key.key !== 'Escape' || !flying) return;
            key.preventDefault();
            key.stopPropagation();
            end(null);
        };
        stop.current?.();
        stop.current = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', cancel);
            window.removeEventListener('keydown', leave, true);
            stop.current = undefined;
            setTaken(null);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
        window.addEventListener('keydown', leave, true);
    };

    return (
        <div className={`keyboard-picture${taken ? ' is-taking' : ''}`} role="group" aria-label="Keyboard" onPointerLeave={() => onPoint(null)}>
            {keys.flatMap((row) => row.map(({ drawn, does, own }) => {
                const cap = drawn.cap ?? capOf(drawn.code, caps);
                const name = nameOf(drawn, caps);
                if (drawn.holds) {
                    const which = drawn.holds;
                    return (
                        <button
                            key={drawn.code}
                            type="button"
                            tabIndex={-1}
                            className={`keyboard-picture__key is-holder${held[which] ? ' is-held' : ''}`}
                            style={{ gridColumn: `span ${drawn.wide}` }}
                            aria-label={`Hold ${which === 'ctrl' ? 'Ctrl' : which === 'alt' ? 'Alt' : 'Shift'}`}
                            aria-pressed={held[which]}
                            onClick={() => setPressed({ at: lookedAt, held: { ...latched, [which]: !latched[which] } })}
                        >{cap}</button>
                    );
                }
                const said = does.slice(0, SAID).map((action) => action.label).join(', ');
                const keysSaid = keyComboToString({ key: name, ctrl, alt, shift });
                return (
                    <button
                        key={drawn.code}
                        type="button"
                        tabIndex={-1}
                        className={['keyboard-picture__key', does.length > 0 && 'does', among && !does.some(({ id }) => among.has(id)) && 'is-beside', does.some((action) => own[action.id]) && 'is-own', isPicked(picked, name, held) && 'is-picked', down.has(drawn.code) && 'is-down', taken?.from === name && 'is-taken', taken?.over === name && 'is-under'].filter(Boolean).join(' ')}
                        style={{ gridColumn: `span ${drawn.wide}` }}
                        aria-label={said ? `${keysSaid}: ${said}` : keysSaid}
                        data-key={name}
                        disabled={does.length === 0}
                        onPointerDown={(event) => take(event, name, does)}
                        onClick={() => onPick(name, held)}
                        onPointerEnter={() => onPoint(said ? `${keysSaid}  ${said}` : null)}
                    >{cap}</button>
                );
            }))}
            <div ref={air} className="keyboard-picture__air" aria-hidden="true" />
        </div>
    );
}
