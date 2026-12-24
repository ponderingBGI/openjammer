import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { registerBindingSet } from '../../keymap/registry';
import { installCoreKeys, KEYS_GONE_MS, keyForCode, keysNow, labelForKey, modeNode, pressPedal, releasePedal, rowKeyForCode, setKeysDrums, setKeysMode, setKeysModes, setKeysRows, toggleKeys, useCoreKeys } from '../coreKeys';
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
    /** A session whose keyboards have these numbers, with one of them on. */
    const play = (sent: string[], modes: Record<string, number>, on = 1, velocity?: () => number) => {
        off = installCoreKeys(fakeSession(sent), velocity);
        setKeysModes(new Map(Object.entries(modes)));
        setKeysMode(on);
    };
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

    it('plays the keyboard that is on, moves the octave, and lets every key go on blur and when another takes over', () => {
        const sent: string[] = [];
        play(sent, { keys: 2, other: 3 }, 2);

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
        setKeysMode(3);
        expect(sent.at(-1)).toBe('note keys off 62');

        // Switched off: the letters are the page's again.
        setKeysMode(1);
        expect(press('KeyX').defaultPrevented).toBe(false);
    });

    it('leaves a focused chooser and an open picker their keys, and still lets a held note go', () => {
        const sent: string[] = [];
        play(sent, { keys: 2 }, 2);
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

    it('plays on while the other hand has a card’s ring open', () => {
        const sent: string[] = [];
        play(sent, { keys: 2 }, 2);
        const ring = document.createElement('div');
        ring.setAttribute('role', 'menu');
        ring.className = 'tool-ring';
        const tool = ring.appendChild(document.createElement('button'));
        document.body.append(ring);
        tool.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', bubbles: true, cancelable: true }));
        ring.remove();
        expect(sent).toEqual(['note keys on 48 0.8']);
    });

    it('leaves Enter and Esc to a dropped file that asks, and Space to a button on it, in a keyboard mode too, and still plays the letters', () => {
        const sent: string[] = [];
        play(sent, { keys: 2 }, 2);
        const ask = document.createElement('div');
        ask.className = 'addon-ask';
        const add = ask.appendChild(document.createElement('button'));
        document.body.append(ask);
        const on = (code: string, target: HTMLElement = add) => {
            const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true });
            target.dispatchEvent(event);
            return event.defaultPrevented;
        };
        expect([on('Space'), on('Enter'), on('Escape')]).toEqual([false, false, false]);
        expect([on('Enter', ask), on('Escape', ask)]).toEqual([false, false]);
        expect(useAudioStore.getState().currentMode).toBe(2);
        expect(on('KeyZ')).toBe(true);
        // Its Space comes up on the button too while a pointer holds the pedal, and the pedal stays down.
        pressPedal('keys', 'pointer');
        const up = new KeyboardEvent('keyup', { code: 'Space', bubbles: true, cancelable: true });
        add.dispatchEvent(up);
        expect([up.defaultPrevented, useCoreKeys.getState().pedal]).toEqual([false, 'keys']);
        releasePedal('pointer');
        ask.remove();
    });

    it('presses the keys of the computer as hard as the velocity says', () => {
        const sent: string[] = [];
        let velocity = 0.5;
        play(sent, { keys: 2 }, 2, () => velocity);
        press('KeyZ');
        press('KeyZ', 'keyup');
        velocity = 1;
        press('KeyX');
        expect(sent).toEqual(['note keys on 48 0.5', 'note keys off 48', 'note keys on 50 1']);
    });

    it('plays no keyboard that is not switched on, and never a device: every key is a shortcut', () => {
        const sent: string[] = [];
        play(sent, { keys: 2, 'g/keys': 3 });
        for (const code of ['KeyE', 'KeyQ', 'KeyZ', 'Digit2', 'Space', 'Minus']) expect(press(code).defaultPrevented).toBe(false);
        expect(sent).toEqual([]);
        toggleKeys('lab');
        expect(press('KeyE').defaultPrevented).toBe(false);
        // The card's button is the number.
        toggleKeys('keys');
        expect(useAudioStore.getState().currentMode).toBe(2);
        expect(press('KeyE').defaultPrevented).toBe(true);
        toggleKeys('keys');
        expect(useAudioStore.getState().currentMode).toBe(1);
        expect(sent).toEqual(['note keys on 64 0.8', 'note keys off 64']);
        // One in a group too.
        toggleKeys('g/keys');
        expect(useCoreKeys.getState().played).toBe('g/keys');
    });

    it('counts a letter played while no keyboard is on, but no shortcut, no number and none without a keyboard', () => {
        const missed = () => useCoreKeys.getState().missed;
        const shortcut = (event: KeyboardEvent) => { if (event.code === 'KeyD') event.preventDefault(); };
        window.addEventListener('keydown', shortcut);
        vi.useFakeTimers();
        const after = (code: string, extra?: KeyboardEventInit) => (press(code, 'keydown', extra), vi.runAllTimers(), missed());
        try {
            play([], {});
            expect(after('KeyZ')).toBe(0);
            setKeysModes(new Map([['keys', 2]]));
            expect(after('KeyZ')).toBe(1);
            expect(after('KeyZ', { repeat: true })).toBe(1);
            expect(after('KeyZ', { ctrlKey: true })).toBe(1);
            expect(after('KeyD')).toBe(1);
            expect(after('Digit3')).toBe(1);
            // No note, but whoever presses it wants to play.
            expect(after('KeyA')).toBe(2);
            expect(after('Space')).toBe(2);
            expect(after('KeyX')).toBe(3);
            setKeysMode(2);
            expect(after('KeyZ')).toBe(3);
        } finally {
            vi.useRealTimers();
            window.removeEventListener('keydown', shortcut);
        }
    });

    it('with the keyboard that is on gone, or none on a number, the keys are shortcuts', () => {
        const sent: string[] = [];
        play(sent, { a: 2, b: 3 });
        setKeysMode(7);
        expect(useAudioStore.getState().currentMode).toBe(1);
        setKeysMode(3);
        press('KeyZ');
        // Into a group: out of the patch and back in, and on all the while.
        vi.useFakeTimers();
        try {
            setKeysModes(new Map([['a', 2]]));
            expect(press('KeyX').defaultPrevented).toBe(false);
            setKeysModes(new Map([['a', 2], ['g/b', 3]]));
            vi.advanceTimersByTime(2 * KEYS_GONE_MS);
            expect(press('KeyX').defaultPrevented).toBe(true);
            // A device takes its seat, or it is deleted: one that comes later is not on by itself.
            setKeysModes(new Map([['a', 2]]));
            vi.advanceTimersByTime(KEYS_GONE_MS);
            setKeysModes(new Map([['a', 2], ['c', 3]]));
            expect(useAudioStore.getState().currentMode).toBe(1);
            expect(press('KeyC').defaultPrevented).toBe(false);
        } finally {
            vi.useRealTimers();
        }
        expect(sent).toEqual(['note b on 48 0.8', 'note b off 48', 'note g/b on 50 0.8', 'note g/b off 50']);
    });

    it('only the rows chosen sound, and the letters of the others are shortcuts', () => {
        const sent: string[] = [];
        play(sent, { a: 2 }, 2);
        setKeysRows(new Map([['a', '13']]));
        expect([press('KeyQ'), press('KeyA'), press('KeyZ')].map((event) => event.defaultPrevented)).toEqual([true, false, true]);
        expect(sent).toEqual(['note a on 72 0.8 row=1', 'note a on 48 0.8 row=3']);
    });

    it('plays the keyboard of a number from anywhere: 2 to 9 choose, 1 and Esc let go, Shift and a number change at once', () => {
        const sent: string[] = [];
        // The app's `mode.<n>` binding, which a number reaches when no node is played.
        const appMode = (event: KeyboardEvent) => {
            const n = /^Digit([1-9])$/.exec(event.code);
            if (n && !event.defaultPrevented) useAudioStore.getState().setCurrentMode(Number(n[1]));
        };
        window.addEventListener('keydown', appMode);
        off = installCoreKeys(fakeSession(sent));
        setKeysModes(new Map([['bass', 2], ['lead', 3], ['picked', 4]]));
        try {
            press('Digit2', 'keydown', { key: '2' });
            expect(useAudioStore.getState().currentMode).toBe(2);
            expect(sent).toEqual([]);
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
            // 1 is mode 1 again: nothing plays.
            press('Digit1');
            expect(useAudioStore.getState().currentMode).toBe(1);
            expect(modeNode()).toBeNull();
            // Esc in a mode lets go.
            setKeysMode(2);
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

    it('leaves L to the loop of the song, but on a row that has it; with Shift no letter is a note', () => {
        const sent: string[] = [];
        play(sent, { piano: 2, split: 3 });
        setKeysRows(new Map([['split', '23']]));
        const reached: string[] = [];
        const page = (event: KeyboardEvent) => { reached.push(event.code); };
        window.addEventListener('keydown', page);
        try {
            expect(['L', 'E', 'A', 'Ctrl+Z', 'Tab'].map(keysNow)).toEqual(['L', 'E', 'A', 'Ctrl+Z', 'Tab']);
            setKeysMode(2);
            for (const code of ['KeyL', 'KeyE']) {
                press(code);
                press(code, 'keyup');
                press(code, 'keydown', { shiftKey: true });
                press(code, 'keyup', { shiftKey: true });
            }
            expect(sent).toEqual(['note piano on 64 0.8', 'note piano off 64']);
            expect(reached).toEqual(['KeyL', 'KeyL', 'KeyE']);
            // A shortcut is shown as it is pressed now: A is no key of a piano.
            expect(['L', 'E', 'A', 'Ctrl+Z', 'Tab'].map(keysNow)).toEqual(['L', 'Shift+E', 'A', 'Ctrl+Z', 'Tab']);
            // The row with the L is chosen, the one with the E is not.
            setKeysMode(3);
            expect(['L', 'E', 'A'].map(keysNow)).toEqual(['Shift+L', 'E', 'Shift+A']);
        } finally {
            window.removeEventListener('keydown', page);
        }
    });

    it('lays the old keyboard\'s rows out by where the keys lie: Q to P from C5, A to L from C4, Z to / from C3', () => {
        expect(rowKeyForCode('KeyQ')).toEqual({ row: 1, key: 72 });
        expect(rowKeyForCode('KeyP')).toEqual({ row: 1, key: 81 });
        expect(rowKeyForCode('KeyA')).toEqual({ row: 2, key: 60 });
        expect(rowKeyForCode('KeyL')).toEqual({ row: 2, key: 68 });
        expect(rowKeyForCode('KeyZ')).toEqual({ row: 3, key: 48 });
        expect(rowKeyForCode('Slash')).toEqual({ row: 3, key: 57 });
        expect(rowKeyForCode('Digit2')).toBeUndefined();
        expect(rowKeyForCode('Semicolon')).toBeUndefined();
    });

    it('a keys.in with a row wired is played as rows, each note with its row; the numbers are modes and Space the pedal', () => {
        const sent: string[] = [];
        play(sent, { split: 2, plain: 3 }, 2);
        setKeysRows(new Map([['split', '123']]));
        press('KeyQ');
        press('KeyA');
        press('KeyZ');
        press('KeyQ', 'keyup');
        press('KeyA', 'keyup');
        press('KeyZ', 'keyup');
        // The octave moves all three rows.
        press('Minus');
        press('KeyS');
        press('KeyS', 'keyup');
        press('Equal');
        // Space is the pedal: down once, however long it is held, and up.
        expect(press('Space').defaultPrevented).toBe(true);
        press('Space', 'keydown', { repeat: true });
        expect(useCoreKeys.getState().pedal).toBe('split');
        press('Space', 'keyup');
        expect(useCoreKeys.getState().pedal).toBeNull();
        // The tracker's black keys are no notes in rows: 3 is mode 3, as in the old app.
        expect(press('Digit3').defaultPrevented).toBe(true);
        expect(useAudioStore.getState().currentMode).toBe(3);
        // The other keyboard has no row wired: the tracker layout, notes with no row.
        press('KeyQ');
        press('KeyQ', 'keyup');
        // It shows no pedal: Space plays and stops the song.
        expect(press('Space').defaultPrevented).toBe(false);
        // A pedal held when another keyboard is taken comes up.
        setKeysMode(2);
        press('Space');
        setKeysMode(3);
        expect(sent).toEqual([
            'note split on 72 0.8 row=1', 'note split on 60 0.8 row=2', 'note split on 48 0.8 row=3',
            'note split off 72 row=1', 'note split off 60 row=2', 'note split off 48 row=3',
            'note split on 49 0.8 row=2', 'note split off 49 row=2',
            'note split cc 64 1', 'note split cc 64 0',
            'note plain on 60 0.8', 'note plain off 60',
            'note split cc 64 1', 'note split cc 64 0',
        ]);
    });

    it('a key two rows hold is pressed on each and let go on each: the other row keeps it', () => {
        const sent: string[] = [];
        play(sent, { split: 2 }, 2);
        setKeysRows(new Map([['split', '123']]));
        // Q is 72 on row 1; an octave up, A is 72 on row 2.
        press('KeyQ');
        press('Equal');
        press('KeyA');
        expect(useCoreKeys.getState().down.split).toEqual([72]);
        press('KeyA', 'keyup');
        expect(useCoreKeys.getState().down.split).toEqual([72]);
        press('KeyQ', 'keyup');
        expect(useCoreKeys.getState().down.split).toBeUndefined();
        expect(sent).toEqual(['note split on 72 0.8 row=1', 'note split on 72 0.8 row=2', 'note split off 72 row=2', 'note split off 72 row=1']);
    });

    it('on drums a column of letters is one of them, struck again by another finger, at any octave', () => {
        const sent: string[] = [];
        play(sent, { keys: 2, other: 3 }, 2);
        press('Equal');
        press('Equal', 'keyup');
        setKeysDrums(new Map([['keys', { card: 'kit', keys: [36, 38, 42] }]]));
        press('KeyZ');
        press('KeyQ');
        press('KeyZ', 'keyup');
        press('KeyQ', 'keyup');
        press('KeyS');
        press('KeyS', 'keyup');
        expect(sent).toEqual(['note keys on 36 0.8', 'note keys off 36', 'note keys on 36 0.8', 'note keys off 36', 'note keys on 38 0.8', 'note keys off 38']);
        // A letter with no drum is silent, L stays the loop's, and the octave is nobody's.
        sent.length = 0;
        for (const code of ['KeyV', 'KeyL', 'Minus']) press(code);
        expect(sent).toEqual([]);
        expect(useCoreKeys.getState().octave).toBe(1);
        // The numbers are no notes here: 3 is the other keyboard.
        press('Digit3');
        expect(useAudioStore.getState().currentMode).toBe(3);
        press('KeyZ');
        expect(sent).toEqual(['note other on 60 0.8']);
    });

    it('on drums only the rows chosen strike, each with its row', () => {
        const sent: string[] = [];
        play(sent, { keys: 2 }, 2);
        setKeysRows(new Map([['keys', '2']]));
        setKeysDrums(new Map([['keys', { card: 'kit', keys: [36, 38, 42, 46, 39, 41, 45, 48, 49, 51] }]]));
        for (const code of ['KeyZ', 'KeyA', 'KeyL']) press(code);
        expect(sent).toEqual(['note keys on 36 0.8 row=2', 'note keys on 49 0.8 row=2']);
    });

    it('a mode two keyboards share follows the first of them when their order changes', () => {
        setKeysModes(new Map([['a', 2], ['i', 2]]));
        setKeysMode(2);
        expect(modeNode()).toBe('a');
        setKeysModes(new Map([['i', 2], ['a', 2]]));
        expect(modeNode()).toBe('i');
    });
});
