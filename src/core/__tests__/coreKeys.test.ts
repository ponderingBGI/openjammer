import { afterEach, describe, expect, it } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { registerBindingSet } from '../../keymap/registry';
import { installCoreKeys, keyForCode, labelForKey, modeNode, playedNode, setKeysMode, setKeysModes, togglePlaying, useCoreKeys } from '../coreKeys';
import { useAudioStore } from '../../store/audioStore';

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
        useAudioStore.getState().setCurrentMode(1);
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

    it('plays the keyboard of a number from anywhere: 2 to 9 choose, 1 and Esc let go, Shift and a number change at once', () => {
        const kinds = new Map([['bass', 'keys.in'], ['lead', 'keys.in'], ['picked', 'keys.in'], ['syn', 'audio.poly']]);
        const kindOf = (id: string) => kinds.get(id);
        const sent: string[] = [];
        // The app's `mode.<n>` binding, which a number reaches when no node is played.
        const appMode = (event: KeyboardEvent) => {
            const n = /^Digit([1-9])$/.exec(event.code);
            if (n && !event.defaultPrevented) useAudioStore.getState().setCurrentMode(Number(n[1]));
        };
        window.addEventListener('keydown', appMode);
        let selected = new Set<string>();
        off = installCoreKeys(fakeSession(sent), () => playedNode(selected, kindOf), () => () => undefined);
        setKeysModes(new Map([['bass', 2], ['lead', 3], ['picked', 4]]));
        try {
            // Mode 1 and nothing chosen: a number is the app's, a letter the page's.
            expect(press('KeyZ').defaultPrevented).toBe(false);
            press('Digit2');
            expect(useAudioStore.getState().currentMode).toBe(2);
            press('KeyZ');
            press('KeyZ', 'keyup');
            // While it plays, 3 is a black key, not a mode; 4 between black keys does nothing.
            press('Digit3');
            press('Digit3', 'keyup');
            expect(press('Digit4').defaultPrevented).toBe(true);
            expect(useAudioStore.getState().currentMode).toBe(2);
            // Shift and a number: the other keyboard at once, the held key let go.
            press('KeyX');
            press('Digit3', 'keydown', { shiftKey: true });
            expect(useAudioStore.getState().currentMode).toBe(3);
            press('KeyX', 'keyup');
            press('KeyC');
            press('KeyC', 'keyup');
            // A choice does not take the keys from a mode.
            selected = new Set(['picked']);
            expect(playedNode(selected, kindOf)).toBe('lead');
            // 1 is mode 1 again: the chosen keys.in plays.
            press('Digit1');
            expect(useAudioStore.getState().currentMode).toBe(1);
            expect(playedNode(selected, kindOf)).toBe('picked');
            // A number no keyboard holds plays nothing, and the help says so.
            selected = new Set();
            setKeysMode(7);
            expect(useAudioStore.getState().isModeUnassigned).toBe(true);
            expect(press('KeyZ').defaultPrevented).toBe(false);
            // Esc there is mode 1 again too.
            expect(press('Escape').defaultPrevented).toBe(true);
            expect(useAudioStore.getState().currentMode).toBe(1);
            expect(useAudioStore.getState().isModeUnassigned).toBe(false);
            // Esc in a mode lets go.
            setKeysMode(2);
            expect(useAudioStore.getState().isModeUnassigned).toBe(false);
            press('Escape');
            expect(useAudioStore.getState().currentMode).toBe(1);
            expect(sent).toEqual([
                'note bass on 48 0.8', 'note bass off 48',
                'note bass on 63 0.8', 'note bass off 63',
                'note bass on 50 0.8', 'note bass off 50',
                'note lead on 52 0.8', 'note lead off 52',
            ]);
        } finally {
            window.removeEventListener('keydown', appMode);
        }
    });

    it('a mode two keyboards share follows the first of them when their order changes', () => {
        setKeysModes(new Map([['a', 2], ['i', 2]]));
        setKeysMode(2);
        expect(modeNode()).toBe('a');
        setKeysModes(new Map([['i', 2], ['a', 2]]));
        expect(modeNode()).toBe('i');
    });

    it('a number takes over from Play', () => {
        const kinds = new Map([['bass', 'keys.in'], ['m', 'midi.in']]);
        const kindOf = (id: string) => kinds.get(id);
        const sent: string[] = [];
        off = installCoreKeys(fakeSession(sent), () => playedNode(new Set(), kindOf), () => () => undefined);
        setKeysModes(new Map([['bass', 2]]));
        togglePlaying('m');
        press('KeyZ');
        press('Digit2', 'keydown', { shiftKey: true });
        expect(useCoreKeys.getState().playing).toBeNull();
        press('KeyZ', 'keyup');
        press('KeyZ');
        expect(sent).toEqual(['note m on 48 0.8', 'note m off 48', 'note bass on 48 0.8']);
    });
});
