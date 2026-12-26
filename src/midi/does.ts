/**
 * What the pads and buttons of a device press on the screen: `play=107
 * loop=n40@10`, kept in the `does` of its `midi.in`. Each entry is a word the
 * app knows ({@link PRESSES}, `src/core/presses.ts`), where it needs one with
 * what it is about, as the song's node is called (`section.chorus`, `mute.lead_5fdark`), and what is heard, as in a `map`. The
 * engine reads it too, so that such a pad plays no note. Pure: no store, no
 * engine.
 */

import { readSource, sameSource } from './devices';

/** What each button is pressed by, by the word for the button. */
export type Does = ReadonlyMap<string, string>;

/** The transport of the devices that have one, as they leave the factory: it plays the song as they are plugged in. */
const OWN: Readonly<Record<string, string>> = {
    // Shift and pads 4 to 8.
    'arturia-minilab3': 'loop=105 stop=106 play=107 record=108 tap=109',
    'akai-apc20': 'play=n51@1 stop=n51@2 record=n51@3',
    'akai-apc40': 'play=n91 stop=n92 record=n93 click=n65 tap=n99',
    'akai-apc40-mk2': 'play=n91 record=n93 click=n90 tap=n99',
    'korg-nanokontrol': 'play=45 stop=46 record=44 loop=49',
    'korg-nanokontrol2': 'play=41 stop=42 record=45 loop=46',
    'm-vave-smc-mixer': 'play=n94 stop=n93 record=n95',
    'novation-launchpad-pro-mk3': 'play=20 record=10',
    'teenage-engineering-op-1-field': 'play=39 stop=40 record=38',
};

/** The pedal every keyboard sends the same way: it is on no picture of one. */
export const PEDAL = '64';

/** The words for the buttons, as a card says them. */
export const PRESSES: Readonly<Record<string, string>> = { play: 'Play', stop: 'Stop', record: 'Record', loop: 'Loop', click: 'Metronome', tap: 'Tap tempo', stay: 'Stay here', next: 'Next song', line: 'Next line', sound: 'Next sound', before: 'Previous sound', talk: 'Talk to the assistant', mic: 'Microphone on or off', drop: 'Drop what you played' };

export const ownDoes = (device: string | undefined): string => (device && OWN[device]) || '';

/** Read a `does` as the engine does: what is not understood is left out. */
export function readDoes(text: string): Map<string, string> {
    return new Map(text.split(/[\s,;]+/).flatMap((entry) => {
        const [, word, source] = /^([a-z]+(?:\.[\w.-]+)?)=(.+)$/.exec(entry) ?? [];
        return word && source && readSource(source) ? [[word, source] as const] : [];
    }));
}

export const writeDoes = (does: Does): string => [...does].map(([word, source]) => `${word}=${source}`).join(' ');

/**
 * A `does` in which `source` presses `word`, and nothing else: a pad presses
 * one button. Said again of the same two, it presses nothing any more.
 */
export function boundTo(does: Does, word: string, source: string): Map<string, string> {
    const had = does.get(word);
    const next = new Map([...does].filter(([, other]) => !sameSource(other, source)));
    if (had === undefined || !sameSource(had, source)) next.set(word, source);
    return next;
}
