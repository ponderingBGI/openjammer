import { afterEach, describe, expect, it } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { registerBindingSet } from '../../keymap/registry';
import { doorsNow, installCoreKeys, keyForCode, labelForKey, modeNode, playedNode, pressPedal, releasePedal, rowKeyForCode, setKeysInside, setKeysMode, setKeysModes, togglePlaying, useCoreKeys } from '../coreKeys';
import { useArrangementStore } from '../../store/arrangementStore';
import { useAudioStore } from '../../store/audioStore';
import { emptySelection, useEditingContextStore, type ObjectSelection } from '../../store/editingContextStore';
import { useKeybindingsStore, type KeyCombo } from '../../store/keybindingsStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { useUiViewStore } from '../../store/uiViewStore';

function fakeSession(sent: string[]): CoreSession {
    return { note: async (line: string) => (sent.push(line), { ok: true, lines: [], reasons: [] }) } as unknown as CoreSession;
}

const press = (code: string, type: 'keydown' | 'keyup' = 'keydown', extra: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...extra });
    window.dispatchEvent(event);
    return event;
};

/** Choose things in the timeline, and nothing else there. */
const choose = (selection: Partial<ObjectSelection>) => useEditingContextStore.setState((state) => ({
    viewports: { ...state.viewports, arrangement: { ...state.viewports.arrangement, selection: { ...emptySelection(), ...selection } } },
}));

