/**
 * What a pad, a button or a pedal of a device can press, by the word its
 * `midi.in` keeps for it (`midi/does.ts`). Each does what the button on the
 * screen does, and one more button is one more line here.
 */

import { loopFromSelection } from '../song/editingActions';
import { goToSection, sectionOf, stayHere } from '../song/goTo';
import { recordNow } from '../song/recordNow';
import { tapTempo } from '../song/tapTempo';
import { useArrangementStore } from '../store/arrangementStore';
import { PRESSES as NAMES, type Does } from '../midi/does';
import { useCoreTransport, transportRolling } from './coreTransport';
import { stepSong } from './setList';
import { toggleTransport } from './toggleTransport';
import { stepLine } from './wordsOpen';

const rolling = () => useArrangementStore.getState().isPlaying || transportRolling(useCoreTransport.getState());

const PRESSES: Readonly<Record<string, (does: Does, about: string) => void>> = {
    /** Beside a Stop of its own Play only ever plays: pressed twice on a stage, it must not end the song. */
    play: (does) => {
        if (!does.has('stop') || !rolling()) toggleTransport();
    },
    stop: () => {
        if (rolling()) toggleTransport();
    },
    record: () => {
        const { isRecording, transportPending } = useArrangementStore.getState();
        // Its start is on its way: another press would end the take before it began.
        if (!isRecording || transportPending !== 'play') recordNow();
    },
    loop: () => void loopFromSelection(),
    click: () => {
        const { arrangement, clickEnabled, setClick } = useArrangementStore.getState();
        if (arrangement) setClick(!clickEnabled);
    },
    tap: () => tapTempo(),
    /** On in the set, or not after all while the song waits for its line. */
    next: () => void stepSong(1),
    section: (_, about) => {
        const id = sectionOf(about)?.id;
        if (id) goToSection(id);
    },
    stay: () => stayHere(),
    /** The next line of the words that are open: it starts now while tapping along, and the song goes there while it stands. */
    line: () => void stepLine(1),
};

/** What a button is called: a part of the song by its own name. */
export function pressName(word: string): string {
    const [name = '', about = ''] = word.split('.');
    return NAMES[name] ?? (name === 'section' ? sectionOf(about)?.name : undefined) ?? word;
}

/** Press a button by its word, and what it is about where it says so: `section.chorus`. */
export function press(word: string, does: Does): void {
    const [name = '', about = ''] = word.split('.');
    PRESSES[name]?.(does, about);
}
