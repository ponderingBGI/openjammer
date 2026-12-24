import { describe, it, expect, beforeEach } from 'vitest';
import {
    alsoOn,
    useKeybindingsStore,
    keyComboToString,
    matchesKeyCombo,
    keyComboEquals,
    keybindingActions,
    UNBOUND_KEY,
    type KeyCombo,
    type KeybindingAction,
} from '../keybindingsStore';

describe('keybindingsStore', () => {
    beforeEach(() => {
        // Reset store to initial state
        useKeybindingsStore.setState({ customBindings: {} });
    });

    describe('keyComboToString', () => {
        it('should format simple key', () => {
            expect(keyComboToString({ key: 'a' })).toBe('A');
        });

        it('should format key with Ctrl modifier', () => {
            expect(keyComboToString({ key: 'z', ctrl: true })).toBe('Ctrl+Z');
        });

        it('should format key with multiple modifiers', () => {
            expect(keyComboToString({ key: 'z', ctrl: true, shift: true })).toBe('Ctrl+Shift+Z');
        });

        it('should format special keys correctly', () => {
            expect(keyComboToString({ key: 'Delete' })).toBe('Del');
            expect(keyComboToString({ key: ' ' })).toBe('Space');
            expect(keyComboToString({ key: 'Backspace' })).toBe('Backspace');
        });

        it('should include all modifiers in correct order', () => {
            expect(keyComboToString({
                key: 'a',
                ctrl: true,
                meta: true,
                alt: true,
                shift: true
            })).toBe('Ctrl+Cmd+Alt+Shift+A');
        });
    });

    describe('matchesKeyCombo', () => {
        it('should match simple key press', () => {
            const event = new KeyboardEvent('keydown', { key: 'a' });
            expect(matchesKeyCombo(event, { key: 'a' })).toBe(true);
        });

        it('should match key with Ctrl modifier', () => {
            const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true });
            expect(matchesKeyCombo(event, { key: 'z', ctrl: true })).toBe(true);
        });

        it('should not match when modifier is missing', () => {
            const event = new KeyboardEvent('keydown', { key: 'z' });
            expect(matchesKeyCombo(event, { key: 'z', ctrl: true })).toBe(false);
        });

        it('should not match when extra modifier is pressed', () => {
            const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true });
            expect(matchesKeyCombo(event, { key: 'z', ctrl: true })).toBe(false);
        });

        it('should be case insensitive for letters', () => {
            const event = new KeyboardEvent('keydown', { key: 'A' });
            expect(matchesKeyCombo(event, { key: 'a' })).toBe(true);
        });

        it('should treat ctrl and meta as interchangeable', () => {
            const event = new KeyboardEvent('keydown', { key: 'z', metaKey: true });
            expect(matchesKeyCombo(event, { key: 'z', ctrl: true })).toBe(true);
        });
    });

    describe('keyComboEquals', () => {
        it('should return true for identical combos', () => {
            const a: KeyCombo = { key: 'z', ctrl: true };
            const b: KeyCombo = { key: 'z', ctrl: true };
            expect(keyComboEquals(a, b)).toBe(true);
        });

        it('should be case insensitive', () => {
            const a: KeyCombo = { key: 'A' };
            const b: KeyCombo = { key: 'a' };
            expect(keyComboEquals(a, b)).toBe(true);
        });

        it('should return false for different keys', () => {
            const a: KeyCombo = { key: 'a' };
            const b: KeyCombo = { key: 'b' };
            expect(keyComboEquals(a, b)).toBe(false);
        });

        it('should return false when modifiers differ', () => {
            const a: KeyCombo = { key: 'z', ctrl: true };
            const b: KeyCombo = { key: 'z' };
            expect(keyComboEquals(a, b)).toBe(false);
        });

        it('should treat ctrl and meta as equivalent', () => {
            const a: KeyCombo = { key: 'z', ctrl: true };
            const b: KeyCombo = { key: 'z', meta: true };
            expect(keyComboEquals(a, b)).toBe(true);
        });

        it('should handle undefined modifiers', () => {
            const a: KeyCombo = { key: 'z', ctrl: true, shift: undefined };
            const b: KeyCombo = { key: 'z', ctrl: true };
            expect(keyComboEquals(a, b)).toBe(true);
        });
    });

    describe('store actions', () => {
        describe('getBinding', () => {
            it('should return default binding when no custom binding exists', () => {
                const binding = useKeybindingsStore.getState().getBinding('edit.undo');
                expect(binding).toEqual({ key: 'z', ctrl: true });
            });

            it('should return custom binding when set', () => {
                useKeybindingsStore.getState().setBinding('edit.undo', { key: 'u', ctrl: true });
                const binding = useKeybindingsStore.getState().getBinding('edit.undo');
                expect(binding).toEqual({ key: 'u', ctrl: true });
            });

            it('should return undefined for unknown action', () => {
                const binding = useKeybindingsStore.getState().getBinding('unknown.action');
                expect(binding).toBeUndefined();
            });
        });

        describe('setBinding', () => {
            it('should set custom binding', () => {
                const newCombo: KeyCombo = { key: 'x', ctrl: true };
                useKeybindingsStore.getState().setBinding('edit.delete', newCombo);
                expect(useKeybindingsStore.getState().customBindings['edit.delete']).toEqual(newCombo);
            });

            it('should override existing custom binding', () => {
                useKeybindingsStore.getState().setBinding('edit.delete', { key: 'x' });
                useKeybindingsStore.getState().setBinding('edit.delete', { key: 'y' });
                expect(useKeybindingsStore.getState().customBindings['edit.delete']).toEqual({ key: 'y' });
            });
        });

        describe('resetBinding', () => {
            it('should remove custom binding', () => {
                useKeybindingsStore.getState().setBinding('edit.undo', { key: 'u' });
                useKeybindingsStore.getState().resetBinding('edit.undo');
                expect(useKeybindingsStore.getState().customBindings['edit.undo']).toBeUndefined();
            });

            it('should revert to default binding after reset', () => {
                useKeybindingsStore.getState().setBinding('edit.undo', { key: 'u' });
                useKeybindingsStore.getState().resetBinding('edit.undo');
                const binding = useKeybindingsStore.getState().getBinding('edit.undo');
                expect(binding).toEqual({ key: 'z', ctrl: true });
            });
        });

        describe('resetAllBindings', () => {
            it('should clear all custom bindings', () => {
                useKeybindingsStore.getState().setBinding('edit.undo', { key: 'u' });
                useKeybindingsStore.getState().setBinding('edit.redo', { key: 'r' });
                useKeybindingsStore.getState().resetAllBindings();
                expect(useKeybindingsStore.getState().customBindings).toEqual({});
            });
        });

        describe('alsoOn', () => {
            it('only conflicts across equal scopes or a global scope', () => {
                const scoped: KeybindingAction[] = [
                    {
                        id: 'test.canvas',
                        label: 'Canvas action',
                        category: 'Test',
                        scope: 'surface',
                        surface: 'canvas',
                        defaultBinding: { key: 'F9' },
                    },
                    {
                        id: 'test.arrangement',
                        label: 'Arrangement action',
                        category: 'Test',
                        scope: 'surface',
                        surface: 'arrangement',
                        defaultBinding: { key: 'F9' },
                    },
                    {
                        id: 'test.canvas-peer',
                        label: 'Canvas peer',
                        category: 'Test',
                        scope: 'surface',
                        surface: 'canvas',
                        defaultBinding: { key: 'F9' },
                    },
                    {
                        id: 'test.global',
                        label: 'Global action',
                        category: 'Test',
                        scope: 'global',
                        defaultBinding: { key: 'F9' },
                    },
                ];
                keybindingActions.push(...scoped);
                try {
                    const conflicts = alsoOn(
                    useKeybindingsStore.getState().customBindings,
                        'test.canvas',
                        { key: 'F9' },
                    );
                    expect(conflicts.map((action) => action.id)).toContain('test.canvas-peer');
                    expect(conflicts.map((action) => action.id)).toContain('test.global');
                    expect(conflicts.map((action) => action.id)).not.toContain('test.arrangement');
                } finally {
                    keybindingActions.splice(-scoped.length);
                }
            });

            it('should return empty array when no conflicts', () => {
                const conflicts = alsoOn(
                    useKeybindingsStore.getState().customBindings,
                    'edit.delete',
                    { key: 'x', ctrl: true }
                );
                expect(conflicts).toHaveLength(0);
            });

            it('should detect conflicts with default bindings', () => {
                // Ctrl+Z is bound to edit.undo by default
                const conflicts = alsoOn(
                    useKeybindingsStore.getState().customBindings,
                    'edit.delete', // Not edit.undo
                    { key: 'z', ctrl: true }
                );
                expect(conflicts.length).toBeGreaterThan(0);
                expect(conflicts.some(a => a.id === 'edit.undo')).toBe(true);
            });

            it('should not include the action being set', () => {
                const conflicts = alsoOn(
                    useKeybindingsStore.getState().customBindings,
                    'edit.undo',
                    { key: 'z', ctrl: true }
                );
                expect(conflicts.some(a => a.id === 'edit.undo')).toBe(false);
            });

            it('should detect conflicts with custom bindings', () => {
                // Set a custom binding for edit.delete
                useKeybindingsStore.getState().setBinding('edit.delete', { key: 'x', ctrl: true });

                // Now try to set another action to the same combo
                const conflicts = alsoOn(
                    useKeybindingsStore.getState().customBindings,
                    'edit.undo',
                    { key: 'x', ctrl: true }
                );
                expect(conflicts.some(a => a.id === 'edit.delete')).toBe(true);
            });
        });

        describe('whose keys are taken', () => {
            const { setBinding, resetBinding } = useKeybindingsStore.getState();
            const keys = (id: string) => useKeybindingsStore.getState().getBinding(id);
            const undo = { key: 'z', ctrl: true };

            it('gets the ones that became free', () => {
                setBinding('edit.delete', undo);
                expect(keys('edit.delete')).toEqual(undo);
                expect(keys('edit.undo')).toEqual({ key: 'Delete' });
            });

            it('never takes a letter that is played, and gets one that is played inside a clip', () => {
                // Tap is at hand everywhere; G is a note of step entry there.
                setBinding('arrangement.loop', { key: 'g' });
                setBinding('arrangement.loop', { key: 't' });
                expect(keys('transport.tap')).toEqual({ key: 'g' });
                expect(keys('pianoroll.step.g')).toEqual({ key: 'g' });
                expect(keys('pianoroll.step.t')).toEqual({ key: 't' });
            });

            it('is back on its own once the other is, and then neither is a change', () => {
                setBinding('edit.delete', undo);
                resetBinding('edit.delete');
                expect(useKeybindingsStore.getState().customBindings).toEqual({});
                setBinding('edit.delete', undo);
                setBinding('edit.undo', undo);
                expect(useKeybindingsStore.getState().customBindings).toEqual({});
            });

            it('has none when the other had none', () => {
                useKeybindingsStore.setState({ customBindings: { 'edit.delete': { key: UNBOUND_KEY } } });
                setBinding('edit.delete', undo);
                expect(keys('edit.undo')).toBeUndefined();
            });

            it('has none when those that became free are another\'s in the same place', () => {
                const scoped: KeybindingAction[] = [
                    { id: 'test.canvas', label: 'A', category: 'Test', scope: 'surface', surface: 'canvas', defaultBinding: { key: 'F9' } },
                    { id: 'test.everywhere', label: 'B', category: 'Test', scope: 'global', defaultBinding: { key: 'F9' } },
                    { id: 'test.global', label: 'C', category: 'Test', scope: 'global', defaultBinding: { key: 'F10' } },
                ];
                keybindingActions.push(...scoped);
                try {
                    setBinding('test.canvas', { key: 'F10' });
                    expect(keys('test.global')).toBeUndefined();
                    expect(keys('test.everywhere')).toEqual({ key: 'F9' });
                    useKeybindingsStore.setState({ customBindings: {} });
                    // All that a key does goes together, and then they are free.
                    setBinding(['test.canvas', 'test.everywhere'], { key: 'F10' });
                    expect(keys('test.global')).toEqual({ key: 'F9' });
                } finally {
                    keybindingActions.splice(-scoped.length);
                }
            });
        });
    });

    describe('keybindingActions', () => {
        it('should have all required actions defined', () => {
            const requiredActions = [
                'file.export',
                'edit.delete',
                'edit.undo',
                'edit.redo',
                'view.zoomIn',
                'view.zoomOut',
                'view.resetView',
                'view.ghostMode',
                'canvas.multiConnect',
            ];

            for (const actionId of requiredActions) {
                const action = keybindingActions.find(a => a.id === actionId);
                expect(action, `Missing action: ${actionId}`).toBeDefined();
                expect(action?.label).toBeTruthy();
                expect(action?.category).toBeTruthy();
                expect(action?.defaultBinding).toBeDefined();
            }
        });

        it('matches macOS Option zoom keys by physical code', () => {
            const event = new KeyboardEvent('keydown', { key: '≠', code: 'Equal', altKey: true });
            expect(matchesKeyCombo(event, { key: '=', alt: true })).toBe(true);
            expect(matchesKeyCombo(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', altKey: true }), { key: 'a', alt: true })).toBe(true);
        });

        it('uses browser-cancellable defaults for the canvas zoom trio', () => {
            for (const id of ['view.zoomIn', 'view.zoomOut', 'view.resetView']) {
                const binding = keybindingActions.find((action) => action.id === id)?.defaultBinding;
                expect(binding?.alt).toBe(true);
                expect(binding?.ctrl).not.toBe(true);
                expect(binding?.meta).not.toBe(true);
            }
        });
    });

    describe('UNBOUND_KEY sentinel', () => {
        it('should be a unique identifier string', () => {
            expect(UNBOUND_KEY).toBe('__UNBOUND__');
        });

        it('should cause getBinding to return undefined', () => {
            // Manually set an unbound binding
            useKeybindingsStore.setState({
                customBindings: { 'edit.delete': { key: UNBOUND_KEY } }
            });

            const binding = useKeybindingsStore.getState().getBinding('edit.delete');
            expect(binding).toBeUndefined();
        });
    });

    describe('localStorage validation', () => {
        it('should handle corrupted JSON gracefully', () => {
            localStorage.setItem('openjammer-keybindings', 'not valid json');

            // Access the store's internal storage
            const storage = (useKeybindingsStore as unknown as {
                persist: { getOptions: () => { storage: { getItem: (name: string) => string | null } } }
            }).persist?.getOptions?.()?.storage;

            if (storage) {
                const result = storage.getItem('openjammer-keybindings');
                // Should return null on parse error
                expect(result).toBeNull();
            }
        });

        it('should handle invalid customBindings type gracefully', () => {
            localStorage.setItem('openjammer-keybindings', JSON.stringify({
                state: {
                    customBindings: 'not an object'
                }
            }));

            const storage = (useKeybindingsStore as unknown as {
                persist: { getOptions: () => { storage: { getItem: (name: string) => { state: { customBindings: Record<string, unknown> } } | null } } }
            }).persist?.getOptions?.()?.storage;

            if (storage) {
                const result = storage.getItem('openjammer-keybindings');
                if (result) {
                    expect(result.state.customBindings).toEqual({});
                }
            }
        });

        it('should filter out bindings without valid key property', () => {
            localStorage.setItem('openjammer-keybindings', JSON.stringify({
                state: {
                    customBindings: {
                        'valid': { key: 'a', ctrl: true },
                        'invalid-null': null,
                        'invalid-no-key': { ctrl: true },
                        'invalid-wrong-type': { key: 123 },
                    }
                }
            }));

            const storage = (useKeybindingsStore as unknown as {
                persist: { getOptions: () => { storage: { getItem: (name: string) => { state: { customBindings: Record<string, unknown> } } | null } } }
            }).persist?.getOptions?.()?.storage;

            if (storage) {
                const result = storage.getItem('openjammer-keybindings');
                if (result) {
                    expect(result.state.customBindings['valid']).toBeDefined();
                    expect(result.state.customBindings['invalid-null']).toBeUndefined();
                    expect(result.state.customBindings['invalid-no-key']).toBeUndefined();
                    expect(result.state.customBindings['invalid-wrong-type']).toBeUndefined();
                }
            }
        });
    });
});
