import { afterEach, describe, expect, it } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { registerBindingSet } from '../../keymap/registry';
import { installCoreKeys, keyForCode, labelForKey, playedNode, togglePlaying, useCoreKeys } from '../coreKeys';

function fakeSession(sent: string[]): CoreSession {
    return { note: async (line: string) => (sent.push(line), { ok: true, lines: [], reasons: [] }) } as unknown as CoreSession;
}

const press = (code: string, type: 'keydown' | 'keyup' = 'keydown', extra: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...extra });
    window.dispatchEvent(event);
    return event;
};

describe('the keys of the computer', () => {
    let off: (() => void) | null = null;
    afterEach(() => {
        off?.();
        off = null;
    });

    it('lays the piano out by where the keys lie', () => {
        expect(keyForCode('KeyZ')).toBe(48);
        expect(keyForCode('KeyS')).toBe(49);
        expect(keyForCode('KeyQ')).toBe(60);
        expect(keyForCode('Digit2')).toBe(61);
        expect(keyForCode('KeyA')).toBeUndefined();
        expect(labelForKey(60, 0)).toBe('Q');
        expect(labelForKey(72, 1)).toBe('Q');
        expect(labelForKey(50, 0)).toBe('X');
    });

    it('plays the chosen keys.in node, moves the octave, and lets every key go on blur and when the choice changes', () => {
        const sent: string[] = [];
        let chosen: string | null = 'keys';
        const listeners = new Set<() => void>();
        off = installCoreKeys(fakeSession(sent), () => chosen, (listener) => (listeners.add(listener), () => listeners.delete(listener)));

        const taken = press('KeyZ');
        expect(taken.defaultPrevented).toBe(true);
        press('KeyZ', 'keydown', { repeat: true });
        press('KeyZ', 'keyup');
        press('Equal');
        press('KeyQ');
        expect(sent).toEqual(['note keys on 48 0.8', 'note keys off 48', 'note keys on 72 0.8']);
        // A shortcut with a modifier is not a note.
        expect(press('KeyC', 'keydown', { ctrlKey: true }).defaultPrevented).toBe(false);

        window.dispatchEvent(new Event('blur'));
        expect(sent.at(-1)).toBe('note keys off 72');
        expect(useCoreKeys.getState().down).toEqual({});

        press('KeyX');
        chosen = 'other';
        for (const listener of listeners) listener();
        expect(sent.at(-1)).toBe('note keys off 62');

        // Nothing chosen: the letters are the page's again.
        chosen = null;
        expect(press('KeyX').defaultPrevented).toBe(false);
    });

    it('leaves a focused chooser and an open picker their keys, and still lets a held note go', () => {
        const sent: string[] = [];
        off = installCoreKeys(fakeSession(sent), () => 'keys', () => () => undefined);
        // A device list's typeahead: B finds a device, it plays no note.
        const combo = document.createElement('button');
        combo.setAttribute('role', 'combobox');
        document.body.append(combo);
        const typed = new KeyboardEvent('keydown', { code: 'KeyB', bubbles: true, cancelable: true });
        combo.dispatchEvent(typed);
        expect(typed.defaultPrevented).toBe(false);
        combo.remove();
        // A note held, then a picker opens (a modal set): no new note, and the held one is let go.
        press('KeyZ');
        const closePicker = registerBindingSet({ id: 'picker', scope: 'modal', entries: [] });
        expect(press('KeyX').defaultPrevented).toBe(false);
        expect(press('Escape').defaultPrevented).toBe(false);
        press('KeyZ', 'keyup');
        closePicker();
        expect(sent).toEqual(['note keys on 48 0.8', 'note keys off 48']);
    });

    it('presses the keys of the computer as hard as the velocity says', () => {
        const sent: string[] = [];
        let velocity = 0.5;
        off = installCoreKeys(fakeSession(sent), () => 'keys', () => () => undefined, () => velocity);
        press('KeyZ');
        press('KeyZ', 'keyup');
        velocity = 1;
        press('KeyX');
        expect(sent).toEqual(['note keys on 48 0.5', 'note keys off 48', 'note keys on 50 1']);
    });

    it('Play on a face wins over the choice, and Esc stops it', () => {
        const kinds = new Map([['a', 'keys.in'], ['b', 'midi.in'], ['c', 'audio.poly']]);
        const kindOf = (id: string) => kinds.get(id);
        expect(playedNode(new Set(['a']), kindOf)).toBe('a');
        expect(playedNode(new Set(['c']), kindOf)).toBeNull();
        expect(playedNode(new Set(['a', 'c']), kindOf)).toBeNull();
        togglePlaying('b');
        expect(playedNode(new Set(['a']), kindOf)).toBe('b');

        const sent: string[] = [];
        off = installCoreKeys(fakeSession(sent), () => playedNode(new Set(), kindOf), () => () => undefined);
        press('KeyC');
        press('Escape');
        expect(useCoreKeys.getState().playing).toBeNull();
        expect(sent).toEqual(['note b on 52 0.8', 'note b off 52']);
    });
});
