/**
 * The keyboard over the list of shortcuts: the key of the one that is looked
 * at is down on it, and only the keys of those listed stand up. A press on a
 * key goes to its shortcut, and what it does is pulled onto another.
 */

import { useState } from 'react';
import type { Action } from '../../store/commandRegistry';
import { useKeybindingsStore, type KeyCombo } from '../../store/keybindingsStore';
import { KeyboardPicture } from '../Settings/KeyboardPicture';
import { isOn, pickedOf } from '../Settings/keyboardKeys';
import { allShortcuts } from '../Settings/settings';
import { shortcutOf } from './commands';

export function ShortcutKeys({ listed, looksAt, onGo, onSay, onMove }: {
    listed: readonly Action[];
    looksAt: Action | undefined;
    onGo: (to: Action) => void;
    /** What the key under the pointer does. */
    onSay: (does: string | null) => void;
    onMove: (ids: readonly string[], to: KeyCombo) => void;
}) {
    const getBinding = useKeybindingsStore((state) => state.getBinding);
    const custom = useKeybindingsStore((state) => state.customBindings);
    const looked = looksAt && shortcutOf(looksAt);
    // As one, for as long as the same are listed: the keyboard is not drawn again for every row that is passed.
    const ids = listed.flatMap((action) => shortcutOf(action)?.id ?? []).join(' ');
    const [among, setAmong] = useState({ ids, set: new Set(ids.split(' ')) });
    if (among.ids !== ids) setAmong({ ids, set: new Set(ids.split(' ')) });
    return (
        // What is typed keeps the focus.
        <div className="ask-keys" onPointerDown={(event) => event.preventDefault()}>
            <KeyboardPicture
                picked={looked ? pickedOf(custom[looked.id] ?? getBinding(looked.id)) : null}
                among={among.set}
                onPoint={onSay}
                onPick={(key, held) => {
                    // One key does one thing on a card and another in a clip: the next press is at the next.
                    const its = (all: readonly Action[]) => all.filter((action) => isOn(getBinding(shortcutOf(action)!.id), key, held));
                    const here = its(listed.filter((action) => shortcutOf(action)));
                    const of = here.length ? here : its(allShortcuts());
                    const next = of[(of.findIndex(({ id }) => id === looksAt?.id) + 1) % of.length];
                    if (next) onGo(next);
                }}
                onMove={onMove}
            />
        </div>
    );
}
