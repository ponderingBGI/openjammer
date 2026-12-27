/** Changes of the shortcuts, each of which Ctrl+Z takes back where it was made. */

import { useCallback, useRef } from 'react';
import { announce } from '../../a11y/announce';
import { keybindingActions, keyComboToString, matchesKeyCombo, useKeybindingsStore, type KeyCombo } from '../../store/keybindingsStore';

export function useShortcutSteps() {
    /** What the shortcuts were before each change made here, the last one at the end. */
    const steps = useRef<Record<string, KeyCombo>[]>([]);
    const change = useCallback((make: () => void) => {
        const before = useKeybindingsStore.getState().customBindings;
        make();
        const { customBindings: now, getBinding: binding } = useKeybindingsStore.getState();
        const other = keybindingActions.filter(({ id }) => before[id] !== now[id]);
        if (!other.length) return;
        steps.current.push(before);
        announce(other.length > 3 ? 'All shortcuts as they came' : other.map(({ id, label }) => `${label}: ${binding(id) ? keyComboToString(binding(id)!) : 'no key'}`).join('. '));
    }, []);
    /** Whether this was the keys that take back, and there was something to. They are the song's once there is nothing more. */
    const takeBack = useCallback((event: KeyboardEvent): boolean => {
        const undo = useKeybindingsStore.getState().getBinding('edit.undo');
        if (!undo || !matchesKeyCombo(event, undo)) return false;
        const before = steps.current.pop();
        if (!before) return false;
        event.preventDefault();
        event.stopPropagation();
        useKeybindingsStore.setState({ customBindings: before });
        announce('Taken back');
        return true;
    }, []);
    return { change, takeBack };
}
