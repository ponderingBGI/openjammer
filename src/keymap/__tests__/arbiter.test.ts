import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endWalk, resolveKeydown } from '../arbiter';
import { clearBindingSetsForTests, registerBindingSet } from '../registry';
import { ownPointerGesture } from '../../components/Arrangement/pointerGestureLifetime';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useCanvasStore } from '../../store/canvasStore';
import { useUiViewStore, type SurfaceId } from '../../store/uiViewStore';
import { keybindingActions, UNBOUND_KEY, useKeybindingsStore } from '../../store/keybindingsStore';

function key(keyValue: string, init: KeyboardEventInit = {}, target?: Element): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: keyValue, bubbles: true, cancelable: true, ...init });
    if (target) Object.defineProperty(event, 'target', { value: target });
    return event;
}

describe('keymap arbiter', () => {
    beforeEach(() => {
        clearBindingSetsForTests();
        useUiViewStore.setState({ surface: 'canvas' });
        useCanvasStore.setState({ isDragging: false });
        useKeybindingsStore.setState({ customBindings: {} });
        endWalk();
    });

    afterEach(clearBindingSetsForTests);

    it('text scope beats the active surface', () => {
        const run = vi.fn(() => true);
        registerBindingSet({ id: 'canvas', scope: 'surface', surface: 'canvas', entries: [{ actionId: 'edit.undo', run }] });
        const input = document.createElement('input');
        expect(resolveKeydown(key('z', { ctrlKey: true }, input))).toBe(false);
        expect(run).not.toHaveBeenCalled();
    });

    it('asks what was just done before the surface, unless something is held', () => {
        const surface = vi.fn(() => true);
        const first = vi.fn(() => true);
        registerBindingSet({ id: 'canvas', scope: 'surface', surface: 'canvas', entries: [{ actionId: 'canvas.escape', run: surface }] });
        registerBindingSet({ id: 'ink', scope: 'global', entries: [{ actionId: 'timeline.dropInk', first: true, run: first }] });
        resolveKeydown(key('Escape'));
        expect([first.mock.calls.length, surface.mock.calls.length]).toEqual([1, 0]);
        useCanvasStore.setState({ isDragging: true });
        resolveKeydown(key('Escape'));
        expect([first.mock.calls.length, surface.mock.calls.length]).toEqual([1, 1]);
        useCanvasStore.setState({ isDragging: false });
        // Neither while a clip or a track's edge is held, also where nobody else wants the key.
        surface.mockReturnValue(false);
        const letGo = ownPointerGesture(1, { commit: () => {}, abort: () => {} });
        resolveKeydown(key('Escape'));
        letGo();
        useEditingContextStore.setState({ dragActive: true });
        resolveKeydown(key('Escape'));
        useEditingContextStore.setState({ dragActive: false });
        expect(first).toHaveBeenCalledTimes(1);
        resolveKeydown(key('Escape'));
        expect(first).toHaveBeenCalledTimes(2);
    });

    it('falls through unhandled sets and stops at the first handled set', () => {
        const first = vi.fn(() => false);
        const second = vi.fn(() => true);
        const third = vi.fn(() => true);
        for (const [id, run] of [['first', first], ['second', second], ['third', third]] as const) {
            registerBindingSet({ id, scope: 'surface', surface: 'canvas', entries: [{ actionId: 'edit.undo', run }] });
        }
        expect(resolveKeydown(key('z', { ctrlKey: true }))).toBe(true);
        expect(first).toHaveBeenCalledOnce();
        expect(second).toHaveBeenCalledOnce();
        expect(third).not.toHaveBeenCalled();
    });

    it('falls through the focused child surface to its enclosing surface INHERIT entries, then global', () => {
        const piano = vi.fn(() => false);
        const arrangement = vi.fn(() => true);
        const global = vi.fn(() => true);
        useUiViewStore.setState({ surface: 'arrangement' });
        registerBindingSet({ id: 'pianoroll:clip-1', scope: 'surface', surface: 'pianoroll', entries: [{ actionId: 'child.unhandled', defaultBinding: { key: 'z', ctrl: true }, run: piano }] });
        registerBindingSet({ id: 'arrangement', scope: 'surface', surface: 'arrangement', entries: [{ actionId: 'arrangement.undo', inherit: true, run: arrangement }] });
        registerBindingSet({ id: 'global', scope: 'global', entries: [{ actionId: 'edit.undo', run: global }] });
        const parent = document.createElement('div');
        parent.dataset.keymapSurface = 'arrangement';
        const child = document.createElement('div');
        child.dataset.keymapSurface = 'pianoroll';
        child.dataset.keymapSetId = 'pianoroll:clip-1';
        child.tabIndex = 0;
        parent.append(child);
        document.body.append(parent);
        child.focus();

        const handled = resolveKeydown(key('z', { ctrlKey: true }, child));
        parent.remove();
        expect(handled).toBe(true);
        expect(piano).toHaveBeenCalledOnce();
        expect(arrangement).toHaveBeenCalledOnce();
        expect(global).not.toHaveBeenCalled();
    });

    it('honours explicit unbinding for a binding-set-local default', () => {
        const run = vi.fn(() => true);
        useKeybindingsStore.setState({ customBindings: { 'arrangement.tool.draw': { key: UNBOUND_KEY } } });
        useUiViewStore.setState({ surface: 'arrangement' });
        registerBindingSet({ id: 'arrangement', scope: 'surface', surface: 'arrangement', entries: [{ actionId: 'arrangement.tool.draw', defaultBinding: { key: 'b' }, run }] });
        expect(resolveKeydown(key('b'))).toBe(false);
        expect(run).not.toHaveBeenCalled();
    });

    it('Shift with a letter is that letter\'s shortcut, unless the two mean something together', () => {
        const loop = vi.fn(() => true);
        const zoom = vi.fn(() => true);
        const plain = vi.fn(() => true);
        registerBindingSet({ id: 'song', scope: 'surface', surface: 'canvas', entries: [
            { actionId: 'test.loop', defaultBinding: { key: 'l' }, run: loop },
            { actionId: 'test.plain', defaultBinding: { key: 'z' }, run: plain },
        ] });
        registerBindingSet({ id: 'app', scope: 'global', entries: [{ actionId: 'test.zoom', defaultBinding: { key: 'z', shift: true }, run: zoom }] });
        const shifted = key('L', { shiftKey: true });
        expect(resolveKeydown(shifted)).toBe(true);
        expect(shifted.defaultPrevented).toBe(true);
        expect(loop).toHaveBeenCalledOnce();
        // What it means with Shift comes first, however far out.
        expect(resolveKeydown(key('Z', { shiftKey: true }))).toBe(true);
        expect(zoom).toHaveBeenCalledOnce();
        expect(plain).not.toHaveBeenCalled();
        // With Ctrl it is another shortcut.
        expect(resolveKeydown(key('L', { shiftKey: true, ctrlKey: true }))).toBe(false);
    });

    it('G1: bare Tab yields to editable and dialog-focusable targets', () => {
        const run = vi.fn(() => true);
        registerBindingSet({ id: 'global', scope: 'global', entries: [{ actionId: 'view.toggleArrangement', run }] });
        const input = document.createElement('input');
        expect(resolveKeydown(key('Tab', {}, input))).toBe(false);
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        const button = document.createElement('button');
        dialog.append(button);
        expect(resolveKeydown(key('Tab', {}, button))).toBe(false);
        expect(run).not.toHaveBeenCalled();
    });

    it('G3: modified Tab does not match the bare binding', () => {
        const run = vi.fn(() => true);
        registerBindingSet({ id: 'global', scope: 'global', entries: [{ actionId: 'view.toggleArrangement', run }] });
        expect(resolveKeydown(key('Tab', { shiftKey: true }))).toBe(false);
        expect(run).not.toHaveBeenCalled();
    });

    /*
     * The drag guard's job is that a live gesture cannot have the surface swapped
     * out from under it. It used to do that by CONSUMING Tab, which U8 turned
     * into a dead end: `isConnecting` is now raised by the keyboard route too
     * (`Enter` arms a cable), and the way to the card you mean to land on is
     * `Tab`. So a mid-gesture Tab walks natively and still never toggles.
     */
    it('G4: a mid-gesture Tab walks natively and never toggles', () => {
        const run = vi.fn(() => true);
        registerBindingSet({ id: 'global', scope: 'global', entries: [{ actionId: 'view.toggleArrangement', run }] });
        useCanvasStore.setState({ isDragging: true });
        const event = key('Tab');
        expect(resolveKeydown(event)).toBe(false);
        expect(event.defaultPrevented).toBe(false);
        expect(run).not.toHaveBeenCalled();

        // Every other key is still consumed: no edit lands beneath a gesture.
        const letter = key('d', { ctrlKey: true });
        expect(resolveKeydown(letter)).toBe(true);
        expect(letter.defaultPrevented).toBe(true);
    });

    it('resolves every migrated shortcut through its action id', () => {
        const actionIds = [
            'file.export', 'commandBar.toggle', 'panel.devLog', 'panel.audioHealth',
            'view.toggleArrangement', ...Array.from({ length: 9 }, (_, index) => `mode.${index + 1}`),
            'canvas.escape', 'edit.delete', 'canvas.deleteBackspace', 'canvas.exitLevel',
            'canvas.enterNode', 'canvas.transport', 'view.ghostMode', 'edit.undo', 'edit.redo',
            'canvas.copy', 'canvas.paste', 'canvas.multiConnect',
            'arrangement.transport', 'arrangement.undo', 'arrangement.redo',
            'arrangement.delete', 'arrangement.deleteBackspace',
        ];

        for (const actionId of actionIds) {
            clearBindingSetsForTests();
            const action = keybindingActions.find((candidate) => candidate.id === actionId)!;
            const run = vi.fn(() => true);
            if (action.scope === 'surface') useUiViewStore.setState({ surface: action.surface as SurfaceId });
            registerBindingSet({
                id: actionId,
                scope: action.scope,
                surface: action.surface,
                entries: [{ actionId, run }],
            });
            const binding = action.defaultBinding;
            const event = key(binding.key, {
                ctrlKey: Boolean(binding.ctrl || binding.meta),
                shiftKey: Boolean(binding.shift),
                altKey: Boolean(binding.alt),
            });
            expect(resolveKeydown(event), actionId).toBe(true);
            expect(run, actionId).toHaveBeenCalledOnce();
        }
    });
    it('TA2d: an enclosing surface lends ONLY its inherit-flagged entries to a focused child', () => {
        const rollUnhandled = vi.fn(() => false);
        const parentInherited = vi.fn(() => true);
        const parentLocal = vi.fn(() => true);
        useUiViewStore.setState({ surface: 'arrangement' });
        registerBindingSet({ id: 'pianoroll:clip-1', scope: 'surface', surface: 'pianoroll', entries: [{ actionId: 'child.unhandled', defaultBinding: { key: 's' }, run: rollUnhandled }] });
        registerBindingSet({
            id: 'arrangement', scope: 'surface', surface: 'arrangement', entries: [
                { actionId: 'arrangement.split', defaultBinding: { key: 's' }, run: parentLocal },
                { actionId: 'arrangement.undo', inherit: true, run: parentInherited },
            ],
        });
        const parent = document.createElement('div');
        parent.dataset.keymapSurface = 'arrangement';
        const child = document.createElement('div');
        child.dataset.keymapSurface = 'pianoroll';
        child.dataset.keymapSetId = 'pianoroll:clip-1';
        child.tabIndex = 0;
        parent.append(child);
        document.body.append(parent);
        child.focus();

        // `s` is a destructive arrangement EDIT; it must not reach the parent.
        const split = key('s', {}, child);
        expect(resolveKeydown(split)).toBe(false);
        expect(rollUnhandled).toHaveBeenCalledOnce();
        expect(parentLocal).not.toHaveBeenCalled();
        expect(split.defaultPrevented).toBe(false);

        // Ctrl+Z is flagged inheritable, so document history still works from the roll.
        expect(resolveKeydown(key('z', { ctrlKey: true }, child))).toBe(true);
        expect(parentInherited).toHaveBeenCalledOnce();
        parent.remove();
    });

    it('keys about the song answer from the canvas, the timeline in sight or not, after the canvas\' own', () => {
        const loop = vi.fn(() => true);
        const split = vi.fn(() => true);
        const canvas = vi.fn(() => false);
        registerBindingSet({ id: 'canvas', scope: 'surface', surface: 'canvas', entries: [{ actionId: 'arrangement.loop', defaultBinding: { key: 'l' }, run: canvas }] });
        registerBindingSet({ id: 'timeline', scope: 'surface', surface: 'arrangement', entries: [
            { actionId: 'arrangement.loop', defaultBinding: { key: 'l' }, fromCanvas: true, run: loop },
            { actionId: 'arrangement.split', defaultBinding: { key: 's' }, run: split },
        ] });
        useUiViewStore.setState({ dockOpen: true });
        expect(resolveKeydown(key('l'))).toBe(true);
        expect(canvas).toHaveBeenCalledOnce();
        expect(loop).toHaveBeenCalledOnce();
        expect(resolveKeydown(key('s'))).toBe(false);
        expect(split).not.toHaveBeenCalled();
        useUiViewStore.setState({ dockOpen: false });
        expect(resolveKeydown(key('l'))).toBe(true);
        expect(loop).toHaveBeenCalledTimes(2);
        expect(resolveKeydown(key('s'))).toBe(false);
        expect(split).not.toHaveBeenCalled();
    });

    it('Tab opens and closes the timeline every time, from wherever the hands are', () => {
        const run = vi.fn(() => true);
        registerBindingSet({ id: 'global', scope: 'global', entries: [{ actionId: 'view.toggleArrangement', run }] });
        const surface = document.createElement('div');
        surface.dataset.surfaceRoot = 'arrangement';
        const clip = document.createElement('button');
        surface.append(clip);
        const chrome = document.createElement('button');
        document.body.append(surface, chrome);
        for (const target of [document.body, surface, clip, chrome, document.body]) {
            const event = key('Tab', {}, target);
            expect(resolveKeydown(event)).toBe(true);
            expect(event.defaultPrevented).toBe(true);
        }
        expect(run).toHaveBeenCalledTimes(5);
        surface.remove();
        chrome.remove();
    });

    it.each(['Tab', 'Unidentified'])('Shift+Tab, heard as %s, starts a walk over the controls: Tab walks too, until a press or Escape ends it', (heard) => {
        const run = vi.fn(() => true);
        registerBindingSet({ id: 'global', scope: 'global', entries: [{ actionId: 'view.toggleArrangement', run }] });
        expect(resolveKeydown(key(heard, { code: 'Tab', shiftKey: true }, document.body))).toBe(false);
        for (let i = 0; i < 3; i++) expect(resolveKeydown(key('Tab', {}, document.body))).toBe(false);
        expect(run).not.toHaveBeenCalled();
        expect(document.documentElement.hasAttribute('data-walking')).toBe(true);
        endWalk();
        expect(document.documentElement.hasAttribute('data-walking')).toBe(false);
        expect(resolveKeydown(key('Tab', {}, document.body))).toBe(true);
        resolveKeydown(key(heard, { code: 'Tab', shiftKey: true }, document.body));
        resolveKeydown(key('Escape', {}, document.body));
        expect(resolveKeydown(key('Tab', {}, document.body))).toBe(true);
        expect(run).toHaveBeenCalledTimes(2);
    });

    it('inside a menu Tab is the browser\'s', () => {
        const run = vi.fn(() => true);
        registerBindingSet({ id: 'global', scope: 'global', entries: [{ actionId: 'view.toggleArrangement', run }] });
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        const item = document.createElement('button');
        menu.append(item);
        document.body.append(menu);
        expect(resolveKeydown(key('Tab', {}, item))).toBe(false);
        expect(run).not.toHaveBeenCalled();
        menu.remove();
    });
});
