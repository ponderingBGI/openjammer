/**
 * Settings, shortcuts: the computer's keyboard, drawn, with a field under it.
 *
 * Point at a key and the field says what it does; press it and its shortcuts stand
 * below, each with a keycap that can be given to other keys. The field finds
 * any of them by what it does, and one with no key at all. Without either there
 * is only the keyboard. The catalogue in `keybindingsStore` is the source of
 * truth, so nothing about a shortcut is invisible.
 *
 * Two rules this holds to:
 *   • No native dialog. `confirm()` steals focus from a live instrument and
 *     cannot be dismissed with Escape the way the rest of the app is, so
 *     "reset everything" is a Callout with real Buttons here, and a conflict
 *     is one inside the row it belongs to.
 *   • The keycap is the control. Clicking it starts capture; the same box then
 *     shows what you are holding, and Escape cancels.
 *
 * Both of those only hold if focus follows them. So the confirms go through
 * {@link useConfirmFocus}, and the capture box is a `tabIndex={-1}` target that
 * takes focus on mount and hands it back to its own keycap when the gesture ends.
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
    useKeybindingsStore,
    keybindingActions,
    keyComboToString,
    type KeyCombo,
    type KeybindingAction,
} from '../../store/keybindingsStore';
import { KeybindingsErrorBoundary } from './KeybindingsErrorBoundary';
import { KeyboardPicture } from './KeyboardPicture';
import { isOn, isPicked, NONE_HELD, type Picked } from './keyboardKeys';
import { useConfirmFocus } from '../Shell/confirmFocus';
import { Button, Callout, IconButton, Input, Kbd, List, ListRow } from '@openjammer/oj-ui';
import './KeybindingsPanel.css';

interface EditingState {
    actionId: string;
    pressedKeys: KeyCombo | null;
}

interface ConflictState {
    actionId: string;
    combo: KeyCombo;
    conflicts: KeybindingAction[];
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
    const getConflictingActions = useKeybindingsStore((s) => s.getConflictingActions);
    const clearConflictingBindings = useKeybindingsStore((s) => s.clearConflictingBindings);

    const [editing, setEditing] = useState<EditingState | null>(null);
    const [conflict, setConflict] = useState<ConflictState | null>(null);
    const [query, setQuery] = useState('');
    const [picked, setPicked] = useState<Picked | null>(null);
    /** What the key under the pointer does: said where the field asks what to look for. */
    const [pointed, setPointed] = useState<string | null>(null);
    const [confirmingResetAll, setConfirmingResetAll] = useState(false);

    const customCount = Object.keys(customBindings).length;

    // Focus anchors. One of each is enough: only one row captures and only one
    // conflict is open at a time, so the refs always point at the live element.
    const panelRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const captureRef = useRef<HTMLSpanElement>(null);
    const resetAllTriggerRef = useRef<HTMLButtonElement>(null);
    const resetAllCancelRef = useRef<HTMLButtonElement>(null);
    const conflictCancelRef = useRef<HTMLButtonElement>(null);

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
        setPicked((now) => now && { key: combo.key === '?' ? '/' : combo.key.toLowerCase(), held: { ...NONE_HELD, ctrl: Boolean(combo.ctrl || combo.meta), alt: Boolean(combo.alt), shift: Boolean(combo.shift) } });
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
            // When user releases keys with a valid combo, check for conflicts
            if (pendingCombo) {
                const conflicts = getConflictingActions(actionId, pendingCombo);

                if (conflicts.length > 0) {
                    // Ask in place — the row keeps its position, so the answer
                    // never arrives detached from the question.
                    setConflict({
                        actionId,
                        combo: pendingCombo,
                        conflicts,
                    });
                    setEditing(null);
                } else {
                    // No conflicts, save directly
                    setBinding(actionId, pendingCombo);
                    follow(pendingCombo);
                    setEditing(null);
                }
            }
        }

        document.addEventListener('keydown', handleKeyDown, true);
        document.addEventListener('keyup', handleKeyUp, true);

        return () => {
            document.removeEventListener('keydown', handleKeyDown, true);
            document.removeEventListener('keyup', handleKeyUp, true);
        };
    }, [editing, setBinding, getConflictingActions, follow]);

    // Handle conflict resolution
    const handleConfirmConflict = useCallback(() => {
        if (!conflict) return;

        // Clear conflicting bindings and set the new one
        clearConflictingBindings(conflict.actionId, conflict.combo);
        setBinding(conflict.actionId, conflict.combo);
        follow(conflict.combo);
        setConflict(null);
    }, [conflict, clearConflictingBindings, setBinding, follow]);

    const handleCancelConflict = useCallback(() => {
        setConflict(null);
    }, []);

    const startEditing = useCallback((actionId: string) => {
        setConflict(null);
        setEditing({ actionId, pressedKeys: null });
    }, []);

    const handleReset = useCallback((actionId: string) => {
        resetBinding(actionId);
        follow(getBinding(actionId));
    }, [resetBinding, follow, getBinding]);

    /*
     * The capture box holds the keyboard for the length of the gesture.
     * Activating a keycap with Enter unmounts the Button and mounts the capture
     * span in its place; without this, `document.activeElement` is `<body>` for
     * the whole capture — no focus ring, no focused control, and Tab restarts at
     * the top of the page. On mount the box takes focus; when the gesture ends
     * it hands focus back to the keycap it came from, unless a conflict Callout
     * opened in its place — that dialog owns focus next, and gives it back.
     */
    const editingId = editing?.actionId ?? null;
    const conflictId = conflict?.actionId ?? null;
    const capturedFrom = useRef<string | null>(null);

    useEffect(() => {
        if (editingId) {
            capturedFrom.current = editingId;
            captureRef.current?.focus();
            return;
        }
        const returning = capturedFrom.current;
        capturedFrom.current = null;
        if (!returning || conflictId) return;
        keycapFor(returning)?.focus();
    }, [editingId, conflictId, keycapFor]);

    /*
     * The two `role="alertdialog"` confirms. Focus lands on the SAFE action, and
     * comes back on close: to the keycap for a conflict, and to the reset-all
     * trigger — or, once there is nothing left to reset, to the search
     * field, because focus must stay in the panel and never fall to `<body>`.
     */
    // The conflict is already null by the time the close runs, so the row it
    // belongs to is latched while the dialog is up.
    const conflictFrom = useRef<string | null>(null);
    useEffect(() => {
        if (conflictId) conflictFrom.current = conflictId;
    }, [conflictId]);

    useConfirmFocus(Boolean(conflictId), conflictCancelRef, () => keycapFor(conflictFrom.current));
    useConfirmFocus(confirmingResetAll, resetAllCancelRef, () => resetAllTriggerRef.current ?? searchRef.current);

    return (
        <div className="keybindings-panel" ref={panelRef}>
            <KeyboardPicture
                picked={query.trim() ? null : picked}
                onPoint={setPointed}
                onPick={(key, held) => {
                    setQuery('');
                    setPicked((now) => (isPicked(now, key, held) ? null : { key, held }));
                }}
            />

            <div className="keybindings-toolbar">
                <Input
                    ref={searchRef}
                    type="search"
                    className="keybindings-search"
                    aria-label="Search shortcuts"
                    placeholder={pointed ?? 'Find a shortcut'}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                />
                {customCount > 0 && (
                    <Button
                        ref={resetAllTriggerRef}
                        variant="ghost"
                        className="keybindings-reset-all"
                        hint="All shortcuts as they came"
                        onClick={() => setConfirmingResetAll(true)}
                    >
                        Reset shortcuts
                    </Button>
                )}
            </div>

            {/* In-UI confirm. A native confirm() would steal focus from a live
                instrument and cannot be dismissed the way the rest of the app is. */}
            {confirmingResetAll && (
                <Callout
                    variant="danger"
                    title="Reset every shortcut?"
                    className="keybindings-confirm"
                    role="alertdialog"
                    aria-label="Reset every shortcut"
                    /*
                     * Escape cancels this confirm and stops there: answering
                     * "no" to a question does not close the settings around it.
                     */
                    onKeyDown={(event) => {
                        if (event.key !== 'Escape') return;
                        event.stopPropagation();
                        setConfirmingResetAll(false);
                    }}
                >
                    <p className="keybindings-confirm__body">
                        {customCount} customised shortcut{customCount === 1 ? '' : 's'} will go back to
                        the factory keys. Nothing else changes.
                    </p>
                    <div className="keybindings-confirm__actions">
                        <Button
                            ref={resetAllCancelRef}
                            variant="secondary"
                            data-autofocus="true"
                            onClick={() => setConfirmingResetAll(false)}
                        >
                            Keep mine
                        </Button>
                        <Button
                            variant="danger"
                            onClick={() => {
                                resetAllBindings();
                                setConfirmingResetAll(false);
                            }}
                        >
                            Reset all
                        </Button>
                    </div>
                </Callout>
            )}

            {groups.length === 0 && query.trim() !== '' && <p className="keybindings-none" role="status">Nothing by that name</p>}

            {groups.map((group) => (
                <section key={group.label} className="keybindings-category">
                    <h4 className="keybindings-category-title">{group.label}</h4>
                    <List role="group" aria-label={group.label} className="keybindings-list">
                        {group.actions.map((action) => {
                            const currentBinding = getBinding(action.id);
                            const isEditing = editing?.actionId === action.id;
                            const isCustomized = customBindings[action.id] !== undefined;
                            const showConflict = conflict?.actionId === action.id;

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

                                    {showConflict && (
                                        <Callout
                                            variant="danger"
                                            title="Shortcut Conflict"
                                            className="keybindings-conflict"
                                            role="alertdialog"
                                            aria-label="Shortcut conflict"
                                            onKeyDown={(event) => {
                                                if (event.key !== 'Escape') return;
                                                event.stopPropagation();
                                                setConflict(null);
                                            }}
                                        >
                                            <p className="keybindings-conflict-message">
                                                <Kbd>{keyComboToString(conflict.combo)}</Kbd> is already
                                                assigned to:
                                            </p>
                                            <ul className="keybindings-conflict-list">
                                                {conflict.conflicts.map((other) => (
                                                    <li key={other.id}>{other.label}</li>
                                                ))}
                                            </ul>
                                            <p className="keybindings-conflict-question">
                                                Unbind {conflict.conflicts.length > 1 ? 'them' : 'it'} and give
                                                the keys to <strong>{action.label}</strong>?
                                            </p>
                                            <div className="keybindings-conflict-buttons">
                                                <Button
                                                    ref={conflictCancelRef}
                                                    variant="secondary"
                                                    data-autofocus="true"
                                                    onClick={handleCancelConflict}
                                                >
                                                    Cancel
                                                </Button>
                                                {/* Unbinding someone else's shortcut is the
                                                    consequential choice, inside a danger card — it
                                                    wears the danger tint, not the inviting accent
                                                    fill. Same grammar as the reset-all confirm. */}
                                                <Button variant="danger" onClick={handleConfirmConflict}>
                                                    Replace
                                                </Button>
                                            </div>
                                        </Callout>
                                    )}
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
