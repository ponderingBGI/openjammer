/** The song's key, beside the clip's name: found from the notes until a hand sets it on one octave of keys. */

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Hint, Surface, Toggle } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { inKey, keyName, MODE_NAMES, rootName, type Key } from '../../music/key';
import type { Mode } from '../../music/scale';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { isBlackPitch } from './geometry';

const GAP = 6;
const MODES = Object.keys(MODE_NAMES) as Mode[];
/** How many white keys lie to the left of each key of an octave. */
const WHITES_BEFORE = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6];

export function KeyChip({ songKey, set }: { songKey: Key; /** A hand set it. */ set: boolean }) {
    const chip = useRef<HTMLButtonElement>(null);
    const [at, setAt] = useState<{ left: number; top: number } | null>(null);
    const stay = useEditingContextStore((state) => state.stayInKey);
    const open = at !== null;
    const panel = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        panel.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
        const down = (event: PointerEvent) => {
            const target = event.target as Node;
            if (!panel.current?.contains(target) && !chip.current?.contains(target)) setAt(null);
        };
        window.addEventListener('pointerdown', down, true);
        return () => window.removeEventListener('pointerdown', down, true);
    }, [open]);

    const choose = (key: Key | null) => useArrangementStore.getState().apply({ kind: 'setKey', key: key ? keyName(key) : undefined });
    const onKeyDown = (event: KeyboardEvent) => {
        // Its keys are its own while it is open; what goes with Ctrl or Cmd is still the song's.
        if (event.ctrlKey || event.metaKey) return;
        event.stopPropagation();
        if (event.key !== 'Escape') return;
        setAt(null);
        chip.current?.focus({ preventScroll: true });
    };
    return (
        <>
            <Hint {...HINTS.songKey}>
                <button
                    ref={chip}
                    type="button"
                    className={`piano-roll__key${set ? ' is-set' : ''}${stay ? ' is-kept' : ''}`}
                    aria-haspopup="dialog"
                    aria-expanded={open}
                    onClick={() => {
                        const box = chip.current!.getBoundingClientRect();
                        setAt(open ? null : { left: box.left, top: box.top });
                    }}
                >
                    {keyName(songKey)}
                </button>
            </Hint>
            {at && createPortal(
                <div ref={panel} className="key-panel" role="dialog" aria-label="Key" style={{ left: at.left, bottom: window.innerHeight - at.top + GAP }} onKeyDown={onKeyDown}><Surface className="key-panel__body" elevation="overlay">
                    <div className="key-panel__keys oj-piano" role="radiogroup" aria-label="Root">
                        {WHITES_BEFORE.map((whites, root) => (
                            <button
                                key={root}
                                type="button"
                                role="radio"
                                aria-checked={root === songKey.root}
                                aria-label={rootName(root)}
                                className={`${isBlackPitch(root) ? 'is-black' : 'is-white'}${inKey(root, songKey) ? ' is-in' : ''}`}
                                style={{ left: `${(whites / 7) * 100}%` }}
                                onClick={() => choose({ ...songKey, root })}
                            />
                        ))}
                    </div>
                    <div className="key-panel__modes" role="radiogroup" aria-label="Scale">
                        {MODES.map((mode) => <button key={mode} type="button" role="radio" aria-checked={mode === songKey.mode} onClick={() => choose({ ...songKey, mode })}>{MODE_NAMES[mode]}</button>)}
                    </div>
                    <div className="key-panel__foot">
                        <Toggle checked={stay} onChange={(stayInKey) => useEditingContextStore.setState({ stayInKey })} label="Stay in key" hint={HINTS.stayInKey} />
                        {set && <Hint {...HINTS.findKey}><button type="button" onClick={() => choose(null)}>Find</button></Hint>}
                    </div>
                </Surface></div>,
                document.body,
            )}
        </>
    );
}
