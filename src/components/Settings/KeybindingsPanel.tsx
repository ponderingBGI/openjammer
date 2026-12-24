/**
 * Settings, shortcuts: the computer's keyboard, drawn, with a field under it.
 *
 * Point at a key and the field says what it does. Pull it onto another key and
 * the two swap what they do. Press it and its shortcuts stand below, each with
 * a keycap that can be given to other keys. The field finds any of them by what
 * it does, and one with no key at all. Without either there is only the
 * keyboard. The catalogue in `keybindingsStore` is the source of truth, so
 * nothing about a shortcut is invisible.
 *
 * Nothing asks first: keys that were taken get other ones in return, it is seen
 * on the keyboard, and Ctrl+Z takes it back.
 *
 * The keycap is the control. Clicking it starts capture; the same box then
 * shows what you are holding, and Escape cancels. The box is a `tabIndex={-1}`
 * target that takes focus on mount and hands it back to its own keycap when the
 * gesture ends.
 */

import { useState, useEffect, useCallback, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { announce } from '../../a11y/announce';
import {
    useKeybindingsStore,
    keybindingActions,
    keyComboToString,
    matchesKeyCombo,
    type KeyCombo,
    type KeybindingAction,
} from '../../store/keybindingsStore';
import { HINTS } from '../../hints';
import { KeybindingsErrorBoundary } from './KeybindingsErrorBoundary';
import { KeyboardPicture } from './KeyboardPicture';
import { isOn, isPicked, keyOf, NONE_HELD, type Picked } from './keyboardKeys';
import { Button, IconButton, Input, Kbd, List, ListRow } from '@openjammer/oj-ui';
import './KeybindingsPanel.css';

interface EditingState {
    actionId: string;
    pressedKeys: KeyCombo | null;
}

/** Where a shortcut is at hand, in the order the places are listed. */
const PLACES = [
    { place: 'global', label: 'Everywhere' },
    { place: 'canvas', label: 'Canvas' },
    { place: 'arrangement', label: 'Timeline' },
    { place: 'pianoroll', label: 'Inside a clip' },
] as const;

const placeOf = (action: KeybindingAction) => (action.scope === 'global' ? 'global' : action.surface ?? 'canvas');

/** A revert glyph — a counter-clockwise arrow, drawn rather than typed. */
function RevertGlyph() {
    return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2.5 6.5h4v-4" />
            <path d="M3.2 6.4A5.2 5.2 0 1 1 3 9.6" />
        </svg>
    );
}

