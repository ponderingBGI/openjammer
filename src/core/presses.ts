/**
 * What a pad, a button or a pedal of a device can press, by the word its
 * `midi.in` keeps for it (`midi/does.ts`). Each does what the button on the
 * screen does, and one more button is one more line here.
 */

import { pressTalk } from '../components/Ask/openAsk';
import { bringInOrOut } from '../song/bringIn';
import { loopFromSelection } from '../song/editingActions';
import { dropPlayed } from '../song/hands';
import { goToSection, sectionOf, stayHere } from '../song/goTo';
import { recordNow } from '../song/recordNow';
import { tapTempo } from '../song/tapTempo';
import { useArrangementStore } from '../store/arrangementStore';
import { PRESSES as NAMES, type Does } from '../midi/does';
import { idOfName } from './coreSongNotes';
import { isPlayed, useCoreTransport } from './coreTransport';
import { pressMic } from './microphones';
import { goToSound, nextSound } from './nextSound';
import { stepSong } from './setList';
import { toggleTransport } from './toggleTransport';
import { stepLine } from './wordsOpen';
import { stopHands } from '../song/hands';

const rolling = () => useArrangementStore.getState().isPlaying || isPlayed(useCoreTransport.getState(), useArrangementStore.getState().arrangement);

const trackOf = (about: string) => useArrangementStore.getState().arrangement?.tracks.find(({ id, ref }) => (id ?? ref) === idOfName(about));
/** By the name of its node, or as somebody wrote it. */
const partOf = (about: string) => sectionOf(idOfName(about)) ?? sectionOf(about);
/** A word, and what it is about: that may have dots of its own. */
const read = (word: string): [name: string, about: string] => {
    const at = word.indexOf('.');
    return at < 0 ? [word, ''] : [word.slice(0, at), word.slice(at + 1)];
};

const PRESSES: Readonly<Record<string, (does: Does, about: string) => void>> = {
    /** Beside a Stop of its own Play only ever plays: pressed twice on a stage, it must not end the song. */
    play: (does) => {
        if (does.has('stop')) {
            if (rolling()) return;
            // It plays what was just played, whether or not that has come to rest.
            stopHands();
        }
        toggleTransport();
    },
    stop: () => {
        if (!stopHands() && rolling()) toggleTransport();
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
        const id = partOf(about)?.id;
        if (id) goToSection(id);
    },
    mute: (_, about) => {
        const track = trackOf(about);
        if (track) useArrangementStore.getState().apply({ kind: 'setTrackMute', trackId: track.id ?? track.ref, mute: !track.mute });
    },
    /** In or out on the next bar line. */
    bring: (_, about) => {
        const track = trackOf(about);
        if (track) bringInOrOut(track.id ?? track.ref);
    },
    solo: (_, about) => {
        const track = trackOf(about);
        if (track) useArrangementStore.getState().apply({ kind: 'setTrackSolo', trackId: track.id ?? track.ref, solo: !track.solo });
    },
    stay: () => stayHere(),
    /** The next line of the words that are open: it starts now while tapping along, and the song goes there while it stands. */
    line: () => void stepLine(1),
    /** Begin to talk with the assistant, or stop. */
    talk: () => pressTalk(),
    mic: (_, about) => pressMic(about && idOfName(about)),
    drop: () => void dropPlayed(),
    /** The instrument plays the next one, or the one before. On a stage it says nothing by itself: the next key does. */
    sound: (_, about) => void goToSound(nextSound(idOfName(about), 1), true),
    before: (_, about) => void goToSound(nextSound(idOfName(about), -1), true),
};

/** What a button is called: a part of the song and a track by their own names. */
export function pressName(word: string): string {
    const [name, about] = read(word);
    const does = { mute: 'Mute', solo: 'Solo', bring: 'Bring in' }[name];
    const track = does && trackOf(about);
    if (track) return `${does} ${track.name}`;
    return NAMES[name] ?? (name === 'section' ? partOf(about)?.name : undefined) ?? word;
}

/** Press a button by its word, and what it is about where it says so: `section.chorus`. */
export function press(word: string, does: Does): void {
    const [name, about] = read(word);
    PRESSES[name]?.(does, about);
}
