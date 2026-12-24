/**
 * The computer's own keyboard, drawn. The keys that do something stand out;
 * hold Ctrl, Alt or Shift, on it or on the real one, and others do. Pointing at
 * a key says what it does (`onPoint`), in a place of its own so that no bubble
 * lies over the keys around it, and pressing it picks it. A key pressed on the
 * real keyboard goes down here too, and does what it always does.
 */

import { useEffect, useMemo, useState } from 'react';
import { capOf, useKeyCaps } from '../../core/keyCaps';
import { keyComboToString, useKeybindingsStore } from '../../store/keybindingsStore';
import { actionsOn, isPicked, KEYBOARD, nameOf, NONE_HELD, type Held, type Layer, type Picked } from './keyboardKeys';
import './KeyboardPicture.css';

/** At most this many things are said of one key at once. */
const SAID = 3;

interface KeyboardPictureProps {
    /** The key whose shortcuts are being looked at. */
    picked: Picked | null;
    onPick: (key: string, held: Layer) => void;
    /** What the key under the pointer does, and nothing once there is none. */
    onPoint: (does: string | null) => void;
}

export function KeyboardPicture({ picked, onPick, onPoint }: KeyboardPictureProps) {
    const caps = useKeyCaps((state) => state.caps);
    const custom = useKeybindingsStore((state) => state.customBindings);
    const getBinding = useKeybindingsStore((state) => state.getBinding);
    const [down, setDown] = useState<ReadonlySet<string>>(() => new Set());
    const [latched, setLatched] = useState<Layer>(NONE_HELD);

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

    return (
        <div className="keyboard-picture" role="group" aria-label="Keyboard" onPointerLeave={() => onPoint(null)}>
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
                            onClick={() => setLatched((now) => ({ ...now, [which]: !now[which] }))}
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
                        className={['keyboard-picture__key', does.length > 0 && 'does', does.some((action) => own[action.id]) && 'is-own', isPicked(picked, name, held) && 'is-picked', down.has(drawn.code) && 'is-down'].filter(Boolean).join(' ')}
                        style={{ gridColumn: `span ${drawn.wide}` }}
                        aria-label={said ? `${keysSaid}: ${said}` : keysSaid}
                        disabled={does.length === 0}
                        onClick={() => onPick(name, held)}
                        onPointerEnter={() => onPoint(said ? `${keysSaid}  ${said}` : null)}
                    >{cap}</button>
                );
            }))}
        </div>
    );
}