describe('the keys of the computer', () => {
    let off: (() => void) | null = null;
    afterEach(() => {
        useTrackLaneViewStore.getState().leaveClip();
        off?.();
        off = null;
        useAudioStore.getState().setCurrentMode(1);
        useUiViewStore.setState({ surface: 'canvas' });
        useArrangementStore.setState({ isRecording: false });
        choose({});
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

    it('plays on while the other hand has a card’s ring open', () => {
        const sent: string[] = [];
        off = installCoreKeys(fakeSession(sent), () => 'keys', () => () => undefined);
        const ring = document.createElement('div');
        ring.setAttribute('role', 'menu');
        ring.className = 'tool-ring';
        const tool = ring.appendChild(document.createElement('button'));
        document.body.append(ring);
        tool.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', bubbles: true, cancelable: true }));
        ring.remove();
        expect(sent).toEqual(['note keys on 48 0.8']);
    });

    it('leaves Enter, Space and Esc to a dropped file that asks, in a keyboard mode too, and still plays the letters', () => {
        const sent: string[] = [];
        off = installCoreKeys(fakeSession(sent), () => 'keys', () => () => undefined);
        setKeysMode(2);
        const ask = document.createElement('div');
        ask.className = 'addon-ask';
        const add = ask.appendChild(document.createElement('button'));
        document.body.append(ask);
        const on = (code: string) => {
            const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true });
            add.dispatchEvent(event);
            return event.defaultPrevented;
        };
        expect([on('Space'), on('Enter'), on('Escape')]).toEqual([false, false, false]);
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
        off = installCoreKeys(fakeSession(sent), () => 'keys', () => () => undefined, () => velocity);
        press('KeyZ');
        press('KeyZ', 'keyup');
        velocity = 1;
        press('KeyX');
        expect(sent).toEqual(['note keys on 48 0.5', 'note keys off 48', 'note keys on 50 1']);
    });

    it('the one keys.in of a patch plays with nothing chosen, on the canvas', () => {
        const kindOf = (id: string) => ({ a: 'keys.in', b: 'keys.in' } as Record<string, string>)[id];
        const none = new Set<string>();
        setKeysModes(new Map([['a', 2]]));
        expect(playedNode(none, kindOf)).toBe('a');
        // A hand on another card does not silence it, a group's neither.
        const more = (id: string) => ({ a: 'keys.in', s: 'audio.poly', g: 'group.1' } as Record<string, string>)[id];
        expect(playedNode(new Set(['s']), more)).toBe('a');
        expect(playedNode(new Set(['s', 'a']), more)).toBe('a');
        expect(playedNode(new Set(['g']), more)).toBe('a');
        setKeysModes(new Map());
    });

    it('a second keyboard takes nothing from the hands: of several, the one played last plays on, else the first', () => {
        const kindOf = (id: string) => (id === 'synth' ? 'audio.poly' : 'keys.in');
        let selected = new Set<string>();
        const listeners = new Set<() => void>();
        const choose = (...ids: string[]) => {
            selected = new Set(ids);
            for (const listener of listeners) listener();
        };
        const sent: string[] = [];
        setKeysModes(new Map([['a', 2]]));
        off = installCoreKeys(fakeSession(sent), () => playedNode(selected, kindOf), (listener) => (listeners.add(listener), () => listeners.delete(listener)));
        press('KeyZ');
        // Somebody else adds one while a key is down.
        setKeysModes(new Map([['b', 3], ['a', 2]]));
        expect(sent).toEqual(['note a on 48 0.8']);
        choose('b');
        choose('synth');
        expect(useCoreKeys.getState().played).toBe('b');
        // The one in hand goes.
        setKeysModes(new Map([['a', 2]]));
        expect(useCoreKeys.getState().played).toBe('a');
        setKeysModes(new Map());
    });

    it('goes on playing in the timeline, unless something there is chosen or the piano roll is open, and always for a take', () => {
        const kindOf = (id: string) => (id === 'a' ? 'keys.in' : undefined);
        const played = () => playedNode(new Set(), kindOf);
        setKeysModes(new Map([['a', 2]]));
        useUiViewStore.setState({ surface: 'arrangement' });
        expect(played()).toBe('a');
        const chosen: Array<Partial<ObjectSelection>> = [
            { clipIds: ['c'] }, { noteIds: ['n'] }, { sectionIds: ['s'] }, { timeRange: { fromTick: 0, toTick: 960, trackIds: [] } },
        ];
        for (const selection of chosen) {
            choose(selection);
            expect(played()).toBeNull();
            // A choice in the timeline is no matter on the canvas.
            useUiViewStore.setState({ surface: 'canvas' });
            expect(played()).toBe('a');
            useUiViewStore.setState({ surface: 'arrangement' });
            useArrangementStore.setState({ isRecording: true });
            expect(played()).toBe('a');
            useArrangementStore.setState({ isRecording: false });
        }
        choose({});
        expect(played()).toBe('a');
        // Inside a clip the letters are for its notes.
        useTrackLaneViewStore.getState().enterClip('t', 'c');
        expect(played()).toBeNull();
        useArrangementStore.setState({ isRecording: true });
        expect(played()).toBe('a');
        setKeysModes(new Map());
    });

    it('lets a held key go when a clip is chosen, and plays again once it is not', () => {
        const sent: string[] = [];
        const kindOf = (id: string) => (id === 'a' ? 'keys.in' : undefined);
        setKeysModes(new Map([['a', 2]]));
        useUiViewStore.setState({ surface: 'arrangement' });
        off = installCoreKeys(fakeSession(sent), () => playedNode(new Set(), kindOf), () => () => undefined);
        press('KeyZ');
        choose({ clipIds: ['c'] });
        expect(sent).toEqual(['note a on 48 0.8', 'note a off 48']);
        expect(press('KeyX').defaultPrevented).toBe(false);
        choose({});
        press('KeyX');
        expect(sent.at(-1)).toBe('note a on 50 0.8');
    });

    it('a keyboard in a group plays on, from outside and inside; of several, one in the group chosen or on view', () => {
        const kindOf = (id: string) => (id.endsWith('keys') ? 'keys.in' : id === 'g' || id === 'h' ? 'group.1' : 'audio.poly');
        const none = new Set<string>();
        setKeysInside(['g/keys']);
        for (const [selected, viewed] of [[none, null], [new Set(['g']), null], [new Set(['s']), null], [none, 'g'], [new Set(['g/synth']), 'g']] as const) {
            expect(playedNode(selected, kindOf, viewed)).toBe('g/keys');
        }
        setKeysInside(['g/keys', 'h/keys']);
        expect(playedNode(none, kindOf)).toBe('g/keys');
        expect(playedNode(new Set(['h']), kindOf)).toBe('h/keys');
        expect(playedNode(none, kindOf, 'g')).toBe('g/keys');
        // The one at the top is meant where no group with one is chosen or on view.
        setKeysModes(new Map([['keys', 2]]));
        expect(playedNode(none, kindOf)).toBe('keys');
        expect(playedNode(none, kindOf, 'g')).toBe('g/keys');
        expect(playedNode(new Set(['h']), kindOf)).toBe('h/keys');
        setKeysModes(new Map());
        setKeysInside([]);
    });

    it('E still opens the group chosen and Q still leaves the one on view; the letters of the piano say where their notes are', () => {
        const kindOf = (id: string) => (id === 'g/keys' ? 'keys.in' : id === 'g' ? 'group.1' : undefined);
        const sent: string[] = [];
        let selected = new Set(['g']);
        let viewed: string | null = null;
        const listeners = new Set<() => void>();
        off = installCoreKeys(fakeSession(sent), () => 'g/keys', (listener) => (listeners.add(listener), () => listeners.delete(listener)), undefined, undefined, () => doorsNow(selected, kindOf, viewed));
        const letters = () => [60, 64].map((key) => labelForKey(key, 0, useCoreKeys.getState().doors));
        expect(press('KeyE', 'keydown', { key: 'e' }).defaultPrevented).toBe(false);
        expect(letters()).toEqual(['Q', '/']);
        press('KeyQ', 'keydown', { key: 'q' });
        expect(sent).toEqual(['note g/keys on 60 0.8']);
        // Inside: a note held on the way in goes on.
        selected = new Set();
        viewed = 'g';
        for (const listener of listeners) listener();
        expect(letters()).toEqual([',', 'E']);
        press('KeyE', 'keydown', { key: 'e' });
        // Q is the way out now, but this one began as a note: held on, it does not leave the group.
        expect(press('KeyQ', 'keydown', { key: 'q', repeat: true }).defaultPrevented).toBe(true);
        press('KeyQ', 'keyup', { key: 'q' });
        expect(press('KeyQ', 'keydown', { key: 'q' }).defaultPrevented).toBe(false);
        expect(sent.slice(1)).toEqual(['note g/keys on 64 0.8', 'note g/keys off 60']);
        // The keyboard itself chosen: every letter is a note.
        selected = new Set(['g/keys']);
        for (const listener of listeners) listener();
        expect(letters()).toEqual(['Q', 'E']);
        expect(press('KeyQ', 'keydown', { key: 'q' }).defaultPrevented).toBe(true);
    });

    it('a key held while another keyboard takes over is let go, and its repeats are still not the canvas\'s', () => {
        const sent: string[] = [];
        let chosen = 'keys';
        let doors: KeyCombo[] = [];
        const listeners = new Set<() => void>();
        off = installCoreKeys(fakeSession(sent), () => chosen, (listener) => (listeners.add(listener), () => listeners.delete(listener)), undefined, undefined, () => doors);
        press('KeyQ', 'keydown', { key: 'q' });
        chosen = 'g/keys';
        doors = [{ key: 'q' }];
        for (const listener of listeners) listener();
        expect(press('KeyQ', 'keydown', { key: 'q', repeat: true }).defaultPrevented).toBe(true);
        press('KeyQ', 'keyup', { key: 'q' });
        expect(sent).toEqual(['note keys on 60 0.8', 'note keys off 60']);
        expect(press('KeyQ', 'keydown', { key: 'q' }).defaultPrevented).toBe(false);
    });

    it('the piano\'s letters follow a way in or out that is bound anew; one with Shift leaves the letter a note', () => {
        const kindOf = (id: string) => (id === 'g' ? 'group.1' : undefined);
        off = installCoreKeys(fakeSession([]), () => 'g/keys', () => () => undefined, undefined, undefined, () => doorsNow(new Set(['g']), kindOf, null));
        const letters = () => [48, 64].map((key) => labelForKey(key, 0, useCoreKeys.getState().doors));
        try {
            expect(letters()).toEqual(['Z', '/']);
            useKeybindingsStore.getState().setBinding('canvas.enterNode', { key: 'z' });
            expect(letters()).toEqual([undefined, 'E']);
            useKeybindingsStore.getState().setBinding('canvas.enterNode', { key: 'z', shift: true });
            expect(letters()).toEqual(['Z', 'E']);
        } finally {
            useKeybindingsStore.getState().resetBinding('canvas.enterNode');
        }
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
        off = installCoreKeys(fakeSession(sent), () => playedNode(selected, kindOf), () => () => undefined, undefined, undefined, () => doorsNow(selected, kindOf, null));
        setKeysModes(new Map([['bass', 2], ['lead', 3], ['picked', 4]]));
        try {
            // Mode 1 and nothing chosen: the number of a keyboard is the way to it, and says so on no key.
            expect(labelForKey(61, 0, useCoreKeys.getState().doors)).toBe('L');
            expect(labelForKey(66, 0, useCoreKeys.getState().doors)).toBe('5');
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
        const kinds = new Map([['split', 'keys.in'], ['plain', 'keys.in']]);
        const kindOf = (id: string) => kinds.get(id);
        const sent: string[] = [];
        off = installCoreKeys(fakeSession(sent), () => playedNode(new Set(), kindOf), () => () => undefined, () => 0.8, (node) => node === 'split');
        setKeysModes(new Map([['split', 2], ['plain', 3]]));
        setKeysMode(2);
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
        // A pedal held when another keyboard is taken comes up.
        press('Space');
        setKeysMode(2);
        expect(sent).toEqual([
            'note split on 72 0.8 row=1', 'note split on 60 0.8 row=2', 'note split on 48 0.8 row=3',
            'note split off 72 row=1', 'note split off 60 row=2', 'note split off 48 row=3',
            'note split on 49 0.8 row=2', 'note split off 49 row=2',
            'note split cc 64 1', 'note split cc 64 0',
            'note plain on 60 0.8', 'note plain off 60',
            'note plain cc 64 1', 'note plain cc 64 0',
        ]);
    });

    it('a key two rows hold is pressed on each and let go on each: the other row keeps it', () => {
        const sent: string[] = [];
        off = installCoreKeys(fakeSession(sent), () => 'split', () => () => undefined, () => 0.8, () => true);
        setKeysModes(new Map([['split', 2]]));
        setKeysMode(2);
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

    it('in mode 1 Space is not the pedal: the transport keeps it', () => {
        const sent: string[] = [];
        off = installCoreKeys(fakeSession(sent), () => 'keys', () => () => undefined);
        expect(press('Space').defaultPrevented).toBe(false);
        expect(sent).toEqual([]);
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