export function KeybindingsPanel() {
    // Use individual selectors to prevent unnecessary re-renders
    const getBinding = useKeybindingsStore((s) => s.getBinding);
    const setBinding = useKeybindingsStore((s) => s.setBinding);
    const resetBinding = useKeybindingsStore((s) => s.resetBinding);
    const resetAllBindings = useKeybindingsStore((s) => s.resetAllBindings);
    const customBindings = useKeybindingsStore((s) => s.customBindings);

    const [editing, setEditing] = useState<EditingState | null>(null);
    const [query, setQuery] = useState('');
    const [picked, setPicked] = useState<Picked | null>(null);
    /** What the key under the pointer does: said where the field asks what to look for. */
    const [pointed, setPointed] = useState<string | null>(null);

    const customCount = Object.keys(customBindings).length;

    // Focus anchors. One capture box is enough: only one row captures at a time.
    const panelRef = useRef<HTMLDivElement>(null);
    const captureRef = useRef<HTMLSpanElement>(null);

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
    /** Its keys are the song's once there is nothing more to take back here. */
    const takeBack = (event: ReactKeyboardEvent) => {
        const undo = getBinding('edit.undo');
        if (editing || !undo || !matchesKeyCombo(event.nativeEvent, undo) || (event.target instanceof HTMLInputElement && event.target.value)) return;
        const before = steps.current.pop();
        if (!before) return;
        event.preventDefault();
        event.stopPropagation();
        useKeybindingsStore.setState({ customBindings: before });
        announce('Taken back');
    };

    /** The keycap button for an action, by the marker the row stamps on it. */
    const keycapFor = useCallback((actionId: string | null | undefined) => {
        if (!actionId) return null;
        return panelRef.current?.querySelector<HTMLElement>(
            `[data-keycap="${actionId}"]`,
        ) ?? null;
    }, []);

    // What was looked for by name, or else what is on the key that was picked.
    const groups = useMemo(() => {
        const needle = query.trim().toLowerCase();
        const shown = keybindingActions.filter((action) => {
            // `customBindings` is what `getBinding` reads: a new one is another list.
            const binding = customBindings[action.id] ?? getBinding(action.id);
            if (!needle) return picked !== null && isOn(binding, picked.key, picked.held);
            return `${action.label} ${action.category} ${binding ? keyComboToString(binding) : ''}`.toLowerCase().includes(needle);
        });
        return PLACES.map(({ place, label }) => ({ label, actions: shown.filter((action) => placeOf(action) === place) })).filter(({ actions }) => actions.length > 0);
    }, [getBinding, customBindings, query, picked]);

    /** A shortcut that went to other keys is still the one being looked at: the picture goes along. */
    const follow = useCallback((combo: KeyCombo | undefined) => {
        if (!combo) return;
        setPicked((now) => now && { key: keyOf(combo), held: { ...NONE_HELD, ctrl: Boolean(combo.ctrl || combo.meta), alt: Boolean(combo.alt), shift: Boolean(combo.shift) } });
    }, []);

    // Handle key capture when editing
    useEffect(() => {
        if (!editing) return;
        // Keep the just-captured combo synchronous with the native key events.
        // React may batch the state render until after keyup on a quick tap.
        let pendingCombo = editing.pressedKeys;
        const actionId = editing.actionId;

        function handleKeyDown(e: KeyboardEvent) {
            e.preventDefault();
            e.stopPropagation();

            // Escape cancels editing
            if (e.key === 'Escape') {
                setEditing(null);
                return;
            }

            // Ignore modifier-only keys
            if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) {
                return;
            }

            const combo: KeyCombo = {
                key: e.key,
                ctrl: e.ctrlKey,
                meta: e.metaKey,
                shift: e.shiftKey,
                alt: e.altKey,
            };

            // Clean up the combo - remove false values
            if (!combo.ctrl) delete combo.ctrl;
            if (!combo.meta) delete combo.meta;
            if (!combo.shift) delete combo.shift;
            if (!combo.alt) delete combo.alt;

            pendingCombo = combo;
            setEditing((prev) => prev ? { ...prev, pressedKeys: combo } : null);
        }

        function handleKeyUp() {
            // Once the keys are let go they are its own, and whatever had them has the ones it had.
            const combo = pendingCombo;
            if (!combo) return;
            change(() => setBinding(actionId, combo));
            follow(combo);
            setEditing(null);
        }

        document.addEventListener('keydown', handleKeyDown, true);
        document.addEventListener('keyup', handleKeyUp, true);

        return () => {
            document.removeEventListener('keydown', handleKeyDown, true);
            document.removeEventListener('keyup', handleKeyUp, true);
        };
    }, [editing, setBinding, change, follow]);

    const startEditing = useCallback((actionId: string) => {
        setEditing({ actionId, pressedKeys: null });
    }, []);

    const handleReset = useCallback((actionId: string) => {
        change(() => resetBinding(actionId));
        follow(getBinding(actionId));
        // The arrow that was pressed is gone.
        keycapFor(actionId)?.focus();
    }, [resetBinding, change, follow, getBinding, keycapFor]);

    /*
     * The capture box holds the keyboard for the length of the gesture.
     * Activating a keycap with Enter unmounts the Button and mounts the capture
     * span in its place; without this, `document.activeElement` is `<body>` for
     * the whole capture — no focus ring, no focused control, and Tab restarts at
     * the top of the page. On mount the box takes focus; when the gesture ends
     * it hands focus back to the keycap it came from.
     */
    const editingId = editing?.actionId ?? null;
    const capturedFrom = useRef<string | null>(null);

    useEffect(() => {
        if (editingId) {
            capturedFrom.current = editingId;
            captureRef.current?.focus();
            return;
        }
        const returning = capturedFrom.current;
        capturedFrom.current = null;
        if (returning) keycapFor(returning)?.focus();
    }, [editingId, keycapFor]);

    return (
        <div className="keybindings-panel" ref={panelRef} tabIndex={-1} onKeyDown={takeBack}>
            <KeyboardPicture
                picked={query.trim() ? null : picked}
                onPoint={setPointed}
                onPick={(key, held) => {
                    setQuery('');
                    setPicked((now) => (isPicked(now, key, held) ? null : { key, held }));
                }}
                onMove={(actionIds, to) => {
                    change(() => setBinding(actionIds, to));
                    follow(to);
                    // The key that was pressed may do nothing now, and would let go of the focus.
                    panelRef.current?.focus({ preventScroll: true });
                }}
            />

            <div className="keybindings-toolbar">
                <Input
                    type="search"
                    className="keybindings-search"
                    aria-label="Search shortcuts"
                    placeholder={pointed ?? 'Find a shortcut'}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                />
                {customCount > 0 && (
                    <Button
                        variant="ghost"
                        className="keybindings-reset-all"
                        hint={HINTS.keysReset}
                        onClick={() => {
                            change(resetAllBindings);
                            // It goes with the last of them, and Ctrl+Z is still about them.
                            panelRef.current?.focus({ preventScroll: true });
                        }}
                    >
                        Reset shortcuts
                    </Button>
                )}
            </div>

            {groups.length === 0 && query.trim() !== '' && <p className="keybindings-none" role="status">Nothing by that name</p>}

            {groups.map((group) => (
                <section key={group.label} className="keybindings-category">
                    <h4 className="keybindings-category-title">{group.label}</h4>
                    <List role="group" aria-label={group.label} className="keybindings-list">
                        {group.actions.map((action) => {
                            const currentBinding = getBinding(action.id);
                            const isEditing = editing?.actionId === action.id;
                            const isCustomized = customBindings[action.id] !== undefined;

                            return (
                                <div key={action.id} className="keybindings-entry">
                                    <ListRow
                                        className={`keybindings-row${isEditing ? ' is-capturing' : ''}`}
                                        actions={
                                            <>
                                                {/* Before the keycap: it comes and goes, and the caps stay in line. */}
                                                {isCustomized && !isEditing && (
                                                    <IconButton
                                                        label={`Reset ${action.label} to its default`}
                                                        title="Reset to default"
                                                        className="keybindings-reset"
                                                        icon={<RevertGlyph />}
                                                        onClick={() => handleReset(action.id)}
                                                    />
                                                )}
                                                {isEditing ? (
                                                    <span
                                                        ref={captureRef}
                                                        className="keybindings-capture"
                                                        role="status"
                                                        aria-live="polite"
                                                        tabIndex={-1}
                                                    >
                                                        {editing.pressedKeys
                                                            ? keyComboToString(editing.pressedKeys)
                                                            : 'Press keys...'}
                                                    </span>
                                                ) : (
                                                    <Button
                                                        variant="ghost"
                                                        className="keybindings-shortcut"
                                                        data-keycap={action.id}
                                                        onClick={() => startEditing(action.id)}
                                                        aria-label={`Change the shortcut for ${action.label}`}
                                                    >
                                                        {currentBinding ? (
                                                            <Kbd custom={isCustomized}>
                                                                {keyComboToString(currentBinding)}
                                                            </Kbd>
                                                        ) : (
                                                            <span className="keybindings-unbound">None</span>
                                                        )}
                                                    </Button>
                                                )}
                                            </>
                                        }
                                    >
                                        <span className="keybindings-label">{action.label}</span>
                                    </ListRow>
                                </div>
                            );
                        })}
                    </List>
                </section>
            ))}
        </div>
    );
}

/**
 * KeybindingsPanel wrapped with error boundary for safe rendering.
 * Use this version when rendering in production to catch any errors
 * during keybinding capture.
 */
export function KeybindingsPanelSafe() {
    return (
        <KeybindingsErrorBoundary>
            <KeybindingsPanel />
        </KeybindingsErrorBoundary>
    );
}
